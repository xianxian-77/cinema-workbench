import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import path from 'node:path';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/review-fixes-browser';
let bundle:Promise<Awaited<ReturnType<typeof build>>>;
async function fixture(t:test.TestContext,mode:string){
 const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
 bundle??=build({entryPoints:['tests/fixtures/review-fixes-browser.tsx'],bundle:true,write:false,format:'iife',outfile:'/tmp/review-fixes.js',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'},logLevel:'silent'});
 const files=(await bundle).outputFiles!;
 const browser=await chromium.launch({headless:true,executablePath});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1097,height:865}});page.setDefaultTimeout(5000);
 await page.route('**/*',route=>{const url=new URL(route.request().url()),file=files.find(item=>url.pathname.endsWith(path.basename(item.path)));return route.fulfill(file?{body:file.text,contentType:file.path.endsWith('.css')?'text/css':'application/javascript'}:{contentType:'text/html',body:'<!doctype html><html><head><link rel="stylesheet" href="/review-fixes.css"></head><body><div id="root"></div><script src="/review-fixes.js"></script></body></html>'});});
 await page.goto('http://localhost/?mode='+mode);return page;
}
test('asset editor omits related materials while precise history links still open the requested asset version',{timeout:30000},async t=>{
 const page=await fixture(t,'assets');
 assert.equal(await page.getByLabel('搜索资产').count(),0);
 await page.getByRole('button',{name:'编辑林音',exact:true}).click();await page.getByRole('dialog',{name:'林音',exact:true}).waitFor();await page.getByRole('button',{name:'关闭资产编辑'}).click();
 for(const [id,name] of [['coat','雨衣'],['uniform','工作服'],['smile','微笑'],['frown','皱眉'],['walk','行走'],['run','奔跑']]){
  await page.evaluate(id=>window.__reviewFixes.focus({kind:'asset',id}),id);
  const dialog=page.getByRole('dialog',{name,exact:true});await dialog.waitFor();
  assert.equal(await dialog.getByText('关联素材',{exact:true}).count(),0);
  await page.getByRole('button',{name:'关闭资产编辑'}).click();
 }
 await page.evaluate(()=>window.__reviewFixes.focus({kind:'asset',id:'hero',revisionId:'hero-v1'}));const dialog=page.getByRole('dialog',{name:'林音',exact:true});await dialog.waitFor();assert.equal(await dialog.getByRole('button',{name:'预览版本 1',exact:true}).getAttribute('aria-pressed'),'true');
 await page.evaluate(()=>window.__reviewFixes.focus({kind:'asset',id:'hero',revisionId:'hero-v2'}));await page.waitForFunction(()=>document.querySelector('[aria-label="预览版本 2"]')?.getAttribute('aria-pressed')==='true');
});
test('research text files and committed sampling survive reload; failed submission keeps draft and success clears it',{timeout:30000},async t=>{
 const page=await fixture(t,'research'),brief=page.getByLabel('需求与素材链接');await brief.fill('保留完整的研究草稿。'.repeat(300));
 await page.getByRole('button',{name:'添加素材',exact:true}).click();
 await page.getByRole('button',{name:'视频采样',exact:true}).click();const dialog=page.getByRole('dialog',{name:'视频采样',exact:true});await dialog.getByLabel('每份视频最多抽取（帧）').fill('120');await dialog.getByRole('button',{name:'保存',exact:true}).click();
 await page.reload();assert.equal(await brief.inputValue(),'保留完整的研究草稿。'.repeat(300));await page.getByText('isolated-reference.png',{exact:true}).waitFor();await page.getByText('30 秒间隔 · 120 帧',{exact:true}).waitFor();
 await page.evaluate(()=>{window.__reviewFixes.fail=true;});await page.getByRole('button',{name:'开始研究'}).click();assert.equal(await brief.inputValue(),'保留完整的研究草稿。'.repeat(300));await page.reload();assert.equal(await brief.inputValue(),'保留完整的研究草稿。'.repeat(300));
 await page.getByRole('button',{name:'开始研究'}).click();await page.getByText('已创建研究',{exact:true}).waitFor();await page.reload();assert.equal(await brief.inputValue(),'');assert.equal(await page.getByText('isolated-reference.png',{exact:true}).count(),0);
});
test('edit brief alone participates in dirty protection; failed save retains draft and successful save clears guard',{timeout:30000},async t=>{
 const page=await fixture(t,'edit'),brief=page.getByLabel('剪辑要求');await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('[aria-label="剪辑要求"]')?.value==='已保存的剪辑要求');assert.equal(await page.evaluate(()=>window.__reviewFixes.dirty()),false);
 await brief.fill('只改剪辑要求也必须保护');await page.waitForFunction(()=>window.__reviewFixes.dirty());page.once('dialog',dialog=>dialog.dismiss());await page.getByRole('button',{name:'离开剪辑'}).click();assert.equal(await brief.inputValue(),'只改剪辑要求也必须保护');
 await page.evaluate(()=>{window.__reviewFixes.fail=true;});await page.getByRole('button',{name:'保存修改',exact:true}).click();assert.equal(await page.evaluate(()=>window.__reviewFixes.dirty()),true);assert.equal(await brief.inputValue(),'只改剪辑要求也必须保护');
 await page.evaluate(()=>{window.__reviewFixes.fail=false;});await page.getByRole('button',{name:'保存修改',exact:true}).click();await page.waitForFunction(()=>!window.__reviewFixes.dirty());await page.getByRole('button',{name:'离开剪辑'}).click();await page.getByText('已离开',{exact:true}).waitFor();
});
test('Codex opens precisely the returned asset version without adopting it',{timeout:30000},async t=>{
 const page=await fixture(t,'codex');await page.getByRole('button',{name:'打开 Codex 对话'}).click();await page.getByRole('button',{name:'查看此版本',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'林音',exact:true});await dialog.waitFor();assert.equal(await dialog.getByRole('button',{name:'预览版本 1',exact:true}).getAttribute('aria-pressed'),'true');
 const calls=await page.evaluate(()=>window.__reviewFixes.calls);assert.deepEqual(calls.find(call=>call.action==='navigate')?.payload,{id:'review',stage:1,focus:{kind:'asset',id:'hero',revisionId:'hero-v1'}});assert.equal(calls.some(call=>call.action==='assets.adopt'),false);
});


