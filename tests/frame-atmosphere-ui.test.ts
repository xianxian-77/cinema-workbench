import test from 'node:test';
import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import type {} from './fixtures/frame-atmosphere-browser';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
test('氛围图独立页签按本集显示，1–2张设计后逐项生成，失败恢复且不自动重提', {timeout:60000}, async context=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  if(!await access(executablePath).then(()=>true,()=>false)){context.skip('Local Chromium is not installed');return;}
  const bundled=await build({entryPoints:[path.join(root,'tests/fixtures/frame-atmosphere-browser.tsx')],bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent'});
  const browser=await chromium.launch({headless:true,executablePath});
  try{
    const page=await browser.newPage();page.setDefaultTimeout(5000);
    const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>route.abort());
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
    await page.addScriptTag({content:bundled.outputFiles[0].text});
    const category=page.getByRole('group',{name:'资产分类'});
    assert.equal(await page.getByRole('button',{name:'编辑厨房',exact:true}).count(),1);
    assert.equal(await page.getByRole('button',{name:'编辑氛围 · 晨光',exact:true}).count(),0);
    await page.evaluate(()=>window.__frameAtmosphereTest.active('kitchen'));
    const kitchenCard=page.locator('.frame-asset-card').filter({has:page.locator('header strong').getByText('厨房',{exact:true})});
    const hallwayCard=page.locator('.frame-asset-card').filter({has:page.locator('header strong').getByText('过道',{exact:true})});
    assert.equal(await kitchenCard.getByRole('button',{name:'处理中',exact:true}).isDisabled(),true);
    assert.equal(await hallwayCard.getByRole('button',{name:'生成图片',exact:true}).isEnabled(),true,'另一张资产在第一张规划期间仍可提交');
    await page.evaluate(()=>window.__frameAtmosphereTest.active(''));
    await category.getByRole('button',{name:'氛围图',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:'新建资产',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'编辑另一集氛围',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'编辑厨房',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'1 张',exact:true}).getAttribute('aria-pressed'),'true');
    assert.equal(await page.getByRole('button',{name:'生成氛围图',exact:true}).isEnabled(),true);
    await page.getByRole('button',{name:'编辑氛围 · 晨光',exact:true}).click();
    const editor=page.getByRole('dialog',{name:'氛围 · 晨光'});
    assert.equal(await editor.getByRole('button',{name:'基于参考图 剧本参考',exact:true}).count(),0,'剧本参考不能进入第一帧基图');
    assert.equal(await editor.getByText('第一帧参考资产 · 2',{exact:true}).count(),1);
    await editor.getByRole('button',{name:'全新生成',exact:true}).click();
    assert.equal(await editor.getByRole('button',{name:'重新设计氛围图',exact:true}).isEnabled(),true);
    await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
    assert.equal(await editor.getByRole('combobox',{name:'添加参考资产'}).count(),0);
    await editor.getByRole('button',{name:'生成图片',exact:true}).click();
    await page.waitForFunction(()=>window.__frameAtmosphereTest.calls.some(call=>call.action==='assets.generate'));
    const editorCalls=await page.evaluate(()=>window.__frameAtmosphereTest.calls);
    assert.deepEqual(editorCalls.map(call=>call.action),['frame.asset.updateReferences','assets.generate']);
    assert.deepEqual(editorCalls[0].payload.creativeReferenceIds,[],'氛围图不带入剧本参考图');
    assert.equal(editorCalls[1].payload.changeRequest,'','尚无原图时补充要求不能误作图片修改请求');
    await page.evaluate(()=>{window.__frameAtmosphereTest.calls.length=0;});
    await editor.getByRole('button',{name:'关闭资产编辑',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>window.__frameAtmosphereTest.calls),[]);
    await page.getByRole('button',{name:'编辑氛围 · 夜色',exact:true}).click();
    const revisedEditor=page.getByRole('dialog',{name:'氛围 · 夜色'});
    await revisedEditor.getByRole('button',{name:'基于此版本修改',exact:true}).click();
    await revisedEditor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
    await revisedEditor.getByRole('button',{name:'生成图片',exact:true}).click();
    await page.waitForFunction(()=>window.__frameAtmosphereTest.calls.some(call=>call.action==='assets.generate'));
    const revisedCall=(await page.evaluate(()=>window.__frameAtmosphereTest.calls)).find(call=>call.action==='assets.generate')!;
    assert.equal(typeof revisedCall.payload.revisionId,'string','明确选中的氛围版本成为基图');
    assert.equal(revisedCall.payload.changeRequest,'');
    await page.getByRole('button',{name:'关闭资产编辑',exact:true}).click();
    await page.evaluate(()=>{window.__frameAtmosphereTest.calls.length=0;});

    await page.evaluate(()=>window.__frameAtmosphereTest.blockExisting());
    await page.getByRole('button',{name:'核对后恢复生成',exact:true}).waitFor();
    await page.getByRole('textbox',{name:'氛围补充要求'}).fill('雨后的蓝色清晨');
    await page.getByRole('button',{name:'2 张',exact:true}).click();
    await page.getByRole('button',{name:'生成氛围图',exact:true}).click();
    await page.getByText('已新增 2 张氛围图，已提交 2 张。',{exact:true}).waitFor();
    const calls=await page.evaluate(()=>window.__frameAtmosphereTest.calls);
    assert.deepEqual(calls.map(call=>call.action),['frame.atmosphere.prepare','frame.asset.generate','frame.asset.generate']);
    assert.deepEqual(calls[0].payload,{projectId:'episode-one',count:2,notes:'雨后的蓝色清晨'});
    assert.deepEqual(calls.slice(1).map(call=>call.payload.assetId),['added-1','added-2']);
    assert.equal(await page.locator('.frame-asset-card').count(),4);

    await page.evaluate(()=>{window.__frameAtmosphereTest.calls.length=0;window.__frameAtmosphereTest.mode='prepare-failed';});
    await page.getByRole('button',{name:'生成氛围图',exact:true}).click();
    await page.getByText('模拟设计失败',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'生成氛围图',exact:true}).isEnabled(),true);
    assert.deepEqual((await page.evaluate(()=>window.__frameAtmosphereTest.calls)).map(call=>call.action),['frame.atmosphere.prepare']);
    assert.equal(await page.locator('.frame-asset-card').count(),4,'设计失败保留已有方案');

    for(const mode of ['first-submit-failed','second-submit-failed'] as const){
      await page.evaluate(failure=>{window.__frameAtmosphereTest.calls.length=0;window.__frameAtmosphereTest.mode=failure;},mode);
      await page.getByRole('button',{name:'生成氛围图',exact:true}).click();
      await page.getByText('已新增 2 张氛围图，已提交 1 张。未提交的图片可在下方单独生成。',{exact:true}).waitFor();
      const attempted=await page.evaluate(()=>window.__frameAtmosphereTest.calls.filter(call=>call.action==='frame.asset.generate').map(call=>call.payload.assetId));
      assert.equal(attempted.length,2);
      assert.equal(new Set(attempted).size,2,'同一批成功和失败的图各尝试一次');
      assert.equal(await page.getByRole('button',{name:'生成氛围图',exact:true}).isEnabled(),true);
    }

    await page.evaluate(()=>{window.__frameAtmosphereTest.calls.length=0;window.__frameAtmosphereTest.mode='one-result';});
    await page.getByRole('button',{name:'生成氛围图',exact:true}).click();
    await page.getByText('已新增 1 / 2 张氛围图，已提交 1 张。',{exact:true}).waitFor();
    assert.equal((await page.evaluate(()=>window.__frameAtmosphereTest.calls)).length,2,'返回一张时接收并生成，不重复规划凑数');

    await page.evaluate(()=>{window.__frameAtmosphereTest.calls.length=0;window.__frameAtmosphereTest.mode='hold-submit';});
    await page.getByRole('button',{name:'生成氛围图',exact:true}).click();
    await page.waitForFunction(()=>typeof window.__frameAtmosphereTest.release==='function');
    await page.evaluate(()=>window.__frameAtmosphereTest.episode('episode-two'));
    await page.getByRole('button',{name:'编辑另一集氛围',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'编辑氛围 · 晨光',exact:true}).count(),0);
    assert.equal(await page.getByRole('textbox',{name:'氛围补充要求'}).inputValue(),'');
    const generate=page.getByRole('button',{name:'生成氛围图',exact:true});
    assert.equal(await generate.isEnabled(),true,'新项目不继承旧批次的忙碌状态');
    await page.getByRole('textbox',{name:'氛围补充要求'}).fill('另一集的夜晚');
    await page.evaluate(()=>window.__frameAtmosphereTest.release?.());
    await page.waitForFunction(()=>window.__frameAtmosphereTest.calls.filter(call=>call.action==='frame.asset.generate').length===2);
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await page.getByRole('textbox',{name:'氛围补充要求'}).inputValue(),'另一集的夜晚');
    assert.equal(await page.getByText(/已新增.*张氛围图/).count(),0);
    assert.ok((await page.evaluate(()=>window.__frameAtmosphereTest.calls)).every(call=>call.payload.projectId==='episode-one'));
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
});
