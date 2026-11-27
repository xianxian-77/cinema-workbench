import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import {removalIconPath} from '../src/shared/removal-icon';

const root=fileURLToPath(new URL('../',import.meta.url));
async function fixture(t:test.TestContext,options:{existing?:boolean;excluded?:boolean;failedImage?:boolean}={}){
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  const output=await mkdtemp(path.join(tmpdir(),'studio-asset-creative-references-'));t.after(()=>rm(output,{recursive:true,force:true}));
  await Promise.all(['studio.css','workstation-ui.css'].map(name=>copyFile(path.join(root,'studio-3d',name),path.join(output,name))));
  await build({stdin:{contents:"import {createAssetCreativeReferences} from './asset-creative-references.js';window.openPicker=()=>{document.getElementById('picker').replaceChildren();window.picker=createAssetCreativeReferences(window.project,window.subject,{requirements:window.requirements});document.getElementById('picker').append(window.picker.element)};window.openPicker();document.getElementById('save').onclick=async()=>{try{window.project=await window.picker.save(undefined,true);document.getElementById('status').textContent='已保存'}catch(error){document.getElementById('status').textContent=error.message}}",resolveDir:path.join(root,'studio-3d/src')},bundle:true,outfile:path.join(output,'picker.js')});
  await writeFile(path.join(output,'index.html'),'<html lang="zh"><head><meta charset="utf-8"><link rel="stylesheet" href="studio.css"><link rel="stylesheet" href="workstation-ui.css"></head><body><section id="picker" class="asset-authoring-visual"></section><button id="save">执行已有保存操作</button><p id="status" role="status"></p><script src="picker.js"></script></body></html>');
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));t.after(()=>assert.deepEqual(errors,[]));
  const install=({existing,excluded,failedImage}:typeof options)=>{
    const host=window as any;host.calls=[];host.failedImage=failedImage;
    const defaultNote='参考画面构图与视觉关系，具体采用范围请补充。';
    const refs=[{id:'first-face',type:'character',name:'来客角色卡',note:'来客的身份参考'},{id:'first-expression',type:'character',name:'来客表演图',note:'来客的表情动作'},{id:'other-face',type:'character',name:'店主角色卡',note:'另一位角色的身份参考'},{id:'place',type:'scene',name:'庭院参考',note:defaultNote},{id:'composition',type:'form',name:'空间尺度',note:defaultNote}].map(reference=>({...reference,scope:'project',imagePath:reference.id+'.png',contentHash:reference.id}));
    host.requirements=[{id:'first',kind:'character',name:'旅客',traits:{},evidence:{storyId:'story',sourceIds:['first']}},{id:'second',kind:'character',name:'店主',traits:{},evidence:{storyId:'story',sourceIds:['second']}}];
    const identity={id:existing?'first-asset':'requirement:first',kind:'character',name:'旅客',aliases:['来客']};host.subject=identity;
    host.project={id:'demo',assets:existing?[{...identity,revisions:[]}]:[],
      assetLibrary:{matches:existing?[{requirementId:'first',subjectId:'first-asset'}]:[]},
      frame:{selectedStoryId:'story',creativeReferences:refs,assetReferences:existing?{'first-asset':{assetIds:['basis'],assetRevisionIds:{basis:'fixed-version'},notes:'人工参考要求',...(excluded?{creativeReferenceIds:[],excludedProjectCreativeReferenceIds:refs.map(reference=>reference.id)}:{})}}:{},storyVersions:[{id:'story',breakdown:{characters:[{id:'first',name:'旅客',aliases:['来客']},{id:'second',name:'店主'}],locations:[],props:[]}}]}};
    host.studio={call:async(key:string,data:any)=>{
      host.calls.push({key,...data});
      if(key==='production.asset'){
        if(host.failedImage&&data.path==='first-face.png')throw Error('missing');
        return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAB4AAAAUCAIAAAAVyRqTAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAKElEQVQ4jWNoYGigEWIYNZphNEAaRlNIw2iWYRgtQxpGC9WGoVXLAABUF1gfBYbxMgAAAABJRU5ErkJggg==';
      }
      if(data.action==='workbench.project')return {selectedProject:structuredClone(host.project)};
      if(data.action==='frame.asset.updateReferences'){
        if(host.failSave)throw Error('保存失败');
        const payload=data.payload;
        host.project.frame.assetReferences[payload.assetId]={assetIds:payload.referenceAssetIds,assetRevisionIds:payload.assetRevisionIds,notes:payload.notes,creativeReferenceIds:payload.creativeReferenceIds,excludedProjectCreativeReferenceIds:host.project.frame.creativeReferences.filter((reference:any)=>!payload.creativeReferenceIds.includes(reference.id)).map((reference:any)=>reference.id)};
        return structuredClone(host.project);
      }
      throw Error(key+' '+data.action);
    }};
  };
  await page.addInitScript({content:'const __name=(fn)=>fn;('+install.toString()+')('+JSON.stringify(options)+');'});
  await page.goto(pathToFileURL(path.join(output,'index.html')).href);await page.getByRole('region',{name:'检查引用资产',exact:true}).waitFor();
  return page;
}

