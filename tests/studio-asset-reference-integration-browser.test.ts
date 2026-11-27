import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const root=fileURLToPath(new URL('../',import.meta.url));
test('资产参考使用已有导航与关闭保存，失败保留选择，生成提示词先保存引用且不提交图片',async t=>{
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  const output=await mkdtemp(path.join(tmpdir(),'studio-asset-reference-integration-'));t.after(()=>rm(output,{recursive:true,force:true}));
  await build({stdin:{contents:"import {assetWindow} from './asset-window.js';import {bindProject} from './production-link.js';const cabinet=assetWindow(()=>{});window.openAssets=()=>cabinet.open(()=>true,40,40);bindProject('demo').then(window.openAssets);",resolveDir:path.join(root,'studio-3d/src')},bundle:true,outfile:path.join(output,'cabinet.js')});
  await writeFile(path.join(output,'index.html'),'<html lang="zh"><head><meta charset="utf-8"></head><body><script src="cabinet.js"></script></body></html>');
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());const page=await browser.newPage();page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const install=()=>{
    const host=window as any;host.calls=[];host.failSave=false;host.closeEvents=0;document.addEventListener('close',()=>{host.closeEvents++},true);
    const refs=[{id:'place',type:'scene',name:'庭院布局',note:'空间基准'},{id:'composition',type:'form',name:'画面比例',note:'空间比例'}].map(reference=>({...reference,imagePath:reference.id+'.png',contentHash:reference.id,scope:'project'}));
    const asset={id:'place-asset',kind:'character',name:'庭院角色',description:'院子角色',prompt:'庭院角色旧版提示词',adoptedRevisionId:'v1',revisions:[{id:'v1',number:1,imagePath:'old.png',prompt:'旧图片',createdAt:''}]};
    host.project={id:'demo',assets:[asset],frame:{creativeReferences:refs,assetReferences:{'place-asset':{assetIds:[],creativeReferenceIds:['place','composition'],excludedProjectCreativeReferenceIds:[],notes:'保留要求'}}}};
    host.studio={call:async(key:string,data:any)=>{
      if(key==='production.asset')return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAB4AAAAUCAIAAAAVyRqTAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAKElEQVQ4jWNoYGigEWIYNZphNEAaRlNIw2iWYRgtQxpGC9WGoVXLAABUF1gfBYbxMgAAAABJRU5ErkJggg==';
      const {action,payload}=data;host.calls.push({action,payload});
      if(action==='workbench.project')return {selectedProject:structuredClone(host.project)};
      if(action==='workbench.projectActivity')return {tasks:[]};
      if(action==='frame.asset.updateReferences'){
        if(host.failSave)throw Error('参考选择保存失败');
        const settings=host.project.frame.assetReferences[payload.assetId];settings.notes=payload.notes;
        if(payload.creativeReferenceIds){settings.creativeReferenceIds=payload.creativeReferenceIds;settings.excludedProjectCreativeReferenceIds=refs.filter(reference=>!payload.creativeReferenceIds.includes(reference.id)).map(reference=>reference.id)}return structuredClone(host.project);
      }
      if(action==='frame.asset.plan'){host.project.assets[0].prompt='已按参考图编写';return structuredClone(host.project)}
      throw Error(action);
    }};
  };
  await page.addInitScript({content:'const __name=(fn)=>fn;('+install.toString()+')();'});
  await page.goto(pathToFileURL(path.join(output,'index.html')).href);
  let dialog=page.locator('.asset-window[open]');
  await dialog.getByRole('heading',{name:'检查引用资产',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='frame.asset.updateReferences').length),0);
  await dialog.getByRole('checkbox',{name:'使用参考图：画面比例'}).click();await dialog.getByRole('button',{name:'角色',exact:true}).click();
  await dialog.getByRole('button',{name:'角色',exact:true}).getAttribute('aria-pressed').then(value=>assert.equal(value,'true'));
  assert.deepEqual(await page.evaluate(()=>(window as any).project.frame.assetReferences['place-asset'].creativeReferenceIds),['place']);
  await dialog.getByRole('button',{name:'角色',exact:true}).click();await dialog.getByRole('checkbox',{name:'使用参考图：庭院布局'}).click();
  await page.evaluate(()=>{(window as any).failSave=true});await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();
  await dialog.getByText('参考选择保存失败',{exact:true}).waitFor();assert.equal(await dialog.count(),1);assert.equal(await dialog.locator('.asset-reference-selected').getByText('庭院布局',{exact:true}).count(),0);
  await page.evaluate(()=>{(window as any).failSave=false});await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();await dialog.waitFor({state:'hidden'});await page.waitForFunction(()=>(window as any).closeEvents===1);
  await page.evaluate(()=>(window as any).openAssets());dialog=page.locator('.asset-window[open]');await dialog.getByText('添加参考图',{exact:true}).click();
  await dialog.getByRole('checkbox',{name:'使用参考图：庭院布局'}).check();await dialog.getByRole('button',{name:'新增图片版本'}).click();await dialog.getByRole('button',{name:'生成提示词',exact:true}).click();
  await dialog.getByRole('textbox',{name:'图片提示词',exact:true}).waitFor().catch(async error=>{throw Error(String(error)+' '+await dialog.innerText()+' '+JSON.stringify(await page.evaluate(()=>(window as any).calls)))});
  const calls=await page.evaluate(()=>(window as any).calls);const planning=calls.findIndex((call:any)=>call.action==='frame.asset.plan');
  assert.ok(planning>0);assert.equal(calls.slice(0,planning).filter((call:any)=>call.action==='frame.asset.updateReferences').length,4,JSON.stringify(calls));
  assert.equal(calls.filter((call:any)=>call.action==='assets.generate').length,0);assert.deepEqual(await page.evaluate(()=>(window as any).project.assets[0].revisions),[{id:'v1',number:1,imagePath:'old.png',prompt:'旧图片',createdAt:''}]);assert.deepEqual(errors,[]);
  await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();await dialog.waitFor({state:'hidden'});await page.waitForFunction(()=>(window as any).closeEvents===2);
  await page.evaluate(()=>{(window as any).project.frame.creativeReferences[0].contentHash='replaced-in-screenplay';(window as any).openAssets()});dialog=page.locator('.asset-window[open]');
  assert.equal(await dialog.getByText('剧本参考图已变化，编写或生成时使用这里显示的选择；已有资产图片保留。',{exact:true}).count(),0);
  const beforeClosing=await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='frame.asset.updateReferences').length);
  await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();await dialog.waitFor({state:'hidden'});await page.waitForFunction(()=>(window as any).closeEvents===3);
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='frame.asset.updateReferences').length),beforeClosing);
  await page.evaluate(()=>(window as any).openAssets());dialog=page.locator('.asset-window[open]');assert.equal(await dialog.getByText('剧本参考图已变化，编写或生成时使用这里显示的选择；已有资产图片保留。',{exact:true}).count(),0);
  assert.equal(await dialog.getByRole('button',{name:'核对参考并继续',exact:true}).count(),0);
  await page.evaluate(()=>{for(const key of Object.keys(localStorage))if(key.includes('"image-version"'))localStorage.removeItem(key)});
  await dialog.getByRole('button',{name:'新增图片版本'}).click();await dialog.getByRole('button',{name:'生成提示词',exact:true}).click();await dialog.getByRole('textbox',{name:'图片提示词',exact:true}).waitFor().catch(async error=>{throw Error(String(error)+' '+await dialog.innerText()+' '+JSON.stringify(await page.evaluate(()=>(window as any).calls)))});
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='frame.asset.updateReferences').length),beforeClosing);
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='frame.asset.plan').length),2);assert.deepEqual(errors,[]);

  await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();
  await page.waitForFunction(()=>(window as any).closeEvents===4);
  await page.evaluate(()=>(window as any).openAssets());
  const localChoice=dialog.locator('.asset-reference-selected').getByRole('checkbox',{name:'使用参考图：庭院布局'});
  await localChoice.click();
  assert.equal(await localChoice.count(),0);
  await page.evaluate(()=>{
    const {project}=window as any;
    project.frame.creativeReferences.push({
      id:'new-place',type:'scene',name:'新添地点图',note:'新空间基准',imagePath:'new-place.png',contentHash:'new-place',scope:'project',
    });
    const settings=project.frame.assetReferences['place-asset'];
    settings.creativeReferenceIds.push('new-place');
    settings.notes='另一个窗口修改的用途';
  });
  await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();
  await page.waitForFunction(()=>(window as any).closeEvents===5);
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>(window as any).project.frame.assetReferences['place-asset'].creativeReferenceIds),['place','new-place']);

  await page.evaluate(()=>(window as any).openAssets());
  const selected=dialog.locator('.asset-reference-selected');
  await selected.getByText('新添地点图',{exact:true}).waitFor();
  assert.equal(await selected.getByText('庭院布局',{exact:true}).count(),0);
  await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();
  await dialog.waitFor({state:'hidden'});
  const saved=await page.evaluate(()=>(window as any).project.frame.assetReferences['place-asset']);
  assert.deepEqual(saved.creativeReferenceIds,['new-place']);
  assert.equal(saved.notes,'另一个窗口修改的用途');
  assert.deepEqual(errors,[]);
});
