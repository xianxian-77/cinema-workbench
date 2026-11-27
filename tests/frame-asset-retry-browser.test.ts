import test from 'node:test';
import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/frame-asset-retry-browser';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
async function openFixture(context:{skip:(message:string)=>void}){
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){context.skip('Local Chromium is not installed');return undefined;}
  const bundled=await build({entryPoints:[path.join(root,'tests/fixtures/frame-asset-retry-browser.tsx')],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath});
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>route.abort());
  await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
  await page.addScriptTag({content:bundled.outputFiles[0].text});
  return {browser,page,errors};
}

test('资产未知任务可在卡片就地核对，核对后恢复生成并使用当前服务入口', {timeout:60000}, async context=>{
  const opened=await openFixture(context);if(!opened)return;const{browser,page,errors}=opened;
  try{
    const card=page.locator('.frame-asset-card').filter({has:page.locator('header strong').getByText('红色蠕虫',{exact:true})});
    await card.getByRole('button',{name:'核对后恢复生成',exact:true}).waitFor();
    assert.equal(await card.getByText('生成中，稍后查询结果',{exact:true}).count(),0);
    assert.deepEqual(await page.evaluate(()=>window.__frameAssetRetryTest.calls),[]);
    await card.getByRole('button',{name:'核对后恢复生成',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'恢复图片生成'});
    await dialog.waitFor();
    assert.equal(await dialog.getByRole('button',{name:'保存核对结果'}).isEnabled(),false);
    assert.equal(await dialog.getByRole('combobox',{name:'核对结果'}).inputValue(),'failed');
    await dialog.getByRole('checkbox').check();
    await dialog.getByRole('button',{name:'保存核对结果'}).click();
    await dialog.waitFor({state:'detached'});
    await card.getByRole('button',{name:'重新生成图片',exact:true}).waitFor();
    assert.equal(await card.getByRole('button',{name:'重新生成图片',exact:true}).isEnabled(),true);
    assert.deepEqual((await page.evaluate(()=>window.__frameAssetRetryTest.calls)).map(value=>value.action),['tasks.confirm'],'核对本身不能自动提交付费生成');
    assert.equal(await card.getByText('已核对原服务任务失败',{exact:true}).count(),0);
    assert.equal(await card.getByRole('button',{name:'查看生成失败详情',exact:true}).count(),0,'失败卡片不再重复展示独立叉号入口');
    assert.ok((await card.getAttribute('class'))?.includes('is-failed'),'失败灰底状态保持');
    // 编辑器入口由卡片上的图片按钮承担。
    await card.getByRole('button',{name:'编辑红色蠕虫',exact:true}).click();
    const editor=page.getByRole('dialog',{name:'红色蠕虫',exact:true});
    await editor.waitFor();
    assert.equal(await editor.getByRole('button',{name:'确认生图',exact:true}).isEnabled(),false);
    await editor.getByRole('button',{name:'基于版本 1',exact:true}).click();
    await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
    await editor.getByRole('button',{name:'生成图片',exact:true}).click();
    await page.waitForFunction(()=>window.__frameAssetRetryTest.calls.some(call=>call.action==='assets.generate'));
    assert.equal(await editor.getByRole('button',{name:'图片生成中…',exact:true}).isEnabled(),false);
    await editor.getByRole('button',{name:'关闭资产编辑'}).click();
    const calls=await page.evaluate(()=>window.__frameAssetRetryTest.calls);
    assert.deepEqual(calls.map(value=>value.action),['tasks.confirm','frame.asset.updateReferences','assets.generate']);
    assert.deepEqual(calls[2].payload,{projectId:'project',assetId:'hero',revisionId:'hero-v1',useRevisionAsBase:true,changeRequest:''});
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});

test('已有修订的卡片按"重新生成图片"真正提交一次同提示词生成，而不是静默打开编辑器', {timeout:60000}, async context=>{
  const opened=await openFixture(context);if(!opened)return;const{browser,page,errors}=opened;
  try{
    // 先解决掉阻塞卡片的任务，让卡片回到"已有修订"的常规状态。
    await page.evaluate(()=>window.__frameAssetRetryTest.resolveUnknown());
    const card=page.locator('.frame-asset-card').filter({has:page.locator('header strong').getByText('红色蠕虫',{exact:true})});
    await card.getByRole('button',{name:'重新生成图片',exact:true}).waitFor();
    await card.getByRole('button',{name:'重新生成图片',exact:true}).click();
    // 重新生成必须真正提交一次付费生成，且不能被静默替换成打开编辑器。
    assert.equal(await page.getByRole('dialog',{name:'红色蠕虫',exact:true}).count(),0,'重新生成不能被静默替换成打开编辑器');
    const calls=await page.evaluate(()=>window.__frameAssetRetryTest.calls);
    assert.deepEqual(calls.map(value=>value.action),['assets.generate']);
    assert.deepEqual(calls[0].payload,{projectId:'project',assetId:'hero',reroll:true});
    // 编辑器入口由卡片上的图片按钮承担。
    assert.equal(await card.getByRole('button',{name:'编辑红色蠕虫',exact:true}).count(),1);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
