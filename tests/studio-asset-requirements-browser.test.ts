import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {chromium,type Page} from 'playwright-core';
import {findHeadlessShell} from './helpers/environment';

const root=fileURLToPath(new URL('../',import.meta.url));
async function fixture(t:test.TestContext,options:{existing?:boolean;many?:boolean;failRead?:boolean;ambiguous?:boolean;state?:boolean;matched?:boolean;variant?:boolean;references?:boolean;imageConfigured?:boolean;generated?:boolean;pendingImage?:boolean;failedImage?:boolean;blankPrompt?:boolean;mood?:boolean;emptyRequirements?:boolean;twoActors?:boolean;noStory?:boolean;orphanedRole?:boolean;recovery?:boolean;simple?:boolean}={}){
  const executablePath=process.env.FRAME_TEST_CHROMIUM_EXECUTABLE||await findHeadlessShell(path.join(root,'resources/openfilm/browsers'))||chromium.executablePath();
  const output=await mkdtemp(path.join(tmpdir(),'studio-asset-requirements-'));t.after(()=>rm(output,{recursive:true,force:true}));
  const styles=['studio.css','workstation-ui.css','control-feedback.css','manuscript.css','asset-workspace.css','asset-create.css','asset-image-tools.css'];
  await Promise.all(styles.map(name=>copyFile(path.join(root,'studio-3d',name),path.join(output,name))));
  if(options.recovery)await build({entryPoints:[path.join(root,'studio-3d/src/workspace-entry.jsx')],bundle:true,format:'iife',globalName:'InkWorkspace',jsx:'automatic',outfile:path.join(output,'workspace-panels.min.js')});
  await build({stdin:{contents:"import {assetWindow} from './asset-window.js';import {bindProject} from './production-link.js';import {mountTaskIndicator} from './task-indicator.js';window.mountTaskIndicator=mountTaskIndicator;window.bindAssetProject=bindProject;bindProject('demo').then(()=>{const editor=assetWindow(()=>{});window.openAssets=()=>editor.open(()=>true,40,40);document.getElementById('open').onclick=window.openAssets;window.openAssets()});",resolveDir:path.join(root,'studio-3d/src')},bundle:true,outfile:path.join(output,'assets.js')});
  await writeFile(path.join(output,'index.html'),'<html lang="zh"><head><meta charset="utf-8">'+styles.map(name=>'<link rel="stylesheet" href="'+name+'">').join('')+'</head><body><button id="open">打开资产</button><script src="assets.js"></script></body></html>');
  const browser=await chromium.launch({executablePath});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1150,height:800},reducedMotion:'reduce'});page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));t.after(()=>assert.deepEqual(errors,[]));
  const install=({existing,many,failRead,ambiguous,state,matched,variant,references,imageConfigured,generated,pendingImage,failedImage,blankPrompt,mood,emptyRequirements,twoActors,noStory,orphanedRole,simple}:typeof options)=>{
    const host=window as any;host.calls=[];host.revision=1;host.failRead=failRead;
    host.tasks=pendingImage?[{id:'yard-image',kind:'image',targetId:'original',status:'pending'}]:[];
    if(failedImage)host.tasks.push({id:'failed-mood',kind:'image',targetType:'asset',targetId:'coastal-mist',status:'failed',error:'图片服务暂时不可用'});
    const entities=[{id:'place',kind:'scene',name:'庭院',description:'有一棵树的院子',aliases:['院子']},{id:'hero',kind:'character',name:'旅客',description:'携带行李的角色',aliases:['来客']},{id:'prop',kind:'prop',name:'行李箱',description:'一只旧箱子',aliases:[]}];
    if(many)for(let index=0;index<201;index++)entities.push({id:'extra-'+index,kind:'prop',name:'物件'+index,description:'',aliases:[]});
    const requirements=emptyRequirements?[]:entities.map(entity=>({id:entity.id,kind:entity.kind,name:entity.name,traits:{},candidateSubjectIds:[],status:'pending',evidence:{projectId:'demo',storyId:'story',sourceIds:[entity.id],quote:'旅客在庭院放下行李箱。',rationale:'剧本原文'}}));
    if(state)(requirements[0] as any).traits={'light-level':['dim']};
    if(ambiguous)(requirements[0] as any).candidateSubjectIds=['original'];
    if(matched)requirements[0].status='missing-media';
    host.project={id:'demo',script:'旅客在庭院放下行李箱。',assets:existing?[{id:'original',kind:'scene',name:'庭院',description:'人工选定的另一个院子',prompt:blankPrompt?'':'保留提示词',revisions:generated?[{id:'generated-1',number:1,imagePath:'/generations/task/image.png'}]:[],library:{role:'subject',traits:{}}}]:[],
      assetLibrary:{schemaVersion:1,requirements:[...requirements,...(requirements[0]?[{...requirements[0],id:'old',evidence:{...requirements[0].evidence,storyId:'old-story'}}]:[])],matches:matched?[{requirementId:'place',subjectId:'original',source:'human'}]:[],operations:[]},
      frame:{selectedStoryId:'story',assetReferences:{},storyVersions:[{id:'story',breakdown:{characters:entities.filter(entity=>entity.kind==='character'),locations:entities.filter(entity=>entity.kind==='scene'),props:entities.filter(entity=>entity.kind==='prop')}}]}};
    if(noStory){delete host.project.frame.selectedStoryId;delete host.project.frame.storyVersions}
    if(simple){host.project.frame.assetWorkflow='simple';delete host.project.assetLibrary;}
    if(mood)host.project.assets.push({id:'coastal-mist',kind:'scene',purpose:'atmosphere',sourceEpisodeId:'demo',name:'朝雾',description:'海岸朝雾',prompt:'海岸晨光',revisions:[]});
    if(variant)host.project.assets.push({id:'original-variant',kind:'scene',parentAssetId:'original',name:'已有暗光版本',description:'保留状态说明',prompt:'保留状态提示词',revisions:[],library:{role:'variant',subjectId:'original',traits:{'light-level':['dim']}}});
    if(references)host.project.frame.creativeReferences=[{id:'yard-reference',name:'庭院布局',type:'scene',note:'庭院的空间关系',scope:'project',imagePath:'yard.png'},{id:'visitor-reference',name:'旅客角色卡',type:'character',note:'旅客形象',scope:'project',imagePath:'visitor.png'}];
    if(twoActors){
      host.project.assets=['导演','陈乐'].map((name,index)=>({
        id:'actor-'+index,kind:'character',name,prompt:'室内角色形象',adoptedRevisionId:'photo',
        revisions:[{id:'photo',number:1,imagePath:'portrait.png'}],
      }));
      host.project.frame.creativeReferences=host.project.frame.creativeReferences.filter((ref:any)=>ref.id==='visitor-reference');
      host.project.frame.assetReferences['actor-1']={creativeReferenceIds:[],excludedProjectCreativeReferenceIds:['visitor-reference']};
    }
    host.studio={call:async(key:string,data:any)=>{
      if(key==='production.asset')return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAB4AAAAUCAIAAAAVyRqTAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAKElEQVQ4jWNoYGigEWIYNZphNEAaRlNIw2iWYRgtQxpGC9WGoVXLAABUF1gfBYbxMgAAAABJRU5ErkJggg==';
      if(key!=='production.call')throw Error(key);
      const {action,payload}=data;host.calls.push({action,payload});
      if(action==='workbench.project')return {selectedProject:structuredClone(host.project)};
      if(action==='workbench.projectActivity')return {tasks:structuredClone(host.tasks)};
      if(action==='frame.state')return {frame:structuredClone(host.project.frame)};
      if(action==='settings.get')return {image:{baseUrl:imageConfigured===false?'':'https://fixture.image/v1',model:'fixture-image',hasKey:imageConfigured!==false}};
      if(action==='frame.asset.create'){
        host.project.assets.push({id:'manual-actor',kind:payload.kind,name:payload.name,description:payload.description,prompt:payload.prompt,revisions:[]});
        return structuredClone(host.project);
      }
      if(action==='frame.atmosphere.prepare'){
        const owner=host.project;
        if(host.holdMoodPlan)await new Promise<void>(resolve=>{host.releaseMoodPlan=resolve});
        const offset=owner.assets.filter((asset:any)=>/^mood-\d+$/.test(asset.id)).length;
        const assetIds=Array.from({length:host.partialMood?1:payload.count},(_,i)=>'mood-'+(offset+i+1));
        for(const id of assetIds){
          const prompt=payload.notes||'雨中晨光';
          owner.assets.push({id,kind:'scene',purpose:'atmosphere',sourceEpisodeId:owner.id,name:'雨景 '+id,prompt,revisions:[],
            ...(host.moodReference?{promptPlan:{prompt,fingerprint:'planned-'+id,imageBasis:{hashes:['hash'],inputs:{inputImagePaths:['/role-v2.png'],revisionIds:['role-v2'],assetIds:['hero'],creativeIds:[],creativePoolIds:[],creativeReferences:[],notes:'',referenceLabels:[{kind:'role',name:'旅客',version:2,imageIndex:1}],skippedSceneReferenceNames:['桥面参考']}}}}:{})});
        }
        return {project:structuredClone(owner),assetIds};
      }
      if(action==='frame.asset.generate'){
        if(host.holdMoodImages)await new Promise<void>(resolve=>{(host.releaseMoodImages??={})[payload.assetId]=resolve});
        if(payload.assetId===host.failMoodImage)throw Error('模拟该图提交失败');
        return {id:'task-'+payload.assetId,kind:'image',targetId:payload.assetId,status:'queued'};
      }
      if(action==='frame.asset.updateReferences'){
        if(host.failReferenceAsset===payload.assetId)throw Error('这项资产的参考图暂时无法保存');
        const settings=host.project.frame.assetReferences[payload.assetId]||{};
        host.project.frame.assetReferences[payload.assetId]={...settings,assetIds:payload.referenceAssetIds,notes:payload.notes};
        if(payload.creativeReferenceIds){
          const refs=host.project.frame.creativeReferences||[];
          Object.assign(host.project.frame.assetReferences[payload.assetId],{creativeReferenceIds:payload.creativeReferenceIds,excludedProjectCreativeReferenceIds:refs.map((reference:any)=>reference.id).filter((id:string)=>!payload.creativeReferenceIds.includes(id))});
        }
        return structuredClone(host.project);
      }
      if(action==='frame.asset.requirements.extract'){
        if(simple){
          host.project.assets.push({id:'direct-role',kind:'character',purpose:'identity',name:'旅客',description:'携带行李的角色',prompt:'携带行李的角色',revisions:[]});
          if(host.roleWarnings)host.project.frame.characterExtractionWarnings=['第 2 项已跳过：依据不在当前剧本中'];
          return structuredClone(host.project);
        }
        host.project.assetLibrary.requirements=[{id:'script:hero',kind:'character',name:'旅客',traits:{},candidateSubjectIds:orphanedRole?['deleted-role']:[],status:orphanedRole?'missing-media':'pending',evidence:{projectId:'demo',storyId:'script:abc',sourceIds:['S001'],quote:'旅客在庭院放下行李箱。',rationale:'来自剧本角色提取'}}];
        if(orphanedRole)host.project.assetLibrary.matches=[{id:'orphan',requirementId:'script:hero',subjectId:'deleted-role',source:'human'}];
        return structuredClone(host.project);
      }
      if(action==='assets.adopt'){
        const asset=host.project.assets.find((item:any)=>item.id===payload.assetId);
        asset.adoptedRevisionId=payload.revisionId;
        return structuredClone(host.project);
      }
      if(action==='frame.asset.plan'){
        if(host.failPlan)throw Error('提示词服务暂时不可用');
        if(host.holdPlan)await new Promise<void>(resolve=>{host.releasePlan=resolve});
        const asset=host.project.assets.find((item:any)=>item.id===payload.assetId);asset.prompt='测试提示词';asset.promptPlan={fingerprint:'plan'};host.revision++;
        return structuredClone(host.project);
      }
      if(action==='assets.update'){
        const asset=host.project.assets.find((item:any)=>item.id===payload.assetId);
        if(asset.prompt!==payload.expected?.prompt)throw Error('提示词已在别处更新');
        asset.prompt=payload.patch.prompt;delete asset.promptPlan;
        return structuredClone(host.project);
      }
      if(action==='assets.generate'){
        if(host.blockImageOnSubmit){
          host.tasks=[{id:'original-image-task',projectId:'demo',kind:'image',targetId:payload.assetId,status:'unknown',submissionState:'unknown',error:'图片请求结果待核对'}];
          throw Error("Error invoking remote method 'studio:call': WorkbenchError: 此对象已有未结束或提交状态不明的任务");
        }
        if(host.failImage)throw Error('图片服务暂时不可用');
        const asset=host.project.assets.find((item:any)=>item.id===payload.assetId);
        if(!asset||asset.prompt!==payload.reviewedPrompt)throw Error('提示词与保存内容不一致');
        host.submittedReferences=structuredClone(host.project.frame.assetReferences[asset.id]?.creativeReferenceIds||[]);
        const task={id:'image-task',kind:'image',targetId:asset.id,status:'queued'};
        if(host.holdImage){
          await new Promise<void>(resolve=>{host.releaseImage=resolve});
          host.tasks.push(task);
        }
        return task;
      }
      if(action==='tasks.retry'){
        const failed=host.tasks.find((item:any)=>item.id===payload.id&&item.status==='failed');
        if(!failed)throw Error('无法重试此任务');
        await new Promise<void>(resolve=>{host.releaseRetry=resolve});
        const retry={...failed,id:'retried-image',status:'queued',error:undefined};
        host.tasks.unshift(retry);
        return retry;
      }
      if(action==='tasks.confirm'){
        const task=host.tasks.find((item:any)=>item.id===payload.id);
        Object.assign(task,{status:'failed',remoteResolution:payload.resolution,submissionState:'confirmed-not-submitted'});
        return structuredClone(task);
      }
      if(action==='frame.library.read'){
        if(host.failRead)throw Error('资产需求暂时读取失败');
        const offset=payload.offset||0,limit=payload.limit||40;
        const rows=host.project.assetLibrary.requirements.filter((row:any)=>!payload.storyId||row.evidence.storyId===payload.storyId);
        const subjects=host.project.assets.filter((asset:any)=>asset.purpose!=='atmosphere');
        return {expectedRevision:String(host.revision),total:subjects.length,requirementTotal:rows.length,entries:structuredClone(subjects.slice(offset,offset+limit)),requirements:structuredClone(rows.slice(offset,offset+limit)),matches:structuredClone(host.project.assetLibrary.matches),operations:[]};
      }
      if(action==='frame.library.saveSubject'||action==='frame.library.match'){
        if(payload.expectedRevision!==String(host.revision))throw Error('资产库已变化，请刷新后重新提交，原草稿已保留');
        if(host.failSave)throw Error('保存暂时失败');
        let assetId=payload.subjectId;
        if(action==='frame.library.saveSubject'){
          assetId='created-'+host.revision;host.project.assets.push({id:assetId,kind:payload.kind,name:payload.name,description:payload.description,prompt:payload.prompt,aliases:payload.aliases,revisions:[],library:{role:'subject',traits:{}}});
        }
        if(payload.creativeReferenceIds)host.project.frame.assetReferences[assetId]={assetIds:[],notes:'',creativeReferenceIds:payload.creativeReferenceIds};
        host.project.assetLibrary.matches.push({requirementId:payload.requirementId,subjectId:payload.subjectId||assetId,source:'human'});
        host.project.assetLibrary.requirements.find((row:any)=>row.id===payload.requirementId).status='missing-media';host.revision++;
        return {createdAssetId:action!=='frame.library.match'?assetId:undefined,expectedRevision:String(host.revision)};
      }
      if(action==='tasks.batch'){
        if(host.holdBatch)await new Promise<void>(resolve=>{host.releaseBatch=resolve});
        return {id:'batch',taskIds:payload.targetIds,rejected:[]};
      }
      throw Error(action);
    }};
  };
  await page.addInitScript({content:'const __name=(fn)=>fn;('+install.toString()+')('+JSON.stringify(options)+');'});
  await page.goto(pathToFileURL(path.join(output,'index.html')).href);
  const dialog=page.locator('.asset-window[open]');await dialog.waitFor();
  return {page,dialog};
}

