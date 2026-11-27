import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium,type Page} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/workspace-return-browser';
async function fixture(t:test.TestContext,name='workspace-return-browser',query='script&resultScript&codex'){
 const bundle=await build({entryPoints:[`tests/fixtures/${name}.tsx`],bundle:true,write:false,format:'iife',outfile:`work/${name}.js`,jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'},logLevel:'silent'});
 const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1097,height:865}});page.setDefaultTimeout(7000);
 await page.route('**/*',route=>{const url=new URL(route.request().url()),file=bundle.outputFiles!.find(item=>url.pathname.endsWith(path.basename(item.path)));return route.fulfill(file?{body:file.text,contentType:file.path.endsWith('.css')?'text/css':'application/javascript'}:url.pathname==='/'?{contentType:'text/html',body:`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/${name}.css"></head><body><div id="root"></div><script src="/${name}.js"></script></body></html>`}:{status:404,body:''});});
 await page.goto('http://localhost/?'+query);return page;
}
async function navigate(page:Page,name:string){await page.getByRole('button',{name:'打开导航',exact:true}).click();await page.locator('.app-sidebar').getByRole('button',{name,exact:true}).click();}
const selectedCalls=(calls:Window['__navigationCalls'])=>calls.filter(c=>c.method==='production.call'&&(c.request as {action?:string})?.action==='workbench.shell').map(c=>(c.request as {payload:{selectedProjectId?:string}}).payload.selectedProjectId);

test('辅助页面直接返回保留项目、当前剧本、滚动与草稿，主页入口仍回主页',{timeout:60000},async t=>{
 const page=await fixture(t),errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const currentScript=page.getByRole('heading',{name:'剧本',exact:true});await currentScript.waitFor();
 const taskChip=page.locator('.post-status').first();await taskChip.waitFor();await taskChip.evaluate(node=>node.setAttribute('data-retained','true'));
 const before=await page.evaluate(()=>window.__navigationCalls.length);
 for(const route of ['任务中心','设置','风格资产','团队资料库']){
  await page.evaluate(()=>window.scrollTo(0,120));const scroll=await page.evaluate(()=>window.scrollY);
  await navigate(page,route);
  const back=page.getByRole('button',{name:'返回雨夜来信',exact:true});await back.waitFor();
  assert.equal(await page.locator('.frame-main:visible').count(),0);
  await back.click();await currentScript.waitFor();
  assert.equal(await page.locator('.frame-main:visible').getAttribute('data-stage'),'script');
  assert.equal(await page.locator('.post-status[data-retained=true]').count(),1,'跨模块返回不能重新创建全局任务提示');
  assert.ok(Math.abs(await page.evaluate(()=>window.scrollY)-scroll)<2,'返回应恢复工作区的外层滚动位置');
 }
 await navigate(page,'风格资产');await page.getByRole('button',{name:'新建风格资产',exact:true}).click();
 await page.getByLabel('需求与素材链接').fill('风格研究草稿');
 await page.getByRole('button',{name:'返回风格资产',exact:true}).click();
 await page.getByRole('button',{name:'返回雨夜来信',exact:true}).click();await currentScript.waitFor();
 const calls=await page.evaluate(n=>window.__navigationCalls.slice(n),before);
 assert.ok(selectedCalls(calls).every(id=>id==='preview-0'),'辅助页面返回不得发出清空或切换项目请求');
 assert.equal(calls.some(c=>c.method==='production.call'&&/generate|revise/.test((c.request as {action:string}).action)),false);
 await navigate(page,'任务中心');await page.mouse.move(600,100);await page.waitForTimeout(250);await mkdir('work/acceptance',{recursive:true});await page.screenshot({path:'work/acceptance/workspace-return.png'});
 await navigate(page,'返回主页');await page.getByRole('heading',{name:'继续创作',exact:true}).waitFor();
 assert.equal(await page.locator('.workspace-return').count(),0);assert.deepEqual(errors,[]);
});

