import test from 'node:test';
import assert from 'node:assert/strict';
import {access, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const root = fileURLToPath(new URL('../', import.meta.url));

test('剪辑保留已生成的文件，采用素材变化时显示为上次导出', {timeout: 15000}, async t => {
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){t.skip('Local Chromium is not installed');return}
  const {build}=await import('esbuild');
  const script=await build({stdin:{resolveDir:path.join(root,'studio-3d/src'),contents:`
    import {editWindow} from './edit-window.js';
    import {bindProject} from './production-link.js';
    const editor=editWindow(()=>{});
    const ready=bindProject('fixture');
    window.openCut=async()=>{await ready;await editor.open(()=>true,0,0)};
    window.openCut();
  `},bundle:true,write:false,plugins:[{name:'controlled-cut-render',setup(plugin){
    plugin.onResolve({filter:/^\.\/edit-playback\.js$/},()=>({path:'cut-render',namespace:'test'}));
    plugin.onLoad({filter:/.*/,namespace:'test'},()=>({contents:`export async function playCut(canvas,clips,_settings,readBlob){
      window.cutSize=[canvas.width,canvas.height];
      const file=await readBlob(clips[0].take);
      return new Promise(resolve=>{window.finishCut=()=>{delete window.finishCut;resolve(file)}});
    }`}));
  }}]});
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce'});page.setDefaultTimeout(4000);
  const url='http://localhost:39871/';
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="zh"><body></body></html>'}));
  await page.addInitScript({content:`
    window.take='old';
    window.oldSource='old.webm';
    const project={id:'fixture',title:'测试',frame:{},assets:[],aspectRatio:'9:16',canvasSize:{width:720,height:1280}};
    window.studio={call:async(method,request)=>{
      if(method==='production.asset')return 'data:video/webm,'+request.path;
      if(request.action==='workbench.project')return {selectedProject:project,tasks:['old','new'].map(id=>({id,kind:'video',targetType:'segment',targetId:'s1',projectId:'fixture',status:'completed',filePath:id==='old'?window.oldSource:'new.webm'}))};
      if(request.action==='frame.state'){
        const take=window.take;
        return {readySegmentIds:take?['s1']:[],program:{id:'scheme',segments:[{id:'s1',duration:5,title:'片段',adoptedTaskId:take,referenceAssetIds:[]}]}};
      }
      throw Error(request.action);
    }};
  `});
  await page.goto(url);await page.addScriptTag({content:script.outputFiles[0].text});
  assert.equal(await page.getByRole('button',{name:'竖屏 9:16',exact:true}).getAttribute('aria-pressed'),'true');
  await page.locator('.cut-fields input').last().fill('0.5');
  await page.getByRole('button',{name:'保存时间线',exact:true}).click();
  await page.getByText('时间线已保存。',{exact:true}).waitFor();
  const exportButton=page.getByRole('button',{name:'导出成片',exact:true});
  const current=page.getByRole('link',{name:'下载成片',exact:true});
  const previous=page.getByRole('link',{name:'下载上次导出',exact:true});
  async function beginExport(){await exportButton.click();await page.waitForFunction(()=>typeof (window as any).finishCut==='function')}
  await beginExport();
  assert.deepEqual(await page.evaluate(()=>(window as any).cutSize),[720,1280]);
  await page.evaluate(()=>(window as any).finishCut());
  await current.waitFor();
  await beginExport();
  await page.evaluate(()=>{(window as any).oldSource='replacement.webm';(window as any).finishCut()});
  await previous.waitFor();
  assert.equal(await current.count(),0);
  assert.equal(await previous.evaluate(async link=>(await fetch((link as HTMLAnchorElement).href)).text()),'old.webm');
  await page.evaluate(()=>{(window as any).oldSource='old.webm'});
  await beginExport();
  await page.evaluate(()=>{(window as any).take='new';(window as any).finishCut()});
  await previous.waitFor();
  assert.equal(await current.count(),0);
  assert.equal(await previous.evaluate(async link=>(await fetch((link as HTMLAnchorElement).href)).text()),'old.webm');
  await page.getByRole('button',{name:'关闭剪辑浮窗'}).evaluate(button=>new Promise<void>(resolve=>{
    button.closest('dialog')!.addEventListener('close',()=>resolve(),{once:true});
    (button as HTMLButtonElement).click();
  }));
  await page.evaluate(async()=>{(window as any).take='';await (window as any).openCut()});
  await previous.waitFor();
  assert.equal(await current.count(),0);
  assert.equal(await exportButton.isDisabled(),true);
});

test('收起后整批生成留在后台，失败和待核实可打开任务中心，新缩略图只亮一次', {timeout: 25000}, async t => {
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){t.skip('Local Chromium is not installed');return}
  const {writeFile}=await import('node:fs/promises'),{build}=await import('esbuild');
  const output=await mkdtemp(path.join(tmpdir(),'studio-background-feedback-'));
  t.after(()=>rm(output,{recursive:true,force:true}));
  const testPage=path.join(output,'index.html');
  await writeFile(testPage,'<!doctype html><html lang="zh"><meta charset="utf-8"><body></body></html>');
  const script=await build({stdin:{resolveDir:path.join(root,'studio-3d/src'),contents:`
    import {mountTaskIndicator,trackJob,takeMediaArrival} from './task-indicator.js';
    import {saveOnClose} from './page-close.js';
    const presentation={minimized:false};
    const editor=document.createElement('dialog');
    editor.className='script-window';
    editor.setAttribute('aria-labelledby','assets-title');
    editor.innerHTML='<div class="script-head"><h2 id="assets-title">资产</h2><button type="button" class="exit" aria-label="关闭资产浮窗">×</button></div><p role="status"></p>';
    document.body.append(editor);
    const closeEditor=saveOnClose(editor,()=>new Promise(resolve=>window.finishSave=resolve),editor.querySelector('p'));
    editor.querySelector('.exit').onclick=closeEditor;
    window.openEditor=()=>editor.showModal();
    mountTaskIndicator();
    window.onTaskCenter=undefined;
    window.addEventListener('studio:open-task-center',event=>window.onTaskCenter=event.detail.status);
    window.startText=()=>trackJob({station:'assets',title:'氛围图 · 图片提示词',presentation},()=>new Promise(resolve=>window.finishText=resolve));
    window.startImage=()=>trackJob({station:'assets',title:'氛围图 · 图片生成',presentation},()=>new Promise((resolve,reject)=>{window.failImage=()=>reject(Error('服务出错'))})).catch(()=>{});
    window.submit=(status,kind,id,filePath)=>trackJob({station:kind==='image'?'assets':'video',title:kind==='image'?'生成图片':'生成视频',targetId:'subject'},async()=>({status,kind,id,filePath}));
    window.takeMediaArrival=takeMediaArrival;
  `},bundle:true,write:false});
  const browser=await chromium.launch({executablePath,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1050,height:720},reducedMotion:'reduce'});
  await page.addInitScript({content:'window.studio={call:async()=>({})}'});
  await page.goto(pathToFileURL(testPage).href);
  for(const name of ['studio.css','workstation-ui.css'])await page.addStyleTag({path:path.join(root,'studio-3d',name)});
  await page.addScriptTag({content:script.outputFiles[0].text});
  await page.evaluate(()=>(window as any).openEditor());
  const editor=page.locator('.script-window');
  const editorHeader=editor.locator('.script-head');
  assert.equal(await editorHeader.getByRole('button',{name:'关闭资产浮窗',exact:true}).textContent(),'×');
  await page.evaluate(()=>{void (window as any).startText()});
  const dock=page.locator('#studio-task-dock'),inspector=dock.locator('.job-inspector');
  await inspector.getByText('文字生成',{exact:true}).waitFor();
  assert.equal(await editorHeader.getByRole('button').count(),1);
  assert.equal(await editorHeader.getByRole('button',{name:'收起到右下角',exact:true}).textContent(),'−');
  await page.keyboard.press('Escape');
  await inspector.waitFor({state:'hidden'});
  assert.equal(await editor.isVisible(),true);
  await dock.getByRole('button',{name:/^文字生成，/}).click();
  await inspector.getByRole('button',{name:'收起生成动画'}).click();
  await page.evaluate(()=>{(window as any).finishText();void (window as any).startImage()});
  const image=dock.getByRole('button',{name:/^图片生成，/});
  await image.waitFor();
  await page.waitForTimeout(260);
  assert.equal(await inspector.isVisible(),false);
  const minimize=editorHeader.getByRole('button',{name:'收起到右下角',exact:true});
  await minimize.press('Enter');
  await page.waitForFunction(()=>typeof (window as any).finishSave==='function');
  assert.equal(await editor.isVisible(),true);
  await page.evaluate(()=>(window as any).finishSave(true));
  await editor.waitFor({state:'hidden'});
  assert.equal(await image.isVisible(),true);
  await page.evaluate(()=>(window as any).failImage());
  const failure=dock.getByRole('button',{name:/图片生成 · 失败.*任务中心/});
  await failure.waitFor();
  await failure.click();
  assert.equal(await page.evaluate(()=>(window as any).onTaskCenter),'failed');
  await page.evaluate(()=>(window as any).submit('unknown','video','take'));
  const unknown=dock.getByRole('button',{name:/视频生成 · 待核实.*任务中心/});
  await unknown.waitFor();await unknown.click();
  assert.equal(await page.evaluate(()=>(window as any).onTaskCenter),'unknown');
  await page.evaluate(()=>(window as any).submit('completed','image','image','asset-v2.png'));
  for(const unseen of [true,false])assert.equal(await page.evaluate(()=>(window as any).takeMediaArrival('local','image','subject','asset-v2.png')),unseen);
  await page.evaluate(()=>(window as any).openEditor());
  assert.equal(await editorHeader.getByRole('button',{name:'关闭资产浮窗',exact:true}).textContent(),'×');
});