async function mountGenerationDock(page:Page){
  await page.addStyleTag({path:path.join(root,'src/renderer/production/generation-motion.css')});
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>(window as any).mountTaskIndicator());
  const dock=page.locator('#studio-task-dock');
  const inspector=dock.locator('.job-inspector');
  return {dock,inspector,minimize:inspector.locator('.job-inspector-minimize')};
}

async function characterFocusFixture(t:test.TestContext){
  const {page,dialog}=await fixture(t,{references:true,emptyRequirements:true,twoActors:true});
  const exit=dialog.getByRole('button',{name:'关闭资产浮窗'});
  const open=page.getByRole('button',{name:'打开资产'});
  const actor=dialog.getByRole('button',{name:'陈乐',exact:true});
  const heading=dialog.getByRole('heading',{name:'陈乐',exact:true});
  await actor.waitFor();
  return {page,dialog,exit,open,actor,heading};
}

test('资产窗口从鼠标切换为键盘操作时仅在控件上显示焦点描边',async t=>{
  const {page,dialog,exit,open,actor,heading}=await characterFocusFixture(t);
  await exit.click();await dialog.waitFor({state:'hidden'});
  await open.click();await actor.waitFor();
  assert.equal(await exit.evaluate(node=>node===document.activeElement),true);
  await actor.click();await heading.waitFor();
  assert.equal(await actor.evaluate(node=>node===document.activeElement),true);
  // Clicking non-interactive text focuses the modal. An arrow key changes the browser's input modality.
  await heading.click();
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await dialog.evaluate(node=>({focused:node.matches(':focus-visible'),outline:getComputedStyle(node).outlineStyle})),{focused:true,outline:'none'});
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  assert.equal(await open.evaluate(node=>node===document.activeElement),true);
  await page.keyboard.press('Enter');await actor.waitFor();
  assert.equal(await exit.evaluate(node=>node.matches(':focus-visible')),true);
  const director=dialog.getByRole('button',{name:'导演',exact:true});
  await director.press('Enter');await dialog.getByRole('heading',{name:'导演',exact:true}).waitFor();
  await actor.press('Enter');await heading.waitFor();
  assert.equal(await actor.evaluate(node=>node.matches(':focus-visible')&&getComputedStyle(node).outlineStyle!=='none'),true);
});

