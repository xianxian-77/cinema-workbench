import test from 'node:test';
import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/workspace-history-browser';

test('home history and usage load more without losing expanded rows on refresh, and retry the failed request',{timeout:60000},async context=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){context.skip('Local Chromium is not installed');return;}
  const bundle=await build({entryPoints:['tests/fixtures/workspace-history-browser.tsx'],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath});
  try{
    const page=await browser.newPage(),errors:string[]=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>route.abort());
    await page.setContent('<div id="root"></div>');await page.addScriptTag({content:bundle.outputFiles[0].text});
    const rows=page.locator('.desk-task-row'),bars=page.locator('.usage-time-bar');
    await page.waitForFunction(()=>document.querySelectorAll('.desk-task-row').length===4&&document.querySelectorAll('.usage-time-bar').length===20);
    assert.equal(await page.getByRole('button',{name:'待处理7',exact:true}).count(),1);
    await page.getByRole('button',{name:'已完成45',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.task-completed').length===4);
    const initialUsage=await page.evaluate(()=>window.__workspaceHistory.calls.filter(call=>call.action==='workbench.usage').length);
    await page.getByRole('button',{name:'加载更多 · 共 45 项',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.task-completed').length===24);
    assert.equal(await page.evaluate(()=>window.__workspaceHistory.calls.filter(call=>call.action==='workbench.usage').length),initialUsage,'list renders must not refetch calendar data');
    await page.getByRole('button',{name:'加载更多运行记录 · 共 45 段',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.usage-time-bar').length===40);
    await page.evaluate(()=>window.__workspaceHistory.refresh());
    await page.waitForFunction(()=>window.__workspaceHistory.calls.some(call=>call.action==='workbench.tasks'&&call.payload.offset===0&&call.payload.limit===24)&&window.__workspaceHistory.calls.some(call=>call.action==='workbench.usage'&&call.payload.offset===0&&call.payload.limit===40));
    await page.waitForFunction(()=>document.querySelectorAll('.task-completed').length===24&&document.querySelectorAll('.usage-time-bar').length===40);
    await page.evaluate(()=>{window.__workspaceHistory.fail('workbench.tasks');window.__workspaceHistory.fail('workbench.usage');window.__workspaceHistory.refresh();});
    await page.getByRole('alert').filter({hasText:'暂未取得任务'}).waitFor();
    await page.getByRole('alert').filter({hasText:'暂未取得运行记录'}).waitFor();
    await page.getByRole('alert').filter({hasText:'暂未取得任务'}).getByRole('button',{name:'重试'}).click();
    await page.getByRole('alert').filter({hasText:'暂未取得运行记录'}).getByRole('button',{name:'重试'}).click();
    await page.waitForFunction(()=>document.querySelectorAll('[role=alert]').length===0);
    for(const action of ['workbench.tasks','workbench.usage'])assert.equal(await page.evaluate(action=>window.__workspaceHistory.calls.filter(call=>call.action===action).at(-1)!.payload.offset,action),0);
    assert.equal(await rows.count(),24);assert.equal(await bars.count(),40);
    await page.evaluate(()=>window.__workspaceHistory.hold('workbench.tasks'));
    await page.getByRole('button',{name:'制作中1',exact:true}).click();
    await page.waitForFunction(()=>window.__workspaceHistory.calls.at(-1)?.payload.filter==='processing');
    await page.getByRole('button',{name:'待处理7',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('.task-failed').length===4);
    await page.evaluate(()=>window.__workspaceHistory.release());
    await page.waitForFunction(()=>document.querySelector('.desk-task-list')?.getAttribute('aria-busy')==='false');
    assert.equal(await page.locator('.task-running').count(),0);
    assert.equal(await page.locator('.task-failed').count(),4);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
