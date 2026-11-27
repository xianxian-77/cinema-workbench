import type {} from './fixtures/creation-draft-browser';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
async function fixture(t:test.TestContext){
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
  const files=(await build({entryPoints:['tests/fixtures/creation-draft-browser.tsx'],bundle:true,write:false,format:'iife',outfile:'/tmp/creation-draft.js',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'},logLevel:'silent'})).outputFiles!;
  const browser=await chromium.launch({headless:true,executablePath});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:960,height:680}});page.setDefaultTimeout(5000);
  await page.route('**/*',route=>{const file=files.find(f=>new URL(route.request().url()).pathname.endsWith(path.basename(f.path)));return route.fulfill(file?{body:file.text,contentType:file.path.endsWith('.css')?'text/css':'application/javascript'}:{contentType:'text/html',body:'<!doctype html><html><head><link rel="stylesheet" href="/creation-draft.css"></head><body><div id="root"></div><script src="/creation-draft.js"></script></body></html>'});});
  await page.goto('http://localhost/');return page;
}
test('new project restores long text, committed parameters and references, preserves failed creation and clears only on success',{timeout:45000},async t=>{
  const page=await fixture(t),story='旅人在雨后走回站台，听见树林中传来的钟声。'.repeat(900)+'全文末尾🧭';
  await page.getByLabel('项目名称').fill('长稿草稿');await page.getByLabel('剧本正文',{exact:true}).fill(story);
  await page.getByRole('button',{name:'创作参数',exact:true}).click();let dialog=page.getByRole('dialog');
  await dialog.getByLabel('创作目标时长').fill('150');await dialog.getByRole('button',{name:'紧凑',exact:true}).click();await dialog.getByLabel('创作备注（可选）').fill('保留钟声');await dialog.getByRole('button',{name:'保存',exact:true}).click();
  await page.getByRole('button',{name:'上传参考图',exact:true}).click();dialog=page.getByRole('dialog');await dialog.getByRole('button',{name:'选择图片',exact:true}).click();
  assert.equal(await dialog.locator('.ref-type-choices button').count(),5);await dialog.getByRole('button',{name:'场景',exact:true}).click();await dialog.getByLabel('本集设计方式').selectOption('preserve');await dialog.getByLabel('图片用途').fill('采用绿色，排除文字');await dialog.getByRole('button',{name:'保存',exact:true}).click();
  await page.reload();assert.equal(await page.getByLabel('项目名称').inputValue(),'长稿草稿');assert.equal(await page.getByLabel('剧本正文',{exact:true}).inputValue(),story);
  await page.getByRole('button',{name:'创作参数，已设置',exact:true}).click();dialog=page.getByRole('dialog');assert.equal(await dialog.getByLabel('创作目标时长').inputValue(),'150');await dialog.getByLabel('创作目标时长').fill('200');await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await page.getByRole('button',{name:'创建项目',exact:true}).click();await page.waitForFunction(()=>window.__creationDraft.requests.length===1);
  const request=await page.evaluate(()=>window.__creationDraft.requests[0]);assert.equal(request.draft.brief,story);assert.equal(request.intent,'import');assert.equal(request.draft.frameConfig?.settings.targetDurationSec,150);assert.equal(request.draft.frameConfig?.settings.density,'brisk');assert.equal(request.draft.frameConfig?.notes,'保留钟声');assert.equal(request.draft.frameConfig?.references?.[0].note,'采用绿色，排除文字');assert.equal(request.draft.frameConfig?.references?.[0].type,'scene');assert.equal(request.draft.frameConfig?.references?.[0].designMode,'preserve');
  await page.reload();assert.equal(await page.getByLabel('剧本正文',{exact:true}).inputValue(),story);
  await page.goto('http://localhost/?workspace=another');assert.equal(await page.getByLabel('剧本正文',{exact:true}).inputValue(),'');await page.goto('http://localhost/');assert.equal(await page.getByLabel('剧本正文',{exact:true}).inputValue(),story);
  await page.evaluate(()=>window.__creationDraft.fail=false);await page.getByRole('button',{name:'创建项目',exact:true}).click();await page.getByRole('button',{name:'另建一个项目'}).click();assert.equal(await page.getByLabel('剧本正文',{exact:true}).inputValue(),'');assert.equal(await page.getByLabel('项目名称').inputValue(),'');
});
test('允许非空短稿创建，空白正文仍留在编辑器',{timeout:30000},async t=>{
 const page=await fixture(t);await page.getByLabel('项目名称').fill('短稿');await page.getByLabel('剧本正文',{exact:true}).fill('  ');
 assert.equal(await page.getByRole('button',{name:'创建项目',exact:true}).isDisabled(),true);assert.equal(await page.evaluate(()=>window.__creationDraft.requests.length),0);
 await page.getByLabel('剧本正文',{exact:true}).fill('开门。');await page.getByRole('button',{name:'创建项目',exact:true}).click();await page.waitForFunction(()=>window.__creationDraft.requests.length===1);
 assert.equal(await page.evaluate(()=>window.__creationDraft.requests[0].draft.brief),'开门。');assert.equal(await page.evaluate(()=>window.__creationDraft.requests[0].intent),'import');
});

test('Skill 多选保留草稿并传入创建，创建过程有等待动画，成功自动进入已创建页面',{timeout:30000},async t=>{
 const page=await fixture(t);await page.getByLabel('项目名称').fill('多风格项目');await page.getByLabel('剧本正文',{exact:true}).fill('雨后，两个人在车站相遇。');
 await page.getByRole('button',{name:'风格与 Skill',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByRole('checkbox',{name:/自然光/}).check();await dialog.getByRole('checkbox',{name:/人物一致性/}).check();await dialog.getByLabel('人物一致性 的用途').selectOption('asset-method');await dialog.getByRole('button',{name:'保存',exact:true}).click();await page.reload();
 await page.getByRole('button',{name:'风格与 Skill，已设置',exact:true}).click();assert.equal(await page.getByRole('checkbox',{name:/自然光/}).isChecked(),true);assert.equal(await page.getByRole('checkbox',{name:/人物一致性/}).isChecked(),true);await page.getByRole('dialog').getByRole('button',{name:'保存',exact:true}).click();
 await page.evaluate(()=>{window.__creationDraft.fail=false;window.__creationDraft.delay=true;});await page.getByRole('button',{name:'创建项目',exact:true}).click();await page.getByRole('dialog',{name:'正在创建项目',exact:true}).waitFor();assert.equal(await page.locator('.post-scene').count(),1);await page.evaluate(()=>window.__creationDraft.release?.());await page.getByRole('button',{name:'另建一个项目'}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__creationDraft.requests[0].draft.skillBindings),[{id:'s0',version:'1.0',role:'project-style'},{id:'s1',version:'1.0',role:'asset-method'}]);assert.equal(await page.getByRole('dialog',{name:'正在创建项目'}).count(),0);
});