test('资产窗口选择最后一张参考图并关闭原图预览后支持继续操作',async t=>{
  const {page,dialog,actor,heading}=await characterFocusFixture(t);
  await actor.click();await heading.waitFor();
  const more=dialog.locator('.asset-reference-more'),add=more.locator('summary');
  const toggle=dialog.getByRole('checkbox',{name:'使用参考图：旅客角色卡'});
  const preview=dialog.locator('.asset-reference-selected').getByRole('button',{name:'预览原图 · 旅客角色卡'});
  const viewer=page.getByRole('dialog',{name:'旅客角色卡'});
  for(const keyboard of [false,true]){
    if(keyboard)await add.press('Enter');else await add.click();
    await toggle.waitFor();
    // The last selection closes <details>. Check focus after its queued native toggle event has painted.
    if(keyboard)await toggle.press('Space');else await toggle.check();
    await more.waitFor({state:'hidden'});
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    assert.equal(await toggle.evaluate(node=>node===document.activeElement),true);
    assert.equal(await toggle.isChecked(),true);
    if(keyboard)await preview.press('Enter');else await preview.click();
    await viewer.waitFor();
    if(keyboard)await page.keyboard.press('Escape');else await viewer.getByRole('button',{name:'关闭预览'}).click();
    await viewer.waitFor({state:'hidden'});
    assert.equal(await preview.evaluate(node=>node===document.activeElement),true);
    if(keyboard)assert.equal(await preview.evaluate(node=>node.matches(':focus-visible')&&getComputedStyle(node).outlineStyle!=='none'),true);
    else await toggle.click();
  }
});

