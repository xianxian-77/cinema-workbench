import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium,type Page,type Locator} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import type {} from './fixtures/reference-drop-browser';
let bundle:Promise<Awaited<ReturnType<typeof build>>>;
async function fixture(t:test.TestContext,mode:string){
 bundle??=build({entryPoints:['tests/fixtures/reference-drop-browser.tsx'],bundle:true,write:false,outdir:'work/reference-drop-browser-bundle',format:'iife',jsx:'automatic',logLevel:'silent'});
 const browser=await chromium.launch({headless:true,executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});t.after(()=>browser.close());const page=await browser.newPage();page.setDefaultTimeout(5000);
 await page.route('**/*',route=>route.fulfill({body:'<!doctype html><div id="root"></div>',contentType:'text/html'}));await page.goto('http://reference.test/?mode='+mode);
 for(const css of (await bundle).outputFiles!.filter(file=>file.path.endsWith('.css')))await page.addStyleTag({content:css.text});
 await page.addScriptTag({content:(await bundle).outputFiles!.find(file=>file.path.endsWith('.js'))!.text});return page;
}
async function drop(page:Page,target:Locator,names=['reference.png']){
 const data=await page.evaluateHandle(names=>{const data=new DataTransfer();for(const name of names)data.items.add(new File([new Uint8Array([137,80,78,71])],name,{type:'image/png'}));return data;},names);
 await target.dispatchEvent('dragover',{dataTransfer:data});await page.waitForFunction(()=>!!document.querySelector('[data-drop-active="true"]'));await target.dispatchEvent('drop',{dataTransfer:data});
}
test('新建项目的参考图可拖入，填写后沿用原创建参数',{timeout:30000},async t=>{
 const page=await fixture(t,'creation');await drop(page,page.locator('.ref-desk'));await page.getByLabel('图片用途').fill('保留灯光');await page.getByRole('button',{name:'保存',exact:true}).click();
 const call=await page.evaluate(()=>window.__referenceUi.calls.at(-1));assert.equal(call?.action,'create.references');assert.equal(call?.payload[0].path,'/drops/reference.png');assert.equal(call?.payload[0].note,'保留灯光');
});
test('剧本参考图拖入走原上传接口，混入不支持文件不部分提交',{timeout:30000},async t=>{
 const page=await fixture(t,'script');await drop(page,page.locator('.ref-desk'),['first.png']);await page.getByRole('button',{name:'first.png',exact:true}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__referenceUi.calls.filter(item=>item.action==='frame.references.upload')),[{action:'frame.references.upload',payload:{projectId:'p',path:'/drops/first.png'}}]);
 await drop(page,page.locator('.ref-desk'),['second.png','bad.exe']);await page.getByRole('alert').waitFor();assert.equal(await page.evaluate(()=>window.__referenceUi.project().frame!.creativeReferences!.length),1);
});
test('参考图弹窗内可保存当前修改，并把哈希旧名称整理成可读名称',{timeout:30000},async t=>{
 const page=await fixture(t,'reference-dialog');
 const name=page.getByLabel('名称');assert.equal(await name.inputValue(),'角色参考 1');
 await page.getByRole('button',{name:'场景',exact:true}).click();assert.equal(await name.inputValue(),'场景参考 1');
 const save=page.getByRole('button',{name:'保存',exact:true});assert.equal(await save.isVisible(),true);
 await page.waitForFunction(()=>window.__referenceUi.calls.some(item=>item.action==='frame.references.update'&&item.payload.name==='场景参考 1'));
 const update=await page.evaluate(()=>window.__referenceUi.calls.find(item=>item.action==='frame.references.update'));
 assert.equal(update?.payload.name,'场景参考 1');assert.equal(update?.payload.type,'scene');assert.equal(update?.payload.note,'参考角色');
});
test('剧本页只展示当前正文',{timeout:30000},async t=>{
 const page=await fixture(t,'screenplay');await page.setViewportSize({width:960,height:680});
 await page.getByText('女孩站在窗边等待。',{exact:true}).waitFor();
 assert.equal(await page.getByRole('region',{name:'创作判断',exact:true}).count(),0);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await mkdir('work/acceptance',{recursive:true});await page.screenshot({path:'work/acceptance/script-current-960.png',animations:'disabled'});
});
test('资产基图显式选版本或导入成图，不自动采用；不同图片可以继续提交',{timeout:30000},async t=>{
 const page=await fixture(t,'assets');assert.equal(await page.getByText(/路并行/).count(),0);
 await page.getByRole('button',{name:'编辑甲',exact:true}).click();const generate=page.getByRole('dialog').getByRole('button',{name:'生成图片',exact:true});assert.equal(await page.getByRole('button',{name:'确认生图',exact:true}).isEnabled(),false);
 await page.getByRole('button',{name:'预览版本 1',exact:true}).click();await page.getByRole('button',{name:'基于版本 1',exact:true}).click();await page.getByRole('button',{name:'直接编辑提示词',exact:true}).click();await generate.click();await page.getByRole('button',{name:'关闭资产编辑'}).click();
 assert.equal(await page.locator('dialog[open]').count(),0);
 assert.equal(await page.getByRole('button',{name:'编辑乙',exact:true}).isVisible(),true);await page.getByRole('button',{name:'编辑乙',exact:true}).click();
 await drop(page,page.locator('.frame-editor-preview'));await page.getByRole('button',{name:'直接编辑提示词',exact:true}).click();await generate.click();
 const calls=await page.evaluate(()=>window.__referenceUi.calls.filter(item=>item.action==='assets.generate'));
 assert.equal(calls.length,2);assert.equal(calls[0].payload.assetId,'asset0');assert.equal(calls[0].payload.revisionId,'asset0v1');assert.equal(calls[0].payload.useRevisionAsBase,true);assert.equal(calls[1].payload.assetId,'asset1');assert.equal(calls[1].payload.baseCreativeReferenceId,undefined);assert.equal(calls[1].payload.revisionId,'asset1v3');
 assert.equal(await page.evaluate(()=>window.__referenceUi.project().assets[1].adoptedRevisionId),'asset1v2');assert.equal(await page.getByRole('dialog').getByRole('button',{name:'图片生成中…',exact:true}).isEnabled(),false);
});


