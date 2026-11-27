import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/frame-shots-cache-browser';

async function fixture(t:{after:(fn:()=>Promise<void>)=>void}){
  const root=process.cwd(),executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  const bundle=await build({entryPoints:[path.join(root,'tests/fixtures/frame-shots-cache-browser.tsx')],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',plugins:[{name:'count-source-classification',setup(builder){builder.onLoad({filter:/[\\/]shared[\\/]frame-source\.ts$/},async args=>({loader:'ts',contents:(await readFile(args.path,'utf8')).replace('  const units = frameSourceUnits(script), metadata: FrameSourceMetadata[] = [];','  globalThis.__frameSourceContextCalls = (globalThis.__frameSourceContextCalls || 0) + 1;\n  const units = frameSourceUnits(script), metadata: FrameSourceMetadata[] = [];')}));}}]});
  const browser=await chromium.launch({headless:true,executablePath});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5000);await page.route('**/*',route=>route.abort());
  await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('navigation',{name:'分场镜序'}).waitFor();return page;
}

test('镜头页输入修改要求复用原文索引，项目内容变化正确更新采用行与旧来源回填',{timeout:30000},async t=>{
  const page=await fixture(t),index=page.getByRole('navigation',{name:'分场镜序'}),reading=page.getByLabel('本镜原文',{exact:true});
  assert.equal(await page.evaluate(()=>window.__frameSourceContextCalls),1);assert.equal(await reading.innerText(),'角色推开旧门。');
  assert.doesNotMatch(await page.locator('.shot-facts').innerText(),/当前角色/);assert.match(await page.locator('.shot-facts').innerText(),/来源近景/);
  await page.getByRole('button',{name:'重新生成镜头 · 1 案',exact:true}).click();
  await page.getByRole('textbox',{name:'拆解修改要求',exact:true}).pressSequentially('保留旧门前的停顿');
  assert.equal(await page.evaluate(()=>window.__frameSourceContextCalls),1);
  await page.getByRole('button',{name:'关闭重新拆解镜头',exact:true}).click();
  await page.evaluate(()=>window.__frameShotsCache.rerender());assert.equal(await page.evaluate(()=>window.__frameSourceContextCalls),1);
  await page.evaluate(()=>window.__frameShotsCache.update('asset'));assert.equal(await page.getByText('更新角色',{exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>window.__frameSourceContextCalls),1);
  await page.evaluate(()=>window.__frameShotsCache.update('shot'));await page.getByLabel('本镜动作',{exact:true}).getByText('最新手工动作',{exact:true}).waitFor();
  assert.match(await page.locator('.shot-reading>header').innerText(),/2 秒/);assert.match(await page.locator('.shot-facts').innerText(),/来源近景/);
  assert.equal(await page.evaluate(()=>window.__frameSourceContextCalls),1);
  await index.getByRole('button',{name:/旧标题引用/}).click();assert.equal(await reading.innerText(),'');assert.match(await page.locator('.shot-note').first().innerText(),/仅引用了标题/);
  await page.evaluate(()=>window.__frameShotsCache.update('title'));await page.waitForFunction(()=>document.querySelector('[aria-label="本镜原文"]')?.textContent==='这是片名');
  await index.getByRole('button',{name:/当前镜头一/}).click();
  await page.evaluate(()=>window.__frameShotsCache.update('source'));await page.waitForFunction(()=>document.querySelector('[aria-label="本镜原文"]')?.textContent==='角色推开新门。');
  await page.getByRole('button',{name:'修改当前镜头',exact:true}).click();await page.getByRole('textbox',{name:'镜头修改要求',exact:true}).pressSequentially('稍微停顿');
  const count=await page.evaluate(()=>window.__frameSourceContextCalls);await page.getByRole('textbox',{name:'镜头修改要求',exact:true}).pressSequentially('再开门');assert.equal(await page.evaluate(()=>window.__frameSourceContextCalls),count);
});

test('候选与历史预览独立复用索引，更新候选后失效并保留当前采用和歧义来源边界',{timeout:30000},async t=>{
  const page=await fixture(t),index=page.getByRole('navigation',{name:'分场镜序'});
  await page.getByRole('button',{name:'方案 2',exact:true}).click();assert.equal(await page.evaluate(()=>window.__frameSourceContextCalls),2);
  assert.equal(await page.getByLabel('本镜动作',{exact:true}).innerText(),'候选动作一');assert.doesNotMatch(await page.locator('.shot-facts').innerText(),/候选角色/);
  await page.getByRole('button',{name:'重新生成镜头 · 1 案',exact:true}).click();await page.getByRole('textbox',{name:'拆解修改要求',exact:true}).pressSequentially('候选修改');assert.equal(await page.evaluate(()=>window.__frameSourceContextCalls),2);await page.getByRole('button',{name:'关闭重新拆解镜头',exact:true}).click();
  await page.evaluate(()=>window.__frameShotsCache.update('candidate'));await page.getByLabel('本镜动作',{exact:true}).getByText('更新候选动作',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.__frameSourceContextCalls),2);
  assert.equal(await page.getByLabel('历史镜头',{exact:true}).count(),0);
  await page.evaluate(()=>window.__frameShotsCache.openBreakdown('history'));await page.getByLabel('本镜原文',{exact:true}).getByText('历史正文。',{exact:true}).waitFor();
  await page.getByRole('group',{name:'分场版本'}).getByRole('button',{name:/^方案 1/}).click();assert.equal(await page.getByLabel('本镜动作',{exact:true}).innerText(),'手工动作一');assert.doesNotMatch(await page.locator('.shot-facts').innerText(),/当前角色/);
  await page.evaluate(()=>window.__frameShotsCache.update('ambiguous'));await index.getByRole('button',{name:/当前镜头二/}).click();assert.doesNotMatch(await page.locator('.shot-facts').innerText(),/不应错误回填/);
});