test('资产窗口用键盘新增图片版本后可以立即输入，返回后焦点回到原按钮',async t=>{
  const {page,dialog,actor,heading}=await characterFocusFixture(t);
  await actor.press('Enter');await heading.waitFor();
  const version=dialog.getByRole('button',{name:'新增图片版本'});
  await version.press('Enter');
  const field=dialog.getByRole('textbox',{name:'生成要求（选填）',exact:true});await field.waitFor();
  await page.keyboard.insertText('保留侧光');
  assert.equal(await field.inputValue(),'保留侧光');
  await dialog.getByRole('button',{name:'返回',exact:true}).press('Enter');
  assert.equal(await version.evaluate(node=>node.matches(':focus-visible')),true);
});



test('单项参考图保存失败不阻断其他资产的批量生成',async t=>{
  const {page,dialog}=await fixture(t,{existing:true,matched:true});
  await page.evaluate(()=>{(window as any).failReferenceAsset='original'});
  await dialog.getByRole('button',{name:'批量补图',exact:true}).click();
  await dialog.getByText(/已提交 2 项资产生成任务。.*庭院：这项资产的参考图暂时无法保存/).waitFor();
  const targets=await page.evaluate(()=>(window as any).calls.find((call:any)=>call.action==='tasks.batch').payload.targetIds);
  assert.equal(targets.length,2);assert.equal(targets.includes('original'),false);
});




test('只有未采用的导入图时不会报告已全部采用',async t=>{
  const {page,dialog}=await fixture(t,{existing:true,matched:true,generated:true});
  await page.evaluate(()=>{
    const project=(window as any).project;
    project.assetLibrary.requirements=project.assetLibrary.requirements.filter((row:any)=>row.id==='place');
    project.assets[0].revisions[0].imagePath='/imports/yard.png';
  });
  await dialog.getByRole('button',{name:'批量补图',exact:true}).click();
  await dialog.getByText(/1 项尚未采用图片/).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).calls.some((call:any)=>['assets.adopt','tasks.batch'].includes(call.action))),false);
});





test('资产生图提交中可点击收起，切换分类与编辑草稿后仍可从右下角展开',async t=>{
  const {page,dialog}=await fixture(t);
  const {dock,inspector,minimize}=await mountGenerationDock(page);
  await page.evaluate(()=>{(window as any).holdImage=true});
  await dialog.getByRole('button',{name:'生成图片',exact:true}).click();
  await page.waitForFunction(()=>typeof (window as any).releaseImage==='function');
  await inspector.getByText('提交中',{exact:true}).waitFor();
  await minimize.click();
  await inspector.waitFor({state:'hidden'});
  await dock.getByRole('button',{name:'图片生成，提交中',exact:true}).waitFor();

  await dialog.getByRole('button',{name:'氛围图',exact:true}).click();
  const notes=dialog.getByLabel('氛围要求（选填）');
  await notes.fill('保留雨后的光线');
  await page.evaluate(()=>(window as any).releaseImage());
  const tile=dock.getByRole('button',{name:'图片生成，排队中',exact:true});
  await tile.waitFor();
  assert.equal(await tile.getAttribute('aria-expanded'),'false');
  assert.equal(await inspector.isVisible(),false);
  await tile.click();
  await inspector.getByText('排队中',{exact:true}).waitFor();
  await minimize.click();
  await inspector.waitFor({state:'hidden'});
  assert.equal(await notes.inputValue(),'保留雨后的光线');
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((item:any)=>item.action==='assets.generate').length),1);

  await dialog.getByRole('button',{name:'收起到右下角',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await tile.click();
  await minimize.click();
  await inspector.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'打开资产',exact:true}).click();
  await dialog.waitFor();
});

test('失败图片按原输入重试时可以收起并继续编辑其他资产',async t=>{
  const {page,dialog}=await fixture(t,{mood:true,failedImage:true});
  const {dock,inspector,minimize}=await mountGenerationDock(page);
  await dialog.getByRole('button',{name:'氛围图',exact:true}).click();
  await dialog.getByRole('button',{name:'按原输入重试',exact:true}).click();
  await page.waitForFunction(()=>typeof (window as any).releaseRetry==='function');
  await inspector.getByText('提交中',{exact:true}).waitFor();
  await minimize.click();
  await inspector.waitFor({state:'hidden'});
  await dialog.getByRole('button',{name:'角色',exact:true}).click();
  const description=dialog.getByRole('textbox',{name:'说明',exact:true});
  await description.fill('旅客手持车票');

  await page.evaluate(()=>(window as any).releaseRetry());
  await dock.getByRole('button',{name:'图片生成，排队中',exact:true}).waitFor();
  assert.equal(await inspector.isVisible(),false);
  assert.equal(await description.inputValue(),'旅客手持车票');
  const submissions=await page.evaluate(()=>(window as any).calls.filter((item:any)=>['tasks.retry','assets.generate'].includes(item.action)));
  assert.deepEqual(submissions,[{action:'tasks.retry',payload:{id:'failed-mood'}}]);
});

test('提示词留空时自动编写，提交失败后重试同一资产',async t=>{
  const {page,dialog}=await fixture(t);
  await page.evaluate(()=>{(window as any).failImage=true});
  await dialog.getByRole('button',{name:'生成图片',exact:true}).click();
  await dialog.getByRole('status').getByText(/资产已保存；图片生成未完成/).waitFor();
  await page.evaluate(()=>{(window as any).failImage=false});
  await dialog.getByRole('status').getByRole('button',{name:'重试',exact:true}).click();
  await dialog.getByRole('status').getByText('资产已保存，图片任务已提交。',{exact:true}).waitFor();
  const calls=await page.evaluate(()=>(window as any).calls);
  assert.equal(calls.filter((call:any)=>call.action==='frame.library.saveSubject').length,1);
  assert.equal(calls.filter((call:any)=>call.action==='frame.asset.plan').length,1);
  const submissions=calls.filter((call:any)=>call.action==='assets.generate');
  assert.equal(submissions.length,2);
  assert.deepEqual(submissions[0].payload,submissions[1].payload);
  assert.equal(submissions[1].payload.reviewedPrompt,'测试提示词');
});