test('待建角色使用全部当前需求区分参考归属，保留角色卡、表演图和构图图，打开不写入',async t=>{
  const page=await fixture(t);
  assert.deepEqual(await page.evaluate(()=>(window as any).picker.ids()),['first-face','first-expression','composition']);
  await page.getByRole('img',{name:'来客角色卡',exact:true}).waitFor();
  const selectedCards=page.locator('.asset-reference-selected .asset-reference-card');
  assert.equal(await selectedCards.count(),3);
  assert.equal(await selectedCards.first().locator('.asset-reference-toggle svg path').getAttribute('d'),removalIconPath);
  assert.equal(await selectedCards.filter({hasText:'来客角色卡'}).getByText('角色',{exact:true}).count(),1);
  assert.equal(await selectedCards.filter({hasText:'空间尺度'}).getByText('构图',{exact:true}).count(),1);
  assert.ok((await selectedCards.first().boundingBox())!.height<120,'已选参考图应以紧凑卡片显示');
  assert.equal(await page.locator('.asset-creative-references').evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(255, 255, 255)');
  const preview = page.getByRole('button',{name:'预览原图 · 来客角色卡',exact:true});
  assert.equal(await preview.innerText(), '');
  await preview.getByRole('img').click();
  const viewer=page.getByRole('dialog',{name:'来客角色卡'});
  await viewer.getByRole('img',{name:'来客角色卡',exact:true}).waitFor();
  await viewer.getByRole('button',{name:'关闭预览'}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).picker.ids()),['first-face','first-expression','composition']);
  assert.equal(await page.getByRole('checkbox',{name:'使用参考图：店主角色卡'}).count(),0);
  const calls=await page.evaluate(()=>(window as any).calls);
  assert.deepEqual(calls.filter((row:any)=>row.key==='production.asset').map((row:any)=>row.path).sort(),['composition.png','first-expression.png','first-face.png']);
  assert.equal(calls.some((row:any)=>row.action),false);
  await page.getByText('添加参考图',{exact:true}).click();
  const availableCards=page.locator('.asset-reference-available .asset-reference-card');
  await availableCards.filter({hasText:'庭院参考'}).waitFor();
  const references=await page.evaluate(()=>(window as any).project.frame.creativeReferences as {name:string;note:string}[]);
  for(const {name,note} of references){
    assert.ok(note.length);
    assert.equal(await page.locator('.asset-reference-card').filter({hasText:name}).getByText(note,{exact:true}).count(),0);
  }
  assert.equal(await page.locator('.asset-reference-available .pixel-removal-icon').count(),0);
  await page.getByRole('checkbox',{name:'使用参考图：店主角色卡'}).check();
  assert.equal(await viewer.count(),0);
  assert.equal(await selectedCards.filter({hasText:'店主角色卡'}).count(),1);
  assert.equal(await page.locator('.asset-reference-available .asset-reference-card').filter({hasText:'店主角色卡'}).count(),0);
  assert.deepEqual(await page.evaluate(()=>(window as any).picker.ids()),['first-face','first-expression','other-face','composition']);
  await page.screenshot({path:path.join(root,'work/asset-creative-reference-cards.png')});
});

test('已有资产明确排除的图不会重新勾选，补选后沿用已有保存且保留其他固定参考',async t=>{
  const page=await fixture(t,{existing:true,excluded:true});
  assert.deepEqual(await page.evaluate(()=>(window as any).picker.ids()),[]);
  await page.getByText('添加参考图',{exact:true}).click();
  await page.getByRole('checkbox',{name:'使用参考图：来客角色卡'}).check();
  await page.getByRole('button',{name:'执行已有保存操作'}).click();await page.locator('#status').getByText('已保存',{exact:true}).waitFor();
  const writes=await page.evaluate(()=>(window as any).calls.filter((row:any)=>row.action==='frame.asset.updateReferences'));
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].payload,{projectId:'demo',assetId:'first-asset',referenceAssetIds:['basis'],assetRevisionIds:{basis:'fixed-version'},notes:'人工参考要求',creativeReferenceIds:['first-face']});
  await page.getByRole('button',{name:'执行已有保存操作'}).click();
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((row:any)=>row.action==='frame.asset.updateReferences').length),1);
  await page.evaluate(()=>(window as any).openPicker());assert.deepEqual(await page.evaluate(()=>(window as any).picker.ids()),['first-face']);
});

test('移除参考图后草稿可恢复，保存失败不丢失，图片损坏明确提示',async t=>{
  const page=await fixture(t,{existing:true,failedImage:true});
  await page.getByText('参考图无法读取，请恢复图片后再生成。',{exact:true}).waitFor();
  await page.getByRole('checkbox',{name:'使用参考图：来客角色卡'}).click();
  await page.evaluate(()=>(window as any).openPicker());
  assert.deepEqual(await page.evaluate(()=>(window as any).picker.ids()),['first-expression','composition']);
  await page.evaluate(()=>{(window as any).failSave=true});await page.getByRole('button',{name:'执行已有保存操作'}).click();
  await page.locator('#status').getByText('保存失败',{exact:true}).waitFor();
  await page.evaluate(()=>(window as any).openPicker());
  assert.deepEqual(await page.evaluate(()=>(window as any).picker.ids()),['first-expression','composition']);
  await page.evaluate(()=>{(window as any).failSave=false});await page.getByRole('button',{name:'执行已有保存操作'}).click();
  await page.locator('#status').getByText('已保存',{exact:true}).waitFor();
});

