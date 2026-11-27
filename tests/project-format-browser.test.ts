import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/project-format-browser';

async function fixture(t:{after:(fn:()=>Promise<void>)=>void}){
  const root=process.cwd(),executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  const bundle=await build({entryPoints:[path.join(root,'tests/fixtures/project-format-browser.tsx')],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5000);await page.route('**/*',route=>route.abort());
  await page.setContent('<html><body><div id="root"></div></body></html>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  return page;
}

test('画幅版本须显式选择并创建，取消保留项目与任务历史',{timeout:30000},async t=>{
  const page=await fixture(t),dialog=page.getByRole('dialog',{name:'画幅版本',exact:true});
  const save=dialog.getByRole('button',{name:'创建新画幅版本',exact:true});assert.equal(await save.isDisabled(),true);
  assert.match(await dialog.innerText(),/2048 × 1152/);assert.match(await dialog.innerText(),/全部分集/);assert.match(await dialog.innerText(),/不会自动提交生成/);
  await dialog.getByText('画幅历史 · 1 个版本',{exact:true}).click();assert.match(await dialog.innerText(),/当前 · 16:9/);
  await dialog.getByRole('combobox',{name:'后续制作画幅',exact:true}).selectOption('9:16');assert.equal(await save.isEnabled(),true);
  assert.equal(await page.evaluate(()=>window.__formatUi.dirty),true);assert.deepEqual(await page.evaluate(()=>window.__formatUi.calls),[]);
  await dialog.getByRole('button',{name:'取消',exact:true}).click();await dialog.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>window.__formatUi.dirty),false);assert.deepEqual(await page.evaluate(()=>window.__formatUi.calls),[]);
  await page.getByRole('button',{name:'打开画幅版本',exact:true}).click();assert.equal(await dialog.getByRole('combobox').inputValue(),'16:9');
  await dialog.getByRole('combobox').selectOption('9:16');await dialog.getByRole('button',{name:'创建新画幅版本',exact:true}).click();await dialog.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>window.__formatUi.calls),['9:16']);assert.equal(await page.evaluate(()=>window.__formatUi.dirty),false);
});

test('画幅版本失败保留选择与错误，任务中心提供原请求处理入口',{timeout:30000},async t=>{
  const page=await fixture(t),dialog=page.getByRole('dialog',{name:'画幅版本',exact:true});
  await page.evaluate(()=>{window.__formatUi.fail=true;});await dialog.getByRole('combobox').selectOption('9:16');
  await dialog.getByRole('button',{name:'创建新画幅版本',exact:true}).click();await dialog.getByRole('alert').waitFor();
  assert.equal(await dialog.getByRole('combobox').inputValue(),'9:16');assert.match(await dialog.getByRole('alert').innerText(),/原请求结果待核对/);
  assert.equal(await dialog.getByRole('button',{name:'创建新画幅版本',exact:true}).isEnabled(),true);
  await dialog.getByRole('button',{name:'查看任务中心',exact:true}).click();await dialog.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>window.__formatUi.tasks),1);assert.deepEqual(await page.evaluate(()=>window.__formatUi.calls),['9:16']);assert.equal(await page.evaluate(()=>window.__formatUi.dirty),false);
});
