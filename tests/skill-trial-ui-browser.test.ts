import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import path from 'node:path';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/skill-trial-ui-browser';
async function fixture(t: {after: (fn: () => Promise<void>) => void}) {
  const root = process.cwd(), executablePath = process.env.FRAME_TEST_CHROMIUM_EXECUTABLE || await findHeadlessShell(path.join(root, 'resources/openfilm/browsers')) || chromium.executablePath();
  const bundled = await build({entryPoints: [path.join(root, 'tests/fixtures/skill-trial-ui-browser.tsx')], bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', loader: {'.css': 'empty'}, define: {'process.env.NODE_ENV': '"development"'}, logLevel: 'silent'});
  const browser = await chromium.launch({headless: true, executablePath}); t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(5000); await page.route('**/*', route => route.abort());
  await page.route('http://localhost/**', route => route.fulfill({contentType: 'text/html', body: '<!doctype html><div id="root"></div>'})); await page.goto('http://localhost/'); await page.addScriptTag({content: bundled.outputFiles[0].text});
  await page.getByRole('textbox', {name: 'Skill 生成提示词', exact: true}).waitFor();
  await page.waitForFunction(() => (document.querySelector('[aria-label="Skill 生成提示词"]') as HTMLTextAreaElement)?.value === '默认AI提示词');
  return page;
}
test('真实React：只加载所选集完整事实，A验证返回不污染B，原请求仍在A历史',{timeout: 30000},async t => {
  const page = await fixture(t), prompt = page.getByRole('textbox', {name: 'Skill 生成提示词', exact: true});
  await page.getByText('本集可用的已采用资产 · 0 张已选', {exact: true}).click();
  await page.getByRole('checkbox', {name: '采用资产参考 已采用小虫'}).check();
  await prompt.fill('A的手动要求'); await page.getByRole('button', {name: '验证生图', exact: true}).click();
  const request = await page.evaluate(() => window.__trialUi.calls.find(call => call.action === 'skills.try')!.payload);
  assert.equal(request.projectId, 'episode-1'); assert.deepEqual(request.referenceAssetIds, ['character']); assert.match(String(request.projectContext), /结尾-episode-1/); assert.ok(String(request.requestKey).length > 10);
  await page.evaluate(() => window.__trialUi.open('B', 'episode-2')); await page.getByText('本次验证：电影 Skill B · v2.0.0').waitFor();
  await page.evaluate(() => window.__trialUi.finish(0));
  await page.waitForFunction(() => !document.body.textContent?.includes('正在执行，请稍候'));
  assert.doesNotMatch(await page.locator('body').innerText(), /RESULT FOR A|实际 Skill A|历史摄影规则/);
  await page.evaluate(() => window.__trialUi.open('A', 'episode-1'));
  await page.getByText('本次会话的请求记录 · 1', {exact: true}).click();
  await page.getByRole('combobox', {name: '试用请求历史'}).selectOption(String(request.requestKey));
  assert.match(await page.getByRole('region', {name: '所选试用请求结果'}).innerText(), /RESULT FOR A|电影 Skill A/);
  const calls = await page.evaluate(() => window.__trialUi.calls);
  assert.ok(calls.some(call => call.action === 'workbench.shell' && call.payload.selectedProjectId === 'episode-2'));
  assert.ok(calls.some(call => call.action === 'workbench.project' && call.payload.projectId === 'episode-2'));
  assert.equal(calls.some(call => call.action === 'state' || call.action === 'skills.bind' || call.action === 'assets.adopt'), false);
});
test('真实React：旧提示词请求不能覆盖手改或替换参考图后的编辑',{timeout: 30000},async t => {
  const page = await fixture(t), prompt = page.getByRole('textbox', {name: 'Skill 生成提示词', exact: true});
  await page.evaluate(() => window.__trialUi.holdPrompt());
  await page.getByRole('button', {name: '根据当前描述重新生成提示词'}).click();
  await prompt.fill('保留我的修改'); await page.getByRole('button', {name: '上传参考图'}).click();
  await page.evaluate(() => window.__trialUi.finishPrompt());
  await page.waitForFunction(() => !document.querySelector('button[aria-label="根据当前描述重新生成提示词"]')?.hasAttribute('disabled'));
  assert.equal(await prompt.inputValue(), '保留我的修改');
  assert.match(await page.locator('body').innerText(), /reference-new.png/);
  assert.equal(await page.getByRole('button', {name: '验证生图', exact: true}).isEnabled(), false);
  await prompt.fill('基于新参考图确认的要求'); assert.equal(await page.getByRole('button', {name: '验证生图', exact: true}).isEnabled(), true);
});
test('真实React：历史任务显示实际来源，unknown先查询核对再重试',{timeout: 30000},async t => {
  const page = await fixture(t), history = page.getByRole('region', {name: '已保存的验证图片任务'});
  await history.getByRole('button', {name: /已完成 · 历史摄影规则/}).click();
  let task = history.getByRole('article', {name: '所选验证图片任务'});
  assert.match(await task.innerText(), /历史摄影规则 · v0.8.0 · 旧项目 旧集/);
  await task.getByText('实际提交提示词', {exact: true}).click(); assert.match(await task.innerText(), /历史实际提示词 ONLY OLD/); assert.doesNotMatch(await task.innerText(), /电影 Skill A|v2.0.0/);
  await history.getByRole('button', {name: /提交结果待核对 · 本次摄影规则/}).click();
  assert.equal(await task.getByRole('button', {name: '按本次记录重试'}).count(), 0);
  await task.getByRole('button', {name: '查询原任务'}).click();
  assert.equal(await task.getByRole('button', {name: '已核对：原请求失败'}).isEnabled(), false);
  await task.getByRole('textbox', {name: '核对依据'}).fill('服务端明确显示原请求失败');
  await task.getByRole('button', {name: '已核对：原请求失败'}).click();
  await task.getByRole('button', {name: '按本次记录重试'}).click();
  const calls = await page.evaluate(() => window.__trialUi.calls);
  assert.ok(calls.some(call => call.action === 'training.images.query' && call.payload.taskId === 'unknown-A'));
  assert.ok(calls.some(call => call.action === 'training.images.reconcile' && call.payload.resolution === 'failed' && call.payload.note === '服务端明确显示原请求失败'));
  assert.equal(calls.filter(call => call.action === 'skills.try').length, 0);
});

test('真实React：项目风格入口携当前分集去验证，不重新绑定或采用资产',{timeout: 30000},async t => {
  const page = await fixture(t);
  await page.evaluate(() => window.__trialUi.showReference());
  await page.getByText('已绑定 1.0.0 · 来源已冻结', {exact: true}).click();
  await page.getByRole('button', {name: '用此项目验证 Skill'}).click();
  await page.getByRole('combobox', {name: '关联项目'}).waitFor();
  assert.equal(await page.getByRole('combobox', {name: '关联项目'}).inputValue(), 'episode-2');
  assert.match(await page.locator('body').innerText(), /项目仍绑定 v1.0.0/);
  const calls = await page.evaluate(() => window.__trialUi.calls);
  assert.equal(calls.some(call => ['skills.bind', 'assets.adopt', 'skills.try'].includes(call.action)), false);
});

test('真实React：可导入核实到的原图片解决unknown，不提交新生成',{timeout: 30000},async t => {
  const page = await fixture(t), history = page.getByRole('region', {name: '已保存的验证图片任务'});
  await history.getByRole('button', {name: /提交结果待核对 · 本次摄影规则/}).click();
  const task = history.getByRole('article', {name: '所选验证图片任务'});
  await task.getByRole('textbox', {name: '核对依据'}).fill('已从服务端下载原请求结果');
  await task.getByRole('button', {name: '导入已核实的原结果'}).click();
  await task.getByRole('heading', {name: '已完成', exact: true}).waitFor();
  const calls = await page.evaluate(() => window.__trialUi.calls);
  assert.ok(calls.some(call => call.action === 'training.images.reconcile' && call.payload.resolution === 'completed' && call.payload.filePath === '/reference-new.png'));
  assert.equal(calls.some(call => call.action === 'skills.try' || call.action === 'training.images.retry'), false);
});

test('真实React：验证调用未返回时仍可取消尚未提交任务，unknown不提供该入口',{timeout: 30000},async t => {
  const page = await fixture(t), history = page.getByRole('region', {name: '已保存的验证图片任务'});
  await page.getByRole('textbox', {name: 'Skill 生成提示词', exact: true}).fill('等待提交的验证要求');
  await page.getByRole('button', {name: '验证生图', exact: true}).click();
  await page.evaluate(() => window.__trialUi.addLocalTask());
  await history.getByRole('button', {name: '刷新任务', exact: true}).click();
  await history.getByRole('button', {name: /正在准备 · 待提交摄影规则/}).click();
  const task = history.getByRole('article', {name: '所选验证图片任务'});
  assert.equal(await task.getByRole('button', {name: '取消未提交任务'}).isEnabled(), true);
  await task.getByRole('button', {name: '取消未提交任务'}).click();
  await task.getByRole('heading', {name: '已取消', exact: true}).waitFor();
  assert.equal(await task.getByRole('button', {name: '取消未提交任务'}).count(), 0);
  await history.getByRole('button', {name: /提交结果待核对 · 本次摄影规则/}).click();
  assert.equal(await task.getByRole('button', {name: '取消未提交任务'}).count(), 0);
  const calls = await page.evaluate(() => window.__trialUi.calls);
  assert.equal(calls.filter(call => call.action === 'training.images.cancel' && call.payload.taskId === 'local-A').length, 1);
  assert.equal(calls.filter(call => call.action === 'skills.try').length, 1);
});


test('真实React：当前请求保留原图核验错误与检查边界，不把原图可用显示为效果通过',{timeout: 30000},async t => {
  const page=await fixture(t), prompt=page.getByRole('textbox',{name:'Skill 生成提示词',exact:true});
  await prompt.fill('核对原图的验证要求');await page.getByRole('button',{name:'验证生图',exact:true}).click();
  await page.evaluate(()=>window.__trialUi.finish(0,{errors:['缺少已查看帧记录'],review:{inspectedFrameIds:[],limitations:'未核验动态'}}));
  const evidence=page.getByRole('region',{name:'原图核验结果'});
  await evidence.getByRole('heading',{name:'原图核验未通过'}).waitFor();
  assert.match(await evidence.innerText(),/缺少已查看帧记录/);assert.match(await evidence.innerText(),/未核验动态/);
  await prompt.fill('核对 F001 原图');await page.getByRole('button',{name:'验证生图',exact:true}).click();
  await page.evaluate(()=>window.__trialUi.finish(1,{errors:[],review:{inspectedFrameIds:['F001'],limitations:'只核验静态帧'}}));
  await evidence.getByRole('heading',{name:'原图可用 · 待人工复核'}).waitFor();
  assert.match(await evidence.innerText(),/F001/);assert.match(await evidence.innerText(),/只核验静态帧/);
  assert.doesNotMatch(await evidence.innerText(),/效果通过|缺少已查看帧记录/);
});

test('跨入口打开其他风格前保护文件草稿，取消后原文和原风格保持',{timeout:30000},async t=>{
 const page=await fixture(t);
 await page.getByRole('tab',{name:'资产文件',exact:true}).click();
 const editor=page.getByRole('textbox',{name:'编辑 SKILL.md',exact:true});await editor.waitFor();await editor.fill('A 未保存的文件草稿');
 const dismissed=new Promise<void>(resolve=>page.once('dialog',async dialog=>{await dialog.dismiss();resolve();}));
 await page.evaluate(()=>window.__trialUi.open('B','episode-2'));await dismissed;
 assert.equal(await editor.inputValue(),'A 未保存的文件草稿');
 assert.match(await page.locator('.style-detail-desk').innerText(),/电影 Skill A/);
 const accepted=new Promise<void>(resolve=>page.once('dialog',async dialog=>{await dialog.accept();resolve();}));
 await page.evaluate(()=>window.__trialUi.open('B','episode-2'));await accepted;
 await page.getByText('本次验证：电影 Skill B · v2.0.0').waitFor();
});
