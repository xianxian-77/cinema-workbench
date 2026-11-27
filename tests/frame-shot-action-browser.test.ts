import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium,type Page} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import {generationLabel} from '../src/renderer/production/GenerationWait';
import type {} from './fixtures/frame-shot-action-browser';

async function fixture(t:{after:(fn:()=>Promise<void>)=>void},width=1097,height=865){
  const root=process.cwd(),bundle=await build({entryPoints:[path.join(root,'tests/fixtures/frame-shot-action-browser.tsx')],bundle:true,write:false,outdir:'work/shot-action-bundle',format:'iife',platform:'browser',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width,height}});page.setDefaultTimeout(5000);const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>route.abort());
  await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
  for(const css of bundle.outputFiles.filter(file=>file.path.endsWith('.css')))await page.addStyleTag({content:css.text});
  await page.addStyleTag({content:'body{margin:0;background:#fcf2e6;overflow:auto}.shot-action-test-page{padding:24px;min-width:0;box-sizing:border-box}'});
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js'))!.text});
  await page.getByLabel('本镜动作',{exact:true}).waitFor();
  return {page,errors};
}
const edit=(page:Page)=>page.getByRole('button',{name:'修改当前镜头',exact:true});
const dialog=(page:Page)=>page.getByRole('dialog',{name:'修改当前镜头',exact:true});
const instruction=(page:Page)=>dialog(page).getByRole('textbox',{name:'镜头修改要求',exact:true});
const submit=(page:Page)=>dialog(page).getByRole('button',{name:'重新生成本镜',exact:true});
const navigation=(page:Page)=>page.getByRole('navigation',{name:'分场镜序',exact:true}).getByRole('button');

test('单镜修改携带采用镜头ID与action范围，成功后保持当前镜头与其他内容',{timeout:30000},async t=>{
  const {page,errors}=await fixture(t),before=await page.evaluate(()=>window.__shotActionTest.project());
  await navigation(page).nth(1).click();const source=await page.getByLabel('本镜原文',{exact:true}).innerText();
  await edit(page).focus();await page.keyboard.press('Enter');await dialog(page).waitFor();
  await instruction(page).fill('先停下，再回头看蛾子，保留其余内容');assert.deepEqual(await page.evaluate(()=>window.__shotActionTest.calls),[]);
  await submit(page).click();await page.waitForFunction(()=>window.__shotActionTest.pending());
  assert.deepEqual(await page.evaluate(()=>window.__shotActionTest.calls),[{action:'shots.refine',payload:{projectId:'shot-action-project',shotId:'shot-2',instruction:'先停下，再回头看蛾子，保留其余内容',scope:'action'}}]);
  assert.equal(await dialog(page).locator('footer button').last().isDisabled(),true,'请求处理中禁止重复提交');
  await page.keyboard.press('Enter');assert.equal((await page.evaluate(()=>window.__shotActionTest.calls)).length,1);
  await page.evaluate(()=>window.__shotActionTest.settle({actionText:'红虫先停住脚步，再慢慢回头看向蛾子。'}));await dialog(page).waitFor({state:'hidden'});
  await page.getByLabel('本镜动作',{exact:true}).filter({hasText:'红虫先停住脚步，再慢慢回头看向蛾子。'}).waitFor();
  assert.equal(await navigation(page).nth(1).getAttribute('aria-pressed'),'true');assert.equal(await page.getByLabel('本镜原文',{exact:true}).innerText(),source);
  const after=await page.evaluate(()=>window.__shotActionTest.project());assert.equal(after.script,before.script);assert.equal(after.shots[1].duration,before.shots[1].duration);assert.equal(after.shots[1].scriptSegment,before.shots[1].scriptSegment);assert.deepEqual(after.shots[0],before.shots[0]);assert.deepEqual(after.shots[2],before.shots[2]);assert.deepEqual(errors,[]);
});

