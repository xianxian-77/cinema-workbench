import test from 'node:test';
import assert from 'node:assert/strict';
import {access,mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/frame-automation-status-browser';

test('自动制作展示真实暂停原因、阶段、预算与安全下一步，查看不提交任务',{timeout:60000},async context=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){context.skip('Local Chromium is not installed');return;}
  const bundle=await build({entryPoints:['tests/fixtures/frame-automation-status-browser.tsx'],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
  const css=(await Promise.all(['styles/tokens.css','styles/base.css','styles/common.css','production-styles/base.css','production/frame/frame.css','production/frame/frame-automation-budget.css','production/frame/quest-rail.css','production/frame/screenplay-workspace.css'].map(filename=>readFile(path.join('src/renderer',filename),'utf8')))).join('\n');
  const browser=await chromium.launch({headless:true,executablePath});
  try{
    const page=await browser.newPage({viewport:{width:1280,height:900}}),errors:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(5000);
    await page.route('**/*',route=>route.abort());
    await page.setContent(`<html><head><style>${css}\nbody{padding:20px}</style></head><body><div id="root"></div></body></html>`);
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const status=page.getByRole('status',{name:'自动制作进度'});
    await status.getByText('自动制作已暂停 · 当前阶段：资产',{exact:true}).waitFor();
    assert.match(await status.innerText(),/已暂停；已提交任务保留/);
    assert.match(await status.innerText(),/已用 2 \/ 5 次，剩余 3 次/);
    assert.match(await status.innerText(),/已记录 4 \/ 10 次，剩余 6 次/);
    assert.match(await status.innerText(),/当前集累计提交：22 \/ 500 次/);
    assert.match(await status.innerText(),/不是金额上限/);
    for(const [kind,expected]of[['failure','主角参考图与本镜不一致'],['restart','上次运行已中断'],['white','先在制作方案预览白模'],['unknown','先在任务队列查询原请求']]as const){
      await page.evaluate(kind=>window.__automationStatus.scenario(kind),kind);
      await status.getByText(new RegExp(expected)).first().waitFor();
      if(kind==='white')assert.match(await status.innerText(),/当前阶段：白模预演/);
      if(kind==='unknown'){
        await page.evaluate(()=>{window.addEventListener('production:open-task-queue',()=>document.body.dataset.queue='opened',{once:true});});
        await status.getByRole('button',{name:'查看原任务',exact:true}).click();
        assert.equal(await page.locator('body').getAttribute('data-queue'),'opened');
      }
    }
    for(const kind of ['cancelled-remote','failed-unknown']){
      await page.evaluate(kind=>window.__automationStatus.scenario(kind),kind);
      await status.getByText(/先在任务队列查询原请求/).waitFor();
      assert.equal(await status.getByRole('button',{name:'查看原任务',exact:true}).count(),1);
    }
    for(const kind of ['resolved','foreign-unknown']){
      await page.evaluate(kind=>window.__automationStatus.scenario(kind),kind);
      await status.getByText(/先核对下方暂停原因/).waitFor();
      assert.equal(await status.getByRole('button',{name:'查看原任务',exact:true}).count(),0);
    }
    assert.deepEqual(await page.evaluate(()=>window.__automationStatus.calls),[]);
    await page.evaluate(()=>window.__automationStatus.scenario('budget'));
    await status.getByText('本轮文字调用预算已用完',{exact:true}).waitFor();
    assert.match(await status.innerText(),/已记录 10 \/ 10 次，剩余 0 次/);
    assert.match(await status.innerText(),/已有产物仍可继续处理；需要文字调用时会暂停/);
    assert.equal(await status.getByRole('button',{name:'继续自动制作',exact:true}).isEnabled(),true);
    await status.getByRole('button',{name:'追加额度',exact:true}).click();
    const budgetForm=status.getByRole('form',{name:'追加自动制作额度'});
    await budgetForm.getByRole('spinbutton',{name:'文字调用追加次数',exact:true}).fill('5');
    await budgetForm.getByRole('spinbutton',{name:'生成提交追加次数',exact:true}).fill('2');
    await budgetForm.getByRole('spinbutton',{name:'当前集累计提交追加次数',exact:true}).fill('30');
    await budgetForm.getByRole('spinbutton',{name:'每项重试与修复追加次数',exact:true}).fill('1');
    assert.match(await budgetForm.innerText(),/当前总额度 10；追加后 15；已用 10 次/);
    await page.setViewportSize({width:960,height:680});
    assert.equal(await budgetForm.evaluate(form=>form.scrollWidth<=form.clientWidth),true);
    await mkdir('work/ui-remediation',{recursive:true});
    await budgetForm.screenshot({path:'work/ui-remediation/automation-budget-extension.png'});
    await page.setViewportSize({width:1280,height:900});
    await budgetForm.getByRole('button',{name:'确认追加并继续',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>window.__automationStatus.calls),[{action:'frame.automation.resume',payload:{projectId:'auto-status',budget:{runId:'run',maxSubmissions:7,maxModelCalls:15,maxRetries:2,projectMaxSubmissions:530}}}]);
    await page.evaluate(()=>{window.__automationStatus.calls.length=0;});
    await page.evaluate(()=>window.__automationStatus.scenario('retry'));
    await status.getByText('当前不合格候选已达到本轮内容修复上限',{exact:true}).waitFor();
    assert.equal(await status.getByRole('button',{name:'继续自动制作',exact:true}).isDisabled(),true);
    await status.getByRole('button',{name:'追加额度',exact:true}).click();
    await budgetForm.getByRole('spinbutton',{name:'文字调用追加次数',exact:true}).fill('1');
    await budgetForm.getByRole('button',{name:'确认追加并继续',exact:true}).click();
    await budgetForm.getByRole('alert').getByText('请追加每项重试与修复次数后继续',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.__automationStatus.calls),[]);
    await budgetForm.getByRole('spinbutton',{name:'每项重试与修复追加次数',exact:true}).fill('1');
    await budgetForm.getByRole('button',{name:'确认追加并继续',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>window.__automationStatus.calls.at(-1)?.payload?.budget),{runId:'run',maxSubmissions:5,maxModelCalls:11,maxRetries:2,projectMaxSubmissions:500});
    await page.evaluate(()=>{window.__automationStatus.calls.length=0;});
    await mkdir('work/ui-remediation',{recursive:true});
    await status.screenshot({path:'work/ui-remediation/automation-paused-budget.png'});
    await page.evaluate(()=>window.__automationStatus.scenario('no-usage'));
    await status.getByText(/预算用量暂未读取/).waitFor();assert.doesNotMatch(await status.innerText(),/已用 0/);
    await page.evaluate(()=>window.__automationStatus.scenario('unsaved'));
    await status.getByText(/已用 2 \/ 5 次/).waitFor();
    await status.getByRole('button',{name:'继续自动制作',exact:true}).click();
    await page.getByRole('alert').waitFor();
    assert.match(await page.getByRole('alert').innerText(),/请先保存当前修改，再继续自动制作。/);
    assert.deepEqual(await page.evaluate(()=>window.__automationStatus.calls),[]);
    await page.evaluate(()=>window.__automationStatus.scenario('manual'));
    await status.getByRole('button',{name:'继续自动制作',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>window.__automationStatus.calls),[{action:'frame.automation.resume',payload:{projectId:'auto-status'}}]);
    await page.evaluate(()=>window.__automationStatus.scenario('running'));
    await status.getByRole('button',{name:'暂停自动制作',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.__automationStatus.calls.at(-1)?.action),'frame.automation.pause');
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
