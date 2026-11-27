import type {} from './fixtures/continuity-fixes-browser';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {build,type BuildResult} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {ProductionState,ProductionTask} from '../src/shared/production-types';
let bundle:Promise<BuildResult>|undefined;
async function fixture(t:any,mode:string){
 const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
 bundle??=build({entryPoints:['tests/fixtures/continuity-fixes-browser.tsx'],bundle:true,write:false,format:'iife',outfile:'/tmp/continuity-fixes.js',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'},logLevel:'silent'});
 const files=(await bundle).outputFiles!,browser=await chromium.launch({headless:true,executablePath});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1097,height:865}});page.setDefaultTimeout(5000);
 await page.route('**/*',route=>{const url=new URL(route.request().url()),file=files.find(item=>url.pathname.endsWith(path.basename(item.path)));return route.fulfill(file?{body:file.text,contentType:file.path.endsWith('.css')?'text/css':'application/javascript'}:{contentType:'text/html',body:'<!doctype html><html><head><link rel="stylesheet" href="/continuity-fixes.css"></head><body><div id="root"></div><script src="/continuity-fixes.js"></script></body></html>'});});
 if(mode==='codex-retake-preview'){
  const clip=await readFile(path.resolve('tests/fixtures/chat-preview.webm'));
  await page.route('**/fixture-media/*.webm',route=>route.fulfill({contentType:'video/webm',body:clip}));
 }
 await page.goto('http://localhost/?mode='+mode);return page;
}
test('Codex loads all 125 messages, preserves anchor and history during refresh, and retries older-page failure',{timeout:30000},async t=>{
 const page=await fixture(t,'chat');await page.getByRole('button',{name:'打开 Codex 对话'}).click();await page.waitForFunction(()=>document.querySelectorAll('.codex-turn').length===60);
 await page.locator('.codex-panel').evaluate(async el=>{await Promise.all(el.getAnimations().map(animation=>animation.finished.catch(()=>{})));});
 await page.locator('.codex-thread').evaluate(el=>el.scrollTop=0);
 const offset=()=>page.locator('[data-message-id="m66"]').evaluate(el=>el.getBoundingClientRect().top-el.closest('.codex-thread')!.getBoundingClientRect().top);
 const before=await offset();await page.getByRole('button',{name:'加载更早消息'}).click();await page.waitForFunction(()=>document.querySelectorAll('.codex-turn').length===120);assert.ok(Math.abs(await offset()-before)<2,'prepend should retain the first visible message offset');
 await page.evaluate(()=>window.__continuity.publish());await page.waitForFunction(()=>document.querySelectorAll('.codex-turn').length===121);assert.equal(await page.locator('[data-message-id="m6"]').count(),1);
 await page.evaluate(()=>{window.__continuity.failOlder=true;});await page.locator('.codex-thread').evaluate(el=>el.scrollTop=0);await page.getByRole('button',{name:'加载更早消息'}).click();await page.getByRole('alert').filter({hasText:'历史读取失败'}).waitFor();assert.equal(await page.locator('.codex-turn').count(),121);assert.equal(await page.getByLabel('对话内容').isEnabled(),true);
 await page.evaluate(()=>{window.__continuity.failOlder=false;});await page.getByRole('button',{name:'加载更早消息'}).click();await page.waitForFunction(()=>document.querySelectorAll('.codex-turn').length===126);assert.equal(await page.getByRole('button',{name:'加载更早消息'}).count(),0);assert.equal(await page.locator('[data-message-id="m1"]').count(),1);
});
test('current video segment resumes and resolves its original task without creating another generation',{timeout:30000},async t=>{
 const page=await fixture(t,'video');assert.equal(await page.getByRole('button',{name:'生成本段视频',exact:true}).isDisabled(),true);
 await page.getByRole('button',{name:'恢复任务',exact:true}).click();await page.getByRole('button',{name:'查询原任务',exact:true}).click();
 await page.evaluate(()=>window.__continuity.task({status:'unknown',submissionState:'unknown',remoteId:undefined,queuePaused:false}));
 await page.getByRole('button',{name:'人工核对结果',exact:true}).click();await page.getByLabel('原远端任务 ID').fill('recovered-original');assert.equal(await page.getByRole('button',{name:'保存核对结果'}).isDisabled(),true);
 await page.getByRole('checkbox').check();await page.getByRole('button',{name:'保存核对结果'}).click();
 const calls=await page.evaluate(()=>window.__continuity.calls);assert.deepEqual(calls.filter(c=>c.action.startsWith('tasks.')).map(c=>[c.action,c.payload.id]),[['tasks.resume','video-task'],['tasks.query','video-task'],['tasks.confirm','video-task']]);assert.equal(calls.find(c=>c.action==='tasks.confirm')?.payload.remoteId,'recovered-original');assert.equal(calls.some(c=>c.action==='frame.video.generate'||c.action==='tasks.retry'),false);
});

