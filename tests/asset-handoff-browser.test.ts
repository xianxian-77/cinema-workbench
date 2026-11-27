import test from 'node:test';import assert from 'node:assert/strict';import {build} from 'esbuild';import {chromium} from 'playwright-core';import {findHeadlessShell} from './helpers/environment';import path from 'node:path';import type {} from './fixtures/asset-handoff-browser';
async function openRoleEditor(t:{after:(fn:()=>Promise<void>)=>void}){
 const js=await build({entryPoints:['tests/fixtures/asset-handoff-browser.tsx'],bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.css':'empty'},logLevel:'silent'});
 const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());const page=await browser.newPage();page.setDefaultTimeout(5000);
 await page.setContent('<div id="root"></div>');await page.addScriptTag({content:js.outputFiles![0].text});const next=page.getByRole('button',{name:'进入方案选择',exact:true});await next.waitFor();assert.equal(await next.isEnabled(),true);
 assert.equal(await page.getByText('待确认',{exact:true}).count(),0);
 await page.getByRole('button',{name:'编辑站台',exact:true}).click();
 const editor=page.getByRole('dialog',{name:'站台',exact:true});
 assert.equal(await editor.getByRole('button',{name:'预览版本 2',exact:true}).getAttribute('aria-pressed'),'true');
 await editor.getByRole('button',{name:'预览版本 1',exact:true}).click();
 assert.equal(await editor.getByRole('button',{name:'预览版本 1',exact:true}).getAttribute('aria-pressed'),'true');
 return {page,editor,next};
}
test('资产直接进入制作方案，缺少角色和空氛围不阻挡，迟到的旧读取不会把用户弹回',{timeout:30000},async t=>{
 const {page,editor,next}=await openRoleEditor(t);
 await editor.getByRole('button',{name:'关闭资产编辑',exact:true}).click();
 assert.deepEqual(await page.evaluate(()=>window.__handoff.calls),[]);
 assert.equal(await page.getByText(/项待处理/).count(),0);
 await page.evaluate(()=>window.__handoff.startStaleRead());await next.click();await page.locator('main[data-stage="prompts"]').waitFor();
 await page.evaluate(()=>window.__handoff.release());await page.waitForTimeout(100);assert.equal(await page.locator('main[data-stage="prompts"]').count(),1);assert.deepEqual(await page.evaluate(()=>window.__handoff.calls),[]);
 assert.deepEqual(await page.evaluate(()=>window.__handoff.payloads),[]);
});

test('手选旧图后导入新成图，关闭编辑器后图库封面使用导入版本并可直接进入制作方案',{timeout:30000},async t=>{
 const {page,editor,next}=await openRoleEditor(t);
 await editor.getByRole('button',{name:'导入已有成图',exact:true}).click();
 await editor.getByRole('button',{name:'预览版本 3',pressed:true}).waitFor();
 assert.doesNotMatch(await editor.locator('.asset-preview-label').innerText(),/版本\s*\d/);
 await editor.getByRole('button',{name:'关闭资产编辑',exact:true}).click();
 await page.getByRole('button',{name:'下载站台图片',exact:true}).click();
 assert.equal(await page.evaluate(()=>window.__handoff.download),'/imported-room.png');
 await next.click();await page.locator('main[data-stage="prompts"]').waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__handoff.calls),['assets.upload']);
 assert.deepEqual(await page.evaluate(()=>window.__handoff.payloads.at(-1)),{projectId:'handoff',assetId:'room',path:'/imported-room.png'});
});
