import test from 'node:test';
import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium,type Page} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {ProductionSettings} from '../src/shared/production-types';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
let bundle:Promise<Awaited<ReturnType<typeof build>>>|undefined;
async function fixture(t:test.TestContext){
 const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
 if(!await access(executablePath).then(()=>true,()=>false)){t.skip('Local Chromium is not installed');return null;}
 bundle??=build({entryPoints:[path.join(root,'tests/fixtures/creative-workspace-browser.tsx')],bundle:true,write:false,format:'iife',outfile:'/tmp/desktop-ui-test.js',jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'},logLevel:'silent'});
 const files=(await bundle).outputFiles!;
 const browser=await chromium.launch({headless:true,executablePath});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1097,height:865}});page.setDefaultTimeout(6000);
 await page.route('**/*',async route=>{const url=new URL(route.request().url());const file=files.find(f=>url.pathname.endsWith(path.basename(f.path)));
  await route.fulfill(file?{body:file.text,contentType:file.path.endsWith('.css')?'text/css':'application/javascript'}:url.pathname==='/'?{body:'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="/desktop-ui-test.css"></head><body><div id="root"></div><script src="/desktop-ui-test.js"></script></body></html>',contentType:'text/html'}:{status:404,body:''});});
 return page;
}
const goto=(page:Page,query='script&resultScript&codex')=>page.goto('http://localhost/?'+query);
/**
 * 打开侧边导航。
 *
 * The trigger hides itself (`opacity:0; pointer-events:none`) once the sidebar is
 * open, so a plain click only works while the sidebar is closed. Clicking the
 * trigger again while it is still open is a no-op that the browser never
 * dispatches, which used to time out whenever the machine was busy. Waiting for
 * the trigger's `aria-expanded` to settle makes the helper independent of how
 * fast the previous transition finished.
 */
const drawer=async(page:Page)=>{
 const trigger=page.getByRole('button',{name:'打开导航',exact:true});
 const expanded=await trigger.getAttribute('aria-expanded');
 if(expanded==='false')await trigger.click();
 await page.locator('.app-sidebar.is-open').waitFor({state:'visible'});
};

test('独立制作任务窗口按需分页，不读对话状态或项目下拉列表',{timeout:30000},async t=>{
 const page=await fixture(t);if(!page)return;
 await goto(page,'tasks&fixedTaskWindow');
 const center=page.getByRole('region',{name:'全部制作任务'});
 await center.locator('.task-center-results[aria-busy=false]').waitFor();
 await center.getByRole('group',{name:'任务状态'}).locator('[data-filter=all]').click();
 await center.locator('.task-center-results[aria-busy=false]').waitFor();
 const commands=await page.evaluate(()=>JSON.parse(document.documentElement.dataset.taskCommands||'[]') as string[]);
 assert.equal(commands.filter(action=>action==='tasks.list').length,2);
 assert.equal(commands.some(action=>action==='assistant.status'||action==='projects.options'),false);
});