test('关闭不提交并按镜头分别保留修改草稿',{timeout:30000},async t=>{
  const {page,errors}=await fixture(t);
  await edit(page).click();await instruction(page).fill('第一镜保留红虫，减慢抬头');await page.keyboard.press('Escape');await dialog(page).waitFor({state:'hidden'});
  await navigation(page).nth(1).click();await edit(page).click();assert.equal(await instruction(page).inputValue(),'');await instruction(page).fill('第二镜突出蛾子的反应');await page.keyboard.press('Escape');
  await navigation(page).nth(0).click();await edit(page).click();assert.equal(await instruction(page).inputValue(),'第一镜保留红虫，减慢抬头');await page.keyboard.press('Escape');
  await navigation(page).nth(1).click();await edit(page).click();assert.equal(await instruction(page).inputValue(),'第二镜突出蛾子的反应');assert.deepEqual(await page.evaluate(()=>window.__shotActionTest.calls),[]);assert.deepEqual(errors,[]);
});

test('修改要求必填，5000个Unicode字符可提交，超长原文保留并禁止提交',{timeout:30000},async t=>{
  const {page,errors}=await fixture(t);await edit(page).click();assert.equal(await submit(page).isDisabled(),true);
  await instruction(page).fill(' \n\t ');assert.equal(await submit(page).isDisabled(),true);
  const tooLong='𠮷'.repeat(5001);await instruction(page).fill(tooLong);assert.equal(await instruction(page).inputValue(),tooLong,'不能按UTF-16单位截断用户输入');assert.equal(await submit(page).isDisabled(),true);assert.equal(await instruction(page).getAttribute('aria-invalid'),'true');
  const limit='𠮷'.repeat(5000);await instruction(page).fill(limit);assert.equal(await submit(page).isEnabled(),true);await submit(page).click();
  await page.waitForFunction(()=>window.__shotActionTest.pending());const calls=await page.evaluate(()=>window.__shotActionTest.calls);assert.equal(calls.length,1);assert.equal(calls[0].payload.instruction,limit);
  await page.evaluate(()=>window.__shotActionTest.settle());await dialog(page).waitFor({state:'hidden'});assert.deepEqual(errors,[]);
});

test('失败保留输入可重试，运行中关闭弹窗不取消请求也不重复提交',{timeout:30000},async t=>{
  const {page,errors}=await fixture(t);await edit(page).click();await instruction(page).fill('让红虫先回头，再继续向前');await submit(page).click();await page.waitForFunction(()=>window.__shotActionTest.pending());
  await page.evaluate(()=>window.__shotActionTest.settle({failure:'empty'}));await dialog(page).getByRole('alert').waitFor();assert.equal(await instruction(page).inputValue(),'让红虫先回头，再继续向前');assert.equal(await submit(page).isEnabled(),true);
  await submit(page).click();await page.waitForFunction(()=>window.__shotActionTest.pending());await page.keyboard.press('Escape');await dialog(page).waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.__shotActionTest.pending()),true,'关闭仅隐藏界面，不取消真实请求');assert.equal(await edit(page).isDisabled(),true);assert.equal((await page.evaluate(()=>window.__shotActionTest.calls)).length,2);
  await page.evaluate(()=>window.__shotActionTest.settle({actionText:'已完成第二次镜头修改'}));await page.getByLabel('本镜动作',{exact:true}).filter({hasText:'已完成第二次镜头修改'}).waitFor();assert.equal(await dialog(page).count(),0);assert.equal(await edit(page).isEnabled(),true);assert.deepEqual(errors,[]);
});

test('请求抛错不会丢失要求或锁死修改窗口',{timeout:30000},async t=>{
  const {page,errors}=await fixture(t);await edit(page).click();await instruction(page).fill('保留走位，调整停顿');await submit(page).click();await page.waitForFunction(()=>window.__shotActionTest.pending());
  await page.evaluate(()=>window.__shotActionTest.settle({failure:'throw'}));await dialog(page).getByRole('alert').waitFor();assert.equal(await instruction(page).inputValue(),'保留走位，调整停顿');assert.equal(await submit(page).isEnabled(),true);
  await page.keyboard.press('Escape');await edit(page).click();assert.equal(await instruction(page).inputValue(),'保留走位，调整停顿');assert.deepEqual(errors,[]);
});

