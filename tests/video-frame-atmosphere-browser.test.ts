import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import sharp from 'sharp';
import {readFrameState} from '../src/main/production/handlers/frame';
import type {FrameProject} from '../src/main/production/frame/state';
import {captureVideoReference,readVideoReferenceTimeline} from '../src/main/production/frame/video-reference-frame';
import {selectFrameReferences} from '../src/main/production/frame/video-reference-selection';
import {saveFrameSegment} from '../src/main/production/frame/workspace';
import {findHeadlessShell} from './helpers/environment';
import {framePreparationFixture} from './helpers/frame-preparation';

test('视频取帧确认后进入氛围参考，可在另一段选择并应用，关闭取帧或恢复自动接续不会误改图库',{timeout:45000},async t=>{
  const {runtime,root,program,submitted,compilations}=await framePreparationFixture(t);
  const readProject=()=>runtime.getProject('p') as FrameProject;
  const captures=()=>readProject().assets.filter(asset=>asset.sourceKey?.startsWith('video-frame:'));
  const segments=()=>readProject().frame!.programs[0].segments;
  const host={...runtime,resolveAsset:(id:string,filename:string)=>runtime.resolveAsset(id,path.resolve(root,filename))};
  const movie=path.join(root,'take.webm');
  await promisify(execFile)(runtime.options.ffmpeg,['-v','error',
    '-f','lavfi','-i','color=c=red:s=160x90:r=8:d=1','-f','lavfi','-i','color=c=blue:s=160x90:r=8:d=1',
    '-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0','-c:v','libvpx','-pix_fmt','yuv420p',movie]);
  const first=program.segments[0],now=runtime.timestamp();
  const take=runtime.saveTask({id:'take',projectId:'p',targetType:'segment',targetId:first.id,kind:'video',
    status:'completed',prompt:first.prompt,inputRevisionIds:[],filePath:movie,createdAt:now,updatedAt:now});
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1100,height:760},reducedMotion:'reduce'});
  page.setDefaultTimeout(6000);
  const calls:string[]=[];
  await page.exposeFunction('callFixture',async(method:string,request:{path:string;action:string;payload:Record<string,unknown>})=>{
    if(method==='production.asset'){
      const {filename}=await host.resolveAsset('p',request.path);
      const mime=path.extname(filename)==='.webm'?'video/webm':'image/png';
      return 'data:'+mime+';base64,'+(await readFile(filename)).toString('base64');
    }
    assert.equal(method,'production.call');
    const {action,payload}=request;
    calls.push(action);
    switch(action){
      case 'workbench.project':return {selectedProject:readProject(),tasks:[take]};
      case 'workbench.projectActivity':return {tasks:[take]};
      case 'frame.state':return readFrameState(host,readProject());
      case 'frame.video.referenceTimeline':return readVideoReferenceTimeline(host,payload);
      case 'frame.video.captureReference':return captureVideoReference(host,payload);
      case 'frame.segment.save':return readFrameState(host,await saveFrameSegment(host,payload));
      default:throw Error('未预期的制作请求 '+action);
    }
  });
  const hostErrors:string[]=[];
  page.on('pageerror',error=>hostErrors.push(error.message));
  await page.addInitScript({content:`
    window.studio={call:window.callFixture};
    const key=JSON.stringify(['yuanzhu-ink-project-p','form-draft','video-atmosphere-candidates','p']);
    if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({ordered:[],removed:[]}));
  `});
  await page.route('http://localhost/',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><html lang="zh-CN"><body></body></html>'}));
  const bundle=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {bindProject} from './production-link.js';
    import {videoWindow} from './video-window.js';
    const win=videoWindow(()=>{});
    bindProject('p').then(()=>win.open(()=>true,0,0));
  `},bundle:true,write:false});
  async function openProject(){
    await page.goto('http://localhost/');
    for(const css of ['studio.css','workstation-ui.css','manuscript.css','video-workspace.css'])
      await page.addStyleTag({path:path.resolve('studio-3d',css)});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
  }
  await openProject();
  const desk=page.getByRole('dialog',{name:'视频生成',exact:true});
  const capture=desk.locator('.video-screen').getByRole('button',{name:'自定义取帧',exact:true});
  const picker=page.getByRole('dialog',{name:'自定义取帧',exact:true});
  const region=desk.getByRole('region',{name:'氛围参考',exact:true});
  const tile=region.getByRole('button',{name:/^引用视频帧 /});
  const setSegment=(index:number)=>desk.locator('.video-index button').nth(index).click();
  async function expand(){
    const toggle=region.locator('.video-atmosphere-toggle');
    await toggle.waitFor();
    if(await toggle.getAttribute('aria-expanded')==='false')await toggle.click();
  }
  async function stageFrame(){
    assert.equal(await desk.getByRole('button',{name:'自定义取帧',exact:true}).count(),1);
    assert.equal(await desk.locator('.video-monitor-actions').getByRole('button',{name:'自定义取帧'}).count(),0);
    await capture.click();
    const time=picker.getByRole('spinbutton',{name:'取帧时间（秒）'});
    await time.fill('1.25');await time.press('Tab');
    await picker.getByRole('button',{name:'截取帧',exact:true}).click();
    const isBlue=await picker.locator('figure canvas').evaluate((node:HTMLCanvasElement)=>{
      const [r,,b]=node.getContext('2d')!.getImageData(1,1,1,1).data;return b>180&&r<50;
    });
    assert.ok(isBlue);
  }
  await capture.waitFor();await stageFrame();
  await picker.getByRole('button',{name:'关闭',exact:true}).click();
  await picker.waitFor({state:'detached'});
  assert.equal(calls.filter(name=>name==='frame.video.captureReference').length,0);
  assert.equal(captures().length,0);
  assert.equal(segments()[0].continuityFrames,undefined);
  await page.setViewportSize({width:390,height:730});
  await stageFrame();
  await picker.getByRole('button',{name:'确认',exact:true}).click();
  await picker.waitFor({state:'detached'});
  assert.equal(captures().length,1);
  const asset=captures()[0],entry=segments()[0].continuityFrames?.[take.id];
  assert.equal(entry?.seconds,1.25);
  const original=asset.revisions.find(revision=>revision.id===asset.adoptedRevisionId)!;
  assert.ok(entry&&original.imagePath);
  const source=(await host.resolveAsset('p',original.imagePath)).filename;
  assert.equal(source,(await host.resolveAsset('p',entry.path)).filename);
  const png=sharp(source);
  const {channels}=await png.stats();assert.ok(channels[2].mean>180&&channels[0].mean<50);
  await expand();
  assert.equal(await tile.getAttribute('aria-pressed'),'false');
  await setSegment(1);await expand();
  assert.equal(await tile.getAttribute('aria-pressed'),'false');
  await tile.click();
  assert.equal(await tile.getAttribute('aria-pressed'),'true');
  assert.deepEqual(segments().map(s=>s.referenceAssetIds),[['a'],['b']]);
  await region.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  await region.getByText('已用 1 张',{exact:true}).waitFor();
  assert.deepEqual(segments().map(s=>s.referenceAssetIds),[['a'],['b',asset.id]]);
  const applied=segments()[1];
  assert.equal(applied.referenceBindings?.find(binding=>binding.assetId===asset.id)?.revisionId,original.id);
  assert.deepEqual(selectFrameReferences(applied.prompt,applied.referenceAssetIds).referenceIds,['b',asset.id]);
  await setSegment(0);await expand();
  assert.equal(await tile.getAttribute('aria-pressed'),'false');
  await capture.click();
  await picker.getByRole('button',{name:'恢复自动尾帧'}).click();await picker.waitFor({state:'detached'});
  assert.equal(segments()[0].continuityFrames?.[take.id],undefined);
  assert.equal(captures()[0].id,asset.id);
  await desk.getByRole('button',{name:'关闭视频浮窗'}).click();
  await openProject();
  await setSegment(1);await expand();
  assert.equal(await tile.getAttribute('aria-pressed'),'true');
  assert.deepEqual(hostErrors,[]);assert.equal(submitted.length,0);assert.equal(compilations(),0);
});