test('剪辑来源刷新不覆盖未保存或主动清空的要求，也不自动生成替换稿',{timeout:30000},async t=>{
 const page=await fixture(t,'edit'),brief=page.getByLabel('剪辑要求');
 await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('[aria-label="剪辑要求"]')?.value==='已保存的剪辑要求');
 await brief.fill('保留我的手动修改');
 await page.evaluate(()=>window.__reviewFixes.editPatch({briefSourceSignature:'changed',editBrief:{version:2,text:'来源更新后的要求',sourceSignature:'sig',generatedAt:'2026-11-07',stale:true}}));
 await page.getByRole('button',{name:'重新读取',exact:true}).click();
 await page.waitForFunction(()=>window.__reviewFixes.calls.filter(c=>c.action==='edits.read').length===2);
 assert.equal(await brief.inputValue(),'保留我的手动修改');
 assert.equal(await page.evaluate(()=>window.__reviewFixes.calls.some(c=>c.action==='edits.brief')),false);
 await brief.fill('');
 await page.evaluate(()=>window.__reviewFixes.editPatch({editBrief:{version:2,text:'又一份后台内容',sourceSignature:'sig',generatedAt:'2026-11-07',stale:true}}));
 await page.getByRole('button',{name:'重新读取',exact:true}).click();
 assert.equal(await brief.inputValue(),'');
 assert.equal(await page.evaluate(()=>window.__reviewFixes.calls.some(c=>c.action==='edits.brief')),false);
});

test('剪辑要求生成期间的新输入保留，显式重做可取消替换',{timeout:30000},async t=>{
 const page=await fixture(t,'edit'),brief=page.getByLabel('剪辑要求');
 await page.waitForFunction(()=>document.querySelector<HTMLTextAreaElement>('[aria-label="剪辑要求"]')?.value==='已保存的剪辑要求');
 await brief.fill('不能被覆盖');page.once('dialog',dialog=>dialog.dismiss());await page.getByRole('button',{name:'重新生成',exact:true}).click();
 assert.equal(await page.evaluate(()=>window.__reviewFixes.calls.some(c=>c.action==='edits.brief')),false);
 await page.evaluate(()=>{window.__reviewFixes.deferBrief=true;});page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'重新生成',exact:true}).click();
 await page.getByRole('button',{name:'正在生成…',exact:true}).waitFor();await brief.fill('等待时继续写的新要求');
 await page.evaluate(()=>window.__reviewFixes.completeBrief());
 await page.getByRole('button',{name:'重新生成',exact:true}).waitFor();
 assert.equal(await brief.inputValue(),'等待时继续写的新要求');assert.equal(await page.evaluate(()=>window.__reviewFixes.dirty()),true);
});