test('缺少资产图也能进入方案工位，打字机只展示真实片段进度', {timeout: 30000}, async t => {
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){t.skip('Local Chromium is not installed');return}
  const {writeFile}=await import('node:fs/promises'),{build}=await import('esbuild');
  const output=await mkdtemp(path.join(tmpdir(),'studio-scheme-progress-'));
  t.after(()=>rm(output,{recursive:true,force:true}));
  const script=await build({stdin:{resolveDir:path.join(root,'studio-3d/src'),contents:`
    import {bindProject} from './production-link.js';
    import {unlockedLevel} from './floor-progress.js';
    import {mountTaskIndicator} from './task-indicator.js';
    import {promptWindow} from './prompt-window.js';
    mountTaskIndicator();
    bindProject('fixture').then(async project=>{
      window.schemeFloor=await unlockedLevel(project);
      if(window.schemeFloor===2)await promptWindow(()=>{}).open(()=>true,40,40);
    });
  `},bundle:true,write:false});
  const testPage=path.join(output,'index.html');
  await writeFile(testPage,'<!doctype html><html lang="zh"><meta charset="utf-8"><body></body></html>');
  const browser=await chromium.launch({executablePath,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1050,height:720},reducedMotion:'reduce'});
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const installBridge=()=>{
    const host=window as any;
    const project={id:'fixture',script:'只在摄影机显示的提示词正文',shots:[{id:'shot',assetIds:['scene']}],assets:[{id:'scene',kind:'scene',name:'素材',revisions:[]}],frame:{productionRoute:'direct',programs:[]}};
    const content='只在摄影机显示的提示词正文';
    const program={id:'program',route:'direct',segments:[1,2,3].map(i=>({id:'segment-'+i,prompt:content,referenceAssetIds:[]}))};
    const task={id:'writing-task',status:'running',phase:'planning',segmentIndex:-1,completedSegments:0,createdAt:new Date().toISOString(),route:'direct',partialSegments:program.segments};
    host.stage='idle';
    host.studio={call:async(method:string,request:any)=>{
      if(method==='production.asset')return 'data:image/png,fixture';
      const {action}=request;
      if(action==='workbench.project')return {selectedProject:project};
      if(action==='workbench.projectActivity')return {tasks:[]};
      if(action==='frame.program.generate'){host.stage='plan';return task}
      if(action==='frame.state')return {frame:project.frame,breakdownAvailable:true,
        promptTask:host.stage==='idle'?undefined:host.stage==='done'?{...task,status:'completed',phase:'completed',programId:program.id,completedSegments:3,totalSegments:3}:
          host.stage==='write'?{...task,phase:'segment',segmentIndex:2,completedSegments:2,totalSegments:3,sceneSegmentCounts:[1,2]}:task,
        program:host.stage==='done'?program:undefined};
      throw Error(action);
    }};
  };
  await page.addInitScript({content:'const __name=(fn)=>fn;('+installBridge.toString()+')();'});
  await page.goto(pathToFileURL(testPage).href);
  for(const name of ['studio.css','workstation-ui.css'])await page.addStyleTag({path:path.join(root,'studio-3d',name)});
  await page.addScriptTag({content:script.outputFiles[0].text});
  assert.equal(await page.waitForFunction(()=>(window as any).schemeFloor).then(result=>result.jsonValue()),2);
  const scheme=page.locator('.prompt-window[open]');
  await scheme.locator('[data-scheme=direct]').click();
  await scheme.getByRole('button',{name:'生成',exact:true}).click();
  const dock=page.locator('#studio-task-dock'),inspector=dock.locator('.job-inspector');
  const meter=inspector.getByRole('progressbar',{name:'生成进度'});
  try{await inspector.getByText('规划中',{exact:true}).waitFor({timeout:5000});}
  catch(error){throw new Error(`${error instanceof Error?error.message:String(error)}\nDOCK:${await dock.innerText()}\nSCHEME:${await scheme.innerText()}`)}
  assert.equal(await meter.getAttribute('aria-valuenow'),null);
  assert.equal(await scheme.getByRole('button',{name:'前往视频生成 →'}).count(),0);
  await inspector.getByRole('button',{name:'收起生成动画'}).click();
  await inspector.waitFor({state:'hidden'});
  await page.evaluate(()=>{(window as any).stage='write'});
  await scheme.getByRole('status').filter({hasText:'第 2 场 · 已完成 1 / 2 段 · 全片 2 / 3 段'}).waitFor();
  await dock.locator('.job-status').click();
  await inspector.getByText('逐段生成 · 第 2 场 · 已完成 1 / 2 段',{exact:true}).waitFor();
  await inspector.getByText('全片 2 / 3 段',{exact:true}).waitFor();
  assert.equal(await meter.getAttribute('aria-valuenow'),'2');
  assert.equal(await meter.getAttribute('aria-valuemax'),'3');
  assert.equal(await dock.locator('.job-status').count(),1);
  assert.doesNotMatch(await scheme.textContent()||'',/只在摄影机显示的提示词正文/);
  await page.evaluate(()=>{(window as any).stage='done'});
  await dock.getByText('文字生成完成',{exact:true}).waitFor();
  await inspector.waitFor({state:'hidden'});
  await scheme.getByRole('button',{name:'前往视频生成 →'}).waitFor();
  assert.doesNotMatch(await scheme.textContent()||'',/只在摄影机显示的提示词正文/);
  assert.deepEqual(errors,[]);
});