test('已有图片可明确选择全新生成，不隐式携带已采用版本',{timeout:30000},async t=>{
 const page=await fixture(t,'assets');await page.getByRole('button',{name:'编辑甲',exact:true}).click();
 await page.getByRole('button',{name:'全新生成',exact:true}).click();await page.getByRole('button',{name:'直接编辑提示词',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'生成图片',exact:true}).click();
 const call=await page.evaluate(()=>window.__referenceUi.calls.find(item=>item.action==='assets.generate'));
 assert.equal(call?.payload.useRevisionAsBase,false);assert.equal(call?.payload.revisionId,undefined);assert.equal(call?.payload.baseCreativeReferenceId,undefined);
});

test('角色同页展示，编辑器只保留成图导入，去掉搜索与重复参考选择',{timeout:30000},async t=>{
 const page=await fixture(t,'assets');
 assert.equal(await page.getByRole('button',{name:'编辑甲',exact:true}).isVisible(),true);assert.equal(await page.getByRole('button',{name:'编辑乙',exact:true}).isVisible(),true);
 assert.equal(await page.getByRole('textbox',{name:'搜索资产'}).count(),0);assert.equal(await page.getByRole('group',{name:'选择角色'}).count(),0);
 assert.equal(await page.locator('.frame-asset-card').getByText(/个版本/).count(),0);
 await page.getByRole('button',{name:'编辑甲',exact:true}).click();const editor=page.getByRole('dialog');
 assert.equal(await editor.getByRole('button',{name:'上传参考图',exact:true}).count(),0);assert.equal(await editor.getByRole('combobox',{name:'添加参考资产'}).count(),0);
 await editor.getByRole('button',{name:'导入已有成图',exact:true}).click();await editor.getByRole('button',{name:'直接编辑提示词',exact:true}).click();
 assert.equal(await page.evaluate(()=>window.__referenceUi.project().assets[0].adoptedRevisionId),'asset0v2');
 assert.equal(await editor.getByRole('button',{name:'生成图片',exact:true}).isEnabled(),true);
});