test('别处修改参考用途或资产参考后拒绝旧页面覆盖，选择草稿仍然保留',async t=>{
  const page=await fixture(t,{existing:true});
  await page.getByRole('checkbox',{name:'使用参考图：来客表演图'}).click();
  await page.evaluate(()=>{(window as any).project.frame.creativeReferences[0].note='别处修改的用途'});
  await page.getByRole('button',{name:'执行已有保存操作'}).click();
  await page.locator('#status').getByText('资产参考已更新，请重新打开核对，当前选择已保留。',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((row:any)=>row.action==='frame.asset.updateReferences').length),0);
  assert.deepEqual(await page.evaluate(()=>(window as any).picker.ids()),['first-face','composition']);
});

test('已选参考同 ID 替换或用途变化后不要求重新核对，旧资产图片不被修改',async t=>{
  const page=await fixture(t,{existing:true});
  await page.getByRole('button',{name:'执行已有保存操作'}).click();await page.locator('#status').getByText('已保存',{exact:true}).waitFor();
  await page.evaluate(()=>{const host=window as any;host.project.assets[0].revisions=[{id:'old',imagePath:'old.png'}];const reference=host.project.frame.creativeReferences[0];reference.imagePath='replaced.png';reference.contentHash='new-content';reference.note='新版角色身份';reference.designMode='original';host.openPicker()});
  assert.equal(await page.getByText('剧本参考图已变化，编写或生成时使用这里显示的选择；已有资产图片保留。',{exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>(window as any).picker.changed()),false);
  assert.equal(await page.getByRole('button',{name:'核对参考并继续',exact:true}).count(),0);
  assert.deepEqual(await page.evaluate(()=>(window as any).picker.ids()),['first-face','first-expression','composition']);
  await page.getByRole('button',{name:'执行已有保存操作'}).click();
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='frame.asset.updateReferences').length),1);
  assert.deepEqual(await page.evaluate(()=>(window as any).project.assets[0].revisions),[{id:'old',imagePath:'old.png'}]);
  assert.equal(await page.evaluate(()=>(window as any).picker.changed()),false);
});

test('已选参考删除后保留缺失项直到人工取消，并允许用新上传图片替代',async t=>{
  const page=await fixture(t,{existing:true});
  await page.getByRole('button',{name:'执行已有保存操作'}).click();await page.locator('#status').getByText('已保存',{exact:true}).waitFor();
  await page.evaluate(()=>{const host=window as any;host.project.frame.creativeReferences=host.project.frame.creativeReferences.filter((reference:any)=>reference.id!=='first-face');host.project.frame.creativeReferences.push({id:'replacement',type:'character',name:'来客新角色卡',note:'更新身份',scope:'project',imagePath:'replacement.png',contentHash:'replacement'});host.openPicker()});
  await page.getByText('参考图已移除',{exact:true}).waitFor();
  await page.getByRole('button',{name:'执行已有保存操作'}).click();
  await page.locator('#status').getByText('所选参考图已经被移除，请取消缺失的图片并选择替代图；已有资产图片保留。',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='frame.asset.updateReferences').length),1);
  await page.getByRole('checkbox',{name:'取消缺失的参考图'}).click();
  assert.equal(await page.getByRole('button',{name:'核对参考并继续',exact:true}).count(),0);
  await page.getByRole('button',{name:'执行已有保存操作'}).click();
  await page.waitForFunction(()=>(window as any).calls.filter((call:any)=>call.action==='frame.asset.updateReferences').length===2);
  assert.deepEqual(await page.evaluate(()=>(window as any).project.frame.assetReferences['first-asset'].creativeReferenceIds),['first-expression','composition','replacement']);
});

test('另一角色参考内容更新不要求已保存角色重新核对，也不阻止当前选择保存',async t=>{
  const page=await fixture(t,{existing:true});
  await page.getByRole('button',{name:'执行已有保存操作'}).click();await page.locator('#status').getByText('已保存',{exact:true}).waitFor();
  await page.evaluate(()=>{const host=window as any;host.project.frame.creativeReferences[2].contentHash='unrelated-replacement';host.openPicker()});
  assert.equal(await page.evaluate(()=>(window as any).picker.changed()),false);
  await page.getByRole('checkbox',{name:'使用参考图：来客表演图'}).click();
  await page.evaluate(()=>{(window as any).project.frame.creativeReferences[2].note='另一角色新说明'});
  await page.getByRole('button',{name:'执行已有保存操作'}).click();
  await page.waitForFunction(()=>(window as any).calls.filter((call:any)=>call.action==='frame.asset.updateReferences').length===2);
  assert.deepEqual(await page.evaluate(()=>(window as any).picker.ids()),['first-face','composition']);
});