test('资产生图被原请求拦截时在原处核对准确任务，不重提也不显示本次生成失败',async t=>{
  const {page,dialog}=await fixture(t,{recovery:true});
  await page.evaluate(()=>{
    const host=window as any;
    host.blockImageOnSubmit=true;
    host.attention=[];
    window.addEventListener('studio:generation-attention',event=>{host.attention.push((event as CustomEvent).detail)});
  });
  await dialog.getByRole('button',{name:'生成图片',exact:true}).click();
  const feedback=dialog.getByRole('status');
  const review=feedback.getByRole('button',{name:'核对原任务',exact:true});
  await review.waitFor();
  assert.equal(await feedback.getByRole('button',{name:'重试',exact:true}).count(),0);
  assert.equal(await feedback.getByText(/WorkbenchError/).count(),0);
  await review.click();
  const detail=dialog.getByRole('dialog',{name:'原图片任务'});
  await detail.getByRole('combobox').selectOption('not-submitted');
  const save=detail.getByRole('button',{name:'保存核对结果'});
  assert.equal(await save.isDisabled(),true);
  await detail.getByRole('checkbox').check();await save.click();
  await detail.waitFor({state:'hidden'});
  assert.equal(await feedback.getByRole('button',{name:'核对原任务'}).count(),0);
  const result=await page.evaluate(()=>{
    const host=window as any;
    return {confirmed:host.calls.find((call:any)=>call.action==='tasks.confirm')?.payload,attention:host.attention.map((task:any)=>[task.id,task.status]),submissions:host.calls.filter((call:any)=>['assets.generate','tasks.retry'].includes(call.action)).length};
  });
  assert.deepEqual(result,{confirmed:{id:'original-image-task',resolution:'not-submitted',remoteId:undefined},attention:[['original-image-task','unknown']],submissions:1});
});

test('有图片版本时可核对同一资产的另一笔未知任务，核实后轮询解除阻断',async t=>{
  const {page,dialog}=await fixture(t,{references:true,emptyRequirements:true,twoActors:true,recovery:true});
  await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();
  await page.evaluate(()=>{
    (window as any).tasks=[
      {id:'cancelled-image',kind:'image',targetType:'asset',targetId:'actor-0',status:'cancelled',submissionState:'unknown',error:'图片接口提交结果未知'},
      {id:'past-image',kind:'image',targetType:'asset',targetId:'actor-0',status:'completed'},
    ];
  });
  await page.getByRole('button',{name:'打开资产'}).click();
  const action=dialog.locator('.asset-image-tools').getByRole('button',{name:'核对原任务'});
  await action.click();
  const detail=dialog.getByRole('dialog',{name:'原图片任务'});
  await detail.getByText('图片接口提交结果未知',{exact:true}).waitFor();
  await detail.getByRole('button',{name:'关闭核对'}).click();
  assert.equal(await action.isEnabled(),true);
  await action.click();
  await detail.getByRole('combobox').waitFor();
  await page.evaluate(()=>(window as any).tasks[0].remoteResolution='failed');
  await detail.waitFor({state:'hidden',timeout:8000});
  await action.waitFor({state:'detached',timeout:8000});
  assert.equal(await dialog.locator('.asset-image-tools .version-add').isEnabled(),true);
  assert.deepEqual(await page.evaluate(()=>(window as any).calls.filter((row:any)=>['tasks.confirm','tasks.retry','assets.generate'].includes(row.action))),[]);
});

test('批量补图会建立缺失资产并由后台批量自动编写提示词、生成图片',async t=>{
  const {page,dialog}=await fixture(t);
  await dialog.getByRole('button',{name:'批量补图',exact:true}).click();
  await dialog.getByRole('status').getByText(/已提交 3 项资产生成任务/).waitFor().catch(async error=>{
    throw Error(String(error)+' '+await dialog.innerText()+' '+JSON.stringify(await page.evaluate(()=>(window as any).calls)));
  });
  const calls=await page.evaluate(()=>(window as any).calls);
  assert.equal(calls.filter((row:any)=>row.action==='frame.library.saveSubject').length,3);
  const batch=calls.find((row:any)=>row.action==='tasks.batch');
  assert.equal(batch.payload.kind,'image');
  assert.equal(batch.payload.targetIds.length,3);
  assert.equal(batch.payload.concurrency,5);
  assert.equal(calls.filter((row:any)=>row.action==='frame.asset.plan').length,0,'the desktop must not wait for a separate prompt pass');
});

test('手动新建的角色可以直接补图，无需先提取或生成分场',async t=>{
  const {page,dialog}=await fixture(t,{emptyRequirements:true});
  await dialog.getByRole('button',{name:'新建资产',exact:true}).click();
  const form=dialog.getByRole('form',{name:'新建角色'});
  await form.getByLabel('角色名称').fill('路人');
  await form.getByRole('button',{name:'创建角色'}).click();
  await dialog.getByRole('heading',{name:'路人',exact:true}).waitFor();
  await page.evaluate(()=>{const {frame}=(window as any).project;frame.storyVersions=[];delete frame.selectedStoryId});
  await dialog.getByRole('button',{name:'批量补图',exact:true}).click();
  await dialog.getByRole('status').getByText(/已提交 1 项资产生成任务/).waitFor();
  const {calls,project}=await page.evaluate(()=>({calls:(window as any).calls,project:(window as any).project}));
  assert.deepEqual(calls.find((call:any)=>call.action==='tasks.batch').payload.targetIds,[project.assets[0].id]);
  assert.equal(calls.filter((call:any)=>call.action==='frame.asset.requirements.extract').length,0);
});

test('图片服务未配置时一键生成在创建资产前停止并显示具体原因',async t=>{
  const {page,dialog}=await fixture(t,{imageConfigured:false});
  await dialog.getByRole('button',{name:'批量补图',exact:true}).click();
  await dialog.getByRole('status').getByText(/请先在“创作设置 → 图片生成”填写 API 地址、模型并保存密钥/).waitFor();
  const calls=await page.evaluate(()=>(window as any).calls);
  assert.equal(calls.filter((row:any)=>row.action==='frame.library.saveSubject').length,0);
  assert.equal(calls.filter((row:any)=>row.action==='tasks.batch').length,0);
});



test('一键处理会采用已有的生成图片，避免下游因未采用而阻塞',async t=>{
  const {page,dialog}=await fixture(t,{existing:true,matched:true,generated:true});
  await dialog.getByRole('button',{name:'批量补图',exact:true}).click();
  await dialog.getByRole('status').getByText(/已提交 2 项资产生成任务/).waitFor().catch(async error=>{
    throw Error(String(error)+' '+await dialog.innerText()+' '+JSON.stringify(await page.evaluate(()=>(window as any).calls)));
  });
  assert.equal(await page.evaluate(()=>(window as any).project.assets[0].adoptedRevisionId),'generated-1');
  const adopt=await page.evaluate(()=>(window as any).calls.find((row:any)=>row.action==='assets.adopt'));
  assert.deepEqual(adopt.payload,{projectId:'demo',assetId:'original',revisionId:'generated-1',useSelectedVersion:true});
});