test('制片楼的构建入口可用，在分镜架选路线、在摄影机写提示词，关闭后能恢复编辑', {timeout: 60000}, async t => {
  const executablePath = process.env.FRAME_TEST_CHROMIUM_EXECUTABLE ||
    await findHeadlessShell(path.join(root, 'resources/openfilm/browsers')) || chromium.executablePath();
  if (!await access(executablePath).then(() => true, () => false)) {
    t.skip('Local Chromium is not installed');
    return;
  }
  const output = await mkdtemp(path.join(tmpdir(), 'studio-3d-browser-'));
  t.after(() => rm(output, {recursive: true, force: true}));
  const {buildStudio3D} = await import(pathToFileURL(path.join(root, 'scripts/build-studio-3d.mjs')).href);
  await buildStudio3D(root, path.relative(root, output));
  const browser = await chromium.launch({executablePath, args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 1150, height: 800}, reducedMotion: 'reduce'});
  const dialogs: string[] = [];
  page.on('dialog', async dialog => {dialogs.push(dialog.message()); await dialog.dismiss();});
  await page.goto(pathToFileURL(path.join(output, 'studio-3d/index.html')).href + '#studio/legacy');
  const scrollbar=await page.locator('body').evaluate(node=>({
    width:getComputedStyle(node,'::-webkit-scrollbar').width,
    corner:getComputedStyle(node,'::-webkit-scrollbar-thumb').borderRadius,
    track:getComputedStyle(node,'::-webkit-scrollbar-track').backgroundImage,
  }));
  assert.equal(scrollbar.width,'10px');
  assert.equal(scrollbar.corner,'0px');
  assert.match(scrollbar.track,/repeating-conic-gradient/);
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.textContent = '反馈测试';
    button.style.cssText = 'position:fixed;left:16px;top:80px;z-index:1000;translate:0 5px';
    button.addEventListener('click', () => {
      const animation = button.getAnimations().find(item => item.effect?.getTiming().duration === 190);
      button.disabled = true;
      if (animation) animation.currentTime = 38;
      button.dataset.translation = getComputedStyle(button).translate;
    });
    document.body.append(button);
  });
  const feedback = page.getByRole('button', {name: '反馈测试'});
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await feedback.click();
  assert.equal(await feedback.getAttribute('data-translation'), '0px 7px');
  assert.equal(await feedback.isDisabled(), true);
  await feedback.evaluate(button => { (button as HTMLButtonElement).disabled = false; });
  await feedback.press('Enter');
  assert.equal(await feedback.getAttribute('data-translation'), '0px 7px');
  await page.emulateMedia({reducedMotion: 'reduce'});
  await feedback.evaluate(button => { (button as HTMLButtonElement).disabled = false; });
  await feedback.press('Space');
  assert.equal(await feedback.getAttribute('data-translation'), '0px 5px');
  await feedback.evaluate(button => button.remove());
  const editor = page.locator('.prompt-window[open]');
  await page.locator('#lift [data-station=prompts]').click();
  await page.getByRole('button', {name: '选择制作方案', exact:true}).click();
  await editor.locator('[data-scheme=previs]').waitFor();
  assert.equal(await editor.locator('[data-scheme]').count(),2);
  const direct=editor.locator('[data-scheme=direct]'),previs=editor.locator('[data-scheme=previs]');
  await previs.click();
  await editor.getByRole('spinbutton',{name:/特殊镜头占比/}).waitFor();
  await editor.getByRole('spinbutton',{name:/最长镜头时长/}).waitFor();
  for(const width of [390,1150]){
    await page.setViewportSize({width,height:800});
    assert.ok(await editor.evaluate(node=>node.scrollWidth<=node.clientWidth),'设置窗口应适应视口宽度');
    const schemeBox=await editor.locator('.scheme-config').boundingBox(),windowBox=await editor.boundingBox();
    assert.ok(schemeBox&&windowBox);
    assert.ok(windowBox.y+windowBox.height-schemeBox.y-schemeBox.height<35,width+'px 视口内窗口底边应贴近设置区');
    for(const control of [direct,previs,editor.getByRole('button',{name:'生成',exact:true})]){
      await control.scrollIntoViewIfNeeded();
      assert.ok(await control.evaluate(node=>{
        const {x,y,width,height}=node.getBoundingClientRect();
        return width>0&&height>0&&node.contains(document.elementFromPoint(x+width/2,y+height/2));
      }),width+'px 视口内应可直接点中控件');
    }
  }
  await direct.click();
  assert.equal(await previs.isVisible(),true);
  await editor.getByRole('button',{name:'单片段生成',exact:true}).click();
  await editor.getByRole('button',{name:'生成',exact:true}).click();
  const notice=page.locator('.job-completed');
  await notice.getByText('文字生成完成').waitFor();
  assert.equal(await page.locator('.job-inspector').isVisible(),false);
  await editor.getByRole('button',{name:'前往视频生成 →'}).click();
  await notice.waitFor({state:'detached'});
  const video=page.locator('.video-window[open]');
  await video.getByText('本段剧情',{exact:true}).first().waitFor();
  async function editText(){
    await video.getByRole('button',{name:'编辑视频提示词'}).click();
    return page.getByRole('dialog',{name:'编辑视频提示词'}).getByRole('textbox').first();
  }
  let field=await editText();
  await field.fill('镜头停在海面上。');
  await page.keyboard.press('Escape');
  await page.locator('.video-prompt-editor').waitFor({state:'detached'});
  await page.reload();
  await page.locator('#lift [data-station=video]').click();
  await page.getByRole('button',{name:'打开摄影机',exact:true}).click();
  field=await editText();
  assert.equal(await field.innerText(),'镜头停在海面上。');
  await page.emulateMedia({reducedMotion:'no-preference'});
  const canvas=page.locator('#scene canvas');
  await page.waitForTimeout(150);
  const settledFrame=await canvas.getAttribute('data-frame');
  await page.waitForTimeout(320);
  assert.equal(await canvas.getAttribute('data-frame'),settledFrame,'模糊背景稳定后停止重绘');
  await page.keyboard.press('Escape');
  await page.locator('.video-prompt-editor').waitFor({state:'detached'});
  await page.keyboard.press('Escape');
  await video.waitFor({state:'hidden'});
  await page.waitForFunction(frame=>document.querySelector('#scene canvas')?.getAttribute('data-frame')!==frame,settledFrame);
  assert.deepEqual(dialogs, []);
});

