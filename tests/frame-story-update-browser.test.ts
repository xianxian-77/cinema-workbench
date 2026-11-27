import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

async function fixture(context:{after:(callback:()=>Promise<void>)=>void},mode='empty'){
  const bundle=await build({entryPoints:['tests/fixtures/frame-story-update-browser.tsx'],bundle:true,write:false,outdir:'work/story-update-browser',format:'iife',jsx:'automatic',logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  context.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:960,height:680}});page.setDefaultTimeout(6000);
  const failures:string[]=[];page.on('pageerror',error=>failures.push(error.message));context.after(async()=>assert.deepEqual(failures,[]));
  await page.route('**/*',route=>route.request().url()==='http://127.0.0.1/story-update'?route.fulfill({contentType:'text/html',body:'<div id="root"></div>'}):route.abort());await page.goto('http://127.0.0.1/story-update');
  await page.evaluate(value=>(window as any).__storyMode=value,mode);
  for(const file of bundle.outputFiles.filter(item=>item.path.endsWith('.css')))await page.addStyleTag({content:file.text});
  await page.addScriptTag({content:bundle.outputFiles.find(item=>item.path.endsWith('.js'))!.text});
  const entry=mode==='manuscript'?page.getByRole('button',{name:'规划设置',exact:true}):page.getByRole('button',{name:'按新剧本更新方案',exact:true}).or(page.getByRole('button',{name:'查看方案更新',exact:true}));
  await entry.waitFor().catch(async error=>{throw Error(String(error)+'\n'+await page.locator('body').innerText()+'\n'+JSON.stringify(await page.evaluate(()=>(window as any).__storyUi?.calls)));});
  return page;
}

test('changed story uses the existing scheme action, configurable budgets and the same pause/continue panel',async context=>{
  const page=await fixture(context);
  const start=page.getByRole('button',{name:'按新剧本更新方案',exact:true});assert.equal(await start.count(),1);
  await start.click();await page.getByRole('spinbutton',{name:'文字调用上限'}).fill('9');await page.getByRole('spinbutton',{name:'补图提交上限'}).fill('0');
  await page.getByRole('button',{name:'查看变化',exact:true}).click();await page.getByText('剧本正文 · 已修改',{exact:true}).click();
  assert.equal(await page.locator('.story-update-differences').innerText().then(text=>text.includes('story-current')||text.includes('scriptText')),false);
  await mkdir('work/acceptance',{recursive:true});await page.screenshot({path:'work/acceptance/story-update-changes-960.png',fullPage:false});
  assert.equal(await page.getByRole('spinbutton',{name:'文字调用上限'}).inputValue(),'9');assert.equal(await page.getByRole('spinbutton',{name:'补图提交上限'}).inputValue(),'0');
  await start.click();await page.getByRole('button',{name:'暂停更新',exact:true}).waitFor().catch(async error=>{throw Error(String(error)+'\n'+await page.locator('body').innerText()+'\n'+JSON.stringify(await page.evaluate(()=>(window as any).__storyUi.calls)));});
  const starts=await page.evaluate(()=>(window as any).__storyUi.calls.filter((item:any)=>item.action==='frame.storyUpdate.start'));
  assert.equal(starts.length,1);assert.deepEqual(starts[0].payload.budget,{maxModelCalls:9,maxMediaSubmissions:0});assert.deepEqual(starts[0].payload.manualRequirements,[{id:'manual-keep',text:'保留人工已核对的创作要求',locked:true}]);
  await page.getByRole('button',{name:'收起变化',exact:true}).click();
  await page.getByRole('button',{name:'暂停更新',exact:true}).click();await page.getByRole('button',{name:'继续更新',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'继续更新',exact:true}).count(),1);assert.equal(await page.getByRole('button',{name:'上一页',exact:true}).count(),0);await page.locator('.story-update-panel').scrollIntoViewIfNeeded();await page.screenshot({path:'work/acceptance/story-update-paused-960.png',fullPage:false});
  await page.getByRole('button',{name:'继续更新',exact:true}).click();await page.getByRole('button',{name:'暂停更新',exact:true}).waitFor();
  const calls=await page.evaluate(()=>(window as any).__storyUi.calls);
  assert.equal(calls.filter((item:any)=>item.action==='frame.storyUpdate.resume').length,1);assert.equal(calls.filter((item:any)=>item.transport==='mutation'&&/\.read$|\.list$/.test(item.action)).length,0);
});