test('one project chat input follows the playing video, respects explicit citations and shows the reviewable revision',{timeout:30000},async t=>{
 const page=await fixture(t,'codex-video');
 await page.evaluate(()=>localStorage.setItem('codex-dock:chat:continuity:citations',JSON.stringify(['video:removed'])));
 await page.getByRole('button',{name:'打开 Codex 对话'}).click();
 const dock=page.getByRole('dialog',{name:'Codex 对话'}),editor=dock.getByLabel('对话内容');
 async function send(value:string,count:number){
  await editor.fill(value);await dock.getByRole('button',{name:'发送消息',exact:true}).click().catch(async error=>{
   throw new Error('第 '+count+' 次发送失败：'+await dock.innerText(),{cause:error});
  });
  await page.waitForFunction(count=>window.__continuity.calls.filter(c=>c.action==='conversations.message').length===count,count);
 }
 await editor.fill('这版用了什么机位？');
 assert.equal(await dock.getByRole('button',{name:'发送消息',exact:true}).isDisabled(),true);
 await dock.getByRole('button',{name:'移除引用 不可用的产出'}).click();
 await dock.getByText('正在看：雨停之后 · 视频版本 2',{exact:true}).waitFor();
 await send('这版用了什么机位？',1);
 const fix=dock.getByRole('button',{name:'设置文字模型',exact:true});
 await fix.waitFor();assert.equal(await fix.count(),1);
 assert.equal(await dock.getByText(/本轮执行已保存/).count(),0);
 await editor.fill('仍在同一条对话里');
 await fix.click();
 const settings=dock.getByRole('form',{name:'文字模型设置'});
 assert.equal(await settings.getByLabel('模型名称').inputValue(),'shared-text');
 await settings.getByLabel('API Key').fill('browser-fixture-only');
 await settings.getByRole('button',{name:'保存',exact:true}).click();
 await fix.waitFor({state:'detached'});assert.equal(await editor.inputValue(),'仍在同一条对话里');
 assert.deepEqual(await page.evaluate(()=>window.__continuity.calls.filter(c=>c.action==='settings.saveTextModel').map(c=>c.payload)),[{baseUrl:'https://fixture.invalid/v1',model:'shared-text',includesKey:true}]);
 assert.equal(await page.evaluate(()=>window.__continuity.calls.filter(c=>c.action==='conversations.message').length),1);
 await dock.getByRole('button',{name:'文字模型设置',exact:true}).click();
 assert.equal(await settings.getByLabel('API Key').inputValue(),'');
 await settings.getByLabel('模型名称').fill('updated-text');
 await settings.getByRole('button',{name:'保存',exact:true}).click();
 assert.equal(await page.evaluate(()=>window.__continuity.calls.filter(c=>c.action==='settings.saveTextModel').at(-1)?.payload.includesKey),false);
 await dock.getByRole('button',{name:'引用产出',exact:true}).click();
 await dock.getByRole('button',{name:'视频：雨停之后 · 视频版本 1',exact:true}).click();
 await dock.getByRole('button',{name:'收起引用列表'}).click();
 await send('让她停一拍再收伞',2);
 const card=dock.getByRole('region',{name:'视频修改稿'});
 await card.getByText('查看修改后的提示词',{exact:true}).click();
 await card.getByText('她先停一拍，再收伞。',{exact:true}).waitFor();
 await card.getByRole('button',{name:'用这版重出'}).waitFor();
 await dock.getByText('正在看：雨停之后 · 视频版本 2',{exact:true}).waitFor();
 await dock.getByRole('button',{name:'引用产出',exact:true}).click();
 await dock.getByRole('button',{name:'剧本：当前剧本',exact:true}).click();
 await dock.getByRole('button',{name:'收起引用列表'}).click();
 await send('讨论这份原稿的叙事',3);
 const calls=await page.evaluate(()=>window.__continuity.calls);
 const [current,history,script]=calls.filter(c=>c.action==='conversations.message').map(c=>c.payload);
 assert.ok([current,history,script].every(payload=>!Object.hasOwn(payload,'modelScope')),'全局对话保持默认模型，即便引用了视频版本');
 assert.deepEqual(current.reference,{kind:'video',id:'segment',revisionId:'video-2',label:'雨停之后 · 视频版本 2'});
 assert.equal(current.text,'这版用了什么机位？');assert.equal(history.reference.revisionId,'video-1');
 assert.equal(script.reference,undefined);assert.match(script.text,/当前剧本/);
 assert.equal(calls.some(c=>c.action==='frame.video.regenerateRevision'||c.action==='frame.video.revisePrompt'),false);
});

