import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium,type Page} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/program-background-wait-browser';

async function fixture(t:test.TestContext,instant=false){
 const name='program-background-wait-browser';
 const bundle=await build({entryPoints:[`tests/fixtures/${name}.tsx`],bundle:true,write:false,format:'iife',outfile:`work/${name}.js`,jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'},logLevel:'silent'});
 const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1097,height:865}});page.setDefaultTimeout(8000);
 await page.route('**/*',route=>{const url=new URL(route.request().url()),file=bundle.outputFiles!.find(item=>url.pathname.endsWith(path.basename(item.path)));return route.fulfill(file?{body:file.text,contentType:file.path.endsWith('.css')?'text/css':'application/javascript'}:url.pathname==='/'?{contentType:'text/html',body:`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/${name}.css"></head><body><div id="root"></div><script src="/${name}.js"></script></body></html>`}:{status:404,body:''});});
 await page.goto('http://localhost/?script&assets&codex'+(instant?'&instantProgram':''));
 await page.getByRole('button',{name:'方案选择',exact:true}).click();
 assert.equal(await page.locator('.is-program-heading .production-meadow').count(),1,'制作方案动画应放在标题旁');
 assert.equal(await page.locator('.production-root > div > .production-meadow').count(),0,'制作方案不应再单独放底部动画');
 await page.getByRole('button',{name:'生成制作方案',exact:true}).click();
 await page.getByRole('dialog',{name:instant?'正在生成制作方案':'正在准备制作方案',exact:true}).waitFor();
 return page;
}
async function navigate(page:Page,name:string){await page.getByRole('button',{name:'打开导航',exact:true}).click();await page.locator('.app-sidebar').getByRole('button',{name,exact:true}).click();}
async function release(page:Page){await page.evaluate(()=>window.__programWait.releaseSubmission());await page.waitForFunction(()=>Array.from(document.querySelectorAll('.post-status')).some(node=>node.textContent?.includes('正在生成制作方案')));}
const planningChip=(page:Page)=>page.locator('.post-status,.post-status-option').filter({hasText:'正在生成制作方案'});

test('真实异步制作方案提交后跨模块保留一个等待入口，返回不重弹、不重复提交，后台完成会消失',{timeout:60000},async t=>{
 const page=await fixture(t),errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
 const projectTitle=await page.locator('.production-heading h1').innerText();
 // A durable FramePromptTask exists while the submission is still pending. It must not add a second host.
 await page.waitForFunction(()=>window.__programWait.frameReads()>=2);
 assert.equal(await page.locator('.post-window').count(),1);
 assert.equal(await page.locator('.post-status-stack').count(),0);
 await page.getByRole('button',{name:'收起等待窗口'}).click();
 await release(page);
 assert.equal(await page.locator('.post-window[open]').count(),0);
 await planningChip(page).evaluate(node=>node.setAttribute('data-retained','true'));
 for(const destination of ['任务中心','设置']){
  await navigate(page,destination);await planningChip(page).waitFor();
  assert.equal(await page.locator('.post-status-stack').count(),1);
  assert.equal(await planningChip(page).getAttribute('data-retained'),'true','仅切模块不应重建等待入口');
  assert.equal(await planningChip(page).locator('small').innerText(),projectTitle,'项目外的任务提示需标明来源项目');
  await page.locator('.workspace-return').click();
  assert.equal(await page.locator('.frame-main:visible').getAttribute('data-stage'),'prompts');
  assert.equal(await page.locator('.post-window[open]').count(),0,'返回工作位置不应重新弹出等待窗');
 }
 await navigate(page,'任务中心');
 await planningChip(page).click();await page.getByRole('dialog',{name:'正在生成制作方案',exact:true}).waitFor();
 await page.locator('.post-scene[data-motion=text]').waitFor();
 await page.waitForFunction(()=>Boolean(document.querySelector('.post-scene canvas:not([hidden]), .post-scene .generation-motion-fallback')));
 await page.getByRole('button',{name:'收起等待窗口'}).click();
 await mkdir('work/acceptance',{recursive:true});await page.screenshot({path:'work/acceptance/program-background-wait.png'});
 const reads=await page.evaluate(()=>window.__programWait.frameReads());
 const activityReads=await page.evaluate(()=>window.__programWait.activityReads());
 await page.evaluate(()=>window.__programWait.finish('completed'));
 await planningChip(page).waitFor({state:'detached'});
 assert.equal(await page.evaluate(()=>window.__programWait.frameReads()),reads,'隐藏的工作区不读取完整制作状态');
 assert.ok(await page.evaluate(()=>window.__programWait.activityReads())>activityReads,'没有完成事件时，全局轻量活动仍应轮询真实状态');
 assert.equal(await page.locator('.post-status-stack').count(),0);
 await page.locator('.workspace-return').click();await page.getByText('走廊来信',{exact:true}).first().waitFor();
 await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:'work/acceptance/program-heading-meadow.png'});
 const footer=page.locator('.frame-main[data-stage="prompts"]>.frame-stage-footer');
 assert.equal(await footer.locator('strong,p,details').count(),0,'制作方案底部只留下一步，不复述核对说明');
 assert.deepEqual(await footer.evaluate(node=>{const style=getComputedStyle(node);return [style.borderTopWidth,style.paddingTop,style.paddingBottom];}),['0px','0px','0px']);
 const next=footer.getByRole('button',{name:'进入视频生成',exact:true});assert.equal(await next.isEnabled(),true);
 await footer.scrollIntoViewIfNeeded();await page.screenshot({path:'work/acceptance/program-footer-simplified.png'});
 await next.click();await page.waitForFunction(()=>document.querySelector('.frame-main[data-stage="video"]'));
 assert.equal(await page.evaluate(()=>window.__programWait.calls.filter(c=>c.action==='frame.program.generate').length),1);
 assert.deepEqual(errors,[]);
});