test('保存失败和并发更新后保留草稿，可刷新核对后继续保存',async t=>{
  const {page,dialog}=await fixture(t);
  await dialog.getByRole('textbox',{name:'说明',exact:true}).fill('人工修改的庭院');
  await page.evaluate(()=>{(window as any).revision++});
  await dialog.getByRole('button',{name:'保存当前设定',exact:true}).click();
  await dialog.getByRole('status').getByText('资产库已变化，请刷新后重新提交，原草稿已保留',{exact:true}).waitFor();
  assert.equal(await dialog.getByRole('textbox',{name:'说明',exact:true}).inputValue(),'人工修改的庭院');
  await dialog.getByRole('button',{name:'刷新资产需求',exact:true}).click();
  assert.equal(await dialog.getByRole('textbox',{name:'说明',exact:true}).inputValue(),'人工修改的庭院');
  await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();await page.getByRole('button',{name:'打开资产',exact:true}).click();
  assert.equal(await dialog.getByRole('textbox',{name:'说明',exact:true}).inputValue(),'人工修改的庭院');
  await dialog.getByRole('button',{name:'保存当前设定',exact:true}).click();
  await dialog.locator('.asset-detail[data-view="overview"]').waitFor();
  assert.equal(await page.evaluate(()=>(window as any).project.assets.length),1);
});



test('已有母图时历史状态文字不再要求新增状态版本',async t=>{
  const {page,dialog}=await fixture(t,{existing:true,matched:true,state:true});
  const project=await page.evaluate(()=>(window as any).project);
  assert.equal(project.assets.filter((asset:any)=>asset.library.role==='subject').length,1);
  assert.equal(project.assets.filter((asset:any)=>asset.library.role==='variant').length,0);
  assert.equal(project.assets[0].prompt,'保留提示词');
  assert.equal(await dialog.locator('.asset-item-select').filter({hasText:'待补状态'}).count(),0);
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='frame.library.saveSubject').length),0);
});

test('旧状态变体保留为历史记录，新需求匹配只记录母图',async t=>{
  const {page,dialog}=await fixture(t,{existing:true,matched:true,state:true,variant:true});
  assert.equal(await dialog.locator('.asset-item-select').filter({hasText:'待补状态'}).count(),0);
  assert.equal(await page.evaluate(()=>(window as any).project.assets.length),2);
  assert.equal(await page.evaluate(()=>(window as any).project.assets.some((asset:any)=>asset.library.role==='variant')),true);
  assert.equal(await page.evaluate(()=>(window as any).project.assetLibrary.matches.some((match:any)=>match.variantId)),false);
});





test('氛围图保留草稿与张数，每张图只提交一次',async t=>{
  const {page,dialog}=await fixture(t);
  await page.evaluate(()=>{(window as any).moodReference=true});
  await dialog.getByRole('button',{name:'氛围图',exact:true}).click();
  const form=dialog.getByRole('form',{name:'氛围取景'});
  const count=form.getByRole('button',{name:'2 张'}),notes=form.getByLabel('氛围要求（选填）');
  await count.click();await notes.fill('桥面低机位，雨后晨光');
  await dialog.getByRole('button',{name:'角色',exact:true}).click();
  await dialog.getByRole('button',{name:'氛围图',exact:true}).click();
  assert.equal(await notes.inputValue(),'桥面低机位，雨后晨光');
  assert.equal(await count.getAttribute('aria-pressed'),'true');
  assert.equal(await dialog.getByRole('button',{name:'氛围取景',exact:true}).count(),0);
  await page.setViewportSize({width:390,height:700});
  assert.equal(await form.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  await form.getByRole('button',{name:'设计氛围图',exact:true}).click();
  const review=dialog.getByRole('region',{name:'已保存的氛围设计'});
  await review.getByText('图 1 · 角色：旅客 · V2',{exact:true}).first().waitFor();
  await review.getByText('场景「桥面参考」图片无法读取，仅使用文字说明。',{exact:true}).first().waitFor();
  assert.equal(await review.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.action==='frame.asset.generate').length),0);
  await review.getByRole('button',{name:'生成 2 张氛围图',exact:true}).click();
  await page.waitForFunction(()=>(window as any).calls.filter((c:any)=>c.action==='frame.asset.generate').length===2);
  const sent=await page.evaluate(()=>(window as any).calls.filter((c:any)=>['frame.atmosphere.prepare','frame.asset.generate'].includes(c.action)));
  assert.deepEqual(sent.map((c:any)=>c.payload),[
    {projectId:'demo',count:2,notes:'桥面低机位，雨后晨光'},
    {projectId:'demo',assetId:'mood-1',reviewedPrompt:'桥面低机位，雨后晨光',expectedReferenceFingerprint:'planned-mood-1'},
    {projectId:'demo',assetId:'mood-2',reviewedPrompt:'桥面低机位，雨后晨光',expectedReferenceFingerprint:'planned-mood-2'},
  ]);
});

test('新增氛围在图片响应前出现，两张独立提交，单图失败可重试且可继续追加',async t=>{
  const {page,dialog}=await fixture(t,{mood:true});
  const button=(name:string)=>dialog.getByRole('button',{name,exact:true});
  await button('氛围图').click();await button('朝雾').waitFor();
  await page.evaluate(()=>{const h=window as any;h.holdMoodImages=true;h.failMoodImage='mood-1'});
  await button('氛围取景').click();await button('2 张').click();await button('设计氛围图').click();await button('生成 2 张氛围图').click();
  await page.waitForFunction(()=>Object.keys((window as any).releaseMoodImages||{}).length===2);
  const rows=dialog.locator('.asset-item-select strong');
  assert.deepEqual(await rows.allTextContents(),['朝雾','雨景 mood-1','雨景 mood-2']);
  await button('氛围取景').click();await button('1 张').click();await button('设计氛围图').click();await button('生成 1 张氛围图').click();
  await button('雨景 mood-3').waitFor();
  await page.evaluate(()=>{const h=window as any;h.holdMoodImages=false;Object.values<()=>void>(h.releaseMoodImages).forEach(release=>release());});
  await button('雨景 mood-1').click();
  await dialog.getByText(/氛围资产已保存，图片未提交：模拟该图提交失败/).waitFor();
  await page.evaluate(()=>{(window as any).failMoodImage=null});await button('重试').click();
  await page.waitForFunction(()=>(window as any).calls.filter((call:any)=>call.action==='frame.asset.generate').length===4);
  assert.deepEqual(await rows.allTextContents(),['朝雾','雨景 mood-1','雨景 mood-2','雨景 mood-3']);
  assert.deepEqual(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.action==='frame.asset.generate').map((c:any)=>c.payload.assetId)),['mood-1','mood-2','mood-3','mood-1']);
});

test('两张氛围设计只返回一个有效方案时展示实际新增数量且只提交一次',async t=>{
  const {page,dialog}=await fixture(t,{mood:true});
  const button=(name:string)=>dialog.getByRole('button',{name,exact:true});
  await page.evaluate(()=>{(window as any).partialMood=true});
  await button('氛围图').click();await button('氛围取景').click();
  await button('2 张').click();await button('设计氛围图').click();
  await dialog.getByText(/本次实际新增 1\/2 张氛围图/).waitFor();
  assert.deepEqual(await dialog.locator('.asset-item-select strong').allTextContents(),['朝雾','雨景 mood-1']);
  await button('生成 1 张氛围图').click();
  await page.waitForFunction(()=>(window as any).calls.some((c:any)=>c.action==='frame.asset.generate'));
  assert.deepEqual(await page.evaluate(()=>(window as any).calls.filter((c:any)=>['frame.atmosphere.prepare','frame.asset.generate'].includes(c.action)).map((c:any)=>c.action)),['frame.atmosphere.prepare','frame.asset.generate']);
});

