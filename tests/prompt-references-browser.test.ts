import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {chromium,type Locator} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/prompt-references-browser';

let bundle:Promise<Awaited<ReturnType<typeof build>>>;
async function fixture(t:test.TestContext){
  bundle??=build({entryPoints:['tests/fixtures/prompt-references-browser.tsx'],bundle:true,write:false,outdir:'work/prompt-references-test',format:'iife',platform:'browser',jsx:'automatic',logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:960,height:680}});page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));t.after(()=>assert.deepEqual(errors,[]));
  await page.route('**/*',route=>route.abort());await page.setContent('<div id="root"></div>');
  const output=await bundle;for(const css of output.outputFiles!.filter(file=>file.path.endsWith('.css')))await page.addStyleTag({content:css.text});
  await page.addStyleTag({content:'body{margin:0;background:#fcf2e6}.reference-test-dialog{margin:24px auto;padding:22px;width:calc(100% - 48px);max-width:900px;box-sizing:border-box;background:#fff7eb;border:1px solid #44343c;border-radius:8px;box-shadow:4px 5px 0 #9e948f}.reference-test-dialog>header{display:flex;justify-content:space-between;align-items:center}.reference-test-dialog h1{font-size:22px}.reference-test-dialog>section{min-width:0;}'});
  await page.addScriptTag({content:output.outputFiles!.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByRole('group',{name:'本段素材绑定'}).waitFor();return page;
}
async function imagePath(image:Locator){await image.waitFor();return decodeURIComponent((await image.getAttribute('src'))||'');}

test('@图片编号只按片段绑定顺序，重名角色使用已采用版本而非最新图',{timeout:30000},async t=>{
  const page=await fixture(t),shelf=page.getByRole('group',{name:'本段素材绑定'}),chips=shelf.getByRole('button');
  assert.equal(await chips.count(),12);
  const ids=await page.evaluate(()=>window.__promptReferencesTest.referenceAssetIds);
  for(let index=0;index<ids.length;index++){
    assert.match((await chips.nth(index).getAttribute('aria-label'))||'',new RegExp('^@图片'+(index+1)+' · '));
    if(ids[index]==='missing'||ids[index]==='asset4'){assert.equal(await chips.nth(index).locator('img').count(),0);continue;}
    assert.ok((await imagePath(chips.nth(index).locator('img'))).includes('/'+ids[index]+'-v1.png'),'对应编号必须是该绑定 ID 的已采用图');
  }
  assert.equal(await chips.nth(0).getAttribute('aria-label'),'@图片1 · 同名角色 · 版本 1');
  assert.equal(await chips.nth(1).getAttribute('aria-label'),'@图片2 · 同名角色 · 版本 1');
  const calls=await page.evaluate(()=>window.__promptReferencesTest.calls);
  assert.ok(calls.every(call=>String(call.payload.path).endsWith('-v1.png')),'不得请求未采用的最新 v2 图片');
});

test('正文引用支持鼠标与键盘预览，大图 Escape 只退出查看器',{timeout:30000},async t=>{
  const page=await fixture(t),outer=page.getByRole('dialog',{name:'视频提示词编辑器',exact:true});
  const token=page.getByRole('region',{name:'提示词正文'}).getByRole('button',{name:'@图片2 · 同名角色 · 版本 1',exact:true});
  await token.hover();const peek=page.getByRole('figure',{name:'@图片2 素材预览',exact:true});await peek.waitFor();
  assert.ok((await imagePath(peek.locator('img'))).includes('/asset2-v1.png'));
  assert.equal(await peek.locator('figcaption').innerText(),'版本 1 · 已采用');
  await page.mouse.move(8,8);await peek.waitFor({state:'detached'});
  await token.focus();await peek.waitFor();
  const expand=peek.getByRole('button',{name:'放大预览',exact:true});await expand.click();
  const viewer=page.getByRole('dialog',{name:'素材大图预览',exact:true});await viewer.waitFor();
  assert.ok((await imagePath(viewer.getByAltText('素材大图预览'))).includes('/asset2-v1.png'));
  await viewer.getByRole('button',{name:'放大图片',exact:true}).click();
  assert.equal(await viewer.getByLabel('缩放比例',{exact:true}).innerText(),'125%','查看器工具栏不能被引用预览的外部点击监听关闭');
  await viewer.locator('.image-viewer-stage').hover();await page.mouse.wheel(0,-300);
  await page.waitForFunction(()=>Number(document.querySelector('.image-viewer output')?.textContent?.replace('%',''))>125);
  assert.equal(await viewer.isVisible(),true,'滚轮缩放不能卸载大图');
  await page.keyboard.press('Escape');await viewer.waitFor({state:'detached'});
  assert.equal(await outer.isVisible(),true,'Escape 不能关闭原提示词编辑器');
  assert.equal(await peek.isVisible(),true,'退出大图后保留引用预览上下文');
  await page.keyboard.press('Escape');await peek.waitFor({state:'detached'});
  assert.equal(await token.evaluate(element=>element===document.activeElement),true,'关闭素材预览回焦原引用且不能再次弹开');
  assert.equal(await outer.isVisible(),true);
});

test('缺失与未采用素材显示缺省状态，不回退到其他图或最新版本',{timeout:30000},async t=>{
  const page=await fixture(t),shelf=page.getByRole('group',{name:'本段素材绑定'});
  for(const number of [3,4]){
    const chip=shelf.getByRole('button',{name:new RegExp('^@图片'+number+' · ')});await chip.hover();
    const peek=page.getByRole('figure',{name:'@图片'+number+' 素材预览',exact:true});await peek.waitFor();
    assert.equal(await peek.locator('figcaption').innerText(),'未采用图片');assert.equal(await peek.locator('img').count(),0);
    assert.equal(await peek.getByRole('button',{name:'放大预览',exact:true}).count(),0);
    await page.mouse.move(8,8);await peek.waitFor({state:'detached'});
  }
  assert.equal((await page.evaluate(()=>window.__promptReferencesTest.calls)).some(call=>String(call.payload.path).includes('asset4')),false);
  const fullwidth=page.getByRole('region',{name:'提示词正文'}).getByRole('button',{name:/^@图片12 · /});await fullwidth.hover();
  assert.ok((await imagePath(page.getByRole('figure',{name:'@图片12 素材预览',exact:true}).locator('img'))).includes('/asset6-v1.png'));
});

test('十二个长名称素材在960宽桌面自然换行，引用浮窗不越出视口',{timeout:30000},async t=>{
  const page=await fixture(t),shelf=page.getByRole('group',{name:'本段素材绑定'});
  const bounds=await shelf.getByRole('button').evaluateAll(elements=>elements.map(element=>{const r=element.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top};}));
  assert.ok(new Set(bounds.map(bound=>bound.top)).size>1,'素材应换行而非横向滚动');
  assert.ok(bounds.every(bound=>bound.left>=0&&bound.right<=960));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'长名字与正文不可撑出视口');
  await shelf.getByRole('button').nth(11).hover();const peek=page.getByRole('figure',{name:'@图片12 素材预览',exact:true});await peek.waitFor();
  const rect=await peek.boundingBox();assert.ok(rect&&rect.x>=0&&rect.y>=0&&rect.x+rect.width<=960&&rect.y+rect.height<=680);
  await peek.evaluate(element=>Promise.all(element.getAnimations().map(animation=>animation.finished.catch(()=>undefined))));
  await mkdir('work/acceptance',{recursive:true});await page.screenshot({path:'work/acceptance/prompt-references-960x680.png'});
});