test('资产详情的历史版本和未提交要求随工作位置保留',{timeout:30000},async t=>{
 const page=await fixture(t,'workspace-return-browser','script&assets&codex');
 await page.getByRole('button',{name:'编辑街角站台',exact:true}).click();const editor=page.getByRole('dialog',{name:'街角站台',exact:true});
 await editor.getByRole('button',{name:'预览版本 1',exact:true}).click();
 await editor.getByRole('button',{name:'基于版本 1',exact:true}).click();
 const notes=editor.getByLabel('修改与保留要求');await notes.fill('保留旧版站台和未提交的要求');
 const before=await page.evaluate(()=>window.__navigationCalls.length);
 await page.locator('.app-sidebar button[aria-label="设置"]').evaluate((node:HTMLButtonElement)=>node.click());
 await page.locator('.workspace-return').click();await editor.waitFor();
 assert.equal(await page.locator('.frame-main:visible').getAttribute('data-stage'),'assets');
 assert.equal(await editor.getByRole('button',{name:'预览版本 1',exact:true}).getAttribute('aria-pressed'),'true');
 assert.equal(await notes.inputValue(),'保留旧版站台和未提交的要求');
 const calls=await page.evaluate(n=>window.__navigationCalls.slice(n),before);
 assert.equal(calls.some(c=>c.method==='production.call'&&/assets\.(generate|update|adopt)/.test((c.request as {action:string}).action)),false,'返回不能生成、保存或采用资产');
});

test('没有项目时返回上一模块，资料库进入设置后不用绕主页',{timeout:30000},async t=>{
 const page=await fixture(t,'workspace-return-browser','team');await page.getByRole('heading',{name:'团队资料库',exact:true}).waitFor();
 await navigate(page,'设置');await page.getByRole('button',{name:'返回团队资料库',exact:true}).click();await page.getByRole('heading',{name:'团队资料库',exact:true}).waitFor();
 await page.getByRole('button',{name:'返回创作台',exact:true}).click();await page.getByRole('heading',{name:'继续创作',exact:true}).waitFor();
});

test('页面弹窗暂停焦点与滚动锁但保留草稿，局部等待不重弹，全局任务保持原实例',{timeout:30000},async t=>{
 const page=await fixture(t,'page-visibility-browser',''),dialog=page.getByRole('dialog',{name:'规划设置'});
 await dialog.getByLabel('修改要求').fill('保留规划草稿');await page.getByRole('button',{name:'切换页面',exact:true}).click();
 assert.equal(await dialog.isVisible(),false);assert.notEqual(await page.evaluate(()=>document.body.style.overflow),'hidden');
 await page.getByLabel('模型名称').fill('模型草稿');await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>!!document.activeElement?.closest('.script-dialog')),false);
 await page.getByRole('button',{name:'切换页面',exact:true}).click();assert.equal(await dialog.getByLabel('修改要求').inputValue(),'保留规划草稿');
 await page.getByRole('button',{name:'局部任务',exact:true}).click();await page.locator('.post-window:modal').waitFor();
 await page.getByRole('button',{name:'切换页面',exact:true}).evaluate((node:HTMLButtonElement)=>node.click());assert.equal(await page.locator('.post-window:modal').count(),0);
 await page.getByRole('button',{name:'切换页面',exact:true}).click();await page.getByRole('button',{name:'正在生成制作方案',exact:true}).waitFor();assert.equal(await page.locator('.post-window[open]').count(),0);
 await page.getByRole('button',{name:'全局任务',exact:true}).click();await page.locator('.post-window:modal').waitFor();await page.getByRole('button',{name:'收起等待窗口'}).click();
 const chip=page.getByRole('button',{name:'角色图片生成中',exact:true});await chip.evaluate(node=>node.setAttribute('data-retained','true'));
 await page.getByRole('button',{name:'切换页面',exact:true}).click();assert.equal(await chip.getAttribute('data-retained'),'true');await page.getByRole('button',{name:'切换页面',exact:true}).click();assert.equal(await chip.getAttribute('data-retained'),'true');assert.equal(await page.locator('.post-window[open]').count(),0);
});
