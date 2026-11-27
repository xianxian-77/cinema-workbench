import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {renderFrameVideoPromptDocument,type FrameVideoPromptDocument} from '../src/shared/frame-video-prompt-document';
import {findHeadlessShell} from './helpers/environment';

test('视频工位在桌面、小窗口和手机上保留彩色视频、可读提示词和可达操作',{timeout:45000},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'studio-video-layout-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=path.resolve('studio-3d');
  const sample=path.join(dir,'lighthouse.webm');
  await promisify(execFile)(path.resolve('node_modules/ffmpeg-static/ffmpeg'),[
    '-v','error','-loop','1','-i',path.join(source,'images/lighthouse.jpg'),'-t','1',
    '-vf','scale=640:360:force_original_aspect_ratio=increase,crop=640:360','-c:v','libvpx','-r','4','-pix_fmt','yuv420p',sample,
  ]);
  const video='data:video/webm;base64,'+(await readFile(sample)).toString('base64');
  const image='data:image/jpeg;base64,'+(await readFile(path.join(source,'images/mist.jpg'))).toString('base64');
  const titles=['雾中的灯塔','礁岸','守塔人','推开塔门','盘旋而上','灯室','点亮航标','海上回信'];
  const segments=titles.map((title,i)=>{
    const promptDocument:FrameVideoPromptDocument={
      version:1,sceneTitle:title,sceneNumber:String(i+1),styleConcept:'自然光，海边清晨的薄雾。',
      overview:'海雾散开，石岸尽头的灯塔慢慢显露。',references:['参考海岸的色调与灯塔外观。'],notes:[],
      shots:[{number:1,camera:'固定远景',duration:3,action:'海浪在礁石前翻开，远处的灯塔隐在薄雾里。'},
        {number:2,camera:'缓慢推进',duration:2,action:'雾气让开窗框，灯室的暖光亮了一下。'}],
    };
    return {id:'segment-'+i,title,promptDocument,prompt:renderFrameVideoPromptDocument(promptDocument),duration:5,
      sourceShotIds:[],referenceAssetIds:[],continuityMode:'independent'};
  });
  const program={id:'program',revision:1,route:'direct',scriptText:'海岸',segments};
  const frame={productionRoute:'direct',selectedProgramId:program.id,programs:[program]};
  const board={id:'board',name:'晨雾',sourceEpisodeId:'fixture',purpose:'atmosphere',adoptedRevisionId:'r1',revisions:[{id:'r1',number:1,imagePath:'/mist.jpg'}]};
  const panels=Array.from({length:23},(_,i)=>({
    ...board,id:'crop-'+i,name:'海岸 '+(i+1),
    atmospherePanel:{assetId:board.id,revisionId:'r1',rect:{left:8*i,top:0,width:8,height:8}},
  }));
  const project={id:'fixture',script:'海岸',frame,assets:[board,...panels]};
  const take={id:'take',projectId:'fixture',targetId:segments[0].id,kind:'video',targetType:'segment',status:'completed',
    frame:{programId:program.id},createdAt:'2026-01-01T00:00:00Z',prompt:segments[0].prompt,filePath:'/lighthouse.webm'};
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:800},reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  const html=await readFile(path.join(source,'index.html'),'utf8');
  for(const match of html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)){
    const assetRoot=match[1]==='generation-motion.css'?path.resolve('src/renderer/production'):source;
    const css=await readFile(path.join(assetRoot,match[1]),'utf8');
    await page.route('http://localhost/'+match[1],route=>route.fulfill({contentType:'text/css',body:css}));
  }
  await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:html.slice(0,html.indexOf('</head>'))+'</head><body></body></html>'}));
  await page.addInitScript({content:'window.__name=fn=>fn;'});
  await page.goto('http://localhost/');
  await page.evaluate(({video,image,program,project,take})=>{
    (window as any).studio={call:async(method:string,request:{path?:string;action:string})=>{
      if(method==='production.asset')return request.path?.endsWith('.webm')?video:image;
      if(request.action==='workbench.project')return {selectedProject:project,tasks:[take]};
      if(request.action==='workbench.projectActivity')return {tasks:[take]};
      if(request.action==='frame.state')return {frame:project.frame,program,readySegmentPlanIds:program.segments.map(s=>s.id)};
      if(request.action==='frame.video.referenceTimeline')return {duration:1,seconds:[0,0.25,0.5,0.75]};
      throw Error(request.action);
    }};
  },{video,image,program,project,take});
  const bundle=await build({stdin:{resolveDir:path.join(source,'src'),contents:`
    import {bindProject} from './production-link.js';
    import {videoWindow} from './video-window.js';
    bindProject('fixture').then(()=>videoWindow(()=>{}).open(()=>true,0,0));
  `},bundle:true,write:false});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const dialog=page.locator('.video-window.workstation-frame[open]'),media=dialog.locator('.video-screen video');
  await media.waitFor();
  await page.waitForFunction(()=>{
    const video=document.querySelector<HTMLVideoElement>('.video-screen video');
    if(!video||video.readyState<2)return false;
    const canvas=document.createElement('canvas');
    canvas.width=64;canvas.height=36;
    const context=canvas.getContext('2d')!;context.drawImage(video,0,0,64,36);
    const {data}=context.getImageData(0,0,64,36);
    return data.some((value,index)=>index%4===0&&Math.abs(value-data[index+2])>30);
  });
  await media.evaluate(async element=>{
    const video=element as HTMLVideoElement;video.muted=true;await video.play();video.pause();
  });
  assert.equal(await dialog.locator('.video-index button').count(),8);
  const capture=dialog.locator('.video-screen').getByRole('button',{name:'自定义取帧',exact:true});
  assert.equal(await dialog.getByRole('button',{name:'自定义取帧',exact:true}).count(),1);
  assert.equal(await dialog.locator('.video-monitor-actions').getByRole('button',{name:'自定义取帧'}).count(),0);
  const generate=dialog.getByRole('button',{name:'生成视频',exact:true});
  const screenshots=process.env.STUDIO_VIDEO_LAYOUT_SCREENSHOTS;
  if(screenshots)await mkdir(screenshots,{recursive:true});
  for(const [width,height] of [[1280,800],[960,780],[390,730]]) {
    await page.setViewportSize({width,height});
    await dialog.locator('h2').click();
    const {index,screen,prompt,actions}=await dialog.evaluate(node=>{
      const box=(selector:string)=>node.querySelector(selector)!.getBoundingClientRect().toJSON();
      return {index:box('.video-index'),screen:box('.video-screen'),prompt:box('.video-input'),actions:box('.video-monitor-actions')};
    });
    const [make,pick]=await Promise.all([generate.boundingBox(),capture.boundingBox()]);
    assert.ok(make&&pick&&Math.abs(make.x-actions.left)<2);
    const topInset=pick.y-screen.top,rightInset=screen.right-(pick.x+pick.width);
    assert.ok(topInset>=0&&topInset<=16&&rightInset>=0&&rightInset<=16&&pick.width>=24&&pick.height>=24);
    assert.ok(pick.y+pick.height<screen.bottom&&pick.x>screen.left+screen.width/2);
    const overflowing=await dialog.evaluate(node=>[node,...node.querySelectorAll('.script-content,.video-desk,.video-module')]
      .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className));
    assert.deepEqual(overflowing,[]);
    assert.equal(await media.evaluate(node=>getComputedStyle(node).filter),'none');
    if(width>=900){
      assert.ok(index.right<screen.left&&screen.right<prompt.left);
      assert.ok(screen.width>440&&prompt.width>=255);
    }else{
      assert.ok(index.bottom<=screen.top&&actions.bottom<prompt.top&&screen.width>300);
    }
    if(screenshots)await page.screenshot({path:path.join(screenshots,'video-'+width+'.png')});
    t.diagnostic(width+'×'+height+' · 取帧距视频上/右 '+Math.round(topInset)+'/'+Math.round(rightInset)+' px');
    await media.focus();
    for(let i=0;i<12&&!await capture.evaluate(node=>node===document.activeElement);i++)await page.keyboard.press('Tab');
    assert.ok(await capture.evaluate(node=>node.matches(':focus-visible')&&parseFloat(getComputedStyle(node).outlineWidth)>0));
    await capture.click();
    const picker=page.getByRole('dialog',{name:'自定义取帧',exact:true});
    await picker.getByRole('spinbutton',{name:'取帧时间（秒）'}).waitFor();
    await picker.getByRole('button',{name:'关闭',exact:true}).click();
    await picker.waitFor({state:'detached'});
    const edit=dialog.getByRole('button',{name:'编辑视频提示词',exact:true});
    await edit.scrollIntoViewIfNeeded();assert.ok(await edit.isVisible());
    const settings=dialog.locator('.video-prompt-context');
    await settings.locator('summary').click();
    assert.ok(await settings.evaluate(element=>(element as HTMLDetailsElement).open));
    await settings.locator('summary').click();
    const atmosphere=dialog.locator('.video-atmosphere-toggle');
    await atmosphere.click();assert.equal(await atmosphere.getAttribute('aria-expanded'),'true');
    assert.ok(await dialog.locator('.video-atmosphere-body').isVisible());await atmosphere.click();
    await dialog.locator('.script-content').evaluate(element=>element.scrollTo(0,0));
  }
  for(const [width,height] of [[1150,480],[390,600]]){
    await page.setViewportSize({width,height});
    const scrollSelector=width>=700?'.video-review-column':'.video-window > .script-content';
    const scroller=page.locator(scrollSelector);
    const toggle=dialog.locator('.video-atmosphere-toggle');
    await toggle.click();
    const strip=dialog.locator('.video-atmosphere-queue');
    const first=strip.locator('li').first();
    for(const target of [first.locator('.video-atmosphere-thumb'),first.locator('.video-atmosphere-tools button').first(),strip]){
      await target.evaluate(node=>node.scrollIntoView({block:'center',inline:'nearest'}));
      const before=await scroller.evaluate(node=>node.scrollTop);
      assert.ok(before>10,'画面应有空间向上滚动');
      const box=await target.boundingBox();assert.ok(box);
      await page.mouse.move(box.x+box.width/2,box.y+box.height-(target===strip?4:box.height/2));
      await page.mouse.wheel(0,-80);
      await page.waitForFunction(({selector,top})=>document.querySelector(selector)!.scrollTop<top-5,{selector:scrollSelector,top:before});
      assert.equal(await strip.evaluate(node=>node.scrollLeft),0);
    }
    await first.locator('.video-atmosphere-thumb').hover();
    const before=await scroller.evaluate(node=>node.scrollTop);
    await page.mouse.wheel(150,0);
    await page.waitForFunction(()=>document.querySelector('.video-atmosphere-queue')!.scrollLeft>20);
    assert.equal(await scroller.evaluate(node=>node.scrollTop),before);
    await strip.evaluate(node=>node.scrollLeft=0);
    await scroller.evaluate(node=>{node.scrollTop=Math.max(0,node.scrollTop-30)});
    await first.locator('.video-atmosphere-thumb').hover();
    const up=await scroller.evaluate(node=>node.scrollTop);
    await page.mouse.wheel(0,75);
    await page.waitForFunction(({selector,top})=>document.querySelector(selector)!.scrollTop>top+5,{selector:scrollSelector,top:up});
    assert.equal(await strip.evaluate(node=>node.scrollLeft),0);
    await toggle.click();
  }
});