test('方案工位在同窗切换路线，后台任务仍按原方案处理', {timeout:30000}, async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){t.skip('Local Chromium is not installed');return}
  const output=await mkdtemp(path.join(tmpdir(),'studio-prompt-route-lock-'));
  t.after(()=>rm(output,{recursive:true,force:true}));
  const {build}=await import('esbuild');
  await build({stdin:{contents:"import {promptWindow} from './prompt-window.js';import {bindProject} from './production-link.js';bindProject('demo').then(()=>{window.routeClosed=0;const prompt=promptWindow(()=>window.routeClosed++);window.openPrompt=()=>prompt.open(()=>true,40,40);window.openPrompt()});",resolveDir:path.join(root,'studio-3d/src')},bundle:true,outfile:path.join(output,'prompt.js')});
  await writeFile(path.join(output,'index.html'),'<html lang="zh"><head><meta charset="utf-8"></head><body><script src="prompt.js"></script></body></html>');
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1000,height:720},reducedMotion:'reduce'});page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript({content:`
    window.__routeCalls=[];window.__routeVisits=[];
    window.addEventListener('studio:station-link',event=>{
      event.preventDefault();const {id,before,resolve}=event.detail;
      Promise.resolve(before?.()).then(proceed=>{if(proceed!==false)window.__routeVisits.push(id);resolve(proceed!==false)});
    });
    const asset={id:'hero',kind:'character',name:'红虫',description:'红虫',prompt:'',adoptedRevisionId:'r1',revisions:[{id:'r1',number:1,imagePath:'hero.png',prompt:'',changeRequest:'',createdAt:''}]};
    const project={id:'demo',title:'测试',brief:'',styleGoal:'',aspectRatio:'16:9',script:'红虫走进房间。',scriptRevisions:[],references:[],assets:[asset],shots:[{id:'shot',order:1,title:'房间',scriptSegment:'红虫走进房间。',duration:5,prompt:'',action:'进入房间',assetIds:['hero'],stale:false}],timeline:[],musicVolume:0,createdAt:'',updatedAt:'',frame:{version:1,programs:[],selectedBreakdownId:'breakdown'}};
    let running=false,completed=false,mismatch=false,selectedProgramId=null,selectRace=false,savedTask,storySignature='adopted-stage-sheet';
    window.__completeRoute=()=>{completed=true};
    window.__setScript=value=>{project.script=value};
    window.__prepareMismatch=()=>{running=false;completed=false;mismatch=true;selectedProgramId='current-program';storySignature=undefined};
    window.__prepareFirstRace=()=>{running=false;completed=false;selectedProgramId=null;selectRace=true};
    window.__chooseAnother=()=>{selectedProgramId='third-program'};
    const task={id:'job',projectId:'demo',status:'running',phase:'planning',segmentIndex:-1,inputSignature:'assets',notes:'',createdAt:'',updatedAt:'',completedSegments:0,programId:'program'};
    window.__restoreInterrupted=(stale)=>{
      running=false;completed=false;mismatch=true;selectedProgramId='current-program';
      storySignature=stale==='frozen'?'new-breakdown':undefined;
      savedTask={...task,id:stale?'stale-task':'resumable-task',status:'interrupted',completedSegments:1,
        ...(stale==='frozen'?{planningStorySignature:'old-breakdown'}:stale?{resumeBlockedReason:'镜头、资产身份文字或项目设置已变化'}:{})};
      if(stale)project.script+='红虫再回头。';
      localStorage.setItem('studio-scheme-job:demo',JSON.stringify({id:savedTask.id,settings:{route:'direct',continuity:'independent'},basedOn:'current-program'}));
    };
    const program={id:'program',revision:1,route:'direct',inputSignature:'assets',scriptText:project.script,notes:'',createdAt:'',segments:[{id:'segment',title:'房间',order:0,duration:5,prompt:'红虫进入房间。',sourceShotIds:['shot'],referenceAssetIds:['hero']}]};
    const alternate={...program,id:'current-program',revision:2};
    const third={...program,id:'third-program',revision:3};
    const current=()=>selectedProgramId==='third-program'?third:selectedProgramId==='current-program'?alternate:selectedProgramId==='program'&&completed?program:undefined;
    const programs=()=>mismatch?(completed?[program,alternate,third]:[alternate,third]):completed?[program]:[];
    const state=()=>({planningStorySignature:storySignature,programMatchesPlanningStory:!storySignature||current()?.id==='program',frame:{...project.frame,programs:[],selectedProgramId:current()?.id},breakdownAvailable:true,ready:{script:true,shots:true,assets:true,prompts:false,video:false,edit:false},signatures:{},program:current(),promptTask:running?{...(savedTask||task),status:completed?'completed':'running',...(completed?{programId:'program'}:{})}:savedTask});
    window.studio={pathForFile:file=>file.name,call:async(key,data)=>{
      if(key==='production.asset')return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBU0AAAAASUVORK5CYII=';
      const {action,payload}=data;window.__routeCalls.push({action,payload});
      if(action==='workbench.project'){
        return {selectedProject:{...structuredClone(project),frame:{...project.frame,programs:programs(),selectedProgramId:current()?.id}}};
      }
      if(action==='frame.state')return state();
      if(action==='frame.program.generate'){
        if(storySignature==='adopted-stage-sheet')storySignature='prepared-shots';
        savedTask=undefined;running=true;completed=false;task.planningStorySignature=storySignature;return task;
      }
      if(action==='frame.program.resume'){
        if(savedTask?.resumeBlockedReason)throw Error(savedTask.resumeBlockedReason);
        running=true;return {...savedTask,status:'running'};
      }
      if(action==='frame.program.select'){
        if(selectRace){selectRace=false;selectedProgramId='third-program'}
        if(payload.expectedProgramId!==(current()?.id??null)||payload.expectedRoute!==project.frame.productionRoute)throw Error('当前方案已变化，请刷新');
        selectedProgramId=payload.programId;return state();
      }
      if(action==='frame.route.set'){
        project.frame.productionRoute=payload.route;
        return state();
      }
      throw Error(action);
    }};
  `});
  await page.goto(pathToFileURL(path.join(output,'index.html')).href);
  const editor=page.locator('.prompt-window[open]');
  const direct=editor.locator('[data-scheme=direct]'),previs=editor.locator('[data-scheme=previs]');
  const start=editor.getByRole('button',{name:/^(?:(?:重新)?生成(?:方案)?|从第 \d+ 段继续|继续规划|继续整集校验)$/});
  const exit=editor.locator('button.exit');
  const routeWrites=()=>page.evaluate(()=>(window as any).__routeCalls.filter((call:any)=>call.action==='frame.route.set').map((call:any)=>call.payload.route));
  await previs.waitFor();
  await direct.focus();
  assert.deepEqual(await routeWrites(),[]);
  assert.equal(await editor.getByRole('button',{name:'返回方案选择'}).count(),0);
  await previs.click();
  await editor.getByRole('spinbutton',{name:/特殊镜头占比/}).waitFor();
  await direct.click();
  await editor.getByRole('button',{name:'单片段生成',exact:true}).click();
  await direct.click();
  assert.deepEqual(await routeWrites(),['previs','direct']);
  await page.evaluate(()=>(window as any).__setScript(''));
  for(let attempt=0;attempt<2;attempt++){
    await start.click();
    const goToScript=editor.getByRole('button',{name:'前往剧本',exact:true});
    await goToScript.first().waitFor();
    assert.equal(await goToScript.count(),1);
  }
  assert.equal(await page.evaluate(()=>(window as any).__routeCalls.some((call:any)=>call.action==='frame.program.generate')),false);
  await page.evaluate(()=>(window as any).__setScript('红虫走进房间。'));
  await start.click();
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('studio-scheme-job:demo')||'null')?.id==='job',undefined,{timeout:3000});
  assert.equal(await previs.isVisible(),true);
  assert.equal(await editor.getByRole('button',{name:/^生成中/}).isDisabled(),true);
  assert.deepEqual(await routeWrites(),['previs','direct']);
  await exit.click();
  await editor.waitFor({state:'hidden'});
  await page.evaluate(()=>(window as any).openPrompt());
  await editor.getByRole('button',{name:/^生成中/}).waitFor();
  assert.equal(await direct.getAttribute('aria-pressed'),'true');
  assert.equal(await editor.getByRole('button',{name:'单片段生成'}).getAttribute('aria-pressed'),'true');
  assert.equal(await editor.getByRole('button',{name:/^生成中/}).isDisabled(),true);
  assert.equal(await page.evaluate(()=>(window as any).__routeCalls.filter((c:any)=>c.action==='frame.program.generate').length),1);
  await page.evaluate(()=>(window as any).__completeRoute());
  const next=editor.getByRole('button',{name:'前往视频生成 →'});
  await next.waitFor();
  assert.equal(await editor.getByRole('button',{name:'剧本变化与方案更新'}).count(),0);
  assert.deepEqual(await page.evaluate(()=>(window as any).__routeCalls.find((call:any)=>call.action==='frame.program.select').payload),
    {projectId:'demo',programId:'program',expectedProgramId:null,expectedRoute:'direct',expectedStorySignature:'prepared-shots'});
  assert.deepEqual(await routeWrites(),['previs','direct']);
  assert.deepEqual(await page.evaluate(()=>(window as any).__routeVisits),[]);
  await next.click();
  await page.waitForFunction(()=>(window as any).__routeVisits.includes('video'));
  await page.waitForFunction(()=>(window as any).routeClosed===2);
  await page.evaluate(()=>(window as any).__prepareMismatch());
  await page.evaluate(()=>(window as any).openPrompt());
  await editor.getByRole('button',{name:'单片段生成',exact:true}).waitFor();
  assert.equal(await direct.getAttribute('aria-pressed'),'true');
  await next.waitFor();
  await start.click();
  await page.evaluate(()=>(window as any).__completeRoute());
  await page.waitForFunction(()=>(window as any).__routeCalls.filter((call:any)=>call.action==='frame.program.select').length>=2);
  await next.click();
  await page.waitForFunction(()=>(window as any).__routeVisits.filter((value:any)=>value==='video').length>=2);
  const calls=await page.evaluate(()=>(window as any).__routeCalls);
  assert.deepEqual(calls.findLast((call:any)=>call.action==='frame.program.select').payload,{projectId:'demo',programId:'program',expectedProgramId:'current-program',expectedRoute:'direct'});
  await page.waitForFunction(()=>(window as any).routeClosed===3);
  await page.evaluate(()=>{(window as any).__prepareMismatch();void (window as any).openPrompt()});
  await editor.locator('[data-scheme=direct]').click();
  await start.click();
  await page.waitForFunction(()=>(window as any).__routeCalls.filter((call:any)=>call.action==='frame.program.generate').length===3);
  await page.evaluate(()=>{(window as any).__chooseAnother();(window as any).__completeRoute()});
  await editor.getByText('当前采用的方案已变化，新结果已保存到制作方案历史。').waitFor();
  assert.equal(await page.evaluate(()=>(window as any).__routeCalls.filter((call:any)=>call.action==='frame.program.select').length),2);
  await start.click();
  await page.waitForFunction(()=>(window as any).__routeCalls.filter((call:any)=>call.action==='frame.program.generate').length===4);
  const during=await page.evaluate(async()=>await (window as any).studio.call('production.call',{action:'frame.state',payload:{projectId:'demo'}}));
  assert.equal(during.program?.id,'third-program');
  await page.evaluate(()=>(window as any).__completeRoute());
  await page.waitForFunction(()=>(window as any).__routeCalls.filter((call:any)=>call.action==='frame.program.select').length===3);
  await start.waitFor();
  await exit.click();
  await page.waitForFunction(()=>(window as any).routeClosed===4);
  await page.evaluate(()=>{(window as any).__prepareFirstRace();void (window as any).openPrompt()});
  await editor.locator('[data-scheme=direct]').click();
  await editor.getByRole('button',{name:'单片段生成',exact:true}).click();
  await start.click();
  await page.waitForFunction(()=>(window as any).__routeCalls.filter((call:any)=>call.action==='frame.program.generate').length===5);
  await page.evaluate(()=>(window as any).__completeRoute());
  await editor.getByText('当前采用的方案已变化，新结果已保存到制作方案历史。').waitFor();
  const selection=await page.evaluate(async()=>await (window as any).studio.call('production.call',{action:'frame.state',payload:{projectId:'demo'}}));
  assert.equal(selection.program?.id,'third-program');
  for(const [index,stale] of [true,'frozen',false].entries()){
    await exit.click();
    await page.waitForFunction(count=>(window as any).routeClosed===count,5+index);
    await page.evaluate(async stale=>{(window as any).__restoreInterrupted(stale);await (window as any).openPrompt()},stale);
    await editor.locator('[data-scheme=direct]').click();
    await editor.getByRole('button',{name:'单片段生成',exact:true}).click();
    if(stale==='frozen'){
      assert.equal(await editor.getByRole('button',{name:'回看历史方案 →'}).count(),0);
      assert.equal(await editor.getByRole('button',{name:'剧本变化与方案更新'}).count(),0);
      assert.equal(await next.isVisible(),true);
    }
    const before=await page.evaluate(()=>(window as any).__routeCalls.length);
    await start.click();
    await page.waitForFunction(before=>(window as any).__routeCalls.slice(before).some((call:any)=>['frame.program.generate','frame.program.resume'].includes(call.action)),before);
    const attempts=await page.evaluate(before=>(window as any).__routeCalls.slice(before).filter((call:any)=>['frame.program.generate','frame.program.resume'].includes(call.action)),before);
    assert.deepEqual(attempts.map((call:any)=>call.action),[stale?'frame.program.generate':'frame.program.resume']);
    if(!stale)assert.equal(attempts[0].payload.id,'resumable-task');
    await page.evaluate(()=>(window as any).__completeRoute());
    await page.waitForFunction(before=>(window as any).__routeCalls.slice(before).some((call:any)=>call.action==='frame.program.select'),before);
    await start.waitFor();
    await next.waitFor();
  }
  assert.deepEqual(errors,[]);
});