test('仅保存新正文不会让原方案进入改稿流程',async context=>{
  const page=await fixture(context,'manuscript');
  await page.waitForFunction(()=>(window as any).__storyUi.calls.some((item:any)=>item.action==='frame.story.read'));
  assert.equal(await page.getByRole('button',{name:'按新剧本更新方案',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'规划设置',exact:true}).isEnabled(),true);
});

test('saved tasks rediscover after remount and completed candidates require separate adoption',async context=>{
  const page=await fixture(context,'saved');await page.getByRole('button',{name:'查看处理',exact:true}).click();await page.getByRole('button',{name:'继续更新',exact:true}).waitFor();
  await page.evaluate(()=>(window as any).__storyUi.remount());await page.getByRole('button',{name:'查看处理',exact:true}).click();await page.getByRole('button',{name:'继续更新',exact:true}).waitFor();
  await page.getByRole('button',{name:'继续更新',exact:true}).click();await page.getByRole('button',{name:'暂停更新',exact:true}).waitFor();
  await page.evaluate(()=>(window as any).__storyUi.persist('completed'));await page.getByRole('button',{name:'预览候选方案',exact:true}).waitFor();await page.getByRole('button',{name:'预览候选方案',exact:true}).click();await page.getByText('候选依据新正文重新规划',{exact:true}).waitFor();
  await page.getByRole('button',{name:'查看待采用方案',exact:true}).click();
  const calls=await page.evaluate(()=>(window as any).__storyUi.calls);
  assert.ok(calls.filter((item:any)=>item.action==='frame.storyUpdate.list').length>=2);assert.equal(calls.filter((item:any)=>item.action==='frame.program.select').length,0);assert.equal(calls.filter((item:any)=>item.action==='frame.storyUpdate.start').length,0);
});

test('history page selects its own task and late task reads cannot replace the newly selected task',async context=>{
  const page=await fixture(context,'pages');await page.getByRole('button',{name:'查看处理',exact:true}).click();const select=page.getByRole('combobox',{name:'已保存的更新'});await select.waitFor();
  await page.getByRole('button',{name:'下一页',exact:true}).click();await page.waitForFunction(()=>document.querySelector<HTMLSelectElement>('[aria-label="已保存的更新"]')?.value==='saved-20');
  await page.getByRole('button',{name:'上一页',exact:true}).click();await page.waitForFunction(()=>document.querySelector<HTMLSelectElement>('[aria-label="已保存的更新"]')?.value==='saved-0');
  await page.evaluate(()=>(window as any).__storyUi.deferRead());await select.selectOption('saved-1');await page.waitForFunction(()=>(window as any).__storyUi.calls.some((item:any)=>item.action==='frame.storyUpdate.read'&&item.payload.taskId==='saved-1'));
  await select.selectOption('saved-2');await page.waitForFunction(()=>document.querySelector<HTMLSelectElement>('[aria-label="已保存的更新"]')?.value==='saved-2');await page.evaluate(()=>(window as any).__storyUi.releaseRead());
  await page.getByRole('button',{name:'继续更新',exact:true}).click();await page.getByRole('button',{name:'暂停更新',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).__storyUi.calls.find((item:any)=>item.action==='frame.storyUpdate.resume').payload.taskId),'saved-2');
});