test('production controls stay outside the Codex launcher lane in small and full desktop windows',{timeout:30000},async t=>{
 const page=await fixture(t);if(!page)return;
 for(const viewport of [{width:960,height:680},{width:1380,height:920}]){
  await page.setViewportSize(viewport);await goto(page);const adopt=page.locator('.script-inspector-bottom button').first();await adopt.waitFor();
  for(const scroll of [false,true]){
   if(scroll)await adopt.scrollIntoViewIfNeeded();
   const button=await adopt.boundingBox(),launcher=await page.locator('.codex-launch').boundingBox();assert.ok(button&&launcher);assert.ok(button.x+button.width+8<=launcher.x,'launcher needs a separate horizontal lane even while scrolled');
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 }
 await goto(page,'script&assets');await page.getByRole('button',{name:/^资产，/}).click();
 await page.locator('.asset-empty-window').waitFor();const empty=await page.locator('.asset-empty-window').boundingBox(),next=await page.getByRole('button',{name:'进入方案选择',exact:true}).boundingBox();assert.ok(empty&&next);assert.ok(empty.height<=170);assert.ok(next.y-(empty.y+empty.height)<70,'creation and continuation should stay near one another');
 assert.equal(await page.getByRole('button',{name:'添加角色',exact:true}).count(),1);
});

test('movie overlay closes for sidebar home, project and module navigation; Codex follows workspace with isolated drafts',{timeout:60000},async t=>{
 const page=await fixture(t);if(!page)return;
 await goto(page);await drawer(page);await page.getByRole('navigation',{name:'主要导航'}).getByRole('button',{name:'返回主页'}).click();
 const movie=page.getByRole('dialog',{name:'影片检索',exact:true});
 await page.getByRole('button',{name:'影片检索',exact:true}).click();await movie.waitFor();await drawer(page);await page.getByRole('navigation',{name:'主要导航'}).getByRole('button',{name:'返回主页'}).click();await movie.waitFor({state:'detached'});await page.getByText('继续创作',{exact:true}).waitFor();
 await page.evaluate(()=>{
  const call=window.studio.call.bind(window.studio);
  window.studio.call=((method:string,payload:unknown)=>{
   if(method==='movies.prepare'){
    if(!document.documentElement.hasAttribute('data-movie-fixture-ready'))return Promise.reject(Error('测试连接失败'));
    return Promise.resolve({url:'http://movie.fixture.invalid/',local:false});
   }
   return call(method as never,payload as never);
  }) as typeof window.studio.call;
 });
 await page.getByRole('button',{name:'影片检索',exact:true}).click();await movie.waitFor();
 const retry=movie.getByRole('button',{name:'重试',exact:true});await retry.waitFor();
 assert.equal(await movie.getByRole('button',{name:'刷新影片检索',exact:true}).count(),0);
 await page.evaluate(()=>document.documentElement.setAttribute('data-movie-fixture-ready',''));
 await retry.click();await movie.getByRole('button',{name:'刷新影片检索',exact:true}).waitFor();
 await drawer(page);await page.locator('[data-open-project]').filter({hasText:'雨夜来信'}).click();await movie.waitFor({state:'detached'});
 await page.getByRole('button',{name:'打开 Codex 对话',exact:true}).click();const dock=page.getByRole('dialog',{name:'Codex 对话'});const input=dock.getByRole('textbox',{name:'对话内容'});await input.fill('雨夜的草稿');assert.equal(await dock.getByRole('combobox').count(),0);
 await drawer(page);await page.locator('[data-open-project]').filter({hasText:'夏日便利店'}).click();await page.getByRole('button',{name:'打开 Codex 对话',exact:true}).click();await input.waitFor();assert.equal(await input.inputValue(),'');await input.fill('夏日的草稿');
 await drawer(page);await page.locator('[data-open-project]').filter({hasText:'雨夜来信'}).click();await page.getByRole('button',{name:'打开 Codex 对话',exact:true}).click();await input.waitFor();assert.equal(await input.inputValue(),'雨夜的草稿');
 for(const route of ['任务中心','风格资产','团队资料库','设置']){await drawer(page);await page.getByRole('navigation',{name:'主要导航'}).getByRole('button',{name:'返回主页'}).click();await page.getByRole('button',{name:'影片检索',exact:true}).click();await movie.waitFor();await drawer(page);await page.locator('.app-sidebar').getByRole('button',{name:route,exact:true}).click();await movie.waitFor({state:'detached'});assert.equal(await page.locator('.app-nav-item[aria-current=page]').getAttribute('aria-label'),route);}
});

test('Codex 使用工作台的文字模型，聊天内保存后设置页立即读取同一份配置', {timeout:30000},async t=>{
 const page=await fixture(t);if(!page)return;
 await goto(page);
 const settingsPage=page.locator('.settings-page'),modelPanel=settingsPage.locator('[data-settings-panel="model"]'),leftNav=page.locator('.app-sidebar');
 await drawer(page);await leftNav.getByRole('button',{name:'设置',exact:true}).click();
 const scrollbar=await settingsPage.locator('.settings-content').evaluate(node=>({
  width:getComputedStyle(node,'::-webkit-scrollbar').width,
  corner:getComputedStyle(node,'::-webkit-scrollbar-thumb').borderRadius,
  color:getComputedStyle(node).scrollbarColor,
 }));
 assert.deepEqual(scrollbar,{width:'10px',corner:'0px',color:'auto'});
 await modelPanel.getByLabel('接口地址').fill('https://model.fixture.invalid/v1');
 await modelPanel.getByLabel('模型名称').fill('original-model');
 await modelPanel.locator('.settings-key-field input').fill('browser-fixture');
 await settingsPage.getByRole('button',{name:'保存设置'}).click();
 await settingsPage.getByRole('button',{name:'测试文字',exact:true}).waitFor();
 await page.locator('.workspace-return').click();
 await page.getByRole('button',{name:'打开 Codex 对话'}).click();
 const dock=page.getByRole('dialog',{name:'Codex 对话'});
 await dock.getByRole('button',{name:'文字模型设置'}).click();
 const form=dock.getByRole('form',{name:'文字模型设置'});
 assert.equal(await form.getByLabel('接口地址').inputValue(),'https://model.fixture.invalid/v1');
 assert.equal(await form.getByLabel('模型名称').inputValue(),'original-model');
 assert.equal(await form.getByLabel('API Key').inputValue(),'');
 await form.getByLabel('模型名称').fill('revised-model');
 await form.getByRole('button',{name:'保存',exact:true}).click();
 await dock.getByRole('textbox',{name:'对话内容'}).waitFor();
 await drawer(page);await leftNav.getByRole('button',{name:'设置',exact:true}).click();
 assert.equal(await modelPanel.getByLabel('模型名称').inputValue(),'revised-model');
 assert.equal(await settingsPage.getByRole('button',{name:'保存设置'}).isDisabled(),true);
});
// The research screen must also work before a model is connected. All IPC remains mocked.
test('research missing configuration stays usable; sampling commits explicitly; style files keep edit/save actions',{timeout:30000},async t=>{
 const page=await fixture(t);if(!page)return;const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await goto(page);await drawer(page);
 assert.equal(await page.locator('.app-sidebar').getByRole('button',{name:'风格研究',exact:true}).count(),0);
 await page.locator('.app-sidebar').getByRole('button',{name:'风格资产',exact:true}).click();
 const create=page.getByRole('button',{name:'新建风格资产',exact:true});
 await create.click();await page.getByLabel('需求与素材链接').fill('雨夜光线研究');assert.equal(await page.getByRole('button',{name:'开始研究',exact:true}).isDisabled(),true);
 await page.getByRole('button',{name:'返回风格资产',exact:true}).click();await create.click();
 assert.equal(await page.getByLabel('需求与素材链接').inputValue(),'雨夜光线研究');
 await page.getByRole('button',{name:'视频采样',exact:true}).click();const dialog=page.getByRole('dialog',{name:'视频采样',exact:true});await dialog.getByLabel('每份视频最多抽取（帧）').fill('120');await dialog.getByRole('button',{name:'取消',exact:true}).click();await page.getByRole('button',{name:'视频采样',exact:true}).click();assert.equal(await dialog.getByLabel('每份视频最多抽取（帧）').inputValue(),'60');await dialog.getByLabel('每份视频最多抽取（帧）').fill('120');await dialog.getByRole('button',{name:'保存',exact:true}).click();await page.getByText('30 秒间隔 · 120 帧',{exact:true}).waitFor();
 await drawer(page);await page.locator('.app-sidebar').getByRole('button',{name:'风格资产',exact:true}).click();await page.getByRole('button',{name:'打开风格资产「雨夜摄影」',exact:true}).click();const editor=page.getByRole('textbox',{name:'编辑 SKILL.md',exact:true});await editor.waitFor();await editor.fill('修改后的风格笔记');await page.getByRole('button',{name:'保存新版本',exact:true}).click();await page.getByText('v1.0.1',{exact:true}).waitFor();assert.equal(await editor.inputValue(),'修改后的风格笔记');await page.locator('.style-more summary').click();await page.getByRole('button',{name:'导出安装包',exact:true}).waitFor();await page.locator('.style-more summary').press('Escape');assert.equal(await page.getByRole('button',{name:'导出安装包',exact:true}).isVisible(),false);assert.deepEqual(errors,[]);
});

test('settings retain category drafts, validate hidden fields, and preserve model and generation service saves',{timeout:30000},async t=>{
 const page=await fixture(t);if(!page)return;const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await goto(page);await drawer(page);await page.locator('.app-sidebar').getByRole('button',{name:'设置',exact:true}).click();
 const desk=page.locator('.settings-desk'),tab=(name:string)=>desk.getByRole('tab',{name,exact:true});
 await desk.getByRole('tabpanel',{name:'文字模型',exact:true}).waitFor();assert.equal(await desk.getByRole('button',{name:'测试文字',exact:true}).isDisabled(),true);
 await page.setViewportSize({width:960,height:680});const panel=await desk.locator('.settings-workspace').boundingBox();assert.ok(panel&&panel.y+panel.height<680);
 await desk.getByLabel('接口地址',{exact:true}).fill('invalid-url');await desk.getByRole('textbox',{name:'模型名称',exact:true}).fill('preview-model');await desk.getByLabel('API Key',{exact:true}).fill('fixture-only');
 await tab('存储与署名').click();await desk.getByLabel('作者署名',{exact:true}).fill('预览作者');await desk.getByRole('button',{name:'保存设置',exact:true}).click();
 await desk.getByRole('tabpanel',{name:'文字模型',exact:true}).waitFor();assert.equal(await desk.getByLabel('接口地址',{exact:true}).inputValue(),'invalid-url');assert.equal(await desk.getByLabel('API Key',{exact:true}).inputValue(),'fixture-only');
 await desk.getByLabel('接口地址',{exact:true}).fill('https://example.invalid/v1');await desk.getByRole('button',{name:'显示密钥',exact:true}).click();assert.equal(await desk.getByLabel('API Key',{exact:true}).getAttribute('type'),'text');await desk.getByRole('button',{name:'隐藏密钥',exact:true}).click();
 await desk.locator('.settings-request-limits>summary').click();
 await desk.getByLabel('创作等待时间（分钟）',{exact:true}).fill('45');await desk.getByLabel('单次参考图片上限（张）',{exact:true}).fill('64');await desk.getByLabel('单次参考图片总量（MiB）',{exact:true}).fill('0');
 await desk.locator('.settings-request-limits>summary').click();await tab('存储与署名').click();await desk.getByRole('button',{name:'保存设置',exact:true}).click();
 await desk.getByRole('tabpanel',{name:'文字模型',exact:true}).waitFor();assert.equal(await desk.locator('.settings-request-limits').getAttribute('open'),'');assert.equal(await desk.getByLabel('API Key',{exact:true}).inputValue(),'fixture-only');
 await desk.getByLabel('单次参考图片总量（MiB）',{exact:true}).fill('64');
 await desk.getByRole('button',{name:'保存设置',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.settings-dirty'));assert.equal(await desk.getByLabel('API Key',{exact:true}).inputValue(),'');await desk.getByRole('button',{name:'测试文字',exact:true}).click();await desk.getByText('文字 · 通过',{exact:true}).waitFor();
 assert.equal(await desk.getByLabel('创作等待时间（分钟）',{exact:true}).inputValue(),'45');assert.equal(await desk.getByLabel('单次参考图片上限（张）',{exact:true}).inputValue(),'64');assert.equal(await desk.getByLabel('单次参考图片总量（MiB）',{exact:true}).inputValue(),'64');
 await tab('文字模型').focus();await page.keyboard.press('ArrowDown');await desk.getByRole('tabpanel',{name:'生成服务',exact:true}).waitFor();
 await desk.locator('.production-service-settings>summary').filter({hasText:'图片生成'}).click();await desk.getByLabel('图片 API 地址',{exact:true}).fill('https://images.invalid/v1');await tab('存储与署名').click();assert.equal(await desk.getByLabel('作者署名',{exact:true}).inputValue(),'预览作者');await tab('生成服务').click();assert.equal(await desk.getByLabel('图片 API 地址',{exact:true}).inputValue(),'https://images.invalid/v1'); await desk.getByRole('button',{name:'保存服务设置',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.settings-dirty'));
 await tab('运行环境').click();await desk.getByRole('button',{name:'重新检查',exact:true}).click();await desk.getByText('FFmpeg',{exact:true}).waitFor();assert.deepEqual(errors,[]);
});

test('设置显示后台 NAS 搜寻和运行环境安装，保留手动输入的共享目录',{timeout:30000},async t=>{
 const page=await fixture(t);if(!page)return;const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await goto(page,'startupSetup');await drawer(page);await page.locator('.app-sidebar').getByRole('button',{name:'设置',exact:true}).click();
 const desk=page.locator('.settings-desk'),tab=(name:string)=>desk.getByRole('tab',{name,exact:true});
 await tab('存储与署名').click();
 const storage=desk.getByRole('tabpanel',{name:'存储与署名',exact:true}),connection=storage.locator('.settings-nas-status');
 await connection.getByText('请选择团队库',{exact:true}).waitFor();
 await storage.getByText('发现的服务器',{exact:true}).click();
 await storage.getByText('影像库',{exact:true}).waitFor();
 const recheck=storage.getByRole('button',{name:'重新搜寻 NAS',exact:true});
 await recheck.click();
 await connection.getByText('正在搜寻 NAS',{exact:true}).waitFor();
 assert.equal(await recheck.isDisabled(),true);
 await storage.getByText('手动输入路径',{exact:true}).click();
 const nasInput=storage.getByRole('textbox',{name:'手动输入 NAS 路径',exact:true});
 await nasInput.fill('/Volumes/手动选择');
 await page.evaluate(()=>window.dispatchEvent(new Event('preview-nas-found')));
 await connection.getByText('NAS 已连接',{exact:true}).waitFor();
 assert.equal(await nasInput.inputValue(),'/Volumes/手动选择');
 await nasInput.fill('/Volumes/影像组');
 await page.waitForFunction(()=>!document.querySelector('.settings-dirty'));
 await storage.getByRole('textbox',{name:'作者署名',exact:true}).fill('预览作者');
 await desk.getByRole('button',{name:'保存设置',exact:true}).click();
 await page.waitForFunction(()=>!document.querySelector('.settings-dirty'));
 assert.equal(await nasInput.inputValue(),'/Volumes/影像组');

 await tab('运行环境').click();
 const runtime=desk.getByRole('tabpanel',{name:'运行环境',exact:true});
 const recheckRuntime=runtime.getByRole('button',{name:'重新检查',exact:true});
 await runtime.getByRole('status').getByText('正在后台安装工具',{exact:true}).waitFor();
 assert.equal(await recheckRuntime.isDisabled(),true);
 assert.equal(await page.getByRole('dialog').count(),0);
 await tab('文字模型').click();
 await desk.getByRole('tabpanel',{name:'文字模型',exact:true}).waitFor();
 await tab('运行环境').click();
 await runtime.getByText('安装中',{exact:true}).waitFor();
 await page.evaluate(()=>window.dispatchEvent(new Event('preview-runtime-ready')));
 await runtime.getByText('安装中',{exact:true}).waitFor({state:'hidden'});
 assert.equal(await recheckRuntime.isEnabled(),true);
 await recheckRuntime.click();
 await runtime.getByText('就绪',{exact:true}).nth(1).waitFor();
 assert.deepEqual(errors,[]);
});

test('生成服务保存后回填服务端归一化的地址，尾随空格不再留下假性未保存状态',{timeout:30000},async t=>{
 const page=await fixture(t);if(!page)return;const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
 await goto(page);await drawer(page);await page.locator('.app-sidebar').getByRole('button',{name:'设置',exact:true}).click();
 const desk=page.locator('.settings-desk'),tab=(name:string)=>desk.getByRole('tab',{name,exact:true});
 await desk.getByRole('tabpanel',{name:'文字模型',exact:true}).waitFor();
 await tab('生成服务').click();await desk.getByRole('tabpanel',{name:'生成服务',exact:true}).waitFor();
 await desk.locator('.production-service-settings>summary').filter({hasText:'图片生成'}).click();
 const address=desk.getByLabel('图片 API 地址',{exact:true});
 await address.fill('https://images.invalid/v1  ');
 // 注意：页眉里的 "设置" + "未保存" 拼起来也是 "设置未保存"，必须精确到面板内的标记。
 const unsaved=desk.locator('.production-config-unsaved');
 assert.equal(await unsaved.count(),1,'输入尾随空格后应标记未保存');
 await desk.getByRole('button',{name:'保存服务设置',exact:true}).click();
 // 服务端会 trim 地址；草稿必须跟着回填，"设置未保存"提示要消失。
 await page.waitForFunction(()=>!document.querySelector('.settings-dirty'),undefined,{timeout:6000});
 assert.equal(await unsaved.count(),0,'保存成功后不能继续显示未保存');
 assert.equal(await address.inputValue(),'https://images.invalid/v1','地址应回填为服务端归一化后的值');
 assert.equal(await desk.getByRole('button',{name:'保存服务设置',exact:true}).count(),0,'没有差异时不应再提供保存入口');
 assert.deepEqual(errors,[]);
});

test('视频复看 Codex 独立保存模型、推理强度和密钥来源',{timeout:30000},async t=>{
 const page=await fixture(t);if(!page)return;
 await goto(page);await drawer(page);
 await page.locator('.app-sidebar').getByRole('button',{name:'设置',exact:true}).click();
 const desk=page.locator('.settings-desk');
 await desk.getByRole('tab',{name:'生成服务',exact:true}).click();
 await desk.locator('summary').filter({hasText:'视频复看 Codex'}).click();
 const model=desk.getByLabel('Codex 模型',{exact:true}), strength=desk.getByLabel('推理强度',{exact:true});
 const source=desk.getByLabel('密钥来源',{exact:true}), endpoint=desk.getByLabel('Codex 服务地址',{exact:true});
 const key=desk.getByLabel('Codex 专用密钥',{exact:true});
 assert.equal(await model.inputValue(),'gpt-6.2-astra');
 assert.equal(await strength.inputValue(),'high');
 assert.equal(await source.inputValue(),'teamo-image');
 assert.equal(await key.count(),0);
 const before=await page.evaluate(()=>window.studio.call('production.call',{action:'settings.get',payload:{}}) as Promise<ProductionSettings>);
 await source.selectOption('dedicated');await endpoint.fill('https://review.example/v1');
 await model.fill('review-fixture-model');await strength.selectOption('medium');
 assert.equal(await key.getAttribute('type'),'password');
 await key.fill('mock-local-secret');await desk.getByRole('button',{name:'保存服务设置',exact:true}).click();
 await desk.locator('.production-config-unsaved').waitFor({state:'hidden'});
 const after=await page.evaluate(()=>window.studio.call('production.call',{action:'settings.get',payload:{}}) as Promise<ProductionSettings>);
 assert.deepEqual(after.videoCodex,{baseUrl:'https://review.example/v1',model:'review-fixture-model',reasoningEffort:'medium',keySource:'dedicated',hasKey:true});
 assert.equal(await page.locator('html').getAttribute('data-video-codex-save-sections'),'videoCodex');
 assert.deepEqual(after.image,before.image);assert.deepEqual(after.video,before.video);
 assert.equal(await key.inputValue(),'');
 assert.equal(await key.getAttribute('placeholder'),'留空保留已保存的密钥');
 await source.selectOption('teamo-image');
 assert.equal(await endpoint.inputValue(),'https://api.teamorouter.com/v1');
 assert.equal(await key.count(),0);
});

test('TeamoRouter 设置可在两个 Sunburst 型号之间切换并保存',{timeout:30000},async t=>{
 const page=await fixture(t);
 if(!page)return;
 await goto(page);
 await drawer(page);
 await page.locator('.app-sidebar').getByRole('button',{name:'设置',exact:true}).click();
 const desk=page.locator('.settings-desk');
 await desk.getByRole('tab',{name:'生成服务',exact:true}).click();
 await desk.locator('.production-service-settings>summary').filter({hasText:'图片生成'}).click();
 await desk.getByRole('combobox',{name:/^图片服务/}).selectOption('teamorouter');
 await desk.getByLabel('API 密钥',{exact:true}).fill('fixture-teamo-key');
 const modelSelect=desk.getByRole('combobox',{name:/^模型名称/});
 for(const model of ['gpt-image-2.5-sunburst','gpt-image-2.6-sunburst-4k-upscale']){
  await modelSelect.selectOption(model);
  await desk.getByRole('button',{name:'保存服务设置',exact:true}).click();
  await desk.locator('.production-config-unsaved').waitFor({state:'hidden'});
  const saved:ProductionSettings=await page.evaluate(async()=>await window.studio.call('production.call',{action:'settings.get',payload:{}}) as ProductionSettings);
  assert.equal(saved.image.provider,'teamorouter');
  assert.equal(saved.image.model,model);
  assert.equal(await modelSelect.inputValue(),model);
 }
});