test('资产柜单击选择、再点取消、按版本改图和两种全新生成入口', {timeout:45000}, async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){t.skip('Local Chromium is not installed');return}
  const {writeFile,copyFile}=await import('node:fs/promises'),{build}=await import('esbuild');
  const output=await mkdtemp(path.join(tmpdir(),'studio-asset-ui-'));
  t.after(()=>rm(output,{recursive:true,force:true}));
  const cabinetStyles=['studio.css','workstation-ui.css','edit-controls.css','asset-workspace.css','asset-create.css','asset-image-tools.css'];
  await Promise.all(cabinetStyles.map(name=>copyFile(path.join(root,'studio-3d',name),path.join(output,name))));
  await build({stdin:{contents:"import {assetWindow} from './asset-window.js';import {bindProject} from './production-link.js';bindProject('demo').then(()=>assetWindow(()=>{}).open(()=>true,40,40));",resolveDir:path.join(root,'studio-3d/src')},bundle:true,outfile:path.join(output,'cabinet.js')});
  await writeFile(path.join(output,'index.html'),'<html lang="zh"><head><meta charset="utf-8">'+cabinetStyles.map(name=>'<link rel="stylesheet" href="'+name+'">').join('')+'</head><body><script src="cabinet.js"></script></body></html>');
  const browser=await chromium.launch({executablePath});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1150,height:760},reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const installBridge=()=>{
    const h=window as any;
    h.calls=[];h.pending=false;h.assetCalls=0;h.uploaded=new Map();h.failImage=false;
    const revisions=Array.from({length:30},(_,i)=>'v'+(i+1));
    const asset={id:'shop',kind:'character',name:'修鞋铺',description:'街边小店里的修鞋人物',prompt:'原始提示词',adoptedRevisionId:'v2',revisions:revisions.map((id,i)=>({id,number:i+1,imagePath:id+'.png',prompt:'旧版角色',changeRequest:'',createdAt:''}))};
    const mood={id:'mood',kind:'scene',purpose:'atmosphere',sourceEpisodeId:'demo',name:'教室气氛',description:'阴天',prompt:'原氛围提示词 @图片1',adoptedRevisionId:'m1',revisions:[{id:'m1',number:1,imagePath:'mood.png',prompt:'原氛围提示词 @图片1',changeRequest:'',createdAt:''}],promptPlan:{fingerprint:'fixed-inputs',prompt:'原氛围提示词 @图片1',imageBasis:{inputs:{notes:''}}}};
    const oldLook={...asset,id:'old-look',parentAssetId:asset.id,purpose:'look',name:'旧雨衣',adoptedRevisionId:'old-1',revisions:[1,2].map(number=>({id:'old-'+number,number,imagePath:'old-'+number+'.png',prompt:'旧图',changeRequest:'',createdAt:''}))};
    const project={id:'demo',frame:{assetReferences:{}},assets:[asset,mood,oldLook]};
    if(location.search==='?empty'){
      asset.revisions=[];asset.adoptedRevisionId='';asset.prompt='';project.assets=[asset];
    }
    h.project=project;
    const task={id:'t1',kind:'image',targetId:'shop',projectId:'demo',status:'queued'};
    const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
    const context=canvas.getContext('2d')!;context.fillStyle='#526579';context.fillRect(0,0,640,360);
    const image=canvas.toDataURL('image/png');
    const archive={id:'archived-image',projectId:'demo',projectName:'实验项目',assetId:'shop',subjectId:'shop',subjectName:'修鞋铺',name:'修鞋铺',contextLabel:'雨夜',category:'角色',status:'completed',updatedAt:''};
    h.studio={call:async(key:string,data:any)=>{
      if(key==='production.asset'){h.assetCalls++;return image+'#'+data.path}
      if(key==='production.download'){h.downloaded=data.path;return true}
      const {action,payload}=data;h.calls.push({action,payload});
      if(action==='workbench.project')return {selectedProject:project};
      if(action==='workbench.projectActivity')return {tasks:h.pending?[task]:[]};
      if(action==='assets.adopt'){
        if(h.holdAdoption)await new Promise<void>(resolve=>{h.releaseAdoption=resolve});
        if(h.failAdoption)throw Error('测试版本采用失败');
        asset.adoptedRevisionId=payload.revisionId;return project;
      }
      if(action==='frame.asset.plan'){asset.prompt='新生成的提示词';return project}
      if(action==='assets.update'){
        if(payload.assetId===mood.id){mood.prompt=payload.patch.prompt;mood.promptPlan.prompt=mood.prompt}
        else asset.prompt=payload.patch.prompt;
        return project;
      }
      if(action==='frame.asset.remove'){project.assets=project.assets.filter((item:any)=>item.id!==payload.assetId&&item.parentAssetId!==payload.assetId);return project}
      if(action==='assets.generate'){if(h.failImage){h.failImage=false;throw Error('测试图片服务暂不可用')}h.pending=true;return {...task,targetId:payload.assetId}}
      if(action==='storage.assetUploadState')return h.uploaded.get(payload.revisionId)||'available';
      if(action==='storage.assetUpload'){h.uploaded.set(payload.revisionId,'waiting');return {status:'waiting'};}
      if(action==='storage.assetList')return [archive];
      if(action==='storage.assetThumbnail')return image;
      if(action==='storage.assetSource'){
        if(payload.id!==archive.id)throw Error('错误资料库图片');
        return '/fixture/original.png';
      }
      if(action==='assets.upload'){
        const number=asset.revisions.length+1,id='v'+number;
        asset.revisions.push({id,number,imagePath:payload.path,prompt:'导入图',changeRequest:'',createdAt:''});
        asset.adoptedRevisionId=id;return project;
      }
      throw Error(action);
    }};
    h.studio.pathForFile=(file:any)=>'/drops/'+file.name;
  };
  // tsx preserves function names in Node. Supply its identity helper in the separate browser realm.
  await page.addInitScript({content:'const __name=(fn)=>fn;('+installBridge.toString()+')();'});
  await page.goto(pathToFileURL(path.join(output,'index.html')).href);
  const shop=page.locator('.asset-window[open]'),pick=(v:string)=>shop.getByRole('button',{name:new RegExp('^'+v+' ·')});
  await pick('V1').waitFor().catch(async e=>{throw Error(String(e)+' '+JSON.stringify({errors,body:await page.locator('body').innerText(),calls:await page.evaluate(()=>(window as any).calls)}))});
  assert.ok(await page.evaluate(()=>(window as any).assetCalls)<30,'opening the cabinet must not resolve every historical revision image');
  await page.setViewportSize({width:390,height:760});
  const disclosure=shop.getByRole('button',{name:'图片提示词',exact:true});
  assert.equal(await disclosure.getAttribute('aria-expanded'),'false');
  assert.equal(await shop.getByText('原始提示词',{exact:true}).isVisible(),false);
  const artPanel=shop.locator('.asset-picture'),photo=artPanel.locator('.asset-photo'),shelfButton=artPanel.getByRole('button',{name:/上传到资料库/});
  await shelfButton.waitFor();
  const viewport=photo.getByRole('button',{name:/预览原图/});
  await page.waitForFunction(()=>{const frame=document.querySelector('.asset-photo-surface');return (frame?.clientWidth||0)>220});
  const imgBounds=await viewport.locator('img').boundingBox();
  assert.ok(imgBounds&&imgBounds.width>220&&imgBounds.height>125,JSON.stringify(imgBounds));
  await viewport.click();
  const viewer=page.locator('.ink-media-viewer[open]');
  await viewer.getByRole('button',{name:'放大',exact:true}).click();
  await viewer.getByRole('link',{name:'下载原图',exact:true}).click();
  assert.equal(await page.evaluate(()=>(window as any).downloaded),'v2.png');
  await page.keyboard.press('Escape');await viewer.waitFor({state:'detached'});
  const artBounds=await photo.boundingBox(),toolBounds=await shelfButton.boundingBox(),promptBounds=await disclosure.boundingBox();
  assert.ok(artBounds&&toolBounds&&promptBounds);
  assert.ok(artBounds.height>=150&&artBounds.width>artBounds.height);
  assert.ok(toolBounds.y>=artBounds.y+artBounds.height&&promptBounds.y>toolBounds.y);
  assert.equal(await shelfButton.evaluate(button=>button.scrollWidth<=button.clientWidth),true);
  await disclosure.press('Enter');
  await shop.getByText('原始提示词',{exact:true}).waitFor();
  await disclosure.press('Enter');
  t.diagnostic('390px 资产柜，16:9 成图预览 '+Math.round(imgBounds.width)+' × '+Math.round(imgBounds.height)+'px');
  await page.setViewportSize({width:1150,height:760});
  assert.equal(await disclosure.isVisible(),false);
  await shop.getByText('原始提示词',{exact:true}).waitFor();
  const editPrompt=shop.getByRole('button',{name:'编辑图片提示词',exact:true});
  await editPrompt.click();
  assert.equal(await shop.getByRole('textbox',{name:'图片提示词',exact:true}).inputValue(),'原始提示词');
  await shop.getByRole('button',{name:'返回',exact:true}).click();
  assert.equal(await editPrompt.evaluate(button=>document.activeElement===button),true);
  assert.equal(await page.evaluate(()=>(window as any).calls.some((entry:any)=>['frame.asset.plan','assets.generate'].includes(entry.action))),false);

  assert.equal(await shop.getByRole('button',{name:'＋ 新建造型'}).count(),0);
  const imageGroup=shop.getByRole('combobox',{name:'图片版本组'});
  await imageGroup.selectOption('old-look');
  await pick('V2').click();
  await shop.locator('.asset-preview[src$="#old-2.png"]').waitFor();
  assert.equal(await shop.getByRole('button',{name:'新增图片版本'}).count(),0);
  assert.equal(await shop.getByRole('button',{name:'导入图片版本'}).count(),0);
  assert.equal(await page.evaluate(()=>(window as any).calls.some((entry:any)=>entry.action==='assets.adopt')),false);
  await imageGroup.selectOption('');
  const strip=shop.getByRole('group',{name:'使用的图片版本'});
  const layout=await strip.evaluate(element=>({wrap:getComputedStyle(element).flexWrap,horizontalOverflow:element.scrollWidth>element.clientWidth}));
  assert.deepEqual(layout,{wrap:'wrap',horizontalOverflow:false});
  assert.equal(await strip.getByRole('button',{name:'重新生成图片',exact:true}).count(),0);
  assert.equal(await strip.getByRole('button',{name:'生成图片',exact:true}).count(),0);
  await shop.getByRole('button',{name:'新增图片版本'}).waitFor();
  assert.equal(await strip.locator('.version-thumb[aria-pressed=true]').count(),0);
  const beforeSelection=await page.evaluate(()=>(window as any).calls.length);
  await page.evaluate(()=>{(window as any).holdAdoption=true});
  await pick('V1').click();
  const preview=shop.locator('.asset-preview[src$="#v1.png"]');
  await preview.waitFor();
  assert.equal(await shop.locator('.script-content').evaluate((content:HTMLElement)=>content.inert),true);
  assert.equal(await shop.evaluate((dialog:HTMLElement)=>dialog.inert),false,'保存版本时独立任务浮窗仍可响应');
  assert.equal(await shop.getByRole('button',{name:'关闭资产浮窗'}).isDisabled(),true);
  assert.equal(await page.evaluate(()=>(window as any).project.assets[0].adoptedRevisionId),'v2');
  await preview.evaluate(image=>{(window as any).previewBeforeAdoption=image});
  await page.waitForFunction(()=>typeof (window as any).releaseAdoption==='function');
  await page.evaluate(()=>{const host=window as any;host.holdAdoption=false;host.releaseAdoption()});
  const pencil=shop.getByRole('button',{name:'基于 V1 修改'});await pencil.waitFor();
  assert.equal(await preview.evaluate(image=>image===(window as any).previewBeforeAdoption),true);
  assert.deepEqual(await page.evaluate(before=>(window as any).calls.slice(before).filter((call:any)=>['workbench.project','workbench.projectActivity'].includes(call.action)),beforeSelection),[]);
  const selection=await pick('V1').evaluate(element=>{
    const style=getComputedStyle(element),badge=element.querySelector('span')!;
    return {pressed:element.getAttribute('aria-pressed'),border:style.borderTop,outline:style.outlineStyle,badge:getComputedStyle(badge,'::after').content};
  });
  assert.deepEqual(selection,{pressed:'true',border:'2px solid rgb(0, 0, 0)',outline:'none',badge:'none'});
  await pencil.click();
  await shop.locator('.version-source img[src$="#v1.png"]').waitFor();
  assert.equal(await shop.locator('.asset-edit-actions button.generate:visible').count(),1);
  assert.equal(await shop.getByRole('button',{name:'生成提示词',exact:true}).count(),0);
  await shop.getByLabel('修改方向').fill('只把窗户改成蓝色');await shop.getByRole('button',{name:'生成图片',exact:true}).click();
  await page.evaluate(()=>{
    const decode=HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode=function(){
      if(!this.src.endsWith('#v2.png'))return decode.call(this);
      return new Promise<void>(resolve=>{(window as any).releaseDecode=()=>{
        HTMLImageElement.prototype.decode=decode;resolve(decode.call(this));
      }});
    };
  });
  await pick('V2').click();
  await page.waitForFunction(()=>{
    const host=window as any;
    return Boolean(host.releaseDecode&&host.project.assets[0].adoptedRevisionId==='v2');
  });
  await preview.waitFor();
  await page.evaluate(()=>(window as any).releaseDecode());
  await pick('V1').click();
  await page.waitForFunction(()=>(window as any).project.assets[0].adoptedRevisionId==='v1');
  const operations=await page.evaluate(()=>(window as any).calls);
  assert.deepEqual(operations.filter((o:any)=>o.action==='assets.adopt').map((o:any)=>o.payload.revisionId),['v1','v2','v1']);
  assert.equal(operations.filter((o:any)=>o.action==='frame.asset.plan').length,0);
  assert.equal(operations.find((o:any)=>o.action==='assets.generate').payload.changeRequest,'只把窗户改成蓝色');
  assert.equal(operations.find((o:any)=>o.action==='assets.generate').payload.revisionId,'v1');
  assert.equal(operations.find((o:any)=>o.action==='assets.generate').payload.useRevisionAsBase,true);
  assert.equal(operations.find((o:any)=>o.action==='assets.generate').payload.editSelectedRevision,true);
  await page.evaluate(()=>{
    const transfer=new DataTransfer();
    transfer.items.add(new File(['image'],'manual.png',{type:'image/png'}));
    document.querySelector('.asset-photo-surface')!.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
  });
  await page.waitForFunction(()=>(window as any).calls.some((call:any)=>call.action==='assets.upload'));
  assert.equal(await page.evaluate(()=>(window as any).calls.find((o:any)=>o.action==='assets.upload').payload.path),'/drops/manual.png');
  assert.equal(await page.evaluate(()=>(window as any).calls.some((call:any)=>call.action==='storage.assetUpload')),false);
  await pick('V31').waitFor();
  await pick('V2').click();
  await pick('V1').click();
  await pick('V1').and(strip.locator('[aria-pressed=true]')).waitFor();
  await shop.getByRole('button',{name:/上传到资料库/}).click();
  assert.equal(await page.evaluate(()=>(window as any).calls.find((o:any)=>o.action==='storage.assetUpload').payload.revisionId),'v1');
  const saved=shop.locator('.library-saved').filter({hasText:'已储存'});
  await saved.waitFor();
  assert.equal(await saved.getAttribute('title'),'已储存到本机，连接资料库后自动同步');
  assert.equal(await shop.getByRole('button',{name:/上传到资料库/}).count(),0);
  await page.evaluate(()=>(window as any).uploaded.set('v1','completed'));
  await pick('V2').click();await pick('V1').click();
  await saved.waitFor();
  assert.equal(await saved.getAttribute('title'),'已储存到团队资料库');
  assert.equal(await shop.getByRole('button',{name:/上传到资料库/}).count(),0);
  assert.equal(await shop.getByText('查询进度').count(),0);
  await page.evaluate(()=>{(window as any).pending=false});await pick('V2').click();
  await shop.getByRole('button',{name:'基于 V2 修改'}).waitFor();
  const retained=shop.locator('.asset-preview[src$="#v2.png"]');
  await retained.evaluate(image=>{(window as any).selectedPreview=image});
  await pick('V2').click();
  await shop.getByRole('button',{name:'新增图片版本'}).waitFor();
  assert.equal(await retained.evaluate(image=>image===(window as any).selectedPreview),true);
  assert.equal(await strip.locator('.version-thumb[aria-pressed=true]').count(),0);
  assert.equal(await page.evaluate(()=>(window as any).project.assets[0].adoptedRevisionId),'v2');
  await shop.getByRole('button',{name:'新增图片版本'}).click();
  await shop.getByRole('button',{name:'生成提示词',exact:true}).click();
  const text=shop.getByRole('textbox',{name:'图片提示词',exact:true});
  assert.equal(await text.inputValue(),'新生成的提示词');await text.fill('手工调整生成的提示词');await shop.getByRole('button',{name:'生成图片',exact:true}).click();
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((o:any)=>o.action==='assets.generate').at(-1).payload.reviewedPrompt),'手工调整生成的提示词');
  await page.evaluate(()=>{(window as any).pending=false});await pick('V1').click();await pick('V1').click();
  await shop.getByRole('button',{name:'新增图片版本'}).click();await shop.getByRole('button',{name:'手动输入提示词'}).click();
  await text.fill('完全手写的新画面');
  await page.evaluate(()=>{(window as any).failImage=true});
  await shop.getByRole('button',{name:'生成图片',exact:true}).click();
  await shop.getByText('测试图片服务暂不可用').waitFor();
  assert.equal(await text.inputValue(),'完全手写的新画面');
  await shop.getByRole('button',{name:'重试',exact:true}).click();
  const latest=await page.evaluate(()=>(window as any).calls);
  assert.equal(latest.filter((o:any)=>o.action==='frame.asset.plan').length,1);const last=latest.filter((o:any)=>o.action==='assets.generate').at(-1).payload;
  assert.equal(last.reviewedPrompt,'完全手写的新画面');assert.equal(last.useRevisionAsBase,false);assert.equal(last.revisionId,undefined);
  await shop.getByRole('button',{name:/导入(?:图片版本|资产图片)/}).click();
  const importer=page.getByRole('dialog',{name:'导入图片',exact:true});
  await importer.getByRole('button',{name:'从资料库调取'}).click();
  await importer.getByRole('button',{name:'修鞋铺 · 1 张'}).click();
  await importer.getByRole('button',{name:'雨夜的修鞋铺'}).click();
  await pick('V32').waitFor();
  const picture=shop.locator('.asset-picture'),transfer=await page.evaluateHandle(()=>{
    const data=new DataTransfer();data.items.add(new File(['fixture'],'dragged.png',{type:'image/png'}));return data;
  });
  await picture.dispatchEvent('dragover',{dataTransfer:transfer});
  assert.equal(await picture.getAttribute('data-file-drop'),'松开导入图片');
  await picture.dispatchEvent('drop',{dataTransfer:transfer});
  await pick('V33').and(shop.locator('.feedback-arrival')).waitFor();
  assert.equal(await picture.getAttribute('data-file-drop'),null);
  assert.deepEqual(await page.evaluate(()=>(window as any).calls.filter((o:any)=>o.action==='assets.upload').map((o:any)=>o.payload.path)),['/drops/manual.png','/fixture/original.png','/drops/dragged.png']);
  assert.equal(await importer.count(),0);
  await page.evaluate(()=>{const host=window as any;host.pending=false;host.holdAdoption=true;host.failAdoption=true;host.releaseAdoption=null});
  const savedPreview=shop.locator('.asset-preview[src$="#/drops/dragged.png"]');
  await savedPreview.waitFor();
  await pick('V1').click();await preview.waitFor();
  await page.waitForFunction(()=>typeof (window as any).releaseAdoption==='function');
  await page.evaluate(()=>{const host=window as any;host.holdAdoption=false;host.releaseAdoption()});
  await shop.getByText('测试版本采用失败',{exact:true}).waitFor();
  await savedPreview.waitFor();
  assert.equal(await pick('V1').getAttribute('aria-pressed'),'false');
  assert.equal(await page.evaluate(()=>(window as any).project.assets[0].adoptedRevisionId),'v33');
  const back=shop.getByRole('button',{name:'返回',exact:true});
  if(await back.count())await back.click();
  await shop.getByRole('button',{name:'删除资产 修鞋铺',exact:true}).click();
  await page.locator('.pixel-confirm').getByRole('button',{name:'删除',exact:false}).click();
  await page.waitForFunction(()=>(window as any).calls.some((call:any)=>call.action==='frame.asset.remove'));
  assert.deepEqual(await page.evaluate(()=>(window as any).project.assets.map((item:any)=>item.id)),['mood']);
  await shop.getByRole('button',{name:'氛围图',exact:true}).click();
  const moodCard=shop.getByRole('region',{name:'资产文字'});
  await moodCard.getByRole('button',{name:'编辑图片提示词',exact:true}).click();
  assert.equal(await text.inputValue(),'原氛围提示词 @图片1');
  await text.fill('手改为午后侧光 @图片1');
  await page.evaluate(()=>{(window as any).failImage=true});
  await shop.getByRole('button',{name:'保存并生成',exact:true}).click();
  await shop.getByText('测试图片服务暂不可用').waitFor();
  assert.equal(await text.inputValue(),'手改为午后侧光 @图片1');
  await shop.getByRole('button',{name:'重试',exact:true}).click();
  await shop.getByText('已提交图片任务。').waitFor();
  const moodCalls=await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.payload?.assetId==='mood'&&['assets.update','assets.generate','frame.asset.plan'].includes(call.action)));
  assert.deepEqual(moodCalls.map((call:any)=>call.action),['assets.update','assets.generate','assets.generate']);
  assert.deepEqual(moodCalls[2].payload,{projectId:'demo',assetId:'mood',reviewedPrompt:'手改为午后侧光 @图片1',expectedReferenceFingerprint:'fixed-inputs'});

  await page.goto(pathToFileURL(path.join(output,'index.html')).href+'?empty');
  const firstPrompt=shop.getByRole('textbox',{name:'编辑图片提示词',exact:true});
  const firstImage=shop.getByRole('button',{name:'生成图片',exact:true});
  await firstPrompt.waitFor();
  assert.equal(await firstImage.isDisabled(),true);
  assert.equal(await shop.getByRole('button',{name:'放大阅读'}).count(),0);
  await firstPrompt.fill('首张手写，侧窗自然光');
  await firstImage.click();
  await page.waitForFunction(()=>(window as any).calls.some((item:any)=>item.action==='assets.generate'));
  const firstCalls=await page.evaluate(()=>(window as any).calls.filter((item:any)=>['frame.asset.plan','assets.generate'].includes(item.action)));
  assert.deepEqual(firstCalls,[{action:'assets.generate',payload:{projectId:'demo',assetId:'shop',reviewedPrompt:'首张手写，侧窗自然光',useRevisionAsBase:false}}]);
  assert.deepEqual(errors,[]);
});