test('late task-list response cannot restore the previous project task',async context=>{
  const page=await fixture(context,'saved');await page.evaluate(()=>{(window as any).__storyUi.deferList();(window as any).__storyUi.persist('paused');});
  await page.waitForFunction(()=>(window as any).__storyUi.calls.filter((item:any)=>item.action==='frame.storyUpdate.list').length>=2);
  await page.evaluate(()=>(window as any).__storyUi.switchProject('other-project'));await page.getByRole('button',{name:'按新剧本更新方案',exact:true}).waitFor();await page.evaluate(()=>(window as any).__storyUi.releaseList());
  await page.getByRole('button',{name:'查看处理',exact:true}).click();assert.equal(await page.getByRole('combobox',{name:'已保存的更新'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'继续更新',exact:true}).count(),0);
});

test('starting from an older history page selects the newly saved task on the first page',async context=>{
  const page=await fixture(context,'pages');await page.getByRole('button',{name:'查看处理',exact:true}).click();await page.getByRole('button',{name:'下一页',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector<HTMLSelectElement>('[aria-label="已保存的更新"]')?.value==='saved-20');
  await page.getByRole('button',{name:'按新剧本更新方案',exact:true}).click();await page.getByRole('button',{name:'暂停更新',exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector<HTMLSelectElement>('[aria-label="已保存的更新"]')?.value==='new-update');
  assert.equal(await page.getByRole('button',{name:'上一页',exact:true}).isDisabled(),true);
  assert.equal(await page.evaluate(()=>(window as any).__storyUi.calls.filter((item:any)=>item.action==='frame.storyUpdate.start').length),1);
});

test('unknown image reservations offer original task attachment without a duplicate submission',async context=>{
  const page=await fixture(context,'unknown');await page.getByRole('button',{name:'查看处理',exact:true}).click();await page.getByText('需要的主体 · 原请求待核对',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'按此提示词提交一次补图',exact:true}).count(),0);assert.equal(await page.getByRole('textbox',{name:'需要的主体原任务编号'}).isVisible(),false);
  await page.getByText('列表中找不到原任务',{exact:true}).click();await page.getByRole('textbox',{name:'需要的主体原任务编号'}).fill('original-task');await page.getByRole('button',{name:'核对并关联原任务',exact:true}).click();
  await page.waitForFunction(()=>(window as any).__storyUi.calls.some((item:any)=>item.action==='frame.storyUpdate.attachMedia'));
  assert.equal(await page.evaluate(()=>(window as any).__storyUi.calls.find((item:any)=>item.action==='frame.storyUpdate.attachMedia').payload.taskIdForMedia),'original-task');
  await page.screenshot({path:'work/acceptance/story-update-pending-960.png',fullPage:false});
});

test('draft guard blocks update and scheme footer navigates without a whole-stage confirmation',async context=>{
  const page=await fixture(context);await page.getByRole('button',{name:'按新剧本更新方案',exact:true}).click();await page.getByRole('spinbutton',{name:'文字调用上限'}).fill('4');await page.getByRole('spinbutton',{name:'补图提交上限'}).fill('0');await page.evaluate(()=>(window as any).__storyUi.dirty=true);
  await page.getByRole('button',{name:'按新剧本更新方案',exact:true}).click();await page.getByRole('alert').filter({hasText:'请先保存当前修改'}).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).__storyUi.calls.filter((item:any)=>item.action==='frame.storyUpdate.start').length),0);
  await page.evaluate(()=>(window as any).__storyUi.dirty=false);await page.getByRole('button',{name:'进入视频生成',exact:true}).click();await page.locator('main[data-stage="video"]').waitFor();
});

for(const mode of ['style','shots'])test(`${mode} changes before matching breakdown expose the missing current source without starting generation`,async context=>{
  const page=await fixture(context,mode);
  await page.getByRole('button',{name:'按新剧本更新方案',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'当前正文还没有对应分场'}).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).__storyUi.calls.filter((item:any)=>item.action==='frame.storyUpdate.start').length),0);
});