test('氛围设计期间切换分类或项目，结果只写回发起的项目并保留当前视图',async t=>{
  const {page,dialog}=await fixture(t,{mood:true});
  const button=(name:string)=>dialog.getByRole('button',{name,exact:true});
  await page.evaluate(()=>{(window as any).holdMoodPlan=true});
  await button('氛围图').click();await button('氛围取景').click();await button('设计氛围图').click();
  await page.waitForFunction(()=>!!(window as any).releaseMoodPlan);
  await button('角色').click();
  await page.evaluate(()=>{const h=window as any;h.releaseMoodPlan();delete h.releaseMoodPlan});
  await page.waitForFunction(()=>(window as any).project.assets.some((asset:any)=>asset.id==='mood-1'));
  assert.equal(await button('角色').getAttribute('aria-pressed'),'true');
  await button('氛围图').click();await button('雨景 mood-1').waitFor();
  await button('氛围取景').click();await button('设计氛围图').click();
  await page.waitForFunction(()=>!!(window as any).releaseMoodPlan);
  await button('关闭资产浮窗').click();await dialog.waitFor({state:'hidden'});
  await page.evaluate(async()=>{
    const h=window as any;
    h.originalMoodProject=h.project;
    h.project={...h.project,id:'other',assets:[{id:'other-actor',kind:'character',name:'另一个项目的角色',description:'另一集的角色',prompt:'另一集的角色',revisions:[]}]};
    await h.bindAssetProject('other');await h.openAssets();
  });
  assert.ok(await button('另一个项目的角色').count(),await dialog.innerText());
  await page.evaluate(()=>{(window as any).releaseMoodPlan()});
  await page.waitForFunction(()=>(window as any).originalMoodProject.assets.some((asset:any)=>asset.id==='mood-2'));
  assert.equal(await button('角色').getAttribute('aria-pressed'),'true');
  assert.deepEqual(await page.evaluate(()=>(window as any).project.assets.map((asset:any)=>asset.id)),['other-actor']);
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((c:any)=>c.action==='frame.asset.generate').length),0);
  await button('关闭资产浮窗').click();await dialog.waitFor({state:'hidden'});
  await page.evaluate(async()=>{const h=window as any;h.project=h.originalMoodProject;await h.bindAssetProject('demo');await h.openAssets()});
  await button('氛围图').click();await button('雨景 mood-2').waitFor();
});

test('手动创建角色时图片提示词可选，保存实际填写的名称、描述和提示词',async t=>{
  const {page,dialog}=await fixture(t);
  const add=dialog.locator('[data-asset-add]');
  await add.click();
  const form=dialog.getByRole('form',{name:'新建角色'});
  const save=form.getByRole('button',{name:'创建角色'});
  assert.equal(await save.isDisabled(),true);
  assert.equal(await form.getByRole('textbox',{name:'图片提示词'}).count(),0);
  await form.getByLabel('角色名称').fill('  修鞋师傅  ');
  await form.getByLabel('角色描述').fill('深色围裙，留短发');
  await form.locator('summary').click();
  await form.getByLabel('图片提示词').fill('全身正视，工作灯从左打亮');
  await form.getByRole('button',{name:'取消'}).click();
  await add.click();
  assert.equal(await form.getByLabel('图片提示词').inputValue(),'全身正视，工作灯从左打亮');
  await save.click();
  await dialog.getByRole('button',{name:'修鞋师傅',exact:true}).waitFor();
  const sent=await page.evaluate(()=>(window as any).calls.filter((c:any)=>['frame.asset.create','frame.asset.generate'].includes(c.action)));
  assert.deepEqual(sent,[{action:'frame.asset.create',payload:{projectId:'demo',kind:'character',name:'修鞋师傅',description:'深色围裙，留短发',prompt:'全身正视，工作灯从左打亮'}}]);
  await add.click();
  assert.equal(await form.getByLabel('角色名称').inputValue(),'');
  assert.equal(await form.getByRole('textbox',{name:'图片提示词'}).count(),0);
});

test('资产柜只显示角色和氛围图分类',async t=>{
  const {dialog}=await fixture(t);
  const character=dialog.getByRole('button',{name:'角色',exact:true}),atmosphere=dialog.getByRole('button',{name:'氛围图',exact:true});
  await character.waitFor();await atmosphere.waitFor();
  assert.equal(await character.count(),1);
  assert.equal(await atmosphere.count(),1);
  assert.equal(await dialog.getByRole('button',{name:'场景',exact:true}).count(),0);
  assert.equal(await dialog.getByRole('button',{name:'道具',exact:true}).count(),0);
});

test('新项目提取后直接显示角色并可批量制图，无需身份匹配',async t=>{
  const {page,dialog}=await fixture(t,{simple:true,noStory:true});
  await page.evaluate(()=>{(window as any).roleWarnings=true});
  await dialog.getByRole('button',{name:'从剧本提取角色',exact:true}).click();
  await dialog.getByRole('button',{name:'旅客',exact:true}).waitFor();
  await dialog.getByText('角色提取：部分条目未加入',{exact:true}).click();
  await dialog.getByText('第 2 项已跳过：依据不在当前剧本中',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'批量补图',exact:true}).click();
  await dialog.getByRole('status').getByText('已提交 1 项资产生成任务。',{exact:true}).waitFor();
  const calls=await page.evaluate(()=>(window as any).calls);
  assert.equal(calls.some((call:any)=>call.action.startsWith('frame.library.')),false);
  assert.deepEqual(calls.find((call:any)=>call.action==='tasks.batch').payload.targetIds,['direct-role']);
});

test('没有分场时可以提取角色、保存设定，再一键提交图片',async t=>{
  const {page,dialog}=await fixture(t,{emptyRequirements:true,noStory:true});
  await dialog.getByRole('button',{name:'从剧本提取角色',exact:true}).click();
  await page.waitForFunction(()=>(window as any).project.assetLibrary.requirements[0]?.name==='旅客');
  assert.deepEqual(await page.evaluate(()=>(window as any).project.assetLibrary.requirements.map((item:any)=>item.kind)),['character']);
  assert.equal(await page.evaluate(()=>(window as any).calls.some((call:any)=>call.action==='frame.asset.requirements.extract')),true);
  await dialog.getByRole('button',{name:'保存当前设定'}).click();
  await dialog.locator('.asset-detail[data-view="overview"]').waitFor();
  await dialog.getByRole('button',{name:'批量补图',exact:true}).click();
  await dialog.getByRole('status').getByText('已提交 1 项资产生成任务。',{exact:true}).waitFor();
  const calls=await page.evaluate(()=>(window as any).calls);
  assert.equal(calls.filter((call:any)=>call.action==='frame.library.saveSubject').length,1);
  assert.deepEqual(calls.find((call:any)=>call.action==='tasks.batch').payload.targetIds,['created-1']);
});