test('未采用候选与历史镜头只读，切回采用版本恢复修改入口',{timeout:30000},async t=>{
  const {page,errors}=await fixture(t),choices=page.getByRole('group',{name:'分场版本',exact:true});assert.equal(await edit(page).isEnabled(),true);
  await choices.getByRole('button',{name:'方案 2',exact:true}).click();await page.getByLabel('本镜动作',{exact:true}).filter({hasText:'备选镜头 1'}).waitFor();assert.equal(await edit(page).isDisabled(),true);
  assert.equal(await page.locator('.shot-history').count(),0);
  await page.evaluate(()=>window.__shotActionTest.openBreakdown('historical'));await page.getByLabel('本镜动作',{exact:true}).filter({hasText:'历史镜头 1'}).waitFor();assert.equal(await edit(page).isDisabled(),true);
  await choices.getByRole('button',{name:/^方案 1/}).click();assert.equal(await edit(page).isEnabled(),true);assert.deepEqual(await page.evaluate(()=>window.__shotActionTest.calls),[]);assert.deepEqual(errors,[]);
});

test('机器人悬停和输入焦点有响应，减少动态时停止装饰动作',{timeout:30000},async t=>{
  const {page,errors}=await fixture(t);await page.emulateMedia({reducedMotion:'no-preference'});
  await edit(page).hover();const head=edit(page).locator('.shot-robot-head');assert.equal(await head.evaluate(element=>getComputedStyle(element).animationName),'shot-robot-greet');assert.ok(await head.evaluate(element=>element.getAnimations().length>0));
  await edit(page).click();await instruction(page).focus();const noteHead=dialog(page).locator('.shot-revision-note .shot-robot-head');assert.equal(await noteHead.evaluate(element=>getComputedStyle(element).animationName),'shot-robot-greet');
  await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await noteHead.evaluate(element=>getComputedStyle(element).animationName),'none');
  await page.keyboard.press('Escape');await edit(page).hover();assert.equal(await head.evaluate(element=>getComputedStyle(element).animationName),'none');assert.deepEqual(await page.evaluate(()=>window.__shotActionTest.calls),[]);assert.deepEqual(errors,[]);
});

test('镜头修改动作注册到现有全局生成等待入口',()=>{
  assert.equal(generationLabel('shots.refine'),'正在生成本镜');
});

for(const [width,height] of [[960,680],[1380,920]])test(`单镜修改 ${width}×${height}：长原文与要求完整滚动，提交和关闭可见`,{timeout:30000},async t=>{
  const {page,errors}=await fixture(t,width,height);await page.emulateMedia({reducedMotion:'reduce'});await mkdir('work/acceptance',{recursive:true});
  await edit(page).scrollIntoViewIfNeeded();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.screenshot({path:`work/acceptance/shot-action-entry-${width}.png`,animations:'disabled'});
  await edit(page).click();const notes=Array.from({length:65},(_,i)=>`调整 ${i+1}：保留红虫与蛾子的空间关系，让动作节奏逐渐放慢。`).join('\n');await instruction(page).fill(notes);
  const box=await dialog(page).boundingBox(),button=await submit(page).boundingBox();assert.ok(box&&box.x>=0&&box.y>=0&&box.x+box.width<=width&&box.y+box.height<=height);assert.ok(button&&button.y>=0&&button.y+button.height<=height);
  assert.equal(await dialog(page).evaluate(element=>element.scrollWidth>element.clientWidth),false);assert.equal(await instruction(page).inputValue(),notes);assert.equal(await instruction(page).evaluate(element=>element.scrollHeight>element.clientHeight),true);
  await instruction(page).evaluate(element=>{element.scrollTop=element.scrollHeight;});await page.screenshot({path:`work/acceptance/shot-action-dialog-${width}.png`,animations:'disabled'});
  await page.keyboard.press('Escape');await dialog(page).waitFor({state:'hidden'});await edit(page).click();assert.equal(await instruction(page).inputValue(),notes);assert.deepEqual(await page.evaluate(()=>window.__shotActionTest.calls),[]);assert.deepEqual(errors,[]);
});
