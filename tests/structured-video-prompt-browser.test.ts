import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

test('3D legacy prompt opens without a write and saves cut changes without rewriting legacy lines', {timeout:30000}, async t=>{
  const source='参考图：固定守塔人的外形。\n资产一致性：保持门框位置。\n\n镜头１ │ 窗内近景 ∣ ３ 秒 | 她说：「左｜右」。\n镜头2｜定机｜2秒｜她关门。\n0-5s';
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce'});
  page.setDefaultTimeout(8000);
  await page.route('http://localhost/**',route=>route.fulfill({contentType:'text/html;charset=utf-8',body:'<!doctype html><html lang="zh"><body></body></html>'}));
  await page.goto('http://localhost/');
  const bundle=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {openStore,stored} from './studio-data.js';
    import {videoWindow} from './video-window.js';
    const video=videoWindow(()=>{}),promptKey=['shot-prompt','demo',0];
    window.openVideo=async()=>{
      const db=await openStore();
      if(!await stored(db,false,null,promptKey))await stored(db,true,{text:${JSON.stringify(source)},duration:9,mode:'independent',refs:[],index:0},promptKey);
      await video.open(()=>true,10,10);
    };
    window.readVideo=async()=>{
      const db=await openStore(),saved=await stored(db,false,null,promptKey);
      const book=await stored(db,false,null,['video-segment','demo',0]),take=book?.versions.at(-1);
      return {saved,take:take&&{prompt:take.prompt,duration:take.duration}};
    };
  `},bundle:true,write:false});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(()=>(window as any).openVideo());
  const open=page.getByRole('button',{name:'编辑视频提示词'});
  const preview=page.getByRole('region',{name:'提示词预览'});
  assert.deepEqual(await preview.locator('[data-kind=shot] h4').allTextContents(),['镜头 1 · 3 秒0–3 秒','镜头 2 · 2 秒3–5 秒']);
  assert.equal(await preview.getByText('0-5s',{exact:true}).count(),0);
  await open.click();
  const editor=page.getByRole('dialog',{name:'编辑视频提示词'}),close=editor.getByRole('button',{name:'关闭',exact:true});
  await editor.getByText('本段 5 秒',{exact:true}).waitFor();
  await close.click();
  await editor.waitFor({state:'detached'});
  const untouched=await page.evaluate(()=>(window as any).readVideo());
  assert.equal(untouched.saved.text,source);
  assert.equal(untouched.saved.duration,9);

  await open.click();
  const first=editor.getByRole('region',{name:'镜头 1',exact:true});
  const second=editor.getByRole('region',{name:'镜头 2',exact:true});
  const start='开始时间（秒）',end='结束时间（秒）';
  assert.equal(await first.getByRole('spinbutton',{name:start}).isEditable(),false);
  await first.getByRole('spinbutton',{name:end}).fill('2.5');
  assert.equal(await second.getByRole('spinbutton',{name:start}).inputValue(),'2.5');
  await editor.getByText('本段 5 秒',{exact:true}).waitFor();
  await first.getByRole('textbox',{name:'镜头描述'}).fill('室内｜跟拍');
  assert.equal(await first.getByRole('textbox',{name:'动作内容'}).textContent(),'她说：「左｜右」。');
  await second.getByRole('textbox',{name:'动作内容'}).fill('她关门｜门闩响。');
  await close.click();
  await editor.waitFor({state:'detached'});
  const expected=source.replace('窗内近景 ∣ ３ 秒','室内／跟拍 ∣ 2.5 秒').replace('｜2秒｜她关门。','｜2.5秒｜她关门｜门闩响。');

  await page.getByRole('button',{name:'关闭视频浮窗'}).click();
  await page.evaluate(()=>(window as any).openVideo());
  await page.getByText('5 秒 · 独立片段',{exact:true}).waitFor();
  await open.click();
  assert.equal(await first.getByRole('textbox',{name:'镜头描述'}).textContent(),'室内／跟拍');
  assert.equal(await second.getByRole('textbox',{name:'动作内容'}).textContent(),'她关门｜门闩响。');
  assert.equal(await second.getByRole('spinbutton',{name:end}).inputValue(),'5');
  await close.click();
  await editor.waitFor({state:'detached'});
  await page.getByRole('button',{name:'生成分镜预演',exact:true}).click();
  await page.locator('.video-version[data-version]').waitFor();
  const recording=await page.evaluate(()=>(window as any).readVideo());
  assert.equal(recording.saved.text,expected);
  assert.equal(recording.saved.duration,5);
  assert.deepEqual(recording.take,{prompt:expected,duration:5});
});