test('角色删掉后留下的旧匹配不隐藏设定和生图入口',async t=>{
  const {page,dialog}=await fixture(t,{emptyRequirements:true,noStory:true,orphanedRole:true});
  await dialog.getByRole('button',{name:'从剧本提取角色',exact:true}).click();
  await dialog.getByRole('button',{name:'保存当前设定',exact:true}).waitFor();
  assert.equal(await dialog.getByText('已有资产可能适用，请核对后继续。',{exact:true}).count(),0);
  await dialog.getByRole('button',{name:'生成图片',exact:true}).click();
  await dialog.getByRole('status').getByText('资产已保存，图片任务已提交。',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='assets.generate').length),1);
});

test('资产导航保留各分类选中项，窄屏新增与批量入口可分别点击，多版本可直接查看',async t=>{
  const {page,dialog}=await fixture(t,{emptyRequirements:true});
  const exact=(name:string)=>dialog.getByRole('button',{name,exact:true});
  await exact('关闭资产浮窗').click();await dialog.waitFor({state:'hidden'});
  await page.evaluate(()=>{
    const host=window as any,project=host.project;
    const call=host.studio.call;
    host.studio.call=(method:string,data:any)=>data?.action==='storage.assetUploadState'?'available':call(method,data);
    project.assets=['红虫','黄虫','晨光','晚霞'].map((name,index)=>({
      id:'asset'+index,name,kind:index<2?'character':'scene',purpose:index<2?undefined:'atmosphere',sourceEpisodeId:'demo',
      description:name,prompt:'画面中的'+name,library:{role:'subject',traits:{}},
      adoptedRevisionId:'asset'+index+'/1',revisions:[1,2].map(number=>({id:'asset'+index+'/'+number,number,imagePath:'/test/'+index+'/'+number+'.png',createdAt:''})),
    }));
  });
  await page.getByRole('button',{name:'打开资产',exact:true}).click();
  const detail=dialog.locator('.asset-detail');
  const entry=(name:string)=>dialog.locator('.asset-item-select').filter({hasText:name});
  const heading=(name:string)=>detail.getByRole('heading',{name,exact:true});
  await heading('红虫').waitFor();
  assert.equal(await detail.getByText('检查引用资产',{exact:true}).isVisible(),false);
  assert.equal(await detail.getByText('添加参考图',{exact:true}).isVisible(),false);
  for(const width of [1140,390]){
    await page.setViewportSize({width,height:740});
    for(const button of [exact('新建资产'),exact('批量补图')]){
      await button.scrollIntoViewIfNeeded();
      assert.ok(await button.evaluate(element=>{
        const box=element.getBoundingClientRect();
        return box.width>0&&box.height>0&&element.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
      }),width+'px 时工具应具有独立的点击区域');
    }
    assert.ok(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth));
  }
  await entry('黄虫').click();await heading('黄虫').waitFor();
  await exact('角色').click();await heading('黄虫').waitFor();
  await exact('氛围图').click();await heading('晨光').waitFor();
  await exact('氛围取景').waitFor();
  await entry('晚霞').click();await heading('晚霞').waitFor();
  await exact('角色').click();await heading('黄虫').waitFor();
  await dialog.getByRole('button',{name:/^V2 ·/}).click();
  await page.waitForFunction(()=>(window as any).project.assets[1].adoptedRevisionId==='asset1/2');
  await exact('预览原图 · 黄虫').click();
  const preview=page.locator('.ink-media-viewer[open]');await preview.waitFor();assert.ok(await preview.locator('img').isVisible());
  await preview.getByRole('button',{name:'关闭预览'}).click();
  await exact('氛围图').click();await heading('晚霞').waitFor();
  assert.equal(await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='assets.generate'||call.action==='tasks.batch').length),0);
});

test('未选用剧本参考图时直接从添加入口选择，保存后显示缩略图',async t=>{
  const {page,dialog}=await fixture(t,{references:true,emptyRequirements:true});
  await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();await dialog.waitFor({state:'hidden'});
  await page.evaluate(()=>{
    const project=(window as any).project;
    project.assets=[{id:'red',kind:'character',name:'红虫',description:'人物',prompt:'',revisions:[],library:{role:'subject',traits:{}}}];
    project.frame.assetReferences.red={creativeReferenceIds:[],excludedProjectCreativeReferenceIds:project.frame.creativeReferences.map((r:any)=>r.id)};
  });
  await page.getByRole('button',{name:'打开资产',exact:true}).click();
  const add=dialog.getByText('添加参考图',{exact:true});
  await add.waitFor();assert.equal(await dialog.getByText(/尚未选用参考图|已选 0 张/).first().isVisible(),false);
  await add.click();
  const choice=dialog.getByRole('checkbox',{name:/使用参考图：旅客角色卡/});await choice.check();
  const selected=dialog.locator('.asset-reference-selected');
  await selected.locator('img').waitFor();
  assert.ok(await selected.getByRole('checkbox',{name:/使用参考图：旅客角色卡/}).isChecked());
  await dialog.getByRole('button',{name:'关闭资产浮窗'}).click();await dialog.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>(window as any).project.frame.assetReferences.red.creativeReferenceIds),['visitor-reference']);
  await page.setViewportSize({width:390,height:740});
  await page.getByRole('button',{name:'打开资产',exact:true}).click();
  await dialog.getByRole('button',{name:'从剧本提取角色',exact:true}).click();
  await page.waitForFunction(()=>(window as any).calls.some((call:any)=>call.action==='frame.asset.requirements.extract'));
  const text=dialog.getByRole('textbox',{name:'编辑图片提示词',exact:true});
  await text.fill('晨光中红虫从树叶边缘探出身。');
  await dialog.getByRole('button',{name:'生成图片',exact:true}).click();
  await page.waitForFunction(()=>(window as any).calls.some((call:any)=>call.action==='assets.generate'));
  const submissions=await page.evaluate(()=>(window as any).calls.filter((call:any)=>call.action==='assets.generate'));
  assert.equal(submissions.length,1);assert.equal(submissions[0].payload.assetId,'red');
  assert.equal(submissions[0].payload.reviewedPrompt,'晨光中红虫从树叶边缘探出身。');
  assert.deepEqual(await page.evaluate(()=>(window as any).submittedReferences),['visitor-reference']);
  await dialog.locator('.asset-detail').getByRole('heading',{name:'红虫',exact:true}).waitFor();
});
