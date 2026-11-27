import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {chromium,type Locator,type Page} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';
import {renderFrameVideoPromptDocument,type FrameVideoPromptDocument} from '../src/shared/frame-video-prompt-document';
import sharp from 'sharp';

const expandAtmosphere=(page:Page)=>page.getByRole('button',{name:'展开氛围参考',exact:true}).click();

async function assertBoundMedia(dialog:Locator,names:string[]){
  const remove=dialog.getByRole('group',{name:'本段素材'}).getByRole('button',{name:/^移除 @图片/});
  assert.deepEqual(await remove.evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label'))),
    names.map((name,index)=>'移除 @图片'+(index+1)+' · '+name));
  assert.equal(await dialog.getByText(/^(最终发送：|正文未使用图片，保存后不会上传参考图)/).count(),0);
}

test('裁图库保留双窗口改动，后台刷新后仍可确认裁图版本',{timeout:15000},async t=>{
  const script=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {bindProject} from './production-link.js';
    import {nativeShotPlan} from './native-shots.js';
    import {productionVideo} from './production-video.js';
    bindProject('fixture').then(nativeShotPlan).then(plan=>productionVideo(document.querySelector('main'),document.querySelector('output'),plan));
  `},bundle:true,write:false});
  const image='data:image/png;base64,'+(await sharp({create:{width:12,height:8,channels:3,background:'#46756e'}}).png().toBuffer()).toString('base64');
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.addInitScript({content:`
    const id='fixture',panels=[0,4,8].map(left=>({assetId:'board',revisionId:'board-r1',rect:{left,top:0,width:4,height:4}}));
    const board={id:'board',name:'氛围板',purpose:'atmosphere',sourceEpisodeId:id,adoptedRevisionId:'board-r1',revisions:[{id:'board-r1',number:1,imagePath:'/board.png'}]};
    const crop={id:'crop',name:'裁图三',purpose:'atmosphere',sourceEpisodeId:id,atmospherePanel:panels[2],adoptedRevisionId:'r1',revisions:[{id:'r1',number:1,imagePath:'/original.png'},{id:'r2',number:2,imagePath:'/edited.png'}]};
    const program={id:'scheme',revision:1,scriptText:'剧本',segments:[{id:'segment',title:'片段',duration:5,continuityMode:'independent',prompt:'正文',referenceAssetIds:[],sourceShotIds:[]}]};
    const project={id,script:'剧本',frame:{programs:[program]},assets:[board,crop]};
    const task={id:'video',projectId:id,kind:'video',targetType:'segment',targetId:'segment',status:'running'};
    window.fixture={task,applied:[]};
    const storageKey=name=>JSON.stringify(['yuanzhu-ink-project-fixture','form-draft',name,id]);
    const library=storageKey('video-atmosphere-candidates'),trash=storageKey('video-atmosphere-removed');
    if(!localStorage.getItem(library))localStorage.setItem(library,JSON.stringify(panels));
    window.gallery=()=>{
      const stored=JSON.parse(localStorage.getItem(library));
      const removed=(stored.removed||JSON.parse(localStorage.getItem(trash)||'[]')).map(item=>item.panel.rect.left);
      return {visible:(stored.ordered||stored).map(panel=>panel.rect.left).filter(left=>!removed.includes(left)),removed};
    };
    window.addEventListener('storage',event=>{if(window.holdGalleryEvents)event.stopImmediatePropagation();},true);
    window.studio={call:async(method,request)=>{
      if(method==='production.asset')return request.path.endsWith('.mp4')?'data:video/mp4;base64,':${JSON.stringify(image)};
      if(request.action==='workbench.project')return {selectedProject:structuredClone(project),tasks:[structuredClone(task)]};
      if(request.action==='workbench.projectActivity')return {tasks:[structuredClone(task)]};
      if(request.action==='frame.state')return {program:structuredClone(program)};
      if(request.action==='frame.atmosphere.crop')return [structuredClone(crop)];
      if(request.action==='frame.segment.save'){window.fixture.applied.push(request.payload);return {program:structuredClone(program)}}
      throw Error(request.action);
    }};
  `});
  const url='http://localhost:39724/';
  await context.route(url,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><dialog open><main></main><output></output></dialog>'}));
  async function open(){
    const page=await context.newPage();page.setDefaultTimeout(5000);
    await page.goto(url);await page.addScriptTag({content:script.outputFiles[0].text});
    await expandAtmosphere(page);
    await page.getByRole('button',{name:'引用裁图 3',exact:true}).waitFor();return page;
  }
  const first=await open(),second=await open();
  const removeFirst=first.getByRole('button',{name:'移除裁图 1',exact:true});
  await removeFirst.click();
  await first.getByText('已移除裁图（1）',{exact:true}).waitFor();
  await removeFirst.click();
  await first.getByText('已移除裁图（2）',{exact:true}).click();
  await first.getByRole('button',{name:'恢复 裁图 1',exact:true}).first().click();
  await first.getByText('已移除裁图（1）',{exact:true}).waitFor();
  await first.getByRole('button',{name:'恢复 裁图 1',exact:true}).click();
  await second.getByRole('button',{name:'引用裁图 3',exact:true}).waitFor();
  assert.deepEqual(await first.evaluate(()=>(window as any).gallery()),{visible:[0,4,8],removed:[]});
  assert.equal(await first.getByRole('button',{name:/裁图 \d+ (前移|后移)/}).count(),0);
  await second.evaluate(()=>{(window as any).holdGalleryEvents=true});
  await first.getByRole('button',{name:'移除裁图 1',exact:true}).click();
  await second.waitForFunction(()=>(window as any).gallery().removed.length===1);
  await second.getByRole('button',{name:'引用裁图 3',exact:true}).dragTo(second.getByRole('button',{name:'引用裁图 2',exact:true}));
  await first.waitForFunction(()=>(window as any).gallery().visible[0]===8);
  assert.deepEqual(await first.evaluate(()=>(window as any).gallery()),{visible:[8,4],removed:[0]});
  const tile=first.getByRole('button',{name:'引用裁图 1',exact:true});
  await tile.locator('img').waitFor();
  await first.getByRole('button',{name:'编辑裁图 1',exact:true}).click();
  const editor=first.getByRole('dialog',{name:'编辑氛围裁图',exact:true});
  await editor.getByRole('button',{name:'V2 · 最新结果',exact:true}).click();
  await editor.getByAltText('氛围裁图预览').waitFor();
  await first.evaluate(()=>{
    const host=window as any;
    host.previousCropPanel=document.querySelector('.video-atmosphere');
    Object.assign(host.fixture.task,{status:'completed',filePath:'/video.mp4'});
  });
  await first.waitForFunction(()=>!(window as any).previousCropPanel.isConnected);
  await editor.getByRole('button',{name:'选中，待应用',exact:true}).click();
  await tile.getByText('V2 · 待应用',{exact:true}).waitFor();
  await first.getByRole('button',{name:'收起氛围参考',exact:true}).click();
  await first.getByText('未使用 · 待应用',{exact:true}).waitFor();
  await expandAtmosphere(first);
  await tile.getByText('V2 · 待应用',{exact:true}).waitFor();
  assert.equal(await tile.getAttribute('aria-pressed'),'true');
  await first.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  await first.waitForFunction(()=>(window as any).fixture.applied.length===1);
  const applied=await first.evaluate(()=>(window as any).fixture.applied[0]);
  assert.deepEqual(applied.atmospherePanels.map((panel:{rect:{left:number}})=>panel.rect.left),[8]);
  assert.deepEqual(applied.referenceRevisionIds,{crop:'r2'});
});

test('atmosphere grid starts at image thirds, supports line adjustment and saves the sorted crops',{timeout:30000},async t=>{
  const output=await mkdtemp(path.join(tmpdir(),'video-atmosphere-'));
  t.after(()=>rm(output,{recursive:true,force:true}));
  const bundle=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {videoAtmospherePanel,adoptedAtmosphereDraft} from './video-atmosphere.js';
    const project={id:'fixture',frame:{},assets:[{id:'board',name:'氛围板',purpose:'atmosphere',sourceEpisodeId:'fixture',adoptedRevisionId:'board-v1',revisions:[{id:'board-v1',number:1,imagePath:'/board.png'},{id:'board-v2',number:2,imagePath:'/board-v2.png'}]}]};
    window.projectFixture=project;
    window.cropTaskCalls=[];window.cropTasks=[];window.savedCropVersions={};
    window.addEventListener('studio:open-task-center',event=>window.openedCropTask=event.detail.id);
    const host=document.querySelector('.video-review-column');
    window.openPanel=(panels=[],draft={})=>{
      window.activeCropDraft=draft;
      const applied=panels.map((panel,index)=>project.assets.find(asset=>JSON.stringify(asset.atmospherePanel)===JSON.stringify(panel))||{id:'crop-'+index,purpose:'atmosphere',atmospherePanel:panel});
      const referenceBindings=applied.map(asset=>({assetId:asset.id,revisionId:window.savedCropVersions[asset.id]||asset.adoptedRevisionId}));
      host.replaceChildren(videoAtmospherePanel({...project,assets:[...project.assets,...applied.filter(asset=>!project.assets.includes(asset))]},{referenceAssetIds:applied.map(asset=>asset.id),referenceBindings},{draft,onApply:(panels,versions)=>{
        window.selectedPanels=panels;
        Object.assign(window.savedCropVersions,versions);
        window.openPanel(panels,adoptedAtmosphereDraft(draft,panels));
      }}));
    };
    window.openPanel();
  `},bundle:true,write:false});
  await writeFile(path.join(output,'index.html'),'<!doctype html><html lang="zh"><meta charset="utf-8"><dialog class="script-window video-window" open><div class="video-review-column"></div></dialog></html>');
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1233,height:781}});
  page.setDefaultTimeout(5000);
  const image=await sharp({create:{width:480,height:270,channels:3,background:'#46756e'}}).png().toBuffer();
  const secondImage=await sharp({create:{width:600,height:336,channels:3,background:'#bd4630'}}).png().toBuffer();
  const dataUrl=(bytes:Buffer)=>'data:image/png;base64,'+bytes.toString('base64');
  await page.addInitScript({content:`window.studio={call:async(method,payload)=>{
    if(method==='production.call'&&payload.action==='workbench.project')return {selectedProject:structuredClone(window.projectFixture)};
    if(method==='production.call'&&payload.action==='frame.atmosphere.crop'){
      const info=payload.payload.panels[0];
      const crop=window.projectFixture.assets.find(asset=>JSON.stringify(asset.atmospherePanel)===JSON.stringify(info))||{id:'saved-crop',name:'西瓜单格',purpose:'atmosphere',sourceEpisodeId:'fixture',atmospherePanel:info,adoptedRevisionId:'original',revisions:[{id:'original',number:1,imagePath:'/tile.png'}]};
      if(!window.projectFixture.assets.includes(crop))window.projectFixture.assets.push(crop);
      return [structuredClone(crop)];
    }
    if(method==='production.call'&&payload.action==='workbench.projectActivity')return {tasks:structuredClone(window.cropTasks)};
    if(method==='production.call'&&payload.action==='assets.generate'){
      window.cropTaskCalls.push(payload.payload);
      const crop=window.projectFixture.assets.find(asset=>asset.id===payload.payload.assetId),number=crop.revisions.length+1;
      const revision={id:'edited-'+number,number,imagePath:'/edit-'+number+'.png'};
      crop.revisions.push(revision);
      const task={id:'task-'+number,kind:'image',targetId:crop.id,status:window.awaitResolution?'unknown':'completed',filePath:revision.imagePath};
      window.cropTasks.unshift(task);return structuredClone(task);
    }
    if(method==='production.asset'){
      if(payload.path==='/missing.png')throw Error('找不到图片');
      if(payload.path==='/broken.png')return 'data:image/png;base64,AA==';
      if(payload.path==='/slow.png')await new Promise(resolve=>setTimeout(resolve,500));
      return payload.path==='/board-v2.png'?${JSON.stringify(dataUrl(secondImage))}:${JSON.stringify(dataUrl(image))};
    }
    throw Error(method);
  }};`});
  await page.goto(pathToFileURL(path.join(output,'index.html')).href);
  for(const name of ['studio.css','workstation-ui.css','edit-controls.css'])await page.addStyleTag({path:path.resolve('studio-3d',name)});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await expandAtmosphere(page);
  await page.getByRole('button',{name:'裁剪氛围图',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'氛围图裁剪'}),surface=dialog.locator('.atmosphere-crop-image');
  await surface.waitFor().catch(async error=>{throw new Error(`${error.message}\n${await page.getByRole('status').textContent()}`);});
  const firstCell=dialog.getByRole('button',{name:'选择第 1 格',exact:true});
  async function assertPhotoVisible(){
    const {data,info}=await sharp(await firstCell.screenshot()).removeAlpha().raw().toBuffer({resolveWithObject:true});
    const center=(Math.floor(info.height/2)*info.width+Math.floor(info.width/2))*info.channels;
    assert.deepEqual([...data.subarray(center,center+3)],[70,117,110]);
  }
  await assertPhotoVisible();
  await firstCell.hover();await assertPhotoVisible();
  await firstCell.click();await assertPhotoVisible();
  await page.setViewportSize({width:480,height:720});await assertPhotoVisible();
  await page.setViewportSize({width:1233,height:781});
  const guides=dialog.getByRole('slider');
  assert.deepEqual(await guides.evaluateAll(items=>items.map(item=>item.getAttribute('aria-valuenow'))),['160','320','90','180']);
  await dialog.getByRole('slider',{name:'第 1 条横分隔线'}).press('ArrowDown');
  const guide=(await dialog.getByRole('slider',{name:'第 1 条竖分隔线'}).boundingBox())!;
  const bounds=(await surface.boundingBox())!;
  await page.mouse.move(guide.x+guide.width/2,bounds.y+bounds.height/6);
  await page.mouse.down();await page.mouse.move(guide.x+guide.width/2+12*bounds.width/480,bounds.y+bounds.height/6,{steps:4});await page.mouse.up();
  assert.deepEqual(await guides.evaluateAll(items=>items.map(item=>item.getAttribute('aria-valuenow'))),['172','320','91','180']);
  await dialog.getByRole('button',{name:'选择第 9 格',exact:true}).click();
  await dialog.getByRole('button',{name:'添加裁图'}).click();
  await dialog.getByRole('button',{name:'选择第 1 格',exact:true}).click();
  await dialog.getByRole('button',{name:'添加裁图'}).click();
  await dialog.getByRole('button',{name:'自由框选'}).click();
  await page.mouse.move(bounds.x+48*bounds.width/480,bounds.y+40*bounds.height/270);
  await page.mouse.down();await page.mouse.move(bounds.x+192*bounds.width/480,bounds.y+105*bounds.height/270,{steps:4});await page.mouse.up();
  await dialog.getByRole('button',{name:'添加裁图'}).click();
  await dialog.getByRole('button',{name:'完成'}).click();
  assert.equal(await page.getByText('已选 0 / 3 项',{exact:true}).count(),1);
  for(let index=1;index<=3;index++)await page.getByRole('button',{name:`引用裁图 ${index}`,exact:true}).click();
  await page.getByRole('button',{name:'引用裁图 2',exact:true}).dragTo(page.getByRole('button',{name:'引用裁图 1',exact:true}));
  assert.equal(await page.getByText('已选 3 项',{exact:true}).count(),1);
  await page.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).selectedPanels),[
    {assetId:'board',revisionId:'board-v1',rect:{left:0,top:0,width:172,height:91}},
    {assetId:'board',revisionId:'board-v1',rect:{left:320,top:180,width:160,height:90}},
    {assetId:'board',revisionId:'board-v1',rect:{left:48,top:40,width:144,height:65}},
  ]);
  await page.evaluate(()=>localStorage.clear());
  await page.reload();
  for(const name of ['studio.css','workstation-ui.css','control-feedback.css'])await page.addStyleTag({path:path.resolve('studio-3d',name)});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await expandAtmosphere(page);
  await page.getByRole('button',{name:'裁剪氛围图',exact:true}).click();
  await dialog.getByRole('slider',{name:'第 1 条竖分隔线'}).press('ArrowRight');
  await dialog.getByRole('button',{name:'一次裁出 9 格'}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await page.getByRole('list',{name:'裁图顺序'}).getByRole('listitem').count(),9);
  assert.equal(await page.getByText('已选 0 / 9 项',{exact:true}).count(),1);
  for(let index=1;index<=9;index++)await page.getByRole('button',{name:`引用裁图 ${index}`,exact:true}).click();
  await page.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  const all=await page.evaluate(()=>(window as any).selectedPanels);
  assert.deepEqual(all.map((panel:{rect:{left:number;top:number;width:number;height:number}})=>panel.rect),[0,90,180].flatMap(top=>[
    {left:0,top,width:161,height:90},{left:161,top,width:159,height:90},{left:320,top,width:160,height:90},
  ]));
  await page.getByRole('button',{name:'引用裁图 2',exact:true}).click();
  await page.getByRole('button',{name:'引用裁图 3',exact:true}).dragTo(page.getByRole('button',{name:'引用裁图 2',exact:true}));
  await page.getByRole('button',{name:'引用裁图 2',exact:true}).dragTo(page.getByRole('button',{name:'引用裁图 1',exact:true}));
  assert.equal(await page.getByText('已选 8 / 9 项',{exact:true}).count(),1);
  await page.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).selectedPanels),[all[2],all[0],...all.slice(3)]);
  assert.equal(await page.getByRole('list',{name:'裁图顺序'}).getByRole('listitem').count(),9);
  assert.equal(await page.getByRole('button',{name:'引用裁图 3',exact:true}).getAttribute('aria-pressed'),'false');
  const orderedDraft=await page.evaluate(()=>{
    const fixture=window as any;
    fixture.openPanel();
    return JSON.parse(Object.entries(localStorage).find(([name])=>name.includes('video-atmosphere-candidates'))![1]).ordered;
  });
  assert.deepEqual(orderedDraft.slice(0,3),[all[2],all[0],all[1]]);
  await expandAtmosphere(page);
  assert.equal(await page.getByText('已选 0 / 9 项',{exact:true}).count(),1);
  await page.evaluate(()=>(window as any).openPanel((window as any).selectedPanels));
  await expandAtmosphere(page);
  for(let index=2;index<=9;index++){
    const tile=page.getByRole('button',{name:`引用裁图 ${index}`,exact:true});
    if(await tile.getAttribute('aria-pressed')==='true')await tile.click();
  }
  await page.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).selectedPanels),[all[2]]);
  assert.equal(await page.getByText('已选 1 / 9 项',{exact:true}).count(),1);
  await page.evaluate(()=>(window as any).openPanel((window as any).selectedPanels));
  await expandAtmosphere(page);
  assert.equal(await page.getByRole('button',{name:'引用裁图 1',exact:true}).getAttribute('aria-pressed'),'true');
  assert.equal(await page.getByRole('button',{name:'引用裁图 3',exact:true}).getAttribute('aria-pressed'),'false');
  await page.getByRole('button',{name:'引用裁图 2',exact:true}).click();
  await page.evaluate(()=>{const fixture=window as any;fixture.openPanel([],fixture.activeCropDraft);});
  assert.equal(await page.getByRole('button',{name:'引用裁图 1',exact:true}).getAttribute('aria-pressed'),'false');
  assert.equal(await page.getByRole('button',{name:'引用裁图 2',exact:true}).getAttribute('aria-pressed'),'true');
  await page.evaluate(()=>{const fixture=window as any;fixture.openPanel(fixture.selectedPanels);});
  await expandAtmosphere(page);
  await page.evaluate(()=>(window as any).projectFixture.assets[0].adoptedRevisionId='board-v2');
  await page.getByRole('button',{name:'裁剪氛围图',exact:true}).click();
  await dialog.getByText('氛围板 · V2',{exact:true}).waitFor();
  assert.equal(await surface.locator('img').evaluate(img=>img instanceof HTMLImageElement ? img.naturalWidth : 0),600);
  await dialog.getByRole('button',{name:'选择第 1 格',exact:true}).click();
  await dialog.getByRole('button',{name:'添加裁图',exact:true}).click();
  await dialog.getByRole('button',{name:'完成',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'引用裁图 1',exact:true}).getAttribute('aria-pressed'),'true');
  const newTile=page.getByRole('button',{name:'引用裁图 10',exact:true});
  assert.equal(await newTile.getAttribute('aria-pressed'),'false');
  await newTile.click();
  await page.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).selectedPanels),[all[2],{assetId:'board',revisionId:'board-v2',rect:{left:0,top:0,width:200,height:112}}]);
  await page.evaluate(()=>(window as any).openPanel());
  await expandAtmosphere(page);
  assert.equal(await page.getByText('已选 0 / 10 项',{exact:true}).count(),1);
  await page.reload();
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await expandAtmosphere(page);
  assert.equal(await page.getByRole('list',{name:'裁图顺序'}).getByRole('listitem').count(),10);
  assert.equal(await page.getByText('已选 0 / 10 项',{exact:true}).count(),1);
  const edit=page.getByRole('button',{name:'编辑裁图 10',exact:true});
  await edit.click();
  const tileEditor=page.getByRole('dialog',{name:'编辑氛围裁图',exact:true}),version=tileEditor.getByRole('group',{name:'预览版本'});
  const originalVersion=version.getByRole('button',{name:/V1 · 原图/}),choose=tileEditor.getByRole('button',{name:'选中，待应用'});
  assert.equal(await originalVersion.getAttribute('aria-pressed'),'true');
  const editText=tileEditor.getByRole('textbox',{name:'修改描述'}),generate=tileEditor.getByRole('button',{name:'生成修改版'});
  await editText.fill('改成柔和侧光');await generate.click();
  await tileEditor.getByText('修改版已就绪').waitFor();
  assert.equal(await version.getByRole('button',{name:'V2 · 最新结果'}).getAttribute('aria-pressed'),'true');
  await page.evaluate(()=>{(window as any).awaitResolution=true;});
  await editText.fill('比修改版再暗一点');await generate.click();
  await tileEditor.getByRole('button',{name:'查看任务'}).click();
  assert.equal(await page.evaluate(()=>(window as any).openedCropTask),'task-3');
  await page.evaluate(()=>{(window as any).cropTasks[0].status='completed';});
  const result=version.getByRole('button',{name:'V3 · 最新结果'});
  await result.waitFor();
  assert.equal(await result.getAttribute('aria-pressed'),'true');
  assert.deepEqual(await page.evaluate(()=>(window as any).cropTaskCalls.map((call:any)=>[call.revisionId,call.changeRequest])),[['original','改成柔和侧光'],['edited-2','比修改版再暗一点']]);
  await tileEditor.getByRole('button',{name:'关闭裁图编辑'}).click();
  const lastTile=page.getByRole('button',{name:'引用裁图 10',exact:true});
  assert.equal(await lastTile.getAttribute('aria-pressed'),'false');
  await page.evaluate(()=>{
    const crop=(window as any).projectFixture.assets.find((asset:any)=>asset.id==='saved-crop');
    crop.revisions.push({id:'missing',number:4,imagePath:'/missing.png'},{id:'broken',number:5,imagePath:'/broken.png'},{id:'slow',number:6,imagePath:'/slow.png'});
  });
  await edit.click();
  assert.equal(await originalVersion.getAttribute('aria-pressed'),'true');
  for(const name of ['V4','V5']){
    await version.getByRole('button',{name,exact:true}).click();
    await tileEditor.getByText('此版本图片不可用').waitFor();
    assert.equal(await choose.isDisabled(),true);
    assert.equal(await generate.isDisabled(),true);
  }
  await version.getByRole('button',{name:'V6 · 最新结果'}).click();
  await version.getByRole('button',{name:'V2',exact:true}).click();
  await choose.click();
  assert.equal(await lastTile.getAttribute('aria-pressed'),'true');
  await page.getByText('V2 · 待应用',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>(window as any).savedCropVersions),{});
  await page.getByRole('button',{name:'应用氛围裁图到本段'}).click();
  assert.deepEqual(await page.evaluate(()=>(window as any).savedCropVersions),{'saved-crop':'edited-2'});
  await edit.click();
  await version.getByRole('button',{name:'V2 · 本段在用'}).waitFor();
  await tileEditor.getByRole('button',{name:'关闭裁图编辑'}).click();
  await page.getByRole('button',{name:'移除裁图 10',exact:true}).click();
  await page.getByRole('button',{name:'恢复裁图 10',exact:true}).waitFor();
  assert.equal(await lastTile.getAttribute('aria-pressed'),'true');
  assert.equal(await page.getByRole('button',{name:'应用氛围裁图到本段'}).isDisabled(),true);
  await page.evaluate(()=>(window as any).openPanel());
  await expandAtmosphere(page);
  assert.equal(await lastTile.count(),0);
  await page.getByText('已移除裁图（1）',{exact:true}).click();
  await page.getByRole('button',{name:'恢复 西瓜单格',exact:true}).click();
  assert.equal(await lastTile.getAttribute('aria-pressed'),'false');
  await page.getByRole('button',{name:'移除裁图 10',exact:true}).click();
  await page.getByRole('button',{name:'移除裁图 1',exact:true}).click();
  await page.getByText('已移除裁图（2）',{exact:true}).waitFor();
  await page.evaluate(()=>{
    const fixture=window as any;
    fixture.projectFixture.assets=fixture.projectFixture.assets.filter((item:any)=>item.id!=='board');
    const library=Object.keys(localStorage).find(name=>name.includes('video-atmosphere-candidates'))!;
    const stored=JSON.parse(localStorage.getItem(library)!);
    localStorage.setItem(library,JSON.stringify({...stored,ordered:stored.removed.map((item:any)=>item.panel)}));
    fixture.openPanel();
  });
  await expandAtmosphere(page);
  await page.getByText('已移除裁图（2）',{exact:true}).click();
  await page.getByText('裁图 1 · 原图不可用',{exact:true}).waitFor();
  await page.getByRole('button',{name:'恢复 西瓜单格',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'引用裁图 1',exact:true}).getAttribute('aria-pressed'),'false');
  await page.evaluate(()=>{
    const fixture=window as any;
    fixture.projectFixture.assets.find((asset:any)=>asset.id==='saved-crop').revisions[0].imagePath='/broken.png';
    fixture.openPanel();
  });
  await expandAtmosphere(page);
  const unreadableTile=page.getByRole('button',{name:'引用裁图 1',exact:true});
  await unreadableTile.getByText('不可用',{exact:true}).waitFor();
  assert.equal(await unreadableTile.isDisabled(),true);
});