test('三维视频复看的自动判断与定向改提示词均携带独立模型范围',{timeout:30000},async t=>{
 const page=await fixture(t,'codex-video');
 const bundles=await Promise.all([
  build({entryPoints:['studio-3d/src/video-feedback-entry.jsx'],bundle:true,write:false,outfile:'video-feedback.min.js',format:'iife',globalName:'InkVideoFeedback',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'}}),
  build({entryPoints:['studio-3d/src/video-robot.js'],bundle:true,write:false,format:'iife',globalName:'FixtureVideoRobot'}),
 ]);
 for(const file of bundles[0].outputFiles!){
  await page.route('**/'+path.basename(file.path),r=>r.fulfill({body:file.text,contentType:file.path.endsWith('.css')?'text/css':'application/javascript'}));
 }
 await page.addScriptTag({content:bundles[1].outputFiles![0].text});
 await page.evaluate(async()=>{
  const state=await window.studio.call('production.call',{action:'workbench.project',payload:{projectId:'continuity'}}) as ProductionState;
  const robot=(window as unknown as {FixtureVideoRobot:{videoRobot:(parent:Element,id:string,take:ProductionTask,retake:()=>void)=>void}}).FixtureVideoRobot;
  const owner=document.createElement('dialog'),monitor=document.createElement('section');
  monitor.append(document.createElement('h3'));owner.append(monitor);document.body.append(owner);owner.showModal();
  robot.videoRobot(monitor,'continuity',state.tasks[0],()=>{});
 });
 await page.getByRole('button',{name:'Codex 视频复看',exact:true}).click();
 const review=page.getByRole('dialog',{name:'Codex 视频复看'}),mode=review.getByRole('group',{name:'反馈处理'});
 const autoMode=mode.getByRole('button',{name:'自动判断'}),promptMode=mode.getByRole('button',{name:'修改提示词'});
 assert.equal(await autoMode.getAttribute('aria-pressed'),'true');assert.equal(await promptMode.getAttribute('aria-pressed'),'false');
 const editor=review.getByLabel('对话内容',{exact:true}),send=review.getByRole('button',{name:'发送消息',exact:true});
 await editor.fill('这一镜看起来太暗，请判断调整位置');await send.click();
 await page.waitForFunction(()=>window.__continuity.calls.filter(c=>c.action==='conversations.message').length===1).catch(async error=>{throw new Error(await review.innerText(),{cause:error});});
 await promptMode.click();assert.equal(await promptMode.getAttribute('aria-pressed'),'true');assert.equal(await autoMode.getAttribute('aria-pressed'),'false');
 await editor.fill('把本版镜头的光线写得更柔和');await send.click();
 await page.waitForFunction(()=>window.__continuity.calls.filter(c=>c.action==='conversations.message').length===2);
 const [auto,directed]=await page.evaluate(()=>window.__continuity.calls.filter(c=>c.action==='conversations.message').map(c=>c.payload));
 assert.equal(auto.modelScope,'video-codex');assert.equal(auto.reference,undefined);
 assert.match(auto.text,/当次实际提示词/);
 assert.equal(directed.modelScope,'video-codex');
 assert.deepEqual(directed.reference,{kind:'video',id:'segment',revisionId:'video-1',label:'本次视频结果'});
});

test('查看新视频浮框播放这条回复对应的修改版，关闭回到原对话',{timeout:20000},async t=>{
 const page=await fixture(t,'codex-retake-preview');
 await page.getByRole('button',{name:'打开 Codex 对话'}).click();
 const dock=page.getByRole('dialog',{name:'Codex 对话'});
 const editor=dock.getByLabel('对话内容');
 const open=dock.getByRole('button',{name:'查看新视频',exact:true});
 const preview=page.getByRole('dialog',{name:'视频预览',exact:true});
 await editor.fill('看完后继续改');
 for(const closeWithKeyboard of [true,false]){
  await open.click();
  const video=preview.locator('video');
  await video.waitFor();
  await page.waitForFunction(()=>{
   const player=document.querySelector<HTMLVideoElement>('[aria-label="视频预览"] video');
   return player && player.videoWidth===32 && player.currentTime>0 && new URL(player.currentSrc).pathname==='/fixture-media/mock-3.webm';
  });
  assert.equal(await video.evaluate(player=>player instanceof HTMLVideoElement && player.controls),true);
  if(closeWithKeyboard)await page.keyboard.press('Escape');
  else await preview.getByRole('button',{name:'关闭预览',exact:true}).click();
  await preview.waitFor({state:'detached'});
  assert.equal(await dock.isVisible(),true);
  assert.equal(await editor.inputValue(),'看完后继续改');
  assert.equal(await open.evaluate(button=>button===document.activeElement),true);
 }
 const calls=await page.evaluate(()=>window.__continuity.calls);
 assert.equal(calls.some(row=>row.action==='openProject'||row.action==='frame.video.regenerateRevision'||row.action==='frame.video.adopt'),false);
 assert.ok(calls.some(row=>row.action==='production.asset'&&row.payload.projectId==='continuity'&&row.payload.path==='/mock-3.webm'));
});

test('a previously sent script citation clears when returning to a video, while a newly selected copy of that script persists',{timeout:15000},async t=>{
 const page=await fixture(t,'codex-video-legacy');
 const open=page.getByRole('button',{name:'打开 Codex 对话'});
 await open.click();
 const dock=page.getByRole('dialog',{name:'Codex 对话'});
 await dock.getByText('正在看：雨停之后 · 视频版本 2',{exact:true}).waitFor();
 await dock.getByRole('button',{name:'引用产出',exact:true}).click();
 await dock.getByRole('button',{name:'剧本：当前剧本',exact:true}).click();
 await dock.getByRole('button',{name:'收起引用列表'}).click();
 await dock.getByRole('button',{name:'收起 Codex',exact:true}).click();
 await open.click();
 await dock.getByRole('button',{name:'移除引用 当前剧本',exact:true}).waitFor();
 assert.equal(await dock.getByText('正在看：雨停之后 · 视频版本 2',{exact:true}).count(),0);
});

test('partial references can continue without a related-materials panel',{timeout:30000},async t=>{
 const page=await fixture(t,'assets');await page.getByRole('button',{name:'进入方案选择',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'进入方案选择',exact:true}).isEnabled(),true);
 assert.equal(await page.getByText('1 项待处理',{exact:true}).count(),0);
 await page.getByRole('button',{name:'编辑林音',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'林音',exact:true});await dialog.waitFor();
 assert.equal(await dialog.getByText('关联素材',{exact:true}).count(),0);
 await dialog.getByRole('button',{name:'关闭资产编辑'}).click();
 assert.equal(await page.getByRole('button',{name:'进入方案选择',exact:true}).isEnabled(),true);
});
