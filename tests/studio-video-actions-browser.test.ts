import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import {installVideoReview} from './fixtures/video-review-service';

async function videoDesk(t:TestContext,native:boolean){
  const folder=await mkdtemp(path.join(tmpdir(),'studio-version-reviews-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const movie=path.join(folder,'test.webm');
  await promisify(execFile)(path.resolve('node_modules/ffmpeg-static/ffmpeg'),[
    '-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s=32x32:r=6:d=2',
    '-an','-c:v','libvpx','-threads','1','-pix_fmt','yuv420p',movie,
  ]);
  const clip='data:video/webm;base64,'+(await readFile(movie)).toString('base64');
  const {outputFiles}=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {bindProject} from './production-link.js';
    import {videoWindow} from './video-window.js';
    import {openStore,stored} from './studio-data.js';
    import {segmentInput} from './video-inputs.js';
    import {readShotPlan} from './prompt-window.js';
    const desk=videoWindow(()=>{});
    window.reviewFixture=async()=>{
      await bindProject(${native?"'film'":"'legacy'"});
      const db=await openStore();
      if(${!native}){
        for(const id of ['previous','adopted']){
          await stored(db,true,new Blob([Uint8Array.from(atob(window.clip.split(',')[1]),c=>c.charCodeAt(0))],{type:'video/webm'}),['video-file',id]);
        }
        await stored(db,true,{index:0,text:'雨停了。',refs:[],mode:'independent'},['shot-prompt','demo',0]);
        const input=segmentInput(await readShotPlan(db),0);
        await stored(db,true,{active:'adopted',versions:['previous','adopted'].map(id=>({id,filename:id+'.webm',...input,prompt:id==='adopted'?input.prompt:'历史稿 '+id}))},['video-segment','demo',0]);
        window.adopted=async()=>(await stored(db,false,undefined,['video-segment','demo',0])).active;
      }
      await desk.open(()=>true,0,0);
    };
  `},bundle:true,write:false});
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1050,height:740},reducedMotion:'reduce'});
  page.setDefaultTimeout(4000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  t.after(()=>assert.deepEqual(errors,[]));
  const url='http://localhost:37228/';
  const html=await readFile(path.resolve('studio-3d/index.html'),'utf8');
  for(const [,name] of html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)){
    const root=name==='generation-motion.css'?'src/renderer/production':'studio-3d';
    const css=await readFile(path.resolve(root,name),'utf8');
    await page.route(url+name,route=>route.fulfill({contentType:'text/css',body:css}));
  }
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:html.slice(0,html.indexOf('</head>'))+'</head><body></body></html>'}));
  await page.addInitScript({content:'window.__name=(fn)=>fn;'});
  await page.goto(url);
  await page.evaluate(({clip,native})=>{
    const host=window as any;host.clip=clip;
    if(!native)return;
    const segments=['a','b'].map(id=>({id,title:'片段 '+id,duration:2,prompt:'本段稿 '+id,referenceAssetIds:[],sourceShotIds:[],
      continuityMode:'independent',adoptedTaskId:id+'2'}));
    const program={id:'plan',revision:1,segments};
    const frame={productionRoute:'direct',selectedProgramId:'plan',programs:[program]};
    const state=()=>structuredClone({frame,program,readySegmentIds:host.staleA?['b']:['a','b'],readySegmentPlanIds:['a','b'],adoptableVideoTaskIds:['a1','a2','b1','b2']});
    const tasks:any[]=segments.flatMap(({id})=>[1,2].map(i=>({id:id+i,kind:'video',status:'completed',targetType:'segment',targetId:id,projectId:'film',
      filePath:id+i+'.webm',frame:{programId:'plan',segmentId:id},inputRevisionIds:[],prompt:'历史稿 '+id+i,createdAt:'2026-11-01T00:0'+i+':00Z'})));
    host.calls=[];
    host.studio={call:async(method:string,{action,payload}:any)=>{
      if(method==='production.asset')return clip;
      host.calls.push({action,payload});
      if(action==='workbench.project')return structuredClone({selectedProject:{id:'film',frame,assets:[],shots:[],script:'剧本'},tasks});
      if(action==='frame.state')return state();
      if(action==='workbench.projectActivity'){
        if(host.pauseRead){host.pauseRead=false;await new Promise<void>(resolve=>host.releaseRead=resolve)}
        return structuredClone({tasks});
      }
      if(action==='frame.video.generate'){
        await new Promise<void>(resolve=>host.releaseGeneration=resolve);
        const job={id:'pending',kind:'video',status:'queued',targetType:'segment',targetId:payload.segmentId,projectId:'film'};
        tasks.unshift(job);
        host.finishBackground=()=>Object.assign(job,{status:'completed',filePath:'new.webm'});
        return job;
      }
      if(action==='frame.video.adopt'){
        segments.find(segment=>segment.id===payload.segmentId)!.adoptedTaskId=payload.taskId;return state();
      }
      throw Error(action);
    }};
  },{clip,native});
  await page.addScriptTag({content:outputFiles[0].text});
  await page.evaluate(()=>(window as any).reviewFixture());
  return page;
}

test('生成中的异步响应不会阻止切片或改写另一片段的回看与采用',{timeout:30000},async t=>{
  const page=await videoDesk(t,true);
  const generate=page.locator('.video-generate-actions').getByRole('button',{name:'生成视频',exact:true});
  await page.locator('[data-segment-id=a]').getByRole('img',{name:'已采用'}).waitFor();
  await generate.click();
  await page.locator('[data-segment-id=a]').getByRole('img',{name:'生成中'}).waitFor();
  await page.waitForFunction(()=>(window as any).releaseGeneration);
  assert.equal(await page.locator('.video-generate-actions [data-generating]').isDisabled(),true);
  await page.evaluate(()=>{(window as any).pauseRead=true});
  await page.locator('.video-index').getByRole('button',{name:/片段 b/}).click();
  await page.waitForFunction(()=>(window as any).releaseRead);
  await page.locator('[data-version="b1"]').click();
  await page.getByText('历史稿 b1',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'编辑视频提示词'}).count(),0);
  const video=page.locator('.video-screen > video');
  await video.evaluate(async (node:HTMLVideoElement)=>{
    if(node.readyState<1)await new Promise(resolve=>node.addEventListener('loadedmetadata',resolve,{once:true}));
    node.currentTime=0.75;
    if(node.seeking)await new Promise(resolve=>node.addEventListener('seeked',resolve,{once:true}));
    node.dataset.retained='yes';
  });
  await page.evaluate(()=>{const fixture=window as any;fixture.releaseRead();fixture.releaseGeneration()});
  await page.waitForFunction(()=>(window as any).finishBackground);
  await page.locator('[data-segment-id=a]').getByRole('img',{name:'生成中'}).waitFor();
  await page.evaluate(()=>(window as any).finishBackground());
  await page.locator('[data-segment-id=a]').getByRole('img',{name:'已采用'}).waitFor({timeout:8000});
  await page.getByText('历史稿 b1',{exact:true}).waitFor();
  await page.getByRole('button',{name:'本段生成设置',exact:true}).click();
  assert.equal(await video.getAttribute('data-retained'),'yes');
  assert.ok(Math.abs(await video.evaluate((node:HTMLVideoElement)=>node.currentTime)-0.75)<0.05);
  const right=page.locator('.video-take-actions');
  assert.equal(await right.getByRole('button',{name:'自定义取帧'}).count(),0);
  assert.equal(await page.locator('.video-screen').getByRole('button',{name:'自定义取帧'}).count(),1);
  await right.getByRole('button',{name:'采用此视频'}).click();
  await page.waitForFunction(()=>(window as any).calls.some((c:any)=>c.action==='frame.video.adopt'));
  await page.evaluate(()=>{(window as any).staleA=true});
  await page.locator('.video-index').getByRole('button',{name:/片段 a/}).click();
  await page.locator('[data-segment-id=a]').getByRole('img',{name:'已有视频'}).waitFor();
  assert.deepEqual(await page.evaluate(()=>(window as any).calls.filter((c:any)=>['frame.video.generate','frame.video.adopt'].includes(c.action))
    .map((c:any)=>[c.action,c.payload.segmentId,c.payload.taskId??null])),[['frame.video.generate','a',null],['frame.video.adopt','b','b1']]);
});

test('网页预演切换版本只回看，切回设置保留播放位置，明确采用后才更新本地记录',{timeout:30000},async t=>{
  const page=await videoDesk(t,false);
  const first=page.locator('[data-shot-index="0"]');
  await first.getByRole('img',{name:'已采用'}).waitFor();
  await page.getByRole('button',{name:'编辑视频提示词'}).click();
  const editor=page.getByRole('dialog',{name:'编辑视频提示词'});
  await editor.locator('[contenteditable=true]').first().fill('雨又下起来了。');
  await editor.getByRole('button',{name:'关闭',exact:true}).click();
  await editor.waitFor({state:'detached'});
  await first.getByRole('img',{name:'已有视频'}).waitFor();
  await page.locator('[data-version="previous"]').click();
  await page.getByText('历史稿 previous',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'编辑视频提示词'}).count(),0);
  assert.equal(await page.evaluate(()=>(window as any).adopted()),'adopted');
  const video=page.locator('.video-screen > video');
  await video.evaluate(async(node:HTMLVideoElement)=>{
    if(node.readyState<1)await new Promise(resolve=>node.addEventListener('loadedmetadata',resolve,{once:true}));
    node.currentTime=0.5;
    if(node.seeking)await new Promise(resolve=>node.addEventListener('seeked',resolve,{once:true}));
    node.dataset.retained='yes';
  });
  await page.getByRole('button',{name:'本段生成设置'}).click();
  assert.equal(await page.getByRole('button',{name:'编辑视频提示词'}).count(),1);
  assert.equal(await video.getAttribute('data-retained'),'yes');
  assert.ok(Math.abs(await video.evaluate((node:HTMLVideoElement)=>node.currentTime)-0.5)<0.05);
  await page.locator('.video-take-actions').getByRole('button',{name:'采用历史视频'}).click();
  await page.waitForFunction(async()=>await (window as any).adopted()==='previous');
  assert.equal(await page.locator('[data-version="previous"]').getAttribute('aria-pressed'),'true');
});

for(const size of [{width:960,height:760},{width:390,height:650}]){
  test('三维复看窗口 '+size.width+'px：发送立即显示，失败可重试，回复与修改稿能在窗口内读完',{timeout:35000},async t=>{
    const page=await videoDesk(t,true);
    await page.setViewportSize(size);
    await installVideoReview(page);
    const launcher=page.getByRole('button',{name:'Codex 视频复看'});
    await launcher.click();
    const dialog=page.getByRole('dialog',{name:'Codex 视频复看'});
    const field=dialog.getByRole('textbox',{name:'对话内容'});
    const send=dialog.getByRole('button',{name:'发送消息'});
    const capture=async(stage:string)=>{
      const dir=process.env.STUDIO_VIDEO_REVIEW_SCREENSHOTS;
      if(!dir)return;
      await mkdir(dir,{recursive:true});
      await dialog.screenshot({path:path.join(dir,`review-${size.width}-${stage}.png`)});
    };
    await field.waitFor();
    await page.waitForFunction(()=>[...document.styleSheets].some(sheet=>sheet.href?.endsWith('video-feedback.min.css')));
    const avatars=dialog.locator('.assistant-speaker svg');
    const verifyAvatars=async()=>{
      const rects=await avatars.evaluateAll(nodes=>nodes.map(el=>{const {width,height}=el.getBoundingClientRect();return [width,height]}));
      assert.equal(rects.length,2);
      for(const [w,h] of rects)assert.ok(w>=10&&w<=40&&h>=10&&h<=40&&Math.abs(w-h)<=1,'像素头像应紧凑且保持方形 '+JSON.stringify([w,h]));
    };
    await verifyAvatars();
    const words='手握住车门把手时多停一拍。';
    await dialog.getByRole('button',{name:'修改提示词',exact:true}).click();
    await field.fill(words);await send.click();
    await page.waitForFunction(()=>window.reviewService.requests.length===1);
    const user=dialog.locator('article.assistant-chat-message.user');
    await user.getByText(words,{exact:true}).waitFor();
    const pending=dialog.getByRole('status',{name:'Codex 正在回复'});
    await pending.waitFor();
    assert.equal(await user.count(),1);
    assert.equal(await send.isDisabled(),true);
    assert.equal(await dialog.locator('.codex-empty:visible').count(),0);
    await page.evaluate(()=>window.reviewService.fail());
    const retry=dialog.getByRole('button',{name:'重试',exact:true});
    await retry.click();
    await page.waitForFunction(()=>window.reviewService.requests.length===2);
    assert.equal(await user.count(),1);
    const requests=await page.evaluate(()=>window.reviewService.requests);
    assert.equal(requests[0].modelScope,'video-codex');
    assert.equal(requests[0].reference?.revisionId,'a2');
    assert.ok(requests[0].requestId);
    assert.deepEqual(requests[1],requests[0],'重试应复用同一条消息的请求标识和视频');
    await page.evaluate(()=>window.reviewService.accept());
    await pending.waitFor();
    await capture('pending');
    await page.evaluate(()=>window.reviewService.finish());
    const result=dialog.getByRole('region',{name:'视频修改稿'});
    await result.waitFor();
    await pending.waitFor({state:'detached'});
    await dialog.getByText('已调整镜头停顿。',{exact:true}).waitFor();
    assert.equal(await user.count(),1);
    assert.equal(await dialog.locator('article.assistant-chat-message.assistant').count(),1);
    await result.locator('summary').filter({hasText:'查看修改后的提示词'}).click();
    await result.getByText('0–2 秒 手握住把手后停一拍。',{exact:false}).waitFor();
    await capture('result');
    await verifyAvatars();
    const bounds=await dialog.evaluate(el=>{
      const box=el.getBoundingClientRect(),thread=el.querySelector<HTMLElement>('.codex-thread')!;
      const composer=el.querySelector<HTMLElement>('.codex-compose')!;
      const submit=el.querySelector<HTMLElement>('.codex-send')!.getBoundingClientRect();
      const result=el.querySelector<HTMLElement>('.video-revision-result')!;
      return {
        windowFits:box.left>=0&&box.top>=0&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1,
        composerVisible:submit.top>=box.top&&submit.bottom<=box.bottom+1&&document.elementFromPoint(submit.x+submit.width/2,submit.y+submit.height/2)?.closest('button')===el.querySelector('.codex-send'),
        overflow:[el,thread,composer,result].map(node=>node.scrollWidth-node.clientWidth),
        scrollable:thread.scrollHeight>thread.clientHeight,
      };
    });
    assert.equal(bounds.windowFits,true);
    assert.equal(bounds.composerVisible,true,'阅读结果时输入框操作保持可达');
    assert.ok(bounds.overflow.every(px=>px<=1),'窗口、对话、输入区和结果不应横向溢出 '+JSON.stringify(bounds));
    if(size.width<500)assert.equal(bounds.scrollable,true,'窄屏长对话应独立滚动');
    assert.equal(await page.evaluate(()=>(window as any).calls.some((c:any)=>c.action==='frame.video.regenerateRevision')),false);
    await dialog.getByRole('button',{name:'关闭视频复看'}).click();
    await dialog.waitFor({state:'detached'});
    assert.equal(await launcher.evaluate(node=>node===document.activeElement),true);
  });
}