test('video prompt editor inserts a project asset and saves its reference in one action',{timeout:30000},async t=>{
  const output=await mkdtemp(path.join(tmpdir(),'video-prompt-assets-'));
  t.after(()=>rm(output,{recursive:true,force:true}));
  await build({
    stdin:{contents:`
      import {videoInputReader,versionStrip,videoPromptDraft} from './video-controls.js';
      const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBU0AAAAASUVORK5CYII=';
      const card=document.querySelector('.video-input'),grid=document.querySelector('.video-desk');
      window.saved=[];window.offline=false;
      const materials=[{id:'sink',alias:'@图片1',name:'洗碗池',revisionId:'sink-r1',revisionNumber:1,url:()=>image}];
      for(let i=2;i<=4;i++)materials.push({alias:'@图片'+i,name:'样片 '+i,revisionNumber:i,url:()=>image});
      materials.push({alias:'@图片5',name:'失效参考'});
      videoInputReader(card,grid,'视频提示词','@图片1 洗碗池里的水开始旋转。',{
        text:'@图片1 洗碗池里的水开始旋转。',identity:'segment',name:'S04',referenceAssetIds:['sink'],
        candidates:[{id:'sink',name:'洗碗池',kind:'场景',revisionId:'sink-r1',revisionNumber:1,url:()=>image},{id:'drain',name:'下水塞',kind:'道具',revisionId:'drain-r1',revisionNumber:2,url:()=>image}],
        async save(prompt,referenceAssetIds,referenceRevisionIds){
          if(window.offline)throw Error('测试：项目暂时离线');
          window.saved.push({prompt,referenceAssetIds,referenceRevisionIds})
        },
      },materials);
      window.openMoodPrompt=()=>{
        const prompt=${JSON.stringify('@图片1 为角色参考。\n作为视频氛围参考，仅取光影、色彩与环境质感。\n@图片2作为视频氛围参考，仅取光影、色彩与环境质感。\n0-2s 贴地拍摄。')};
        card.replaceChildren();
        videoInputReader(card,grid,'视频提示词',prompt,{text:prompt,identity:'mood-segment',name:'氛围片段',referenceAssetIds:['hero','mood'],
          async save(prompt,referenceAssetIds){window.saved.push({prompt,referenceAssetIds});},
        },[{id:'hero',alias:'@图片1',name:'角色',url:()=>image},{id:'mood',alias:'@图片2',name:'西瓜单格',kind:'氛围宫格',url:()=>image}]);
        card.querySelector('button[aria-label="编辑视频提示词"]').click();
      };
      window.openOrderedPrompt=prompt=>{
        card.replaceChildren();
        const referenceAssetIds=['hero','crop-a','crop-b'];
        const images=referenceAssetIds.map((id,index)=>({id,name:id,alias:'@图片'+(index+1),url:()=>image}));
        videoInputReader(card,grid,'视频提示词',prompt,{text:prompt,identity:'ordered-segment',name:'参考顺序',referenceAssetIds,
          referenceRevisionIds:{'crop-a':'crop-a-v2','crop-b':'crop-b-v3'},
          async save(prompt,referenceAssetIds,referenceRevisionIds){window.saved.push({prompt,referenceAssetIds,referenceRevisionIds});},
        },images);
        card.querySelector('button[aria-label="编辑视频提示词"]').click();
      };
      window.renderVersions=()=>document.querySelector('#versions').append(versionStrip(
        [{id:'v1'},{id:'v2'}],'v1','v2',()=>Promise.resolve(null),()=>true,t=>{window.versionPick=t.id},
        {isCurrent:t=>t.id==='v1',takeArrival:id=>id==='v2'}
      ));
      window.readDraft=(programId)=>videoPromptDraft('shared-segment',programId).read();
      window.openScopedPrompt=(programId,prompt,fail=false,version='v1')=>{
        card.replaceChildren();
        videoInputReader(card,grid,'视频提示词',prompt,{text:prompt,identity:'shared-segment',programId,referenceVersionIds:{hero:version},name:'片段',referenceAssetIds:['hero'],
          async save(value){if(fail)throw Error('制作方案已变化');window.saved.push({programId,value});},
        },[{id:'hero',alias:'@图片1',name:'角色',revisionId:version,revisionNumber:Number(version.slice(1)),url:()=>image}]);
        card.querySelector('[aria-label="编辑视频提示词"]').click();
      };
    `,resolveDir:path.resolve('studio-3d/src')},
    bundle:true,outfile:path.join(output,'prompt-assets.js'),format:'iife',logLevel:'silent',
  });
  await writeFile(path.join(output,'index.html'),'<html lang="zh"><head><meta charset="utf-8"></head><body><section class="video-window"><section class="video-input"><div class="video-desk"></div></section><p class="script-status"></p></section><div id="versions"></div><script src="prompt-assets.js"></script></body></html>');
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:960,height:680}});
  const page=await context.newPage();page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));t.after(()=>assert.deepEqual(errors,[]));
  await page.goto(pathToFileURL(path.join(output,'index.html')).href);
  await page.addStyleTag({path:path.resolve('studio-3d/workstation-ui.css')});
  await page.addStyleTag({content:'.video-input-reader > .bound-media-shelf { width: 160px; }'});
  const shelf=page.getByRole('group',{name:'本段素材',exact:true});
  const cover=shelf.getByRole('button',{name:'预览 @图片1 · 洗碗池 · 版本 1',exact:true});
  assert.equal(await shelf.locator('button').count(),5);
  assert.equal((await shelf.innerText()).trim(),'');
  const layout=await shelf.evaluate(node=>({
    outer:node.clientWidth,inner:node.scrollWidth,
    rows:new Set([...node.children].map(tile=>tile.getBoundingClientRect().top)).size,
  }));
  assert.equal(layout.outer,layout.inner);
  assert.equal(layout.rows,3);
  assert.equal(await shelf.getByRole('button',{name:'@图片5 · 失效参考 · 暂无素材',exact:true}).isDisabled(),true);
  await cover.hover();
  await cover.locator('.bound-media-peek:popover-open img[src]').waitFor();
  assert.equal((await cover.innerText()).trim(),'');
  await cover.click();
  const preview=page.getByRole('dialog',{name:'洗碗池',exact:true});
  await preview.getByRole('img',{name:'洗碗池',exact:true}).waitFor();
  await preview.getByRole('button',{name:'关闭预览',exact:true}).click();
  await preview.waitFor({state:'detached'});
  await page.getByRole('button',{name:'编辑视频提示词',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'编辑视频提示词',exact:true});
  const body=dialog.getByRole('textbox',{name:'提示词正文',exact:true});
  await body.evaluate(element=>{
    const range=document.createRange();range.selectNodeContents(element);range.collapse(false);
    const selection=window.getSelection()!;selection.removeAllRanges();selection.addRange(range);
  });
  await page.keyboard.insertText('@下水');
  const match=dialog.getByRole('button',{name:'添加并插入 @图片2 · 下水塞',exact:true});
  await match.locator('img[src]').waitFor();
  const desktopMenu=await dialog.locator('.at-caret').boundingBox();
  assert.ok(desktopMenu&&desktopMenu.x>=0&&desktopMenu.x+desktopMenu.width<=960);
  await body.press('Enter');
  assert.match(await body.innerText(),/@图片2$/);
  assert.doesNotMatch(await body.innerText(),/@下水/);
  assert.equal(await body.locator('[data-reference="@图片1"]').count(),1);
  await page.setViewportSize({width:430,height:700});
  await page.keyboard.insertText(' @下水');
  const mobileChoice=dialog.getByRole('button',{name:'插入已有 @图片2 · 下水塞',exact:true});
  await mobileChoice.waitFor();
  const mobileMenu=await dialog.locator('.at-caret').boundingBox();
  assert.ok(mobileMenu&&mobileMenu.x>=0&&mobileMenu.x+mobileMenu.width<=430);
  await mobileChoice.click();
  assert.doesNotMatch(await body.innerText(),/@下水/);
  await page.setViewportSize({width:960,height:680});
  const materialButtons=dialog.getByRole('group',{name:'本段素材'}).locator('button');
  assert.equal(await materialButtons.count(),4);
  assert.match(await materialButtons.nth(2).innerText(),/@图片2 · 下水塞/);
  await assertBoundMedia(dialog,['洗碗池','下水塞']);
  await dialog.getByRole('button',{name:'移除 @图片2 · 下水塞',exact:true}).click();
  assert.doesNotMatch(await dialog.getByRole('textbox',{name:'提示词正文',exact:true}).innerText(),/@图片2/);
  await assertBoundMedia(dialog,['洗碗池']);
  assert.equal(await dialog.getByRole('textbox',{name:'提示词正文',exact:true}).locator('[data-reference="@图片1"]').count(),1);
  await dialog.getByRole('button',{name:'插入资产',exact:true}).click();
  await dialog.getByRole('button',{name:'添加并插入 @图片2 · 下水塞',exact:true}).click();
  assert.equal(await dialog.getByRole('button',{name:'保存修改',exact:true}).count(),0);
  await page.evaluate(()=>(window as any).offline=true);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await dialog.waitFor({state:'detached'});
  await page.locator('.video-window > .script-status').getByText(/草稿已保存在本机/).waitFor();
  await page.evaluate(()=>(window as any).offline=false);
  await page.getByRole('button',{name:'编辑视频提示词',exact:true}).click();
  await dialog.getByText(/项目暂时离线/).waitFor();
  await assertBoundMedia(dialog,['洗碗池','下水塞']);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await page.waitForFunction(()=>(window as any).saved.length===1);
  const saved=await page.evaluate(()=>(window as any).saved[0]);
  assert.deepEqual(saved.referenceAssetIds,['sink','drain']);
  assert.deepEqual(saved.referenceRevisionIds,{drain:'drain-r1'});
  assert.match(saved.prompt,/^@图片1.*@图片2$/);
  await page.evaluate(()=>(window as any).renderVersions());
  const historical=page.getByRole('button',{name:'V2 · 历史版本，点击采用'});
  assert.match(await historical.getAttribute('class')||'',/is-historical.*feedback-arrival/);
  await historical.click();
  assert.equal(await page.evaluate(()=>(window as any).versionPick),'v2');
  await page.evaluate(()=>(window as any).openMoodPrompt());
  assert.equal(await dialog.getByRole('textbox',{name:'参考说明',exact:true}).count(),2);
  await dialog.getByRole('button',{name:'移除 @图片2 · 西瓜单格',exact:true}).click();
  assert.equal(await dialog.getByRole('textbox',{name:'参考说明',exact:true}).count(),1);
  assert.equal(await dialog.getByRole('textbox',{name:'镜头内容',exact:true}).innerText(),'贴地拍摄。');
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await page.waitForFunction(()=>(window as any).saved.length===2);
  assert.deepEqual(await page.evaluate(()=>(window as any).saved[1]),{prompt:'@图片1 为角色参考。\n0-2s 贴地拍摄。',referenceAssetIds:['hero']});
  const closeEditor=async()=>{
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await dialog.waitFor({state:'detached'});
  };
  const text=dialog.getByRole('textbox',{name:'提示词正文'});
  await page.evaluate(()=>(window as any).openScopedPrompt('A','共同原稿',true));
  await text.fill('只属于 A 的草稿');await closeEditor();
  await page.evaluate(()=>(window as any).openScopedPrompt('B','共同原稿'));
  assert.equal(await text.innerText(),'共同原稿');
  assert.equal(await dialog.getByRole('button',{name:'对照本地草稿'}).count(),0);
  await closeEditor();
  assert.equal(await page.evaluate(()=>(window as any).readDraft('A').value),'只属于 A 的草稿');
  await page.evaluate(()=>(window as any).openScopedPrompt('A','另一窗口的新稿'));
  assert.equal(await text.innerText(),'另一窗口的新稿');
  await closeEditor();
  await page.evaluate(()=>(window as any).openScopedPrompt('A','另一窗口的新稿'));
  const compare=page.getByRole('dialog',{name:'对照视频提示词草稿'});
  await dialog.getByRole('button',{name:'对照本地草稿'}).click();
  assert.equal(await compare.getByRole('textbox',{name:'当前已保存稿'}).inputValue(),'另一窗口的新稿');
  assert.equal(await compare.getByRole('textbox',{name:'本地草稿'}).inputValue(),'只属于 A 的草稿');
  assert.equal(await compare.getByRole('textbox',{name:'本地草稿'}).isEditable(),false);
  await page.setViewportSize({width:430,height:700});
  assert.ok(await compare.evaluate(node=>node.scrollWidth<=node.clientWidth));
  await compare.getByRole('button',{name:'关闭对照'}).click();
  await text.fill('人工合并后的稿件');await closeEditor();
  assert.deepEqual(await page.evaluate(()=>(window as any).saved.slice(2)),[{programId:'A',value:'人工合并后的稿件'}]);
  assert.equal(await page.evaluate(()=>(window as any).readDraft('A').comparisons[0].value),'只属于 A 的草稿');
  await page.evaluate(()=>(window as any).openScopedPrompt(undefined,'共同原稿',true));
  await text.fill('归属不明的旧草稿');await closeEditor();
  await page.evaluate(()=>(window as any).openScopedPrompt('B','共同原稿'));
  assert.equal(await text.innerText(),'共同原稿');
  await dialog.getByRole('button',{name:'对照本地草稿'}).click();
  assert.equal(await compare.getByRole('textbox',{name:'旧版草稿（方案归属不明）'}).inputValue(),'归属不明的旧草稿');
  await compare.getByRole('button',{name:'关闭对照'}).click();await closeEditor();
  assert.equal(await page.evaluate(()=>(window as any).readDraft().value),'归属不明的旧草稿');
  assert.equal(await page.evaluate(()=>(window as any).saved.length),3);
  const orderedPrompt='参考 @图片3 的侧光，跟拍 @图片1，沿用 @图片2 的色调。';
  const editedPrompt=orderedPrompt.replace(/。$/,'！');
  await page.evaluate(prompt=>(window as any).openOrderedPrompt(prompt),orderedPrompt);
  await text.fill(editedPrompt);await closeEditor();
  assert.deepEqual(await page.evaluate(()=>(window as any).saved.at(-1)),{
    prompt:editedPrompt,referenceAssetIds:['hero','crop-a','crop-b'],referenceRevisionIds:{'crop-a':'crop-a-v2','crop-b':'crop-b-v3'},
  });
  const secondPage=await page.context().newPage();
  await secondPage.goto(page.url());
  await page.evaluate(()=>(window as any).openScopedPrompt('shared','共同原稿'));
  await secondPage.evaluate(()=>(window as any).openScopedPrompt('shared','共同原稿',true));
  const secondEditor=secondPage.getByRole('dialog',{name:'编辑视频提示词'});
  await secondEditor.getByRole('textbox',{name:'提示词正文'}).fill('另一窗口的本地草稿');
  assert.equal(await page.evaluate(()=>(window as any).readDraft('shared').value),'另一窗口的本地草稿');
  await closeEditor();
  assert.equal(await secondPage.evaluate(()=>(window as any).readDraft('shared').value),'另一窗口的本地草稿');
  await secondPage.close();
  const savedCount=await page.evaluate(()=>(window as any).saved.length);
  await page.evaluate(()=>(window as any).openScopedPrompt('invalid','共同原稿'));
  await text.fill('临时引用 @图片9');await closeEditor();
  assert.equal(await page.evaluate(()=>(window as any).saved.length),savedCount);
  await page.evaluate(()=>(window as any).openScopedPrompt('invalid','共同原稿'));
  assert.match(await text.innerText(),/^临时引用 /);
  assert.equal(await text.locator('[data-reference="@图片9"]').count(),1);
  assert.equal(await page.evaluate(()=>(window as any).readDraft('invalid').value),'临时引用 @图片9');
  await dialog.getByRole('alert').filter({hasText:/草稿已保存在本机/}).waitFor();
  await closeEditor();
  await page.evaluate(()=>(window as any).openScopedPrompt('A','共同原稿',true,'v1'));
  await text.fill('第一版草稿');await closeEditor();
  await page.evaluate(()=>(window as any).openScopedPrompt('A','共同原稿',false,'v2'));
  assert.equal(await text.innerText(),'共同原稿');
  await dialog.getByRole('button',{name:'对照本地草稿'}).click();
  await compare.getByRole('textbox',{name:/^本地草稿/}).first().waitFor();
  assert.ok((await compare.getByRole('textbox',{name:/^本地草稿/}).evaluateAll(fields=>fields.map(field=>(field as HTMLTextAreaElement).value))).includes('第一版草稿'));
  await compare.getByRole('button',{name:'关闭对照'}).click();
  await closeEditor();
  await page.evaluate(()=>{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){if(key.includes('video-prompt'))throw new DOMException('模拟容量已满','QuotaExceededError');return set.call(this,key,value)};
    (window as any).openScopedPrompt('C','原稿');
  });
  await text.fill('本地无法保存但项目应保存');await closeEditor();
  assert.deepEqual(await page.evaluate(()=>(window as any).saved.at(-1)),{programId:'C',value:'本地无法保存但项目应保存'});
  await page.evaluate(()=>(window as any).openScopedPrompt('D','原稿',true));
  await text.fill('两边都失败时保留编辑内容');
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await dialog.getByRole('alert').filter({hasText:/项目和本地草稿均未保存/}).waitFor();
  assert.equal(await text.innerText(),'两边都失败时保留编辑内容');
  assert.equal(await dialog.isVisible(),true);
});

