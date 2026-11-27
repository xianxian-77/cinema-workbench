import test from 'node:test';
import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/frame-automation-status-browser';

test('提交额度耗尽仍可续接已有产物，只追加文字额度不要求扩大生成授权',{timeout:60000},async context=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){context.skip('Local Chromium is not installed');return;}
  const bundle=await build({entryPoints:['tests/fixtures/frame-automation-status-browser.tsx'],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath});
  try{
    const page=await browser.newPage(),errors:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>route.abort());
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const status=page.getByRole('status',{name:'自动制作进度'});
    for(const kind of ['submission-budget','project-submission-budget']){
      await page.evaluate(kind=>window.__automationStatus.scenario(kind),kind);
      await status.getByText('已有制作方案待核对',{exact:true}).waitFor();
      assert.equal(await status.getByRole('button',{name:'继续自动制作',exact:true}).isDisabled(),false);
      assert.match(await status.innerText(),/仍可继续核对已有产物/);
      await status.getByRole('button',{name:'继续自动制作',exact:true}).click();
      assert.deepEqual(await page.evaluate(()=>window.__automationStatus.calls.at(-1)),{action:'frame.automation.resume',payload:{projectId:'auto-status'}});
    }
    await page.evaluate(()=>{window.__automationStatus.calls.length=0;window.__automationStatus.scenario('all-budgets');});
    await status.getByText(/已记录 10 \/ 10 次/).waitFor();
    const resume=status.getByRole('button',{name:'继续自动制作',exact:true});
    assert.equal(await resume.isEnabled(),true);
    assert.match(await status.innerText(),/已有产物仍可继续处理/);
    await resume.click();
    assert.deepEqual(await page.evaluate(()=>window.__automationStatus.calls.splice(0)),[{action:'frame.automation.resume',payload:{projectId:'auto-status'}}]);
    await status.getByRole('button',{name:'追加额度',exact:true}).click();
    const form=status.getByRole('form',{name:'追加自动制作额度'});
    await form.getByRole('spinbutton',{name:'文字调用追加次数',exact:true}).fill('2');
    await form.getByRole('button',{name:'确认追加并继续',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>window.__automationStatus.calls),[{action:'frame.automation.resume',payload:{projectId:'auto-status',budget:{runId:'run',maxSubmissions:5,maxModelCalls:12,maxRetries:1,projectMaxSubmissions:500}}}]);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