test('制作方案和图片共用等待列表，切回已完成阶段仍常驻，失败时仅移除结束的任务',{timeout:45000},async t=>{
 const page=await fixture(t);await page.getByRole('button',{name:'收起等待窗口'}).click();await release(page);
 await page.evaluate(()=>window.__programWait.image(true));
 await page.locator('.post-status').hover();
 await page.locator('.post-status,.post-status-option').filter({hasText:'图片生成中'}).waitFor();
 assert.equal(await page.locator('.post-status-stack').count(),1,'多类型任务应合并为同一列表');assert.equal(await page.locator('.post-status').count(),1);assert.equal(await page.locator('.post-status-stack').getAttribute('data-count'),'2',JSON.stringify(await page.locator('.post-status,.post-status-option').allTextContents()));
 await page.getByRole('button',{name:'资产，已完成',exact:true}).click();await page.locator('.post-status').hover();await planningChip(page).waitFor();
 await navigate(page,'任务中心');await page.locator('.post-status').hover();await planningChip(page).waitFor();
 await page.evaluate(()=>window.__programWait.finish('failed'));await planningChip(page).waitFor({state:'detached'});
 assert.equal(await page.locator('.post-status').filter({hasText:'图片生成中'}).count(),1,'方案失败不影响仍在生成的图片');
 await page.evaluate(()=>window.__programWait.image(false));await page.locator('.post-status-stack').waitFor({state:'detached'});
 await page.locator('.workspace-return').click();await page.getByRole('button',{name:'方案选择',exact:true}).click();
 await page.getByRole('button',{name:'继续未完成部分',exact:true}).waitFor();
 assert.equal(await page.evaluate(()=>window.__programWait.calls.filter(c=>c.action==='frame.program.generate').length),1);
});


test('切换项目会清理旧工作区上报，重新进入时按真实状态恢复，不留下幽灵等待',{timeout:45000},async t=>{
 const page=await fixture(t);await page.getByRole('button',{name:'收起等待窗口'}).click();await release(page);
 await page.getByRole('button',{name:'打开导航',exact:true}).click();
 await page.locator('#workspace-project-navigation').getByRole('button',{name:'夏日便利店',exact:true}).click();
 await planningChip(page).waitFor({state:'detached'});
 await page.getByRole('button',{name:'打开导航',exact:true}).click();
 await page.locator('#workspace-project-navigation').getByRole('button',{name:'雨夜来信',exact:true}).click();
 await planningChip(page).waitFor();
 assert.equal(await page.locator('.post-window[open]').count(),0,'重新读取运行中的任务仅恢复常驻入口');
 await page.evaluate(()=>window.__programWait.finish('interrupted'));await planningChip(page).waitFor({state:'detached'});
 assert.equal(await page.evaluate(()=>window.__programWait.calls.filter(c=>c.action==='frame.program.generate').length),1);
});


test('异步提交立即返回仍打开初次等待动画，收起后跨页不重新弹出',{timeout:30000},async t=>{
 const page=await fixture(t,true);
 assert.equal(await page.locator('.post-window:modal').count(),1);
 assert.equal(await page.locator('.post-status-stack').count(),0);
 await page.getByRole('button',{name:'收起等待窗口'}).click();await planningChip(page).waitFor();
 await navigate(page,'任务中心');await page.locator('.workspace-return').click();
 assert.equal(await page.locator('.post-window[open]').count(),0);
 assert.equal(await planningChip(page).count(),1);
 await page.evaluate(()=>window.__programWait.finish('completed'));await planningChip(page).waitFor({state:'detached'});
 assert.equal(await page.evaluate(()=>window.__programWait.calls.filter(c=>c.action==='frame.program.generate').length),1);
});
