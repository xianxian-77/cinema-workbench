import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

test('offline animatic records the edited prompt and duration after reopening', {timeout:30000}, async t=>{
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce'});
  await page.route('http://localhost/**',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><html lang="zh"><body></body></html>'}));
  await page.goto('http://localhost/');
  const bundle=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {openStore,stored} from './studio-data.js';
    import {videoWindow} from './video-window.js';
    import {readShotPlan} from './prompt-window.js';
    const video=videoWindow(()=>{});
    window.openVideo=async()=>{
      const db=await openStore(),key=['shot-prompt','demo',0];
      if(!await stored(db,false,null,key))await stored(db,true,{text:'0-2s 守塔人站在门口。',mode:'independent',refs:[],index:0},key);
      await video.open(()=>true,10,10);
    };
    window.readRecording=async()=>{
      const db=await openStore(),plan=await readShotPlan(db),book=await stored(db,false,null,['video-segment','demo',0]);
      const take=book?.versions.at(-1);
      if(!take)return null;
      const blob=await stored(db,false,null,['video-file',take.id]);
      return {prompt:take.prompt,duration:take.duration,size:blob.size,saved:plan.records[0].duration,upstream:plan.shots[0].duration};
    };
  `},bundle:true,write:false});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(()=>(window as any).openVideo());
  await page.getByRole('button',{name:'编辑视频提示词'}).click();
  const editor=page.getByRole('dialog',{name:'编辑视频提示词'}),close=editor.getByRole('button',{name:'关闭',exact:true});
  await editor.getByRole('spinbutton',{name:'结束时间（秒）'}).fill('1.5');
  await editor.getByRole('textbox',{name:'镜头内容'}).fill('守塔人伸手关门。');
  await close.click();
  await editor.waitFor({state:'detached'});
  await page.getByRole('button',{name:'关闭视频浮窗'}).click();
  await page.evaluate(()=>(window as any).openVideo());
  await page.getByText('1.5 秒 · 独立片段',{exact:true}).waitFor();
  await page.getByRole('button',{name:'生成分镜预演',exact:true}).click();
  await page.locator('.video-version[data-version]').waitFor();
  const recording=await page.evaluate(()=>(window as any).readRecording());
  assert.equal(recording.prompt,'0-1.5s 守塔人伸手关门。');
  assert.equal(recording.saved,1.5);
  assert.equal(recording.duration,1.5);
  assert.ok(recording.size>0);
  assert.notEqual(recording.upstream,1.5);
});