async function openProductionVideoFixture(t:TestContext,{prompt='编辑中的提示词',duration=5,promptDocument,recovery}: {prompt?:string;duration?:number;promptDocument?:FrameVideoPromptDocument;recovery?:boolean}={}){
  const output=await mkdtemp(path.join(tmpdir(),'video-direct-submit-'));
  t.after(()=>rm(output,{recursive:true,force:true}));
  if(recovery)await build({entryPoints:[path.resolve('studio-3d/src/workspace-entry.jsx')],bundle:true,format:'iife',globalName:'InkWorkspace',jsx:'automatic',outfile:path.join(output,'workspace-panels.min.js')});
  const bundle=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {bindProject} from './production-link.js';
    import {nativeShotPlan} from './native-shots.js';
    import {productionVideo} from './production-video.js';
    let stop;
    window.openVideo=async()=>{
      stop?.();
      stop=productionVideo(document.querySelector('.script-content'),document.querySelector('.script-status'),await nativeShotPlan());
    };
    bindProject('fixture').then(window.openVideo);
  `},bundle:true,write:false});
  await writeFile(path.join(output,'index.html'),'<!doctype html><html lang="zh"><meta charset="utf-8"><dialog class="video-window" open><div class="script-content"></div><p class="script-status"></p></dialog></html>');
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1100,height:760}});page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const cropImage='data:image/png;base64,'+(await sharp({create:{width:2,height:1,channels:3,background:'#46756e'}}).png().toBuffer()).toString('base64');
  await page.addInitScript({content:`
    const fixture=window.fixture={calls:[],revision:1,programId:'program',tasks:[]};
    const board={id:'board',name:'旧氛围板',purpose:'atmosphere',sourceEpisodeId:'fixture',adoptedRevisionId:'board-v1',revisions:[{id:'board-v1',imagePath:'/board.png'}]};
    const selection={assetId:'board',revisionId:'board-v1',rect:{left:0,top:0,width:2,height:1}};
    const crop={id:'crop',name:'单格',purpose:'atmosphere',sourceEpisodeId:'fixture',atmospherePanel:selection,adoptedRevisionId:'crop-v1',revisions:[{id:'crop-v1',number:1,imagePath:'/crop.png'}]};
    const secondCrop={...crop,id:'second-crop',name:'另一张单格',atmospherePanel:{...selection,rect:{...selection.rect,left:2}},adoptedRevisionId:'crop-v2',revisions:[{...crop.revisions[0],id:'crop-v2'}]};
    const segment={id:'segment',title:'片段一',duration:${JSON.stringify(duration)},continuityMode:'independent',prompt:${JSON.stringify(prompt)},promptDocument:${JSON.stringify(promptDocument)},referenceAssetIds:['board'],sourceShotIds:[]};
    const second={...segment,id:'second',title:'片段二',prompt:'另一段提示词'};
    fixture.segment=segment;
    fixture.second=second;
    const program=()=>({id:fixture.programId,revision:fixture.revision,versionNumber:1,route:'direct',scriptText:'剧本',segments:structuredClone([segment,second])});
    const frame=()=>({programs:[program()],selectedProgramId:fixture.programId,creativeReferences:fixture.scriptImages||[]});
    const editState=()=>fixture.scopedSave?{segmentEditSignatures:Object.fromEntries([segment,second].map(item=>[item.id,JSON.stringify(item)]))}:{};
    window.studio={call:async(method,{action,payload,path})=>{
      if(method==='production.asset'){
        if(fixture.capturePaths)(fixture.mediaPaths||=[]).push(path);
        return ['/board.png','/crop.png','/edited-crop.png','/frozen/crop.png'].includes(path)?${JSON.stringify(cropImage)}:'data:video/mp4;base64,';
      }
      fixture.calls.push({action,payload});
      if(action==='workbench.project'){
        if(fixture.failNextRead){fixture.failNextRead=false;throw Error('读取暂时失败');}
        const assets=fixture.stageCropVersion?[board,...(fixture.cropMaterialized?[crop]:[]),secondCrop]:fixture.withTwoCrops?[board,crop,secondCrop]:fixture.withCrop?[board,crop]:[board];
        return {selectedProject:{id:'fixture',script:'剧本',frame:frame(),assets:structuredClone(fixture.assets??assets)},tasks:structuredClone(fixture.tasks)};
      }
      if(action==='workbench.projectActivity')return {tasks:structuredClone(fixture.tasks)};
      if(action==='frame.state')return {frame:frame(),program:program(),...editState(),...(fixture.checkReferences?{
        segmentPlanBlockers:fixture.segmentBlockers?[{segmentId:'segment',blockers:fixture.segmentBlockers}]:[],
        readySegmentPlanIds:fixture.segmentBlockers?.length?['second']:['segment','second']
      }:{}),adoptableVideoTaskIds:fixture.tasks.filter(task=>task.id==='new-video'&&task.status==='completed').map(task=>task.id)};
      if(action==='frame.program.workspace'){
        if(fixture.checkReferences){
          const failed=payload.segmentId==='segment'&&fixture.missingReference;
          return {programId:fixture.programId,revision:fixture.revision,segments:[{segmentId:payload.segmentId,ready:!failed,blockers:failed?[{code:'reference-file',message:'参考图「厨房」的文件无法读取'}]:[]}]};
        }
        return {revision:fixture.revision,segments:[{segmentId:'segment',blockers:[]}]};
      }
      if(action==='frame.atmosphere.crop'&&fixture.stageCropVersion){
        fixture.cropMaterialized=true;
        crop.revisions.push({id:'crop-edited',number:2,imagePath:'/edited-crop.png'});
        return [structuredClone(crop)];
      }
      if(action==='frame.segment.save'){
        if(payload.programId!==fixture.programId||(!payload.expectedSegmentEditSignature&&payload.expectedRevision!==fixture.revision))throw Error('制作方案已变化，请刷新后保存');
        if(payload.expectedSegmentEditSignature&&payload.expectedSegmentEditSignature!==editState().segmentEditSignatures[payload.segmentId])throw Error('本段已更新，草稿未覆盖');
        if(payload.patch.prompt!==undefined){
          if(fixture.failPromptSave)throw Error('项目暂时离线');
          if(fixture.delayPromptSave){fixture.delayPromptSave=false;await new Promise(resolve=>{fixture.releasePromptSave=resolve;});}
        }
        fixture.revision++;
        if(payload.atmospherePanels){
          segment.referenceAssetIds=payload.atmospherePanels.map(panel=>panel.rect.left===0?'crop':'second-crop');
          if(payload.referenceRevisionIds)segment.referenceBindings=Object.entries(payload.referenceRevisionIds).map(([assetId,revisionId])=>({assetId,revisionId,selectionMode:'fixed'}));
          if(fixture.failAfterSave){fixture.failAfterSave=false;fixture.failNextRead=true;}
        }else Object.assign(segment,payload.patch);
        return {program:program(),frame:frame(),...editState()};
      }
      if(action==='frame.segment.generate')return {program:program(),frame:frame()};
      if(action==='frame.video.generate'){
        if(fixture.failVideoSubmit){fixture.missingReference=true;throw Error('模拟提交前连接失败');}
        (fixture.generatedPrompts||=[]).push(segment.prompt);
        (fixture.generatedDurations||=[]).push(segment.duration);
        return {id:'task',kind:'video',targetId:'segment',status:'queued'};
      }
      if(action==='frame.video.adopt'){segment.adoptedTaskId=payload.taskId;return {program:program(),frame:frame()};}
      if(action==='tasks.query'){
        const task=fixture.tasks.find(item=>item.id===payload.id);
        if(!task)throw Error('找不到原任务');
        if(fixture.recoveredVideo)Object.assign(task,{status:'completed',remoteResolution:'completed',filePath:fixture.recoveredVideo,error:undefined});
        else Object.assign(task,{status:'failed',remoteResolution:'failed',error:'原服务已确认失败'});
        return structuredClone(task);
      }
      throw Error(action);
    }};
  `});
  await page.goto(pathToFileURL(path.join(output,'index.html')).href);
  for(const name of ['studio.css','workstation-ui.css','edit-controls.css'])await page.addStyleTag({path:path.resolve('studio-3d',name)});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  t.after(()=>assert.deepEqual(errors,[]));
  return page;
}

test('missing reference disables only the selected segment and can be checked again without submission',async t=>{
  const page=await openProductionVideoFixture(t);
  await page.evaluate(async()=>{
    const host=window as any;
    host.fixture.checkReferences=true;
    host.fixture.missingReference=true;
    await host.openVideo();
  });
  await page.getByText('参考图「厨房」的文件无法读取',{exact:true}).waitFor();
  const generate=page.getByRole('button',{name:'生成视频',exact:true});
  assert.equal(await generate.isDisabled(),true);
  await page.getByRole('button',{name:'编辑本段参考图',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'编辑视频提示词',exact:true});
  await editor.getByRole('group',{name:'可插入资产',exact:true}).waitFor();
  await editor.getByRole('button',{name:'关闭',exact:true}).click();
  await editor.waitFor({state:'hidden'});
  await page.locator('[data-segment-id="second"]').click();
  await page.waitForFunction(()=>!document.querySelector<HTMLButtonElement>('button[aria-label="生成视频"]')?.disabled);
  await page.locator('[data-segment-id="segment"]').click();
  await page.getByRole('button',{name:'重新检查'}).waitFor();
  await page.evaluate(()=>{(window as any).fixture.missingReference=false;});
  await page.getByRole('button',{name:'重新检查'}).click();
  await page.waitForFunction(()=>!document.querySelector<HTMLButtonElement>('button[aria-label="生成视频"]')?.disabled);
  const calls=await page.evaluate(()=>(window as any).fixture.calls);
  assert.ok(calls.some((call:any)=>call.action==='frame.program.workspace'&&call.payload.segmentId==='second'));
  assert.ok(!calls.some((call:any)=>call.action==='frame.video.generate'));
});

test('缺参考图时可去资产柜，补图后直接从视频卡打开素材选择',async t=>{
  const page=await openProductionVideoFixture(t);
  await page.evaluate(async()=>{
    const host=window as any;
    Object.assign(host.fixture,{checkReferences:true,segmentBlockers:[{code:'references-empty',message:'请为本段选择参考图片'}]});
    host.fixture.segment.referenceAssetIds=[];
    window.addEventListener('studio:station-link',event=>{
      event.preventDefault();
      const {id,resolve}=(event as CustomEvent).detail;
      host.fixture.station=id;resolve(true);
    });
    await host.openVideo();
  });
  await page.getByText('请为本段选择参考图片',{exact:true}).waitFor();
  await page.getByRole('button',{name:'前往资产柜',exact:true}).click();
  assert.equal(await page.evaluate(()=>(window as any).fixture.station),'assets');
  assert.equal(await page.getByRole('button',{name:'生成视频',exact:true}).isDisabled(),true);
  await page.evaluate(async()=>{
    const host=window as any;
    host.fixture.assets=[{id:'character',kind:'character',name:'旅客',adoptedRevisionId:'v1',revisions:[{id:'v1',number:1,imagePath:'/crop.png'}]}];
    await host.openVideo();
  });
  await page.getByRole('button',{name:'编辑本段参考图',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'编辑视频提示词',exact:true});
  await editor.getByRole('button',{name:'添加并插入 @图片1 · 旅客',exact:true}).click();
  await editor.getByRole('button',{name:'关闭',exact:true}).click();
  await editor.waitFor({state:'hidden'});
  const calls=await page.evaluate(()=>(window as any).fixture.calls);
  assert.equal(calls.some((call:any)=>call.action==='frame.video.generate'),false);
  const save=calls.find((call:any)=>call.action==='frame.segment.save');
  assert.deepEqual(save.payload.patch.referenceAssetIds,['character']);
  assert.deepEqual(save.payload.referenceRevisionIds,{character:'v1'});
});

test('从续接拦截跳到上一段时只切换片段，不提交或采用',async t=>{
  const page=await openProductionVideoFixture(t);
  await page.evaluate(async()=>{
    const host=window as any;host.fixture.second.continuityMode='previous';await host.openVideo();
  });
  await page.locator('[data-segment-id="second"]').click();
  assert.equal(await page.getByRole('button',{name:'生成视频',exact:true}).isDisabled(),true);
  await page.getByRole('button',{name:'查看上一段',exact:true}).click();
  assert.equal(await page.locator('[data-segment-id="segment"]').getAttribute('aria-pressed'),'true');
  assert.deepEqual(await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>['frame.video.generate','frame.video.adopt','frame.segment.save'].includes(call.action))),[]);
});

test('旧稿的剧情与动作优先可读，展开设定不改变当前提示词',async t=>{
  const prompt='【世界与叙事基调】\n冷调。\n【本段剧情】\n她听到敲门声。\n【画面与动作】\n她回身。\n【氛围】\n窗外雨声。';
  const page=await openProductionVideoFixture(t,{prompt});
  const view=page.getByRole('region',{name:'提示词预览',exact:true});
  await view.getByText('她回身。',{exact:true}).waitFor();
  assert.equal(await view.getByRole('heading').first().textContent(),'本段剧情');
  const summary=view.getByText('设定与参考',{exact:true});
  assert.equal(await view.getByText('窗外雨声。',{exact:true}).isVisible(),false);
  await summary.press('Enter');
  await view.getByText('窗外雨声。',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).fixture.segment.prompt),prompt);
  assert.equal(await page.evaluate(()=>(window as any).fixture.calls.some((call:any)=>call.action==='frame.segment.save')),false);
});

test('摄影机从 JSON 预览风格和镜头，恢复草稿并保存结构化编辑',{timeout:30000},async t=>{
  const document:FrameVideoPromptDocument={version:1,sceneNumber:'一',sceneTitle:'关门',styleConcept:'木刻\n黑白',overview:'守塔人关门。',
    references:['@图片1 固定守塔人的外形。','环境参考\n第二行'],assetConsistency:'窗光从左侧照入。',notes:['留住门闩声。'],
    shots:[{number:7,camera:'门内|近景',duration:2,action:'守塔人握住门把。\n0-5s'},{number:8,camera:'定机',duration:2,action:'守塔人关门。'}]};
  const source=renderFrameVideoPromptDocument(document);
  assert.ok(source.startsWith('风格＋概念：木刻 黑白'));
  const page=await openProductionVideoFixture(t,{prompt:source,duration:4,promptDocument:document});
  const preview=page.getByRole('region',{name:'提示词预览',exact:true});
  const open=page.getByRole('button',{name:'编辑视频提示词',exact:true});
  const editor=page.getByRole('dialog',{name:'编辑视频提示词'});
  const close=editor.getByRole('button',{name:'关闭',exact:true});
  const style=editor.getByRole('textbox',{name:'风格＋概念'});
  const camera=editor.getByRole('region',{name:'镜头 7',exact:true}).getByRole('textbox',{name:'镜头描述'});
  await preview.getByText('门内|近景',{exact:true}).waitFor();
  assert.equal(await preview.getByRole('heading',{level:4}).first().textContent(),'分场一');
  const context=preview.locator('details').filter({hasText:'设定与参考'});
  assert.equal(await context.getAttribute('open'),null);
  await context.locator('summary').press('Enter');
  await context.getByRole('heading',{name:'风格＋概念',exact:true}).waitFor();
  await context.getByText('木刻\n黑白',{exact:true}).waitFor();
  await preview.getByRole('region',{name:'镜头 7',exact:true}).getByText(/0-5s/).waitFor();

  await page.getByRole('button',{name:/片段二/}).click();
  await page.locator('.video-input-reader').getByRole('paragraph').filter({hasText:/^另一段提示词$/}).waitFor();
  assert.equal(await preview.count(),0);
  await page.getByRole('button',{name:/片段一/}).click();
  assert.equal(await open.textContent(),'');
  assert.equal(await open.locator('svg.pixel-edit-icon[aria-hidden="true"]').count(),1);
  assert.equal(await open.getAttribute('title'),'编辑视频提示词');
  assert.deepEqual(await open.evaluate(button=>{
    const bounds=button.getBoundingClientRect();
    return [bounds.width,bounds.height,getComputedStyle(button.querySelector('path')!).fill];
  }),[32,32,'rgb(0, 0, 0)']);
  await open.focus();
  await open.press('Enter');
  await close.click();await editor.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>call.action==='frame.segment.save').length),0);

  await page.evaluate(()=>{(window as any).fixture.failPromptSave=true;});
  await open.click();
  assert.equal(await style.textContent(),'木刻\n黑白');
  const firstCut=editor.getByRole('region',{name:'镜头 7',exact:true}).getByRole('spinbutton',{name:'结束时间（秒）'});
  await firstCut.fill('1.5');
  assert.equal(await firstCut.getAttribute('aria-invalid'),null);
  const cut=editor.getByRole('region',{name:'镜头 8',exact:true}).getByRole('spinbutton',{name:'结束时间（秒）'});
  await cut.fill('5');
  await style.fill('水墨留白');await camera.fill('门内｜跟拍');
  await editor.getByRole('button',{name:'添加补充说明'}).click();
  await editor.getByRole('textbox',{name:'补充说明'}).last().fill('保留雨声。');
  await close.click();await editor.waitFor({state:'detached'});
  await page.evaluate(()=>{(window as any).fixture.failPromptSave=false;});
  await page.getByRole('button',{name:'打开草稿重试',exact:true}).click();
  assert.equal(await camera.textContent(),'门内｜跟拍');
  assert.equal(await style.textContent(),'水墨留白');
  await close.click();await editor.waitFor({state:'detached'});

  const expected={...document,styleConcept:'水墨留白',notes:['留住门闩声。','保留雨声。'],shots:[{...document.shots[0],camera:'门内｜跟拍',duration:1.5},{...document.shots[1],duration:3.5}]};
  const patch=await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>call.action==='frame.segment.save').at(-1).payload.patch);
  assert.deepEqual(patch,{prompt:renderFrameVideoPromptDocument(expected),promptDocument:expected,duration:5});
  await preview.getByText('门内｜跟拍',{exact:true}).waitFor();
  await preview.getByText('设定与参考',{exact:true}).click();
  await preview.getByText('水墨留白',{exact:true}).waitFor();
  await open.click();assert.equal(await camera.textContent(),'门内｜跟拍');
  await close.click();await editor.waitFor({state:'detached'});

  await page.evaluate(()=>{(window as any).fixture.failPromptSave=true;});
  await open.click();await camera.fill('门内|跟拍');
  await close.click();await editor.waitFor({state:'detached'});
  await page.evaluate(async()=>{
    const host=window as any;
    host.fixture.segment.promptDocument.shots[0].camera='门内／跟拍';
    host.fixture.failPromptSave=false;
    await host.openVideo();
  });
  await page.getByRole('button',{name:'打开草稿重试',exact:true}).click();
  assert.equal(await camera.textContent(),'门内／跟拍');
  await editor.getByRole('button',{name:'对照本地草稿'}).click();
  const compare=page.getByRole('dialog',{name:'对照视频提示词草稿'});
  await compare.getByRole('region',{name:'本地草稿',exact:true}).getByText('门内|跟拍',{exact:true}).waitFor();
  await compare.getByRole('region',{name:'当前已保存稿',exact:true}).getByText('门内／跟拍',{exact:true}).waitFor();
  await compare.getByRole('button',{name:'关闭对照'}).click();
  await close.click();await editor.waitFor({state:'detached'});
});

test('删除 JSON 原有镜头和参考后同步结构文档、编号、时长及发送稿',{timeout:20000},async t=>{
  const original:FrameVideoPromptDocument={version:1,sceneNumber:'一',sceneTitle:'灯室',overview:'关门。',
    references:['@图片1 灯室的氛围。'],notes:[],shots:[
      {number:7,camera:'近景',duration:2,action:'拿起钥匙。'},{number:8,camera:'定机',duration:4,action:'关门。'},
    ]};
  const page=await openProductionVideoFixture(t,{prompt:renderFrameVideoPromptDocument(original),duration:6,promptDocument:original});
  const editor=page.getByRole('dialog',{name:'编辑视频提示词'}),open=page.getByRole('button',{name:'编辑视频提示词',exact:true});
  await open.click();
  await editor.getByRole('button',{name:'删除参考说明'}).click();
  await editor.getByRole('button',{name:'删除镜头 7'}).click();
  const remaining=editor.getByRole('region',{name:'镜头 7',exact:true});
  assert.equal(await remaining.getByRole('spinbutton',{name:'开始时间（秒）'}).inputValue(),'0');
  assert.equal(await remaining.getByRole('spinbutton',{name:'结束时间（秒）'}).inputValue(),'4');
  await editor.getByRole('button',{name:'关闭',exact:true}).click();
  await editor.waitFor({state:'detached'});
  const expected={...original,references:[],shots:[{...original.shots[1],number:7}]};
  const segment=await page.evaluate(()=>(window as any).fixture.segment);
  assert.deepEqual(segment.promptDocument,expected);
  assert.equal(segment.prompt,renderFrameVideoPromptDocument(expected));assert.equal(segment.duration,4);
  assert.deepEqual(segment.referenceAssetIds,[]);
  await page.getByRole('button',{name:'生成视频',exact:true}).click();
  await page.waitForFunction(()=>(window as any).fixture.generatedPrompts?.length===1);
  assert.deepEqual(await page.evaluate(()=>(window as any).fixture.generatedPrompts),[segment.prompt]);
  await open.click();await editor.getByRole('button',{name:'删除镜头 7'}).click();
  await editor.getByText('请先添加镜头，再提交视频。',{exact:true}).waitFor();
  await editor.getByRole('button',{name:'关闭',exact:true}).click();await editor.waitFor({state:'detached'});
  await page.getByRole('button',{name:'打开草稿重试'}).click();
  assert.equal(await editor.locator('[data-kind="shot"]').count(),0);
  await editor.getByRole('button',{name:'添加镜头',exact:true}).click();
  await editor.getByRole('textbox',{name:'动作内容',exact:true}).fill('推开门。');
  await editor.getByRole('button',{name:'关闭',exact:true}).click();await editor.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>(window as any).fixture.segment.promptDocument.shots),[{number:1,camera:'',duration:4,action:'推开门。'}]);
});

test('摄影机按当前片段显示同一套只读预览和可编辑字段',{timeout:30000},async t=>{
  const source='分场一｜关门\n分场描述：守塔人关门。\n@图片1 固定守塔人的外形。\n资产一致性：窗光从左侧照入。\n镜头7｜门内近景｜2秒｜守塔人握住门把。\n镜头8｜侧面固定｜2秒｜守塔人把门关上。';
  const page=await openProductionVideoFixture(t,{prompt:source,duration:4});
  const preview=page.getByRole('region',{name:'提示词预览',exact:true});
  await preview.waitFor();
  const shot=preview.getByRole('region',{name:'镜头 7',exact:true});
  await shot.getByText('门内近景',{exact:true}).waitFor();
  assert.equal(await preview.getByRole('textbox').count(),0);
  assert.equal(await preview.getByRole('spinbutton').count(),0);
  await preview.getByText('设定与参考',{exact:true}).click();
  assert.equal(await preview.getByRole('region',{name:'参考图',exact:true}).locator('[data-reference]').count(),1);
  await preview.getByRole('region',{name:'资产一致性',exact:true}).getByText('窗光从左侧照入。').waitFor();
  assert.equal(await shot.locator('.shot-preview-range').textContent(),'0–2 秒');
  assert.equal(await preview.locator('.prompt-blocks').evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);

  await page.getByRole('button',{name:/片段二/}).click();
  await preview.waitFor({state:'detached'});
  await page.locator('.video-input-reader').getByRole('paragraph').filter({hasText:/^另一段提示词$/}).waitFor();
  await page.getByRole('button',{name:/片段一/}).click();
  await shot.getByText('门内近景',{exact:true}).waitFor();
  await page.getByRole('button',{name:'编辑视频提示词',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'编辑视频提示词'});
  await editor.getByRole('region',{name:'镜头 8',exact:true}).getByRole('textbox',{name:'动作内容'}).fill('守塔人关门，门闩落下。');
  await editor.getByRole('region',{name:'镜头 8',exact:true}).getByRole('spinbutton',{name:'结束时间（秒）'}).fill('5');
  await editor.getByRole('button',{name:'关闭',exact:true}).click();
  await editor.waitFor({state:'detached'});
  const secondShot=preview.getByRole('region',{name:'镜头 8',exact:true});
  await secondShot.getByText('守塔人关门，门闩落下。',{exact:true}).waitFor();
  assert.equal(await secondShot.locator('.shot-preview-range').textContent(),'2–5 秒');
  await page.getByRole('button',{name:'生成视频',exact:true}).click();
  await page.waitForFunction(()=>(window as any).fixture.generatedDurations?.length===1);
  const result=await page.evaluate(()=>(window as any).fixture);
  assert.deepEqual(result.generatedDurations,[5]);
  assert.deepEqual(result.generatedPrompts,[source.replace('侧面固定｜2秒｜守塔人把门关上。','侧面固定｜3秒｜守塔人关门，门闩落下。')]);
});

test('修改分镜裁图可选择资产版本、拖入和选取本地图片，只发送保留的参考',{timeout:30000},async t=>{
  const page=await openProductionVideoFixture(t);
  const temp=await mkdtemp(path.join(tmpdir(),'crop-edit-references-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const dropPath=path.join(temp,'木纹.png'),filePickerPath=path.join(temp,'灯光.png');
  await Promise.all([sharp({create:{width:7,height:5,channels:3,background:'#93562a'}}).png().toFile(dropPath),
    sharp({create:{width:4,height:9,channels:3,background:'#ffeebe'}}).png().toFile(filePickerPath)]);
  await page.getByRole('button',{name:'编辑视频提示词',exact:true}).waitFor();
  await page.evaluate(async({dropPath,filePickerPath})=>{
    const host=window as any,bridge=host.studio,original=bridge.call;
    const projectId='fixture';
    const revisions=[{id:'k1',number:1,imagePath:'/board.png'},{id:'k2',number:2,imagePath:'/edited-crop.png'}];
    const keyAsset={id:'key',kind:'prop',name:'铜钥匙',adoptedRevisionId:'k2',revisions};
    host.fixture.withCrop=true;
    const {selectedProject}=await original('production.call',{action:'workbench.project',payload:{projectId}});
    const crop=selectedProject.assets.find((asset:{id:string})=>asset.id==='crop');
    host.fixture.assets=[...selectedProject.assets,keyAsset];
    const filePaths=new Map([['木纹.png',dropPath],['灯光.png',filePickerPath]]);
    bridge.pathForFile=(file:File)=>filePaths.get(file.name);
    bridge.call=async(method:string,request:any)=>{
      if(request.action==='frame.atmosphere.crop')return [structuredClone(crop)];
      if(request.action==='assets.generate'){
        host.fixture.calls.push(structuredClone(request));
        return {id:'modified-crop',kind:'image',targetId:'crop',status:'queued'};
      }
      return original(method,request);
    };
    await host.openVideo();
  },{dropPath,filePickerPath});
  await expandAtmosphere(page);
  await page.getByRole('button',{name:'编辑裁图 1',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'编辑氛围裁图'}),picked=editor.getByRole('group',{name:'已选修改参考图'});
  await editor.getByRole('button',{name:'从资产选择'}).click();
  const asset=editor.getByRole('button',{name:'铜钥匙 · V1',exact:true});
  await asset.click();
  assert.equal(await asset.getAttribute('aria-pressed'),'true');
  assert.equal(await editor.getByRole('button',{name:'铜钥匙 · V2',exact:true}).getAttribute('aria-pressed'),'false');
  await editor.getByRole('button',{name:'从资产选择'}).click();
  await picked.locator('img[src]').first().waitFor({state:'attached'});

  const textBox=editor.getByRole('textbox',{name:'修改描述'});
  await textBox.scrollIntoViewIfNeeded();
  const box=await textBox.boundingBox();assert.ok(box);
  const session=await page.context().newCDPSession(page);
  const at={x:box.x+box.width/2,y:box.y+box.height/2,data:{items:[],files:[dropPath],dragOperationsMask:1}};
  for(const type of ['dragEnter','dragOver','drop'] as const)await session.send('Input.dispatchDragEvent',{type,...at});
  await picked.getByRole('button',{name:/移除.*木纹/}).waitFor();

  const chooser=page.waitForEvent('filechooser');
  await editor.getByRole('button',{name:'上传图片',exact:true}).click();
  await (await chooser).setFiles(filePickerPath);
  await picked.getByRole('button',{name:/移除.*灯光/}).click();
  assert.equal(await picked.getByRole('button',{name:/移除.*灯光/}).count(),0);
  await textBox.fill('沿用原构图，替换钥匙并参考木纹。');
  await editor.getByRole('button',{name:'生成修改版'}).click();
  const requests=await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>call.action==='assets.generate'));
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].payload,{
    projectId:'fixture',assetId:'crop',revisionId:'crop-v1',useRevisionAsBase:true,editSelectedRevision:true,
    changeRequest:'沿用原构图，替换钥匙并参考木纹。',editReferences:[{assetId:'key',revisionId:'k1'},{path:dropPath}],
  });
});

test('剧本上传的道具可手动插入，选择器和新增参考说明本身不会采用图片',{timeout:20000},async t=>{
  const page=await openProductionVideoFixture(t,{prompt:'故事内容：车停下。\n0-5s 驾驶员看向车窗。'});
  const edit=page.getByRole('button',{name:'编辑视频提示词',exact:true});
  await edit.waitFor();
  const hash='a'.repeat(64);
  await page.evaluate(async hash=>{
    const host=window as any,fixture=host.fixture;
    fixture.segment.referenceAssetIds=[];fixture.segment.referenceBindings=[];
    const car={id:'prop-car',name:'银灰跑车',type:'prop',scope:'project',imagePath:'/crop.png',contentHash:hash};
    fixture.scriptImages=[car,{...car,id:'private',name:'资产专用图',scope:'asset'}];
    await host.openVideo();
  },hash);
  await edit.click();
  const dialog=page.getByRole('dialog',{name:'编辑视频提示词',exact:true});
  const chooser=dialog.getByRole('button',{name:'插入资产',exact:true});
  const close=dialog.getByRole('button',{name:'关闭',exact:true});
  const duration=dialog.locator('.video-editor-duration');
  assert.equal(await duration.innerText(),'本段 5 秒');
  await chooser.click();
  const choice=dialog.getByRole('button',{name:'添加并插入 @图片1 · 银灰跑车',exact:true});
  assert.match(await choice.innerText(),/剧本参考图 · 道具/);
  assert.equal(await dialog.getByRole('button',{name:/资产专用图/}).count(),0);
  await assertBoundMedia(dialog,[]);
  await close.click();await dialog.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>(window as any).fixture.calls.filter((c:any)=>c.action==='frame.segment.save').length),0);
  await edit.click();
  const field=dialog.getByRole('textbox',{name:'镜头内容',exact:true});
  await field.click();await field.press('End');
  await chooser.click();await choice.click();
  await assertBoundMedia(dialog,['银灰跑车']);
  await dialog.getByRole('spinbutton',{name:'结束时间（秒）'}).fill('7');
  assert.equal(await duration.innerText(),'本段 7 秒');
  await close.click();await dialog.waitFor({state:'detached'});
  const saved=await page.evaluate(()=>(window as any).fixture.calls.filter((c:any)=>c.action==='frame.segment.save').at(-1).payload);
  const id='script-ref:fixture:prop-car';
  assert.deepEqual(saved.patch.referenceAssetIds,[id]);assert.match(saved.patch.prompt,/@图片1/);
  assert.deepEqual(saved.referenceRevisionIds,{[id]:'script-image:'+hash});assert.equal(saved.patch.duration,7);
  await page.evaluate(async ({id,hash})=>{
    const host=window as any,fixture=host.fixture;
    fixture.scriptImages=[];
    fixture.segment.referenceBindings=[{assetId:id,name:'银灰跑车',creativeReference:{id:'prop-car',type:'prop'},revisionId:'script-image:'+hash,imagePath:'/frozen/crop.png',selectionMode:'fixed'}];
    await host.openVideo();
  },{id,hash});
  await edit.click();
  assert.equal(await duration.innerText(),'本段 7 秒');
  await assertBoundMedia(dialog,['银灰跑车']);
  await dialog.getByRole('button',{name:'移除 @图片1 · 银灰跑车',exact:true}).click();await close.click();
  await dialog.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>(window as any).fixture.segment.referenceAssetIds),[]);
});

test('摄影机同步逐镜切点，追加镜头，并按保存后的全文和时长提交视频',{timeout:30000},async t=>{
  const source=[
    '@图片1 为陈师傅参考。',
    '故事内容：黄昏的修鞋铺里，工作台上放着黄铜钥匙和修好的皮鞋，陈师傅取下门上的营业牌。',
    '',
    '0-1s 修鞋铺工作台，固定近景；工作台上放着一把黄铜钥匙和一双修好的皮鞋。',
    '1-4s 修鞋铺玻璃门内，固定中景；陈师傅伸手取下营业牌。原对白：陈师傅：「明天见。」；音效：门铃轻响。',
  ].join('\n');
  const page=await openProductionVideoFixture(t,{prompt:source,duration:4});
  const middleEdit=source.replace('黄昏的','打烊前的').replace('固定近景','俯拍特写')
    .replace('0-1s','0-1.5s').replace('1-4s','1.5-4s').replace('门铃轻响','门轴轻响');
  const edited=middleEdit+'\n4-5s 固定远景，陈师傅关灯。';
  const generate=page.getByRole('button',{name:'生成视频',exact:true});
  await generate.waitFor();
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    document.querySelector('.video-window')!.classList.add('script-window');
    fixture.assets=[{id:'chen',kind:'character',name:'陈师傅',adoptedRevisionId:'chen-v1',
      revisions:[{id:'chen-v1',number:1,imagePath:'/crop.png'}]}];
    fixture.segment.referenceAssetIds=['chen'];
    fixture.segment.referenceBindings=[{assetId:'chen',revisionId:'chen-v1',imagePath:'/crop.png',selectionMode:'fixed'}];
    fixture.tasks=[{id:'earlier-take',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'completed',
      filePath:'/earlier.mp4',prompt:'早先版本：工作台上只有一把钥匙。'}];
    await host.openVideo();
  });
  const reader=page.locator('.video-input-reader');
  const openEditor=reader.getByRole('button',{name:'编辑视频提示词',exact:true});
  await openEditor.click();
  const editor=page.getByRole('dialog',{name:'编辑视频提示词',exact:true});
  const close=editor.getByRole('button',{name:'关闭',exact:true});
  const shot=(name:string)=>editor.getByRole('region',{name,exact:true});
  const shot1=shot('镜头 01'),shot2=shot('镜头 02'),shot3=shot('镜头 03');
  const start=(card:typeof shot1)=>card.getByRole('spinbutton',{name:'开始时间（秒）',exact:true});
  const end=(card:typeof shot1)=>card.getByRole('spinbutton',{name:'结束时间（秒）',exact:true});
  assert.deepEqual(await editor.getByRole('heading',{level:4}).allTextContents(),['参考图','故事内容','镜头 01 · 1 秒','镜头 02 · 3 秒']);
  const references=editor.getByRole('textbox',{name:'参考说明',exact:true});
  assert.equal(await references.locator('[data-reference="@图片1"]').count(),1);
  await assertBoundMedia(editor,['陈师傅']);
  const story=editor.getByRole('textbox',{name:'故事内容',exact:true});
  const camera=shot1.getByRole('textbox',{name:'镜头内容',exact:true});
  const sound=shot2.getByRole('textbox',{name:'镜头内容',exact:true});
  assert.equal(await shot1.getByRole('textbox').count(),1);
  assert.match(await camera.innerText(),/工作台上放着一把黄铜钥匙和一双修好的皮鞋。/);
  assert.match(await sound.innerText(),/陈师傅：「明天见。」/);
  assert.equal(await start(shot1).inputValue(),'0');
  assert.equal(await end(shot1).inputValue(),'1');
  assert.equal(await start(shot2).inputValue(),'1');
  assert.equal(await end(shot2).inputValue(),'4');

  await end(shot2).fill('0');
  assert.equal(await end(shot2).getAttribute('aria-invalid'),'true');
  assert.equal(await shot2.getByRole('heading').textContent(),'镜头 02 · 3 秒');
  await shot2.getByRole('status').filter({hasText:/结束.*开始/}).waitFor();
  await close.click();
  assert.equal(await editor.isVisible(),true);
  assert.equal(await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>call.action==='frame.segment.save').length),0);
  await end(shot2).press('Escape');
  assert.equal(await end(shot2).inputValue(),'4');
  assert.equal(await end(shot2).getAttribute('aria-invalid'),null);

  await end(shot1).fill('2');
  await start(shot2).focus();
  assert.equal(await start(shot2).inputValue(),'2');
  await start(shot2).fill('1.5');
  await story.focus();
  assert.equal(await end(shot1).inputValue(),'1.5');
  assert.equal(await shot1.getByRole('heading').textContent(),'镜头 01 · 1.5 秒');
  assert.equal(await shot2.getByRole('heading').textContent(),'镜头 02 · 2.5 秒');
  await story.fill((await story.innerText()).replace('黄昏的','打烊前的'));
  await camera.fill((await camera.innerText()).replace('固定近景','俯拍特写'));
  await sound.fill((await sound.innerText()).replace('门铃轻响','门轴轻响'));
  await close.click();
  await editor.waitFor({state:'detached'});
  const cutSave=await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>call.action==='frame.segment.save').at(-1).payload);
  assert.equal(cutSave.patch.prompt,middleEdit);
  assert.equal(cutSave.patch.duration,undefined);

  await openEditor.click();
  await editor.getByRole('button',{name:'添加镜头',exact:true}).click();
  assert.equal(await start(shot3).inputValue(),'4');
  assert.equal(await end(shot3).inputValue(),'5');
  assert.equal(await shot3.getByRole('textbox').count(),1);
  await shot3.getByRole('textbox',{name:'镜头内容',exact:true}).fill('固定远景，陈师傅关灯。');
  await close.click();
  await editor.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>(window as any).fixture.segment.prompt),edited);

  await reader.getByRole('region',{name:'故事内容',exact:true}).getByText(/打烊前的修鞋铺/).waitFor();
  const shots=reader.locator('[data-kind=shot]');
  assert.deepEqual(await shots.locator('.shot-preview-range').allTextContents(),['0–1.5 秒','1.5–4 秒','4–5 秒']);
  const shotText=await shots.locator('.shot-detail .prompt-block-body').allTextContents();
  assert.deepEqual(shotText,edited.split('\n').filter(line=>/^\d/u.test(line)).map(line=>line.slice(line.indexOf(' ')+1)));
  await reader.getByText('设定与参考',{exact:true}).click();
  const ref=reader.getByRole('region',{name:'参考图',exact:true});
  assert.equal(await ref.locator('[data-reference="@图片1"]').count(),1);
  await ref.getByText(/为陈师傅参考/).waitFor();
  await openEditor.click();
  assert.match(await camera.innerText(),/俯拍特写/);
  assert.equal(await end(shot1).inputValue(),'1.5');
  assert.equal(await start(shot2).inputValue(),'1.5');
  assert.equal(await end(shot2).inputValue(),'4');
  assert.equal(await start(shot3).inputValue(),'4');
  assert.equal(await end(shot3).inputValue(),'5');
  assert.equal(await shot3.getByRole('textbox',{name:'镜头内容',exact:true}).innerText(),'固定远景，陈师傅关灯。');
  await assertBoundMedia(editor,['陈师傅']);
  assert.match(await sound.innerText(),/门轴轻响/);
  await page.setViewportSize({width:430,height:700});
  await sound.scrollIntoViewIfNeeded();
  assert.ok(await editor.evaluate(node=>node.scrollWidth<=node.clientWidth));
  assert.equal(await editor.getByRole('button',{name:'下一组模块'}).count(),0);
  await close.click();
  await editor.waitFor({state:'detached'});
  await page.setViewportSize({width:1100,height:760});
  await page.locator('button[data-version="earlier-take"]').click();
  await reader.getByText('早先版本：工作台上只有一把钥匙。',{exact:true}).waitFor();
  assert.equal(await openEditor.count(),0);
  await page.getByRole('button',{name:'本段生成设置',exact:true}).click();
  await generate.click();
  await page.waitForFunction(()=>(window as any).fixture.generatedPrompts?.length===1);
  const submission=await page.evaluate(()=>{
    const {calls,generatedPrompts,generatedDurations,revision,segment}=(window as any).fixture;
    return {operations:calls.filter((call:any)=>['frame.segment.save','frame.video.generate'].includes(call.action)),
      generatedPrompts,generatedDurations,referenceIds:segment.referenceAssetIds,revision};
  });
  const saved=submission.operations.at(-2),sent=submission.operations.at(-1);
  assert.equal(saved.action,'frame.segment.save');
  assert.equal(saved.payload.patch.prompt,edited);
  assert.equal(saved.payload.patch.duration,5);
  assert.deepEqual(submission.referenceIds,['chen']);
  assert.deepEqual(saved.payload.referenceRevisionIds,{chen:'chen-v1'});
  assert.equal(sent.action,'frame.video.generate');
  assert.deepEqual(sent.payload,{projectId:'fixture',programId:'program',expectedRevision:submission.revision,segmentId:'segment',regenerate:false});
  assert.deepEqual(submission.generatedPrompts,[edited]);
  assert.deepEqual(submission.generatedDurations,[5]);
});

const shopStory='故事内容：修鞋铺即将打烊。';
const twoShopShots=shopStory+'\n0-1s 机位：近景；动作：钥匙落在台面。\n1-4s 机位：中景；动作：陈师傅收起营业牌。';
const closingShot='门外远景，陈师傅关灯。';
test('删除默认参考说明和原有镜头重排绑定与时间，保存后按新稿生成',{timeout:20000},async t=>{
  const prompt='@图片1 和 @图片2 为人物与门参考。\n参考图：保留原色。\n故事内容：开门。\n0-2s @图片2 门框。\n2-4s 过渡。\n4-6s @图片3 钥匙。';
  const page=await openProductionVideoFixture(t,{prompt,duration:6});
  const edit=page.getByRole('button',{name:'编辑视频提示词',exact:true});
  await edit.waitFor();
  await page.evaluate(async()=>{
    const host=window as any,ids=['hero','door','key'],fixture=host.fixture;
    fixture.assets=ids.map((id,i)=>({id,kind:'prop',name:['手套','门框','钥匙'][i],adoptedRevisionId:id+'v1',revisions:[{id:id+'v1',number:1,imagePath:'/crop.png'}]}));
    fixture.segment.referenceAssetIds=ids;
    fixture.segment.referenceBindings=fixture.assets.map((asset:{id:string;name:string})=>({assetId:asset.id,name:asset.name,revisionId:asset.id+'v1',imagePath:'/crop.png',selectionMode:'fixed'}));
    await host.openVideo();
  });
  await edit.click();
  const dialog=page.getByRole('dialog',{name:'编辑视频提示词'}),removeRow=dialog.getByRole('button',{name:'删除参考说明'});
  assert.equal(await removeRow.count(),2);
  await removeRow.first().click();
  await assertBoundMedia(dialog,['门框','钥匙']);
  assert.equal(await dialog.getByRole('textbox',{name:'参考说明'}).innerText(),'保留原色。');
  await removeRow.click();
  await dialog.getByRole('button',{name:'删除镜头 02'}).click();
  const shots=dialog.getByRole('region',{name:/^镜头 \d+$/});
  assert.equal(await shots.count(),2);
  assert.equal(await shots.last().getByRole('spinbutton',{name:'开始时间（秒）'}).inputValue(),'2');
  assert.equal(await dialog.locator('.video-editor-duration').innerText(),'本段 4 秒');
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();await dialog.waitFor({state:'detached'});
  const expected='故事内容：开门。\n0-2s @图片1 门框。\n2-4s @图片2 钥匙。';
  const saved=await page.evaluate(()=>(window as any).fixture.calls.filter((c:any)=>c.action==='frame.segment.save').at(-1).payload);
  assert.deepEqual(saved.patch,{prompt:expected,duration:4,referenceAssetIds:['door','key']});
  assert.deepEqual(saved.referenceRevisionIds,{door:'doorv1',key:'keyv1'});
  await edit.click();
  assert.equal(await removeRow.count(),0);assert.equal(await shots.count(),2);
  assert.match(await shots.last().getByRole('textbox').innerText(),/钥匙/);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();await dialog.waitFor({state:'detached'});
  await page.getByRole('button',{name:'生成视频',exact:true}).click();
  await page.waitForFunction(()=>(window as any).fixture.generatedPrompts?.length===1);
  assert.deepEqual(await page.evaluate(()=>(window as any).fixture.generatedPrompts),[expected]);
});

test('最后一镜及最后一个显式图片引用可删为空稿，重开后能添加替代镜头',{timeout:15000},async t=>{
  const page=await openProductionVideoFixture(t,{prompt:'@图片1 为场景参考。\n0-4s 旧画面。',duration:4});
  const edit=page.getByRole('button',{name:'编辑视频提示词'}),dialog=page.getByRole('dialog',{name:'编辑视频提示词'});
  await edit.click();
  await dialog.getByRole('button',{name:'删除参考说明'}).click();
  await assertBoundMedia(dialog,[]);
  await dialog.getByRole('button',{name:'删除镜头 01'}).click();
  await dialog.getByText('已删除全部镜头，可添加镜头').waitFor();
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();await dialog.waitFor({state:'detached'});
  assert.equal(await page.getByRole('button',{name:'生成视频',exact:true}).isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>{const s=(window as any).fixture.segment;return [s.prompt,s.duration,s.referenceAssetIds]}),['',4,[]]);
  await edit.click();assert.equal(await dialog.getByRole('region',{name:/^镜头 \d+$/}).count(),0);
  await dialog.getByRole('button',{name:'添加镜头'}).click();
  const first=dialog.getByRole('region',{name:'镜头 01'});
  assert.equal(await first.getByRole('spinbutton',{name:'结束时间（秒）'}).inputValue(),'4');
  await first.getByRole('textbox').fill('新画面。');
  await dialog.getByRole('button',{name:'添加镜头'}).click();
  await dialog.getByRole('button',{name:'删除镜头 02'}).click();
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();await dialog.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>(window as any).fixture.segment.prompt),'0-4s 新画面。');
});

async function appendClosingShot(editor:Locator){
  await editor.getByRole('button',{name:'添加镜头',exact:true}).click();
  const added=editor.getByRole('region',{name:/^镜头 \d+$/}).last();
  await added.getByRole('textbox',{name:'镜头内容',exact:true}).fill(closingShot);
}
for(const example of [
  {name:'只改末镜结束时间',source:twoShopShots,initialDuration:4,expected:twoShopShots.replace('1-4s','1-6s'),duration:6,
    edit:(editor:Locator)=>editor.getByRole('region',{name:'镜头 02'}).getByRole('spinbutton',{name:'结束时间（秒）'}).fill('6')},
  {name:'只改末镜动作',source:twoShopShots,initialDuration:4,expected:twoShopShots.replace('收起营业牌','擦净玻璃门'),duration:4,
    edit:(editor:Locator)=>editor.getByRole('region',{name:'镜头 02'}).getByRole('textbox',{name:'镜头内容'}).fill('机位：中景；动作：陈师傅擦净玻璃门。')},
  {name:'只追加一镜',source:twoShopShots,initialDuration:4,expected:twoShopShots+'\n4-5s '+closingShot,duration:5,edit:appendClosingShot},
  {name:'无时间码的正文添加首镜',source:shopStory,initialDuration:7,expected:shopStory+'\n0-7s '+closingShot,duration:7,edit:appendClosingShot},
]){
  test('摄影机'+example.name+'后按保存的正文与时长生成',{timeout:15000},async t=>{
    const page=await openProductionVideoFixture(t,{prompt:example.source,duration:example.initialDuration});
    await page.getByRole('button',{name:'编辑视频提示词',exact:true}).click();
    const editor=page.getByRole('dialog',{name:'编辑视频提示词'});
    await example.edit(editor);
    await editor.getByRole('button',{name:'关闭',exact:true}).click();
    await editor.waitFor({state:'detached'});
    await page.getByRole('button',{name:'生成视频',exact:true}).click();
    await page.waitForFunction(()=>(window as any).fixture.generatedPrompts?.length===1);
    const sent=await page.evaluate(()=>{
      const {calls,generatedPrompts,generatedDurations}=(window as any).fixture;
      return {actions:calls.map((call:any)=>call.action).filter((name:string)=>name==='frame.segment.save'||name==='frame.video.generate'),generatedPrompts,generatedDurations};
    });
    assert.deepEqual(sent,{actions:['frame.segment.save','frame.video.generate'],generatedPrompts:[example.expected],generatedDurations:[example.duration]});
  });
}

test('Removing a structured video reference drops its preamble declarations from the submitted prompt',{timeout:30000},async t=>{
  const header=['分场一｜关门','分场描述：守门人关上塔门。'];
  const removed='@图片1 固定守门人的外形、结构与比例。采用范围：灰色外套。排除范围：原图背景。';
  const retained='固定访客的外形、结构与比例。采用范围：蓝色围巾。排除范围：原图姿势。';
  const consistency='资产一致性：窗光从左侧照入。';
  const source=[...header,removed,'@图片2 '+retained,consistency,'参考图：同时保留@图片1守门人与@图片2访客的身高差。','',
    '镜头7｜门内近景｜2秒｜@图片2访客退到门外。','@图片1守门人的鞋跟敲在木地板上。',
    '镜头8｜侧面固定｜2秒｜守门人关门，门闩落下。原对白：访客：「记一下 @图片2 和 @图片99。」'].join('\n');
  const expected=[...header,'@图片1 '+retained,consistency,'参考图：同时保留守门人与@图片1访客的身高差。','',
    '镜头7｜门内近景｜2秒｜@图片1访客退到门外。','守门人的鞋跟敲在木地板上。',
    '镜头8｜侧面固定｜2秒｜守门人关门，门闩落下。原对白：访客：「记一下 @图片2 和 @图片99。」'].join('\n');
  const page=await openProductionVideoFixture(t,{prompt:source,duration:4});
  const edit=page.getByRole('button',{name:'编辑视频提示词',exact:true});
  await edit.waitFor();
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    fixture.assets=[
      {id:'hero',kind:'character',name:'守门人',adoptedRevisionId:'hero-v1',revisions:[{id:'hero-v1',number:1,imagePath:'/crop.png'}]},
      {id:'visitor',kind:'character',name:'访客',adoptedRevisionId:'visitor-v1',revisions:[{id:'visitor-v1',number:1,imagePath:'/board.png'}]},
    ];
    fixture.segment.referenceAssetIds=['hero','visitor'];
    await host.openVideo();
  });
  await edit.click();
  const dialog=page.getByRole('dialog',{name:'编辑视频提示词',exact:true});
  const removalButtons=dialog.locator('.bound-media-remove');
  assert.deepEqual(await removalButtons.evaluateAll(buttons=>buttons.map(button=>button.getAttribute('aria-label'))),
    ['移除 @图片1 · 守门人','移除 @图片2 · 访客']);
  const referenceGroups=dialog.getByRole('region',{name:'参考图',exact:true});
  assert.equal(await referenceGroups.count(),2);
  const laterGroup=referenceGroups.nth(1);
  await laterGroup.getByRole('button',{name:'添加参考说明',exact:true}).click();
  await laterGroup.getByRole('textbox',{name:'参考说明',exact:true}).last().fill('@图片1 固定斗篷轮廓。\n另保留领口形状。');
  await dialog.getByRole('button',{name:'移除 @图片1 · 守门人',exact:true}).click();
  assert.deepEqual(await removalButtons.evaluateAll(buttons=>buttons.map(button=>button.getAttribute('aria-label'))),['移除 @图片1 · 访客']);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await dialog.waitFor({state:'detached'});
  await page.getByRole('button',{name:'生成视频',exact:true}).click();
  await page.waitForFunction(()=>(window as any).fixture.generatedPrompts?.length===1);
  const result=await page.evaluate(()=>{
    const {segment,generatedPrompts}=(window as any).fixture;
    return {referenceIds:segment.referenceAssetIds,saved:segment.prompt,generatedPrompts};
  });
  assert.deepEqual(result,{referenceIds:['visitor'],saved:expected,generatedPrompts:[expected]});
});

test('从历史视频逐帧预览并确认续接帧，取消或恢复自动只作用于所选版本',{timeout:30000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'video-custom-frame-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const videoPath=path.join(directory,'sample.webm');
  await promisify(execFile)(path.resolve('node_modules/ffmpeg-static/ffmpeg'),[
    '-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=red:s=80x48:r=8:d=1',
    '-f','lavfi','-i','color=c=blue:s=80x48:r=8:d=1','-filter_complex','concat=n=2:v=1:a=0',
    '-c:v','libvpx','-threads','1','-pix_fmt','yuv420p',videoPath,
  ]);
  const video='data:video/webm;base64,'+(await readFile(videoPath)).toString('base64');
  const page=await openProductionVideoFixture(t);
  await page.getByRole('button',{name:'生成视频',exact:true}).waitFor();
  await page.evaluate(async video=>{
    const host=window as any,fixture=host.fixture,bridge=host.studio;
    fixture.tasks=['older','current'].map((id,i)=>({id,projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'completed',filePath:'/'+id+'.webm',createdAt:'2026-11-02T00:0'+i+':00Z'}));
    fixture.segment.adoptedTaskId='current';
    fixture.segment.continuityFrames={current:{seconds:0.125,path:'/current-frame.png'},older:{seconds:0.25,path:'/older-frame.png'}};
    const original=bridge.call;
    bridge.call=async(method:string,request:any)=>{
      if(method==='production.asset'&&request.path?.endsWith('.webm'))return video;
      if(method==='production.asset'&&request.path?.endsWith('-frame.png'))return original(method,{...request,path:'/crop.png'});
      if(request.action==='frame.video.referenceTimeline'){
        fixture.calls.push(structuredClone(request));
        return {seconds:Array.from({length:16},(_,i)=>i/8),duration:2};
      }
      if(request.action==='frame.video.captureReference'){
        const {taskId,seconds}=request.payload;
        fixture.calls.push(structuredClone(request));
        const saved=fixture.segment.continuityFrames;
        if(seconds===null){delete saved[taskId];return null;}
        const path='/'+taskId+'-frame.png';saved[taskId]={path,seconds};return {path,seconds,taskId};
      }
      return original(method,request);
    };
    await host.openVideo();
  },video);
  const generate=page.getByRole('button',{name:'生成视频',exact:true});
  await page.addStyleTag({path:path.resolve('studio-3d/video-workspace.css')});
  const capture=page.locator('.video-screen').getByRole('button',{name:'自定义取帧',exact:true});
  await capture.waitFor();
  const toolbar=page.locator('.video-monitor-actions');
  assert.equal(await toolbar.getByRole('button',{name:'自定义取帧'}).count(),0);
  const [rail,start]=await Promise.all([toolbar.boundingBox(),generate.boundingBox()]);
  assert.ok(rail&&start);
  assert.ok(Math.abs(start.x-rail.x)<=1);
  await page.locator('[data-version="older"]').click();
  const open=capture,dialog=page.getByRole('dialog',{name:'自定义取帧'});
  const captures=()=>page.evaluate(()=>(window as any).fixture.calls.filter((c:any)=>c.action==='frame.video.captureReference').map((c:any)=>c.payload));
  const target={projectId:'fixture',programId:'program',expectedRevision:1,segmentId:'segment',taskId:'older'};
  await open.click();
  const time=dialog.getByRole('spinbutton',{name:'取帧时间（秒）'});
  const waitTime=(value:string)=>page.waitForFunction(value=>document.querySelector<HTMLInputElement>('dialog[aria-label="自定义取帧"] input[type=number]')?.value===value,value);
  await waitTime('0.25');
  assert.ok(await dialog.getByRole('button',{name:'确认',exact:true}).isDisabled());
  assert.deepEqual(await page.evaluate(()=>(window as any).fixture.calls.filter((c:any)=>c.action==='frame.video.referenceTimeline').map((c:any)=>c.payload)),[target]);
  await time.fill('0.5');await time.press('Tab');
  const next=dialog.getByRole('button',{name:'下一帧'}),previous=dialog.getByRole('button',{name:'上一帧'});
  await next.click();assert.equal(Number(await time.inputValue()),0.625);
  await previous.click();assert.equal(Number(await time.inputValue()),0.5);
  await dialog.getByRole('button',{name:'截取帧',exact:true}).click();
  const staged=dialog.locator('figure canvas');
  const frameHasPixels=await staged.evaluate((canvas:HTMLCanvasElement)=>{
    const pixels=canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data;
    return pixels.some((channel,index)=>index%4===0&&Math.abs(channel-pixels[index+1])>30);
  });
  assert.equal(frameHasPixels,true);
  await page.setViewportSize({width:375,height:667});
  assert.ok(await dialog.evaluate(element=>{
    const box=element.getBoundingClientRect();
    return box.left>=0&&box.right<=innerWidth&&element.scrollWidth<=element.clientWidth;
  }));
  assert.deepEqual(await captures(),[]);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.deepEqual(await captures(),[]);
  await open.click();
  await waitTime('0.25');
  const timeline=dialog.getByRole('slider',{name:'视频时间轴'});
  const box=await timeline.boundingBox();assert.ok(box);
  const x=(fraction:number)=>box.x+box.width*fraction,y=box.y+box.height/2;
  await page.mouse.click(x(0.29),y);await waitTime('0.5');
  await page.mouse.move(x(0.26),y);await page.mouse.down();
  await page.mouse.move(x(0.80),y,{steps:12});await waitTime('1.5');
  await page.mouse.move(x(1)+8,y-20);await waitTime('1.875');
  await page.mouse.move(x(0)-8,y-20);await waitTime('0');
  await page.mouse.move(x(0.64),y,{steps:10});await waitTime('1.25');
  await page.mouse.up();
  await page.mouse.move(x(0.35),y);
  await timeline.press('ArrowRight');await waitTime('1.375');
  await timeline.press('ArrowLeft');await waitTime('1.25');
  await dialog.getByRole('button',{name:'截取帧',exact:true}).click();
  const pixel=await staged.evaluate((canvas:HTMLCanvasElement)=>Array.from(canvas.getContext('2d')!.getImageData(1,1,1,1).data));
  assert.ok(pixel[2]>200&&pixel[0]<40,'the decoded frame matches the blue second half of the video');
  await dialog.getByRole('button',{name:'确认',exact:true}).click();
  await dialog.waitFor({state:'detached'});
  assert.deepEqual(await captures(),[{...target,seconds:1.25}]);
  await open.click();
  await waitTime('1.25');
  const touchBox=await timeline.boundingBox();assert.ok(touchBox);
  const trackX=(fraction:number)=>touchBox.x+touchBox.width*fraction,trackY=touchBox.y+touchBox.height/2;
  const input=await page.context().newCDPSession(page);
  await input.send('Emulation.setTouchEmulationEnabled',{enabled:true});
  await input.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:trackX(.64),y:trackY}]});
  await input.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:trackX(.3),y:trackY}]});
  await waitTime('0.5');
  await input.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:trackX(1)+5,y:trackY+5}]});
  await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await waitTime('1.875');
  await input.send('Emulation.setTouchEmulationEnabled',{enabled:false});
  await input.send('Input.dispatchMouseEvent',{type:'mousePressed',pointerType:'pen',button:'left',buttons:1,clickCount:1,x:trackX(.94),y:trackY});
  await input.send('Input.dispatchMouseEvent',{type:'mouseMoved',pointerType:'pen',buttons:1,x:trackX(.14),y:trackY});
  await waitTime('0.25');
  await input.send('Input.dispatchMouseEvent',{type:'mouseReleased',pointerType:'pen',button:'left',x:trackX(.14),y:trackY});
  await input.detach();
  await dialog.getByRole('button',{name:'恢复自动尾帧'}).click();
  await dialog.waitFor({state:'detached'});
  assert.deepEqual(await captures(),[{...target,seconds:1.25},{...target,seconds:null}]);
  assert.deepEqual(await page.evaluate(()=>(window as any).fixture.segment.continuityFrames),{current:{seconds:0.125,path:'/current-frame.png'}});
});

test('3D video auto-saves prompt edits and submits directly without preparation or confirmation',{timeout:30000},async t=>{
  const page=await openProductionVideoFixture(t,{recovery:true});
  const generate=page.getByRole('button',{name:'生成视频',exact:true});
  const actions=()=>page.evaluate(()=>(window as any).fixture.calls.map((call:any):string=>call.action).filter((action:string)=>['frame.segment.save','frame.video.generate'].includes(action))) as Promise<string[]>;
  assert.equal(await page.getByRole('button',{name:'准备视频输入',exact:true}).count(),0);
  const reads=()=>page.evaluate(()=>(window as any).fixture.calls.map((call:any)=>call.action));
  await generate.waitFor();
  assert.deepEqual(await reads(),['workbench.project','workbench.project','frame.state']);
  await page.getByRole('button',{name:/片段二/}).click();
  await page.getByText('另一段提示词',{exact:true}).waitFor();
  await page.waitForFunction(()=>!document.querySelector<HTMLElement>('.script-content')?.inert);
  assert.deepEqual((await reads()).slice(3),['workbench.projectActivity','frame.state']);
  await page.getByRole('button',{name:/片段一/}).click();
  await page.getByRole('button',{name:'编辑视频提示词',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'编辑视频提示词',exact:true});
  const textbox=dialog.getByRole('textbox',{name:'提示词正文',exact:true});
  await textbox.fill('第一次自动保存');
  await textbox.blur();
  await dialog.getByText(/已保存/).waitFor();
  await textbox.fill('自动保存后的完整提示词');
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await dialog.waitFor({state:'detached'});
  await page.waitForFunction(()=>(window as any).fixture.calls.some((call:any)=>call.action==='frame.segment.save'));
  await generate.click();
  await page.waitForFunction(()=>(window as any).fixture.calls.some((call:any)=>call.action==='frame.video.generate'));
  const saves=await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>call.action==='frame.segment.save').map((call:any)=>call.payload));
  const generated=await page.evaluate(()=>(window as any).fixture.calls.find((call:any)=>call.action==='frame.video.generate').payload);
  assert.deepEqual(saves.map((save:any)=>[save.expectedRevision,save.patch.prompt]),[[1,'第一次自动保存'],[2,'自动保存后的完整提示词']]);
  assert.deepEqual(generated,{projectId:'fixture',programId:'program',expectedRevision:3,segmentId:'segment',regenerate:false});
  assert.deepEqual(await actions(),['frame.segment.save','frame.segment.save','frame.video.generate']);
  assert.equal(await page.getByText(/^方案 V\d+$/).count(),0);
  await page.getByRole('button',{name:'重新生成提示词',exact:true}).click();
  await page.waitForFunction(()=>(window as any).fixture.calls.some((call:any)=>call.action==='frame.segment.generate'));
  assert.deepEqual(await actions(),['frame.segment.save','frame.segment.save','frame.video.generate']);
  await page.evaluate(async()=>{
    const host=window as any;
    host.fixture.tasks=[
      {id:'pending-video',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'unknown',submissionState:'unknown'},
      {id:'historical-video',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'completed',filePath:'historical.mp4',prompt:'旧视频的提示词'},
    ];
    await host.openVideo();
  });
  assert.equal(await page.getByRole('button',{name:'等待核实',exact:true}).isDisabled(),true);
  assert.equal(await page.getByRole('button',{name:'编辑视频提示词',exact:true}).isEnabled(),true);
  assert.equal(await page.getByRole('button',{name:'重新生成提示词',exact:true}).isEnabled(),true);
  const take=page.getByRole('button',{name:/V1 · 历史版本，点击回看/});
  await take.click();
  assert.equal(await take.getAttribute('aria-pressed'),'false');
  await page.getByText('旧视频的提示词',{exact:true}).waitFor();
  const adoptions=()=>page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>call.action==='frame.video.adopt'));
  assert.deepEqual(await adoptions(),[]);
  await page.getByRole('button',{name:'采用历史视频',exact:true}).click();
  await page.getByRole('button',{name:/V1 · 已采用/}).waitFor();
  assert.deepEqual(await adoptions(),[{action:'frame.video.adopt',payload:{projectId:'fixture',programId:'program',expectedRevision:3,segmentId:'segment',taskId:'historical-video',acceptHistorical:true}}]);
  await page.evaluate(async()=>{
    const host=window as any;
    host.fixture.tasks.push({id:'new-video',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'running'});
    await host.openVideo();
  });
  const pollStart=(await reads()).length;
  await page.waitForFunction(start=>(window as any).fixture.calls.slice(start).some((call:any)=>call.action==='workbench.projectActivity'),pollStart);
  assert.deepEqual((await reads()).slice(pollStart),['workbench.projectActivity']);
  await page.evaluate(()=>{
    const host=window as any;
    host.fixture.tasks=host.fixture.tasks.map((task:any)=>task.id==='new-video'?{...task,status:'completed',filePath:'new.mp4'}:task);
  });
  await page.getByRole('button',{name:/V2 · 与本段设置一致/}).waitFor();
  assert.deepEqual((await reads()).slice(pollStart),['workbench.projectActivity','workbench.projectActivity','frame.state']);
  await page.evaluate(async()=>{
    const host=window as any;
    host.fixture.tasks=[];host.fixture.withCrop=true;
    await host.openVideo();
    host.fixture.revision++;
  });
  const applyCrop=page.getByRole('button',{name:'应用氛围裁图到本段'});
  await expandAtmosphere(page);
  const retry=page.getByRole('button',{name:'重试',exact:true});
  const cropSaves=()=>page.evaluate(():Array<{programId:string;segmentId:string;expectedRevision:number;atmospherePanels:Array<{rect:{left:number}}>;referenceRevisionIds?:Record<string,string>}>=>(window as any).fixture.calls.filter((call:any)=>call.action==='frame.segment.save'&&call.payload.atmospherePanels).map((call:any)=>call.payload));
  await page.getByRole('button',{name:'引用裁图 1'}).click();
  await applyCrop.click();
  await page.getByText('制作方案已变化，请刷新后保存',{exact:true}).waitFor();
  await page.evaluate(()=>{(window as any).fixture.failAfterSave=true;});
  await retry.click();
  await page.getByText('读取暂时失败',{exact:true}).waitFor();
  await retry.click();
  await page.waitForFunction(()=>!document.querySelector<HTMLElement>('.script-content')?.inert);
  assert.deepEqual((await cropSaves()).map(save=>[save.programId,save.segmentId,save.expectedRevision]),[['program','segment',3],['program','segment',4]]);
  await page.getByRole('button',{name:'引用裁图 1'}).click();
  await page.evaluate(()=>{(window as any).fixture.programId='other-program';});
  await applyCrop.click();
  await retry.click();
  await page.getByText('方案或片段已切换，未应用原片段的裁图',{exact:true}).waitFor();
  assert.equal((await cropSaves()).length,3);
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    fixture.segment.referenceBindings=[];
    fixture.segment.prompt='@图片1 作为视频氛围参考。';
    fixture.tasks=[{id:'recorded',kind:'video',targetType:'segment',targetId:'segment',status:'completed',filePath:'/take.mp4',prompt:'旧视频的参考 @图片1',inputAssetReferenceIds:['crop'],inputRevisionIds:['crop-v1'],inputImagePaths:['/frozen/crop.png']}];
    fixture.capturePaths=true;
    await host.openVideo();
  });
  const settings=page.getByRole('region',{name:'视频生成设置与记录'});
  const unavailable=settings.getByRole('button',{name:'@图片1 · 单格 · 暂无素材',exact:true});
  await unavailable.waitFor();
  assert.equal(await unavailable.isDisabled(),true);
  await page.getByRole('button',{name:/V1 · 历史版本，点击回看/}).click();
  await settings.getByRole('button',{name:'预览 @图片1 · 单格 · 版本 1',exact:true}).waitFor();
  await page.waitForFunction(()=>(window as any).fixture.mediaPaths?.includes('/frozen/crop.png'));
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    fixture.segment.prompt='最后保留原文';fixture.segment.referenceAssetIds=[];fixture.tasks=[];fixture.delayPromptSave=true;
    await host.openVideo();
  });
  await page.getByRole('button',{name:'编辑视频提示词',exact:true}).click();
  await textbox.fill('只应短暂保存的中间稿');await textbox.blur();
  await page.waitForFunction(()=>(window as any).fixture.releasePromptSave);
  await textbox.fill('最后保留原文');
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await dialog.isVisible(),true);
  await page.evaluate(()=>(window as any).fixture.releasePromptSave());
  await dialog.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>(window as any).fixture.segment.prompt),'最后保留原文');
  await page.evaluate(()=>{(window as any).fixture.failPromptSave=true;});
  await page.getByRole('button',{name:'编辑视频提示词',exact:true}).click();
  await textbox.fill('保存失败时保留的草稿');
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await dialog.waitFor({state:'detached'});
  await page.getByRole('button',{name:'用已保存稿生成',exact:true}).click();
  assert.equal(await page.evaluate(()=>(window as any).fixture.generatedPrompts.at(-1)),'最后保留原文');
  await page.evaluate(()=>{(window as any).fixture.failPromptSave=false;});
  await page.getByRole('button',{name:'打开草稿重试',exact:true}).click();
  assert.equal(await textbox.innerText(),'保存失败时保留的草稿');
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await generate.waitFor();
  assert.equal(await page.evaluate(()=>(window as any).fixture.segment.prompt),'保存失败时保留的草稿');
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    fixture.withTwoCrops=true;fixture.segment.referenceBindings=undefined;
    fixture.tasks=[{id:'current',kind:'video',targetType:'segment',targetId:'segment',status:'running'},
      {id:'other',kind:'video',targetType:'segment',targetId:'second',status:'running'}];
    await host.openVideo();
  });
  const draftCrop=page.getByRole('button',{name:'引用裁图 1',exact:true});
  const updatedCrop=page.getByRole('button',{name:'引用裁图 2',exact:true});
  await expandAtmosphere(page);
  await draftCrop.click();
  await page.evaluate(()=>{
    const fixture=(window as any).fixture;
    fixture.revision++;
    fixture.segment.prompt='另一窗口保存的新版';fixture.segment.referenceAssetIds=['second-crop'];
    fixture.tasks=fixture.tasks.map((task:any)=>task.id==='other'?{...task,status:'completed',filePath:'/other.mp4'}:task);
  });
  await page.getByText('另一窗口保存的新版',{exact:true}).waitFor();
  assert.equal(await draftCrop.getAttribute('aria-pressed'),'true');
  assert.equal(await updatedCrop.getAttribute('aria-pressed'),'true');
  assert.equal((await cropSaves()).length,3);
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    fixture.tasks=[];
    delete fixture.segment.adoptedTaskId;
    fixture.second.continuityMode='previous';
    await host.openVideo();
  });
  await page.getByRole('button',{name:/片段二/}).click();
  assert.equal(await generate.isDisabled(),true);
  await page.getByText('请先完成并采用上一段有效视频',{exact:true}).waitFor();
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    fixture.segment.continuityTaskId='retained-video';
    fixture.tasks=[{id:'retained-video',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'completed',filePath:'/retained.mp4'}];
    await host.openVideo();
  });
  assert.equal(await generate.isEnabled(),true);
  await page.evaluate(async()=>{
    const host=window as any;
    host.fixture.tasks=[];
    host.fixture.second.continuityMode='independent';
    await host.openVideo();
  });
  assert.equal(await generate.isEnabled(),true);
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    fixture.stageCropVersion=true;
    fixture.segment.referenceAssetIds=[];
    fixture.segment.referenceBindings=[];
    const key=JSON.stringify(['yuanzhu-ink-project-fixture','form-draft','video-atmosphere-candidates','fixture']);
    localStorage.setItem(key,JSON.stringify([0,2].map(left=>({assetId:'board',revisionId:'board-v1',rect:{left,top:0,width:2,height:1}}))));
    await host.openVideo();
  });
  const firstSegment=page.getByRole('button',{name:/片段一/}),secondSegment=page.getByRole('button',{name:/片段二/});
  await firstSegment.click();
  await expandAtmosphere(page);
  await page.getByRole('button',{name:'编辑裁图 1',exact:true}).click();
  const cropEditor=page.getByRole('dialog',{name:'编辑氛围裁图',exact:true});
  await cropEditor.getByRole('button',{name:'V2 · 最新结果',exact:true}).click();
  await cropEditor.getByRole('button',{name:'选中，待应用',exact:true}).click();
  const pendingVersion=draftCrop.getByText('V2 · 待应用',{exact:true});
  await pendingVersion.waitFor();
  await secondSegment.click();
  assert.equal(await pendingVersion.count(),0);
  await firstSegment.click();
  await pendingVersion.waitFor();
  await page.evaluate(()=>(window as any).fixture.revision++);
  const beforeRetry=(await cropSaves()).length;
  await applyCrop.click();
  await page.getByText('制作方案已变化，请刷新后保存',{exact:true}).waitFor();
  assert.deepEqual((await cropSaves()).at(-1)?.referenceRevisionIds,{crop:'crop-edited'});
  await draftCrop.click();await updatedCrop.click();
  await retry.click();
  await page.getByText('裁图选择已变化，请重新应用',{exact:true}).waitFor();
  assert.equal((await cropSaves()).length,beforeRetry+1);
  assert.equal(await draftCrop.getAttribute('aria-pressed'),'false');
  assert.equal(await updatedCrop.getAttribute('aria-pressed'),'true');
  await applyCrop.click();
  await page.waitForFunction(()=>!(document.querySelector<HTMLElement>('.script-content')?.inert));
  const applied=(await cropSaves()).at(-1);
  assert.deepEqual(applied?.atmospherePanels.map(panel=>panel.rect.left),[2]);
  assert.equal(applied?.referenceRevisionIds,undefined);
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    fixture.tasks=[
      {id:'newer-paused',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'queued',queuePaused:true,frame:{programId:fixture.programId}},
      {id:'current-unknown',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'unknown',remoteId:'remote-current',frame:{programId:fixture.programId}},
      {id:'old-unknown',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'unknown',remoteId:'remote-old',frame:{programId:'old-scheme'}},
    ];
    await host.openVideo();
  });
  await page.getByRole('button',{name:'等待核实',exact:true}).waitFor();
  const priorSubmissions=(await actions()).filter(action=>action==='frame.video.generate').length;
  await page.getByRole('button',{name:'查看原任务',exact:true}).click();
  const original=page.getByRole('dialog',{name:'原视频任务',exact:true});
  await original.getByRole('button',{name:'查询原任务',exact:true}).click();
  await original.getByText(/原服务已确认失败/).waitFor();
  assert.deepEqual(await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>call.action==='tasks.query')),[{action:'tasks.query',payload:{id:'current-unknown'}}]);
  assert.equal((await actions()).filter(action=>action==='frame.video.generate').length,priorSubmissions);
  await original.getByRole('button',{name:'关闭核对',exact:true}).click();
  await page.evaluate(()=>{
    const paused=(window as any).fixture.tasks.find((task:any)=>task.id==='newer-paused');
    Object.assign(paused,{status:'cancelled',submissionState:'not-submitted',queuePaused:false});
  });
  await generate.waitFor();
  assert.equal(await generate.isEnabled(),true);
  await page.evaluate(()=>{
    const fixture=(window as any).fixture;
    fixture.programId='changed-elsewhere';fixture.revision++;fixture.second.prompt='另一个方案的第二段';
  });
  await secondSegment.click();
  await page.getByText('另一个方案的第二段',{exact:true}).waitFor();
});


test('摄影机按本段保存提示词，另一段的并行保存不会挡住当前编辑',{timeout:15000},async t=>{
  const page=await openProductionVideoFixture(t);
  await page.evaluate(async()=>{const host=window as any;host.fixture.scopedSave=true;await host.openVideo();});
  await page.getByRole('button',{name:'编辑视频提示词',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'编辑视频提示词',exact:true});
  await page.evaluate(()=>{const {fixture}=window as any;fixture.second.prompt='另一个窗口写的第二段';fixture.revision++;});
  await editor.getByRole('textbox',{name:'提示词正文',exact:true}).fill('本窗口写的第一段');
  await editor.getByRole('button',{name:'关闭',exact:true}).click();
  await editor.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>{const {fixture}=window as any;return [fixture.segment.prompt,fixture.second.prompt];}),['本窗口写的第一段','另一个窗口写的第二段']);
});

test('视频提交失败后，文件检查通过才允许就地重试',async t=>{
  const page=await openProductionVideoFixture(t);
  await page.evaluate(async()=>{
    const host=window as any;
    Object.assign(host.fixture,{checkReferences:true,failVideoSubmit:true});
    await host.openVideo();
  });
  const generate=page.getByRole('button',{name:'生成视频',exact:true});
  await generate.click();
  const feedback=page.locator('.video-monitor .video-job-error').filter({hasText:'模拟提交前连接失败'});
  await feedback.getByText('模拟提交前连接失败',{exact:true}).waitFor();
  await page.getByText('参考图「厨房」的文件无法读取',{exact:true}).waitFor();
  const retry=feedback.getByRole('button',{name:'重试',exact:true});
  assert.equal(await retry.isDisabled(),true);
  await page.evaluate(()=>Object.assign((window as any).fixture,{failVideoSubmit:false,missingReference:false}));
  await page.getByRole('button',{name:'重新检查',exact:true}).click();
  await retry.click();
  await page.waitForFunction(()=>(window as any).fixture.generatedPrompts?.length===1);
  assert.equal(await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>call.action==='frame.video.generate').length),2);
});

test('后台视频完成时，正在编辑的提示词保留，保存后可回看原任务',async t=>{
  const page=await openProductionVideoFixture(t);
  await page.evaluate(async()=>{
    const host=window as any;
    host.fixture.tasks=[{id:'new-video',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'pending',prompt:'原任务的提示词'}];
    await host.openVideo();
  });
  await page.getByRole('button',{name:'编辑视频提示词',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'编辑视频提示词',exact:true});
  const text=editor.getByRole('textbox',{name:'提示词正文',exact:true});
  await text.fill('后台运行时输入的新版提示词');
  await page.evaluate(()=>Object.assign((window as any).fixture.tasks[0],{status:'completed',filePath:'finished.mp4'}));
  await page.waitForFunction(()=>(window as any).fixture.calls.filter((call:any)=>call.action==='frame.state').length>=3);
  assert.equal(await text.innerText(),'后台运行时输入的新版提示词');
  await editor.getByRole('button',{name:'关闭',exact:true}).click();
  await editor.waitFor({state:'detached'});
  await page.getByRole('button',{name:'这版视频记录',exact:true}).click();
  await page.getByText('原任务的提示词',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>{
    const {segment,tasks,calls}=(window as any).fixture;
    return [segment.prompt,tasks[0].prompt,calls.filter((call:any)=>call.action==='frame.video.generate').length];
  }),['后台运行时输入的新版提示词','原任务的提示词',0]);
});

test('视频待下载时禁用新提交，仍可查询同一个原任务',{timeout:15000},async t=>{
  const page=await openProductionVideoFixture(t,{recovery:true});
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    fixture.recoveredVideo='redownloaded.mp4';
    fixture.tasks=[{id:'new-video',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'pending',
      error:'即梦已生成，等待下载；请查询原任务以下载视频',remoteId:'remote-video',frame:{programId:fixture.programId}}];
    await host.openVideo();
  });
  assert.equal(await page.getByRole('button',{name:'等待结果',exact:true}).isDisabled(),true);
  await page.getByText(/即梦已生成，等待下载/).waitFor();
  await page.getByRole('button',{name:'查看原任务',exact:true}).click();
  const original=page.getByRole('dialog',{name:'原视频任务',exact:true});
  await original.getByRole('button',{name:'查询原任务',exact:true}).click();
  await original.getByText('已完成',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>['tasks.query','frame.video.generate'].includes(call.action))),[
    {action:'tasks.query',payload:{id:'new-video'}},
  ]);
});

test('本地视频验收失败后可以从原任务取回媒体，并保留手动采用',{timeout:15000},async t=>{
  const page=await openProductionVideoFixture(t,{recovery:true});
  await page.evaluate(async()=>{
    const host=window as any,fixture=host.fixture;
    fixture.recoveredVideo='redownloaded.mp4';
    fixture.tasks=[{id:'new-video',projectId:'fixture',kind:'video',targetType:'segment',targetId:'segment',status:'failed',
      error:'生成结果未通过媒体验收：视频文件无法读取',remoteId:'remote-video',remoteResolution:'completed',frame:{programId:fixture.programId}}];
    await host.openVideo();
  });
  await page.getByText(/视频文件无法读取/).waitFor();
  await page.getByRole('button',{name:'查看原任务',exact:true}).click();
  const original=page.getByRole('dialog',{name:'原视频任务',exact:true});
  await original.getByRole('button',{name:'查询原任务',exact:true}).click();
  await original.getByText('已完成',{exact:true}).waitFor();
  await original.getByRole('button',{name:'关闭核对',exact:true}).click();
  await page.getByRole('button',{name:'采用此视频',exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>(window as any).fixture.calls.filter((call:any)=>['tasks.query','frame.video.generate','frame.video.adopt'].includes(call.action))),[
    {action:'tasks.query',payload:{id:'new-video'}},
  ]);
});

test('制作方案历史先预览，后台采用成功前保留原采用标记，失败可重试',{timeout:30000},async t=>{
  const output=await mkdtemp(path.join(tmpdir(),'studio-program-history-'));
  t.after(()=>rm(output,{recursive:true,force:true}));
  const bundle=await build({stdin:{resolveDir:path.resolve('studio-3d/src'),contents:`
    import {bindProject} from './production-link.js';
    import {nativeShotPlan} from './native-shots.js';
    import {productionVideo} from './production-video.js';
    bindProject('fixture').then(nativeShotPlan).then(plan=>{
      productionVideo(document.querySelector('.script-content'),document.querySelector('.script-status'),plan);
    });
  `},bundle:true,write:false});
  await writeFile(path.join(output,'index.html'),'<!doctype html><html lang="zh"><meta charset="utf-8"><dialog class="script-window video-window" open><div class="script-content"></div><p class="script-status"></p></dialog></html>');
  const browser=await chromium.launch({executablePath:process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.resolve('resources/openfilm/browsers'))||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1050,height:760},reducedMotion:'reduce'});page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript({content:`
    const emptyRoute=location.hash==='#empty-route';
    const fixture=window.historyFixture={selected:emptyRoute?null:'new',route:emptyRoute?'previs':'direct',calls:[],requests:[]};
    const segment=(id,title,prompt)=>({id,title,prompt,duration:4,continuityMode:'independent',referenceAssetIds:[],sourceShotIds:[id]});
    const programs=[
      {id:'old',revision:4,route:'direct',scriptText:'旧剧本',segments:[segment('opening','旧版灯塔','旧版完整画面提示词')]},
      {id:'new',revision:5,route:'direct',scriptText:'剧本',segments:[segment('opening','新灯塔','新提示词'),segment('road','礁岸','礁岸提示词')]},
    ];
    if(emptyRoute)programs.pop();
    const frame=()=>({programs,selectedProgramId:fixture.selected,productionRoute:fixture.route});
    const state=()=>({frame:frame(),program:programs.find(item=>item.id===fixture.selected)});
    window.studio={call:async(method,{action,payload})=>{
      fixture.calls.push({action,payload});
      if(action==='workbench.project')return {selectedProject:{id:'fixture',script:'剧本',frame:frame(),assets:[]},tasks:[]};
      if(action==='frame.state')return state();
      if(action==='frame.program.select'){
        if(payload.expectedProgramId!==fixture.selected||payload.expectedRoute!==fixture.route)throw Error('当前制作方案已变化');
        await new Promise((resolve,reject)=>fixture.requests.push({resolve,reject}));
        fixture.selected=payload.programId;fixture.route=programs.find(item=>item.id===fixture.selected).route;return state();
      }
      throw Error(action);
    }};
  `});
  await page.goto(pathToFileURL(path.join(output,'index.html')).href);
  for(const name of ['studio.css','workstation-ui.css','edit-controls.css'])await page.addStyleTag({path:path.resolve('studio-3d',name)});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'制作方案历史',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'制作方案历史',exact:true}),preview=dialog.locator('.version-history-preview');
  const current=dialog.locator('[data-version-id="new"]'),previous=dialog.locator('[data-version-id="old"]');
  await preview.getByText('新灯塔',{exact:true}).waitFor();
  assert.equal(await current.getAttribute('aria-pressed'),'true');
  await previous.click();
  await preview.getByText('旧版完整画面提示词',{exact:true}).waitFor();
  assert.equal(await previous.getAttribute('aria-pressed'),'true');
  assert.equal(await current.locator('.version-check').isVisible(),true);
  await dialog.getByRole('status').getByText('正在采用 V4…',{exact:true}).waitFor();
  await page.evaluate(()=>(window as any).historyFixture.requests[0].reject(Error('当前生成未结束')));
  await dialog.getByRole('status').getByText('当前生成未结束',{exact:true}).waitFor();
  assert.equal(await previous.locator('.version-check').isVisible(),false);
  assert.equal(await preview.getByText('旧版灯塔',{exact:true}).count(),1);
  await page.setViewportSize({width:620,height:520});
  const [panel,content]=await Promise.all([dialog.boundingBox(),preview.boundingBox()]);
  assert.ok(panel&&content&&content.x>=panel.x&&content.x+content.width<=panel.x+panel.width);
  assert.equal(await preview.evaluate(node=>node.scrollWidth),await preview.evaluate(node=>node.clientWidth));
  await dialog.getByRole('button',{name:'重试',exact:true}).click();
  await page.evaluate(()=>(window as any).historyFixture.requests[1].resolve());
  await previous.locator('.version-check').waitFor();
  assert.equal(await current.locator('.version-check').isVisible(),false);
  const selects=await page.evaluate(()=>(window as any).historyFixture.calls.filter((call:any)=>call.action==='frame.program.select'));
  assert.deepEqual(selects.map((call:any)=>call.payload),[
    {projectId:'fixture',programId:'old',expectedProgramId:'new',expectedRoute:'direct'},
    {projectId:'fixture',programId:'old',expectedProgramId:'new',expectedRoute:'direct'},
  ]);
  await dialog.getByRole('button',{name:'关闭历史版本'}).click();
  await page.locator('.video-index').getByRole('button',{name:/旧版灯塔/,pressed:true}).waitFor();
  assert.equal(await page.getByText(/^方案 V\d+$/).count(),0);
  assert.equal(await page.getByText(/^当前查看历史方案/).count(),0);
  await page.goto(pathToFileURL(path.join(output,'index.html')).href+'#empty-route');
  await page.reload();
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByRole('button',{name:'制作方案历史',exact:true}).click();
  await dialog.getByText('旧版完整画面提示词',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>(window as any).historyFixture.requests),[]);
  await previous.click();
  await page.waitForFunction(()=>(window as any).historyFixture.requests.length===1);
  await page.evaluate(()=>(window as any).historyFixture.requests[0].resolve());
  await previous.locator('.version-check').waitFor();
  await dialog.getByRole('button',{name:'关闭历史版本'}).click();
  await page.locator('.video-index').getByRole('button',{name:/旧版灯塔/,pressed:true}).waitFor();
  const restored=await page.evaluate(()=>(window as any).historyFixture.calls.filter((call:any)=>call.action==='frame.program.select').map((call:any)=>call.payload));
  assert.deepEqual(restored,[{projectId:'fixture',programId:'old',expectedProgramId:null,expectedRoute:'previs'}]);
  assert.deepEqual(errors,[]);
});

test('参考图标题栏新增独立说明，取消空行，插入缩略图并保存重开',{timeout:30000},async t=>{
  const source='故事内容：雨夜开门。\n0-4s 门口，固定近景；门把手转动。';
  const page=await openProductionVideoFixture(t,{prompt:source,duration:4});
  const edit=page.getByRole('button',{name:'编辑视频提示词',exact:true});
  await edit.waitFor();
  await page.evaluate(async()=>{
    const host=window as any;
    host.fixture.assets=[{id:'hero',kind:'character',name:'守门人',adoptedRevisionId:'hero-v1',revisions:[{id:'hero-v1',number:1,imagePath:'/crop.png'}]}];
    host.fixture.segment.referenceAssetIds=[];
    delete host.fixture.segment.referenceBindings;
    await host.openVideo();
  });
  await edit.click();
  const dialog=page.getByRole('dialog',{name:'编辑视频提示词',exact:true});
  const add=dialog.getByRole('button',{name:'添加参考说明',exact:true});
  const rows=dialog.getByRole('textbox',{name:'参考说明',exact:true});
  const close=dialog.getByRole('button',{name:'关闭',exact:true});
  await add.focus();await add.press('Enter');
  assert.equal(await rows.count(),1);
  await rows.first().press('Escape');
  assert.equal(await rows.count(),0);
  assert.equal(await dialog.isVisible(),true);
  await add.click();
  await rows.first().fill('参照衣领与布纹。\n沿用湿衣质感。');
  await add.click();
  await page.keyboard.insertText('@守门');
  const picker=dialog.getByRole('button',{name:/添加并插入 .*守门人/});
  await picker.waitFor();await picker.click();
  await rows.last().locator('[data-reference="@图片1"] img[src]').waitFor({state:'attached'});
  await page.keyboard.insertText('沿用人物外貌。');
  await close.click();await dialog.waitFor({state:'detached'});
  const saved=await page.evaluate(()=>(window as any).fixture.segment);
  assert.equal(saved.prompt,'参考图：参照衣领与布纹。\n　　沿用湿衣质感。\n参考图：@图片1沿用人物外貌。\n'+source);
  assert.deepEqual(saved.referenceAssetIds,['hero']);
  await edit.click();assert.equal(await rows.count(),2);
  assert.equal(await rows.first().textContent(),'参照衣领与布纹。\n　　沿用湿衣质感。');
  await rows.last().locator('[data-reference="@图片1"] img[src]').waitFor({state:'attached'});
  await add.click();
  await rows.last().fill('取消本行');
  await dialog.getByRole('button',{name:'删除参考说明',exact:true}).last().click();
  await close.click();await dialog.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>(window as any).fixture.segment.prompt),saved.prompt);
});
