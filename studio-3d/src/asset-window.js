import {markEditButton} from './edit-control.js';
import {removalControl} from './removal-control.js';
import {textDraft} from './text-draft.js';
import {viewMedia} from './media-viewer.js';
import {activeProjectId,desktopCall,nativeMode,getProject,invoke} from './production-link.js';
import {trackJob,addTaskPreview,takeMediaArrival} from './task-indicator.js';
import {imagePromptPanel} from './asset-image-tools.js';
import {assetVersionEditor} from './asset-version-editor.js';
import {nativeAssetEntries,nativeAssetRevisionURL,groupNativeAssets,atmosphereInputSummary,reviewedImagePlan,planAssetImage,submitAssetImage} from './native-assets.js';
import {readAssetRequirements,assetRequirementEntity,assetRequirementEntries,renderAssetRequirement} from './asset-requirements.js';
import {createAssetCreativeReferences} from './asset-creative-references.js';
import {FRAME_IMAGE_TASK_CONCURRENCY} from '../../src/shared/frame-production.ts';
import {frameEffectiveCreativeReferenceIds} from '../../src/shared/frame-references.ts';
import {isScriptAssetEvidence} from '../../src/shared/frame-asset-state.ts';
import {blocksGeneration,needsTaskResolution,retryableTask} from '../../src/shared/task-state.ts';
import {loadWorkspace} from './native-workspace.js';
import {imageServiceConfigured} from '../../src/shared/image-settings.ts';
import {beginEditor,revealEditor} from './editor-motion.js';
import {chooseAssetImage,libraryUploadButton} from './library-image-picker.js';
import {dropFiles,fadeMedia,showRetry} from './interaction-feedback.js';
import {confirmAction} from './pixel-confirm.js';
import {saveOnClose} from './page-close.js';
import {examplePictures} from './example-pictures.js';
import {openStore,stored,sample} from './studio-data.js';
import {stations} from './stations.js';

const example=stations.find(station=>station.id==='assets').rows;
const kinds=['角色','氛围图'];
const examples=[
  {kind:'角色',name:'守塔人',image:'keeper',note:example[0][1]},
  {kind:'氛围图',name:'海雾晨光',image:'mist',note:'晨光穿过层叠的海雾，在湿润的礁岸上留下暖色反光。'}
];
function displayKind(kind){return ['氛围','构图'].includes(kind)?'氛围图':kind}
function revisionsFor(item){
  return [...(item.exampleFile?[{id:'example',file:item.exampleFile,name:'灯塔来信 · 示例图'}]:[]),
    ...(item.reference?[{id:'reference',file:item.reference,name:'剧本参考图'}]:[]),...(item.revisions||[])];
}
export function referenceChoices(items){
  return items.flatMap(item=>[item,...(item.branches||[]).filter(branch=>branch.revisions?.length).map(branch=>({
    ...branch,id:item.projectId?branch.id:JSON.stringify(['branch',item.id,branch.id]),kind:item.kind,name:item.name+' · '+branch.name
  }))]);
}
export function selectedRevision(item){
  const versions=revisionsFor(item);
  return versions.find(v=>v.id===item.active)||versions.find(v=>v.id==='reference')||versions[0];
}
export function selectedImage(item){return selectedRevision(item)?.file}
const revisionAvailable=revision=>!!revision&&(revision.hasImage===true||!!revision.file||!!revision.imagePath);
function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function button(text,handler){
  const node=el('button',text);node.type='button';node.onclick=handler;return node;
}
function moodReferences(summary){
  const box=el('section',null,'mood-reference-summary');box.setAttribute('aria-label','生图参考');
  box.append(el('strong',summary?`生图参考 · ${summary.count} 张`:'生图参考'));
  if(!summary?.count)box.append(el('small',summary?'本次不带参考图':'未记录固定参考版本'));
  else{
    const list=el('ul');
    for(const item of summary.labels){
      const kind={role:'角色',scene:'场景',base:'基图'}[item.kind];
      list.append(el('li',[item.imageIndex?`图 ${item.imageIndex}`:null,kind+'：'+item.name,item.version===undefined?null:'V'+item.version].filter(Boolean).join(' · ')));
    }
    box.append(list);
  }
  for(const name of summary?.skippedSceneReferenceNames||[])box.append(el('small',`场景「${name}」图片无法读取，仅使用文字说明。`));
  return box;
}
export const libraryKey='asset-cabinet-library';
function updateLibrary(db,id,change){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('studio','readwrite'),store=tx.objectStore('studio');
    const read=store.get(libraryKey);let library;
    read.onsuccess=()=>{
      library=read.result||{};
      library[id]=change(library[id]||{});
      store.put(library,libraryKey);
    };
    tx.oncomplete=()=>resolve(library);tx.onabort=()=>reject(tx.error);
  });
}
export async function cabinetEntries(source,library){
  const base=(source?.result?.assets||[]).map(([title,note])=>{
    const split=title.indexOf(' / '),kind=split<0?'角色':title.slice(0,split),name=split<0?title:title.slice(split+3);
    return {id:JSON.stringify([kind,name]),kind,name,note,reference:source.refs?.find(r=>r.kind===kind&&r.name===name)?.file};
  }).filter(item=>kinds.includes(displayKind(item.kind)));
  const demo=!source||source.body===sample;
  if(demo||Object.keys(library).some(id=>id.startsWith('example:'))){
    const images=await examplePictures();
    for(const asset of examples){
      const id=JSON.stringify([asset.kind,asset.name]);
      const item=demo&&base.find(a=>a.id===id);
      if(!demo&&!library['example:'+id])continue;
      if(item)item.exampleFile=images[asset.image];
      else base.push({...asset,id:demo?id:'example:'+id,exampleFile:images[asset.image]});
    }
  }
  const manual=Object.keys(library).filter(id=>id.startsWith('manual:')).map(id=>({id}));
  return [...base,...manual].map(row=>{const item={...row,...library[row.id]};item.kind=displayKind(item.kind);return item});
}

function givePreviewTimeToPaint(ready){
  if(!ready||document.hidden)return;
  return new Promise(resolve=>{
    let waiting=true,frame;
    const finish=()=>{
      if(!waiting)return;
      waiting=false;clearTimeout(deadline);
      if(frame!==undefined)cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange',onVisibility);
      resolve();
    };
    const onVisibility=()=>{if(document.hidden)finish()};
    const deadline=setTimeout(finish,120);
    document.addEventListener('visibilitychange',onVisibility);
    ready.then(preview=>{
      if(!waiting)return;
      if(!preview||document.hidden){finish();return}
      frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(finish)});
    });
  });
}
export function assetWindow(onExit){
  const d=el('dialog',null,'script-window workstation-frame asset-window');
  d.setAttribute('aria-labelledby','assets-title');
  d.innerHTML='<header class="script-head"><h2 id="assets-title">资产</h2><button class="exit" aria-label="关闭资产浮窗" title="关闭">×</button></header><div class="script-content"></div><p class="script-status" role="status"></p>';
  document.body.append(d);
  const area=d.querySelector('.script-content'),status=d.querySelector('.script-status');
  const exit=d.querySelector('.script-head > .exit');
  let db,source,library={},entries=[],filter=kinds[0],selected,urls=[],sequence=0,busy=false;
  // The task dock is mounted inside the modal. Only lock the editor during writes.
  function setBusy(value){
    busy=value;
    area.inert=value;
    exit.disabled=value;
  }
  let navigationProject,branchId=null;
  const lastItem=new Map(),listPositions=new Map();
  const editSelections=new Map();
  const arrivals=new Map();
  let fadeVersion;
  function noteImages(next,ids){
    if(!ids.length)return;
    const targets=new Set(ids),flatten=items=>items.flatMap(item=>[item,...(item.branches||[])]);
    const before=new Map(flatten(entries).map(item=>[item.id,new Set((item.revisions||[]).map(version=>version.id))]));
    for(const item of flatten(next)){
      if(!targets.has(item.id))continue;
      const fresh=(item.revisions||[]).filter(version=>!before.get(item.id)?.has(version.id)).map(version=>version.id);
      if(fresh.length)arrivals.set(item.id,new Set([...(arrivals.get(item.id)||[]),...fresh]));
    }
  }
  const ready=()=>openStore().then(conn=>db=conn).catch(()=>null);
  const compactPromptOpen=new Set();
  let photoObserver,revisionObserver,referencePicker,referencePickerKey;
  const imageLoads=new WeakMap();
  function clean(){
    photoObserver?.disconnect();photoObserver=null;revisionObserver?.disconnect();revisionObserver=null;
    referencePicker=null;referencePickerKey=null;
    urls.forEach(url=>URL.revokeObjectURL(url));urls=[];
  }
  function imageURL(blob){if(typeof blob==='string')return blob;const url=URL.createObjectURL(blob);urls.push(url);return url}
  function loadRevisionImage(projectId,revision,img){
    if(!revisionAvailable(revision)){img.alt='文件缺失';return Promise.resolve()}
    if(revision.file){img.src=imageURL(revision.file);return Promise.resolve(revision.file)}
    return nativeAssetRevisionURL(projectId,revision).then(url=>{
      if(!url)throw Error('文件缺失');revision.file=url;
      if(img.isConnected)img.src=url;
      return url;
    }).catch(()=>{if(img.isConnected)img.alt='文件缺失';return undefined});
  }
  function lazyRevisionImage(projectId,revision,alt=''){
    const img=el('img');img.alt=alt;img.loading='lazy';
    img.addEventListener('error',()=>{img.alt='文件缺失'},{once:true});
    if(!revisionAvailable(revision)){img.alt='文件缺失';return img}
    const start=()=>void loadRevisionImage(projectId,revision,img);
    if('IntersectionObserver' in window){
      revisionObserver??=new IntersectionObserver((items,observer)=>{
        for(const {target,isIntersecting} of items){
          if(!isIntersecting||!target.isConnected)continue;
          observer.unobserve(target);imageLoads.get(target)?.();imageLoads.delete(target);
        }
      },{rootMargin:'160px'});
      imageLoads.set(img,start);revisionObserver.observe(img);
    }else start();
    return img;
  }
  async function write(id,change,message='已保存到此浏览器。',returnToList=true){
    if(busy)return;
    setBusy(true);
    try{library=await updateLibrary(db,id,change);entries=await cabinetEntries(source,library);selected=id;filter=entries.find(a=>a.id===id)?.kind||filter;status.textContent=message;if(returnToList)render();return true}
    catch{status.textContent='资产保存失败，请检查浏览器存储空间。'}
    finally{setBusy(false)}
  }
  let project,activities=[],poll=null,taskView,updateImageReview;
  let requirements={requirements:[],matches:[],entries:[]},requirementsError='';
  window.addEventListener('studio:task-view',e=>{taskView=e.detail?.station==='assets'?e.detail:null});
  const preparing=new Map(),atmosphereJobs=new Set(),moodSubmitErrors=new Map(),moodDesigns=new Map();
  const assetBatches=new Map();
  let designingMood=false;
  const keyFor=(projectId,assetId)=>JSON.stringify([projectId,assetId]);
  const visibleAsset=()=>branchId||selected;
  const running=blocksGeneration;
  async function readActivity(id){
    const data=await invoke('workbench.projectActivity',{projectId:id});
    return (data.tasks||[]).filter(t=>t.kind==='image');
  }
  const blockingImage=(tasks,assetId)=>tasks.find(task=>task.targetId===assetId&&blocksGeneration(task));
  const blockedMessage=task=>needsTaskResolution(task)?'原图片任务的提交结果待核对。':task.queuePaused?'原图片任务已暂停。':'原图片任务仍在处理。';
  const blockedError=task=>Object.assign(Error(blockedMessage(task)),{blockingImageTask:task});
  async function submitImage(projectId,assetId,submit){
    try{return await submit()}
    catch(error){
      const next=await readActivity(projectId).catch(()=>null);
      const task=next&&blockingImage(next,assetId);
      if(!task)throw error;
      if(project?.id===projectId)activities=[task,...activities.filter(item=>item.id!==task.id)];
      throw blockedError(task);
    }
  }
  async function openImageTask(task){
    if(!d.open||d.querySelector('.media-task-recovery'))return;
    const projectId=project.id,dialog=el('dialog',null,'pixel-confirm media-task-recovery');
    dialog.setAttribute('aria-label','原图片任务');
    dialog.innerHTML='<header><strong>原图片任务</strong><button type="button" aria-label="关闭核对">×</button></header><section><strong></strong><p></p><div></div><output role="status"></output></section>';
    const title=dialog.querySelector('section strong'),info=dialog.querySelector('p'),host=dialog.querySelector('section div'),notice=dialog.querySelector('output'),exit=dialog.querySelector('button');
    const asset=entries.flatMap(item=>[item,...(item.branches||[])]).find(item=>item.id===task.targetId);
    title.textContent=[asset?.name,task.createdAt&&new Date(task.createdAt).toLocaleString()].filter(Boolean).join(' · ');
    let view,processing=false;
    const sync=async(polled)=>{
      const next=polled||await readActivity(projectId),record=next.find(row=>row.id===task.id);
      if(!dialog.open||project?.id!==projectId||polled&&processing)return;
      if(!record||!blocksGeneration(record)||(!record.queuePaused&&!needsTaskResolution(record)&&processing)){
        if(!polled&&record?.status==='completed')await refreshNative(task.targetId);
        else if(!polled){
          activities=record?activities.map(row=>row.id===task.id?record:row):activities.filter(row=>row.id!==task.id);
        }
        if(!dialog.open)return;
        if(status.querySelector('button')?.dataset.imageTaskId===task.id)status.replaceChildren();
        dialog.close();
        if(!polled){pendingActivityRender=true;renderActivity();schedulePoll()}
        return;
      }
      task=record;
      info.textContent=task.error||blockedMessage(task);
      view?.render(task,act,processing);
    };
    async function act(action,payload){
      if(processing)return;
      processing=true;exit.disabled=true;notice.textContent='';view.render(task,act,true);
      try{
        const result=await invoke(action,payload);await sync();return result;
      }catch(error){notice.textContent=error.message||String(error)}
      finally{processing=false;exit.disabled=false;if(dialog.open)view.render(task,act,false)}
    }
    const closeReview=()=>dialog.close();
    exit.onclick=closeReview;dialog.oncancel=event=>{if(processing)event.preventDefault()};
    updateImageReview=sync;
    dialog.onclose=()=>{updateImageReview=null;d.removeEventListener('close',closeReview);view?.dispose();dialog.remove()};
    d.addEventListener('close',closeReview);d.append(dialog);dialog.showModal();
    info.textContent=task.error||blockedMessage(task);
    try{const ui=await loadWorkspace();if(dialog.open){view=ui.mountTaskRecovery(host);await sync()}}
    catch(error){if(dialog.open)notice.textContent=error.message||String(error)}
  }
  function showImageError(host,error,retry,prefix=''){
    const task=error?.blockingImageTask;
    if(!task){showRetry(host,prefix?prefix+(error.message||error):error,retry);return}
    showRetry(host,prefix+blockedMessage(task),()=>void openImageTask(task),needsTaskResolution(task)?'核对原任务':'查看原任务');
    host.querySelector('button').dataset.imageTaskId=task.id;
  }
  async function readRequirements(value){
    try{return await readAssetRequirements(value)}
    catch(error){return {requirements:[],matches:[],entries:[],error:error.message||'资产需求读取失败。'}}
  }
  async function extractRequirements(){
    const projectId=project?.id;
    if(!projectId)return;
    const simple=project.frame?.assetWorkflow==='simple';
    const existing=new Set(project.assets.map(asset=>asset.id));
    return runNative(async()=>{
      const result=await invoke('frame.asset.requirements.extract',{projectId});
      if(!simple)return '已从剧本提取角色需求。';
      const added=result.assets.filter(asset=>asset.kind==='character'&&!existing.has(asset.id)).length;
      const notice=added?`已加入 ${added} 张角色卡。`:'本次未新增角色卡。';
      return result.frame?.characterExtractionWarnings?.length?notice+'部分条目已跳过，原因见资产目录。':notice;
    },()=>extractRequirements(),projectId);
  }
  async function refreshNative(arrivedFor,savedProject){
    const turn=sequence,nextProject=savedProject??await getProject();
    const reuseActivity=!!savedProject&&project?.id===nextProject.id;
    const nextActivity=!reuseActivity||activities.some(running)?readActivity(nextProject.id).catch(error=>{
      if(!reuseActivity)throw error;
      return activities;
    }):activities;
    const [assets,tasks,nextRequirements]=await Promise.all([
      nativeAssetEntries(nextProject).then(groupNativeAssets),nextActivity,readRequirements(nextProject),
    ]);
    if(turn!==sequence)return;
    if(project?.id===nextProject.id){
      const completed=new Set(activities.filter(task=>task.status==='completed').map(task=>task.id));
      const targets=tasks.filter(task=>task.status==='completed'&&!completed.has(task.id)).map(task=>task.targetId);
      if(arrivedFor)targets.push(arrivedFor);
      noteImages(assets,targets);
    }else arrivals.clear();
    project=nextProject;activities=tasks;requirements=nextRequirements;
    requirementsError=requirements.error||'';
    entries=[...assets,...assetRequirementEntries(project,requirements)];
  }
  async function adoptGeneratedAssets(projectId,assetIds){
    const current=await getProject(projectId);
    let adopted=false;
    for(const assetId of new Set(assetIds)){
      const asset=current.assets.find(item=>item.id===assetId),latest=asset?.revisions.at(-1);
      if(!asset||asset.adoptedRevisionId||!latest?.imagePath?.includes('/generations/'))continue;
      await invoke('assets.adopt',{projectId:current.id,assetId,revisionId:latest.id,useSelectedVersion:true});
      adopted=true;
    }
    return adopted?getProject(projectId):current;
  }
  async function generateAllAssets(projectId,progress){
    const origin=await getProject(projectId);
    const {image}=await invoke('settings.get');
    if(!imageServiceConfigured(image))throw Error('图片生成服务未配置完整。请先在“创作设置 → 图片生成”填写 API 地址、模型并保存密钥，或选择即梦 CLI；本次没有创建或提交资产任务。');
    const library=await readAssetRequirements(origin);
    const knownAssets=new Set(origin.assets.map(asset=>asset.id));
    const completedRequirements=new Set([...new Map(library.matches.map(match=>[match.requirementId,match])).values()].filter(match=>knownAssets.has(match.subjectId)).map(match=>match.requirementId));
    const eligible=asset=>asset.purpose!=='atmosphere'&&!['expression','action'].includes(asset.purpose);
    if(!library.requirements.length&&!origin.assets.some(eligible))throw Error('还没有角色资产或角色需求，可从剧本提取角色或手动新建。');
    let expectedRevision=library.expectedRevision;
    const failures=[];
    let usesScriptRequirements=false,usesBreakdownRequirements=false;
    for(const requirement of library.requirements){
      if(completedRequirements.has(requirement.id))continue;
      if(isScriptAssetEvidence(requirement.evidence))usesScriptRequirements=true;
      else usesBreakdownRequirements=true;
      const entity=assetRequirementEntity(origin,requirement),common={projectId:origin.id,expectedRevision,requirementId:requirement.id};
      try{
        const saved=await invoke('frame.library.saveSubject',{...common,kind:requirement.kind,name:entity?.name||requirement.name,description:entity?.description||requirement.evidence.rationale,
          prompt:'',aliases:entity?.aliases||[]});
        expectedRevision=saved.expectedRevision;
        completedRequirements.add(requirement.id);
      }catch(error){failures.push(`${entity?.name||requirement.name}：${error.message||error}`)}
    }
    let latest=await adoptGeneratedAssets(projectId,origin.assets.map(asset=>asset.id));
    const generatedForAdoption=latest.assets.filter(asset=>!asset.adoptedRevisionId&&asset.revisions.some(revision=>revision.imagePath?.includes('/generations/'))).map(asset=>asset.id);
    if(generatedForAdoption.length){
      progress(`正在把 ${generatedForAdoption.length} 张已生成图片设为采用版本…`);
      latest=await adoptGeneratedAssets(projectId,generatedForAdoption);
    }
    const initialTargets=latest.assets.filter(asset=>eligible(asset)&&!asset.revisions.length);
    const busyIds=new Set((await readActivity(latest.id)).filter(running).map(task=>task.targetId));
    const referenceFailures=new Set();
    progress(`正在核对 ${initialTargets.length} 项资产的剧本参考图…`);
    for(const [index,asset] of initialTargets.entries()){
      if(busyIds.has(asset.id)||preparing.has(keyFor(projectId,asset.id)))continue;
      progress(`正在核对资产参考图 ${index+1} / ${initialTargets.length}：${asset.name}`);
      const settings=latest.frame?.assetReferences?.[asset.id];
      try{
        await invoke('frame.asset.updateReferences',{projectId:latest.id,assetId:asset.id,referenceAssetIds:settings?.assetIds||[],assetRevisionIds:settings?.assetRevisionIds,
          notes:settings?.notes||'',creativeReferenceIds:frameEffectiveCreativeReferenceIds(latest,asset)});
      }catch(error){referenceFailures.add(asset.id);failures.push(`${asset.name}：${error.message||error}`)}
    }
    latest=await getProject(projectId);
    if(usesScriptRequirements&&latest.script!==origin.script)throw Error('剧本正文已变化，本次尚未提交图片任务。');
    if(usesBreakdownRequirements&&latest.frame?.selectedStoryId!==origin.frame?.selectedStoryId)throw Error('当前分场已变化，本次尚未提交图片任务。');
    for(const task of (await readActivity(latest.id)).filter(running))busyIds.add(task.targetId);
    const targets=latest.assets.filter(asset=>eligible(asset)&&!asset.revisions.length&&!busyIds.has(asset.id)&&!referenceFailures.has(asset.id)&&!preparing.has(keyFor(projectId,asset.id))).map(asset=>asset.id);
    if(!targets.length){
      if(failures.length)throw Error(`未能自动准备全部资产：${failures.join('；')}`);
      if(initialTargets.length)return '待生成资产已有任务，请在任务中心查看。';
      const unadopted=latest.assets.filter(asset=>eligible(asset)&&asset.revisions.length&&!asset.adoptedRevisionId);
      return unadopted.length?`已有图片的资产无需重复生成。${unadopted.length} 项尚未采用图片。`:'当前没有需要补图的资产。';
    }
    progress(`正在并行处理 ${targets.length} 项资产…`);
    const batch=await invoke('tasks.batch',{projectId:latest.id,kind:'image',targetIds:targets,concurrency:FRAME_IMAGE_TASK_CONCURRENCY});
    await adoptGeneratedAssets(projectId,targets);
    const accepted=batch.taskIds?.length||0,rejected=batch.rejected?.length||0;
    const rejectionReasons=[...new Set((batch.rejected||[]).map(item=>item.reason).filter(Boolean))];
    const notes=[`已提交 ${accepted} 项资产生成任务。`,...(rejected?[`还有 ${rejected} 项未提交${rejectionReasons.length?`：${rejectionReasons.join('；')}`:'，请查看资产卡片提示'}。`]:[]),...(failures.length?[`${failures.length} 项需要核对：${failures.join('；')}`]:[])];
    return notes.join(' ');
  }
  function visibleBatch(projectId){
    return d.open&&project?.id===projectId&&activeProjectId()===projectId;
  }
  function syncBatchButton(){
    const button=area.querySelector('.asset-generate-all');
    if(!button)return;
    const pending=assetBatches.get(project?.id)?.pending===true;
    button.disabled=!project||pending;
    button.setAttribute('aria-busy',String(pending));
  }
  async function startAssetBatch(){
    const projectId=project?.id;
    if(!projectId||assetBatches.get(projectId)?.pending)return;
    const batch={pending:true,message:'正在准备资产…'};
    assetBatches.set(projectId,batch);
    const progress=message=>{
      if(visibleBatch(projectId)&&(!status.textContent||status.textContent===batch.message))status.textContent=message;
      batch.message=message;
    };
    syncBatchButton();
    status.textContent=batch.message;
    try{
      if(!await navigate(()=>{})){batch.message=status.textContent;return;}
      await trackJob({station:'assets',title:'准备资产生成批次',projectId,key:'generate-all-assets',presentation:{minimized:true}},async()=>{
        progress(await generateAllAssets(projectId,progress));
      });
    }catch(error){progress(error.message||String(error))}
    finally{
      batch.pending=false;
      if(visibleBatch(projectId)){
        syncBatchButton();
        schedulePoll(0);
      }
    }
  }
  async function saveReferenceSelection(confirmCurrent=false){
    const picker=referencePicker;
    if(!nativeMode||!picker||!picker.changed()&&!(confirmCurrent&&picker.needsReview()))return false;
    const wasBusy=busy;setBusy(true);
    try{await picker.save(undefined,confirmCurrent);await refreshNative();return true}
    finally{setBusy(wasBusy)}
  }
  async function navigate(action,{closeWithReferenceDraft=false}={}){
    if(busy)return false;
    try{await saveReferenceSelection();await action();return true}
    catch(error){
      if(closeWithReferenceDraft&&error.referenceDraftPreserved)return true;
      status.textContent=error.message||'参考选择保存失败，当前修改已保留。';return false
    }
    finally{schedulePoll()}
  }
  async function runNative(action,retry,arrivedFor){
    if(busy)return;
    setBusy(true);status.textContent='';
    try{
      await saveReferenceSelection();
      const message=await action();
      if(message===false)return;
      await refreshNative(arrivedFor);
      const parent=entries.find(entry=>entry.branches?.some(branch=>branch.id===selected));
      if(parent){branchId=selected;selected=parent.id;}
      render();status.textContent=message||'';
      return true;
    }catch(err){showImageError(status,err,retry);return false}
    finally{setBusy(false);schedulePoll()}
  }
  async function generateSavedAsset(projectId,assetId,retryTask,plannedMood,designNotice=''){
    const key=keyFor(projectId,assetId);
    if(!plannedMood&&!visibleBatch(projectId)||preparing.has(key)||visibleBatch(projectId)&&activities.some(t=>t.targetId===assetId&&running(t)))return;
    const asset=plannedMood||project.assets.find(item=>item.id===assetId);
    if(!asset)return;
    const showing=()=>visibleBatch(projectId)&&visibleAsset()===assetId&&!area.querySelector('form');
    const repaint=()=>{if(showing()){pendingActivityRender=true;renderActivity()}};
    const progress=message=>{if(showing())status.textContent=designNotice+message};
    moodSubmitErrors.delete(key);preparing.set(key,'图片生成中');
    repaint();
    async function submit(){
      if(retryTask)return invoke('tasks.retry',{id:retryTask.id});
      if(plannedMood)return invoke('frame.asset.generate',{projectId,assetId,...(plannedMood.promptPlan?.imageBasis?.inputs
        ?{reviewedPrompt:plannedMood.prompt,expectedReferenceFingerprint:plannedMood.promptPlan.fingerprint}:{})});
      const current=await getProject(projectId),record=current.assets.find(item=>item.id===assetId);
      if(!record)throw Error('找不到刚保存的资产。');
      let plan={baseId:null,manual:true,prompt:record.prompt};
      if(!record.prompt?.trim()){
        progress(`正在编写「${record.name}」的图片提示词…`);
        const notes=current.frame.assetReferences?.[assetId]?.notes||'';
        const planned=await planAssetImage(current,assetId,null,notes);
        plan=planned.plan;
        // Publish only this asset's compiled input; other assets can be edited while it runs.
        if(visibleBatch(projectId)){
          const compiled=planned.project.assets.find(item=>item.id===assetId);
          project={...project,assets:project.assets.map(item=>item.id===assetId?{...item,prompt:compiled.prompt,promptPlan:compiled.promptPlan,promptReferenceSignature:compiled.promptReferenceSignature}:item)};
        }
      }
      progress(`正在提交「${record.name}」的图片任务…`);
      return submitAssetImage(projectId,assetId,plan,plan.prompt);
    }
    try{
      const target={station:'assets',title:asset.name+' · 图片生成',projectId,targetId:assetId,key,...(plannedMood?{presentation:{minimized:true}}:{})};
      const task=await trackJob(target,async()=>{
        const result=await submitImage(projectId,assetId,submit);
        if(!result?.id)throw Error('未收到图片任务编号，请先核对任务中心。');
        return result;
      });
      if(visibleBatch(projectId))activities=[task,...activities.filter(t=>t.id!==task.id)];
      if(task.status==='failed'||task.status==='cancelled')throw Error(task.error||'图片任务未完成。');
      progress(task.status==='unknown'?'资产已保存，图片提交结果待核对。':task.status==='completed'?'资产已保存，图片已生成。':'资产已保存，图片任务已提交。');
      if(task.status==='completed'&&visibleBatch(projectId)){
        try{
          const updated=await adoptGeneratedAssets(projectId,[assetId]);
          if(visibleBatch(projectId))await refreshNative(assetId,updated);
        }catch(error){progress(error.message||'读取新图片失败。')}
      }
    }catch(error){
      if(plannedMood&&!error.blockingImageTask)moodSubmitErrors.set(key,error);
      if(showing()){
        if(retryTask)showImageError(status,error);
        else if(!plannedMood||error.blockingImageTask)showImageError(status,error,()=>generateSavedAsset(projectId,assetId),'资产已保存；图片生成未完成：');
      }
    }finally{
      preparing.delete(key);
      repaint();
      if(visibleBatch(projectId))schedulePoll();
    }
  }
  let refreshAfterBatch,pendingActivityRender=false;
  function renderActivity(){
    if(!pendingActivityRender||!d.open||busy||area.querySelector('form'))return;
    render({preserveReferences:true});
  }
  function schedulePoll(delay=3000){
    clearTimeout(poll);
    const projectId=project?.id,batch=assetBatches.get(projectId);
    if(!nativeMode||!visibleBatch(projectId)||!(batch?.pending||batch&&refreshAfterBatch!==batch||activities.some(running)))return;
    poll=setTimeout(async()=>{
      if(busy||!d.open)return schedulePoll();
      const turn=sequence;
      const stillHere=()=>visibleBatch(projectId)&&turn===sequence&&!busy;
      try{
        const next=await readActivity(projectId);
        if(!stillHere())return;
        const feedbackTask=status.querySelector('button')?.dataset.imageTaskId;
        if(feedbackTask&&!next.some(task=>task.id===feedbackTask&&running(task)))status.replaceChildren();
        const finished=next.filter(t=>!running(t)&&activities.some(old=>old.id===t.id&&running(old)));
        const before=blockingImage(activities,visibleAsset()),after=blockingImage(next,visibleAsset());
        const phaseChanged=before?.id!==after?.id||before?.status!==after?.status||before?.queuePaused!==after?.queuePaused||
          before?.submissionState!==after?.submissionState||before?.remoteResolution!==after?.remoteResolution;
        const newTasks=batch&&next.some(task=>!activities.some(old=>old.id===task.id));
        const batchFinished=batch&&!batch.pending&&refreshAfterBatch!==batch;
        if(finished.length||newTasks||batchFinished){
          const completed=next.filter(task=>task.status==='completed'&&!activities.some(old=>old.id===task.id&&old.status==='completed')).map(task=>task.targetId);
          const updated=await adoptGeneratedAssets(projectId,completed);
          const [list,nextRequirements]=await Promise.all([nativeAssetEntries(updated).then(groupNativeAssets),readRequirements(updated)]);
          if(!stillHere())return;
          noteImages(list,completed);
          project=updated;activities=next;
          requirements=nextRequirements;
          requirementsError=requirements.error||'';
          entries=[...list,...assetRequirementEntries(project,requirements)];
          const last=finished.find(task=>task.targetId===visibleAsset());
          if(finished.length||newTasks||batchFinished){
            pendingActivityRender=true;
            renderActivity();
            if(last&&!batchFinished&&!batch?.pending)status.textContent=last.status==='completed'?'新版本已就绪。':last.status==='failed'?'':last.error||'任务已结束。';
          }
          if(batchFinished)refreshAfterBatch=batch;
        }else{
          activities=next;
          if(phaseChanged){pendingActivityRender=true;renderActivity()}
        }
        await updateImageReview?.(next);
      }catch(err){if(d.open&&turn===sequence)status.textContent=err.message}
      finally{if(d.open&&turn===sequence)schedulePoll()}
    },delay);
  }
  const close=saveOnClose(d,()=>navigate(()=>{},{closeWithReferenceDraft:true}),status);
  exit.onclick=close;
  d.oncancel=e=>{e.preventDefault();if(!busy)void close()};
  d.onclose=()=>{if(d.open)return;clearTimeout(poll);pendingActivityRender=false;clean();onExit()};
  function directoryRow(a,sheet){
    const row=el('div',null,'asset-item-row');
    const b=button('',()=>{
      if(selected===a.id&&sheet.dataset.view==='overview'&&!branchId){if(referencePicker?.changed())void navigate(()=>{});return}
      navigate(()=>{status.textContent='';selected=a.id;branchId=null;designingMood=false;render()})
        .then(ok=>{if(ok)area.querySelector('.asset-item-select[aria-pressed=true]')?.focus({preventScroll:true})});
    });
    const revision=selectedRevision(a);
    if(revisionAvailable(revision))b.append(lazyRevisionImage(a.projectId,revision));
    b.append(el('strong',a.name));b.setAttribute('aria-pressed',String(a.id===selected));b.className='asset-item-select';row.append(b);
    if(a.requirement)b.append(el('small',a.match?'待核对':'待建立'));
    else if(nativeMode){
      const descendants=project?.assets?.filter(asset=>asset.parentAssetId===a.id).length||0;
      const remove=button('',async()=>{
        if(busy)return;
        const origin=project.id,turn=sequence;
        const scope=descendants?`及其 ${descendants} 个历史变体`:'';
        if(!await confirmAction(`删除「${a.name}」${scope}？相关镜头将失去这项引用，历史图片仍保留。`,'删除','删除资产'))return;
        if(!d.open||turn!==sequence||project?.id!==origin)return;
        runNative(async()=>{await invoke('frame.asset.remove',{projectId:origin,assetId:a.id});if(selected===a.id){selected=null;branchId=null}return ''});
      });
      remove.className='asset-item-delete';remove.title='删除资产';remove.setAttribute('aria-label','删除资产 '+a.name);
      removalControl(remove);
      row.append(remove);
    }
    return row;
  }
  function render({preserveReferences=false,preview}={}){
    pendingActivityRender=false;
    const previousPicker=preserveReferences&&referencePicker?.changed()?referencePicker:null;
    const previousPickerKey=referencePickerKey;
    const previousList=area.querySelector('.asset-items');
    if(previousList?.dataset.project===String(navigationProject))listPositions.set(previousList.dataset.kind,{top:previousList.scrollTop,left:previousList.scrollLeft});
    clean();area.replaceChildren();
    const filtered=entries.filter(a=>a.kind===filter).sort((a,b)=>Number(revisionAvailable(selectedRevision(b)))-Number(revisionAvailable(selectedRevision(a))));
    const item=filtered.find(a=>a.id===selected)||filtered[0];selected=item?.id;
    if(item)lastItem.set(filter,item.id);
    const layout=el('div',null,'asset-layout'),list=el('section',null,'asset-list'),sheet=el('section',null,'asset-detail');
    area.append(layout);layout.append(list,sheet);
    list.setAttribute('aria-label','资产目录');
    const controls=el('div',null,'asset-directory-controls'),nav=el('nav',null,'asset-filters');
    nav.setAttribute('aria-label','资产分类');controls.append(nav);list.append(controls);
    for(const kind of kinds){
      const b=button(kind,()=>{
        if(filter===kind){if(referencePicker?.changed())void navigate(()=>{});return}
        navigate(()=>{status.textContent='';filter=kind;selected=lastItem.get(kind);branchId=null;designingMood=false;render()})
          .then(ok=>{if(ok)area.querySelector('.asset-filters [aria-pressed=true]')?.focus({preventScroll:true})});
      });
      b.setAttribute('aria-pressed',String(filter===kind));nav.append(b);
    }
    const items=el('div',null,'asset-items');items.dataset.kind=filter;items.dataset.project=String(navigationProject);list.append(items);
    for(const asset of filtered)items.append(directoryRow(asset,sheet));
    const warnings=project?.frame?.characterExtractionWarnings;
    if(filter==='角色'&&warnings?.length){
      const details=el('details',null,'role-extraction-warnings'),reasons=el('ul');
      for(const warning of warnings)reasons.append(el('li',warning));
      details.append(el('summary','角色提取：部分条目未加入'),reasons);list.append(details);
    }
    const mood=filter==='氛围图',showingMoodEditor=mood&&(designingMood||!item);
    if(!showingMoodEditor){
      const add=button('',()=>navigate(()=>{
        if(mood){designingMood=true;render()}
        else{add.remove();referencePicker=null;createAsset(sheet)}
      }));
      add.className='asset-new';add.title=mood?'氛围取景':'新建资产';add.setAttribute('aria-label',add.title);
      add.innerHTML='<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M7 2h2v5h5v2H9v5H7V9H2V7h5z"/></svg>';
      add.disabled=nativeMode?!project:!db;add.dataset.assetAdd='';items.append(add);
    }
    const position=listPositions.get(filter);
    if(position)items.scrollTo({top:position.top,left:position.left});
    if(!requirementsError&&item&&!mood&&nativeMode&&project?.script&&!requirements.requirements.length)list.append(button('从剧本提取角色',extractRequirements));
    if(nativeMode&&!mood&&(requirements.requirements.length||project?.assets?.some(a=>a.purpose!=='atmosphere'&&!['expression','action'].includes(a.purpose)))){
      const generateAll=button('批量补图',startAssetBatch);
      generateAll.className='asset-generate-all';list.append(generateAll);syncBatchButton();
    }
    if(requirementsError){sheet.append(el('p',requirementsError),button('重新读取资产需求',()=>runNative(async()=>'')))}
    if(showingMoodEditor){moodComposer(sheet);return}
    if(!item){
      if(!requirementsError){
        const empty=el('div',null,'asset-directory-empty');empty.append(el('h3','暂无角色'));sheet.append(empty);
        if(nativeMode&&project?.script&&!requirements.requirements.length)empty.append(button('从剧本提取角色',extractRequirements));
      }
      return;
    }
    if(item.requirement){
      renderAssetRequirement(sheet,item,project,requirements,{
        save:async(action,generate)=>{
          const projectId=project.id;
          let assetId;
          const saved=await runNative(async()=>{
            assetId=await action();selected=assetId;branchId=null;
            return '';
          });
          if(saved&&generate)void generateSavedAsset(projectId,assetId);
          return saved;
        },
        refresh:()=>runNative(async()=>''),
      });return;
    }
    const head=el('div',null,'board-heading'),edit=button('',()=>openVersion('new'));
    edit.disabled=!db&&!nativeMode;const identity=el('div',null,'asset-identity');identity.append(el('h3',item.name));
    head.append(identity);sheet.append(head);
    const branches=item.kind==='角色'?(item.branches||[]).filter(entry=>entry.revisions?.length):[];
    const branch=branches.find(b=>b.id===branchId);
    if(!branch&&branchId){branchId=null;}
    const images=branch||item,revisions=revisionsFor(images);
    const selectionKey=keyFor(project?.id||'local',images.id);
    const adopted=revisions.find(v=>v.id===images.active);
    const editSource=adopted?.id===editSelections.get(selectionKey)?adopted:undefined;
    const historicalPreview=branch&&revisions.find(v=>v.id===editSelections.get(selectionKey));
    const active=historicalPreview||adopted||revisions.find(v=>v.id==='reference')||revisions[0];
    const prepared=nativeMode?reviewedImagePlan(project,images.id):images.imagePlan;
    const existing=nativeMode?project.assets.find(a=>a.id===images.id):images;
    if(nativeMode&&!branch&&existing&&existing.purpose!=='atmosphere'){
      referencePickerKey=selectionKey;
      referencePicker=previousPicker&&previousPickerKey===selectionKey?previousPicker:createAssetCreativeReferences(project,existing,{requirements:requirements.requirements});
      sheet.append(referencePicker.element);
    }
    const promptPlan=prepared||((active&&existing?.prompt?.trim())?{
      baseId:null,prompt:existing.prompt,signature:existing.promptReferenceSignature||existing.promptPlan?.fingerprint,
      notes:project?.frame?.assetReferences?.[images.id]?.notes||''
    }:null);
    if(active){
      edit.textContent='＋';edit.className='icon-button version-add';edit.title='新增图片版本';edit.setAttribute('aria-label',edit.title);
    }else{
      edit.textContent='生成图片';edit.className='generate';edit.disabled=!prepared;
    }
    function openVersion(mode){
      const triggerName=document.activeElement?.getAttribute('aria-label');
      navigate(()=>{
        status.textContent='';
        assetVersionEditor(sheet,{...versionOptions(),mode,previous:nativeMode?reviewedImagePlan(project,images.id)||promptPlan:prepared,
          back:()=>{
            status.textContent='';render();
            const trigger=triggerName&&area.querySelector('button[aria-label="'+CSS.escape(triggerName)+'"]');
            (trigger||area.querySelector('.asset-item-select[aria-pressed=true]'))?.focus({preventScroll:true});
          }
        });
      });
    }
    function versionOptions(){
      const origin=project,id=images.id,key=keyFor(origin?.id||'local',id);
      const stillHere=()=>d.open&&origin?.id===project?.id&&visibleAsset()===id;
      async function acceptProject(updated,arrived){
        if(project?.id!==updated.id)return;
        const [next,nextRequirements]=await Promise.all([nativeAssetEntries(updated).then(groupNativeAssets),readRequirements(updated)]);
        if(project?.id===updated.id){
          if(arrived)noteImages(next,[id]);
          project=updated;requirements=nextRequirements;requirementsError=requirements.error||'';
          entries=[...next,...assetRequirementEntries(updated,requirements)];
        }
      }
      return {asset:images,base:editSource,versionNumber:revisions.indexOf(editSource)+1,
        sourcePreview:()=>lazyRevisionImage(images.projectId,editSource,'修改原图'),defaultNotes:project?.frame?.assetReferences?.[id]?.notes||'',
        referenceDetails:existing?.purpose==='atmosphere'?plan=>moodReferences(plan.referenceSummary):undefined,
        showError:showImageError,
        async compile(baseId,notes,form){
          if(!nativeMode){
            const plan={baseId,notes,prompt:[images.name,notes||images.note||images.prompt].filter(Boolean).join('。')};
            await imageChange(old=>({...old,imagePlan:plan,prompt:plan.prompt}),'',false);return plan;
          }
          if(preparing.has(key))throw Error('这项资产正在准备输入。');
          preparing.set(key,'提示词生成中');
          try{
            await saveReferenceSelection(true);
            const result=await trackJob({station:'assets',title:images.name+' · 图片提示词',projectId:origin.id,targetId:id,key},
              ()=>planAssetImage(origin,id,baseId,notes));
            await acceptProject(result.project);
            return result.plan;
          }finally{
            preparing.delete(key);
            if(stillHere()&&!form.isConnected&&!area.querySelector('form'))render();
          }
        },
        async submit(plan,prompt,form){
          if(!nativeMode)throw Error('请在桌面制片楼连接图片服务，或返回资产柜上传成图。');
          const blocking=blockingImage(activities,id);
          if(blocking)throw blockedError(blocking);
          if(preparing.has(key))throw Error('这项资产已有图片任务。');
          preparing.set(key,'图片生成中');
          try{
            const referencesChanged=!plan.editSelectedRevision&&await saveReferenceSelection(true);
            if(referencesChanged&&!plan.boundInputs&&!plan.manual&&prompt===plan.prompt)throw Error('参考图已更新，请点击「重新生成提示词」后再生成图片。');
            const task=await trackJob({station:'assets',title:images.name+' · 图片生成',projectId:origin.id,targetId:id,key},
              ()=>submitImage(origin.id,id,()=>submitAssetImage(origin.id,id,plan,prompt)));
            if(!task?.id)throw Error('未收到图片任务编号。');
            if(task.status==='failed'||task.status==='cancelled')throw Error(task.error||'图片任务未完成。');
            if(project?.id!==origin.id)return;
            activities=[task,...activities.filter(t=>t.id!==task.id)];
            const detail=await invoke('workbench.project',{projectId:origin.id});
            await acceptProject(detail.selectedProject,task.status==='completed');
            if(stillHere()){
              preparing.delete(key);
              if(form.isConnected&&form.matches('form'))render({preserveReferences:true});
              else{pendingActivityRender=true;renderActivity()}
              status.textContent=task.status==='completed'?'新版本已就绪。':task.status==='unknown'?'图片提交结果待核对。':'已提交图片任务。';
            }
          }finally{preparing.delete(key);schedulePoll()}
        }
      };
    }
    const cards=el('div',null,'asset-cards'),picture=el('section',null,'asset-picture'),reading=el('section',null,'asset-reading');
    picture.setAttribute('aria-label','资产图片');reading.setAttribute('aria-label','资产文字');cards.append(reading,picture);sheet.append(cards);
    if(!branch)dropFiles(picture,'松开导入图片',files=>void uploadDropped(files),()=>!busy);
    const promptText=(branch&&active?.prompt)||promptPlan?.prompt||active?.prompt||'';
    const promptPanel=imagePromptPanel(reading,{hasImage:!!active,expanded:compactPromptOpen.has(selectionKey),
      onExpand:open=>{if(open)compactPromptOpen.add(selectionKey);else compactPromptOpen.delete(selectionKey)}});
    if(existing?.purpose==='atmosphere')reading.append(moodReferences(atmosphereInputSummary(project,existing)));
    const options=versionOptions(),draft=textDraft('first-image-prompt',images.id),saved=draft.read();
    let reviewed=!active&&saved?.source===promptText?saved.text:promptText;
    const imageTask=blockingImage(activities,images.id);
    const imageBusy=!!imageTask||preparing.has(keyFor(project?.id||'local',images.id));
    let imageAction=edit;
    if(active){
      const text=el('p',promptText||'暂无提示词','asset-prompt-copy');promptPanel.body.append(text);
      if(nativeMode&&!branch&&promptPlan){
        const editPrompt=markEditButton(button('',()=>openVersion('prompt')),'编辑图片提示词');
        editPrompt.disabled=!!imageBusy;promptPanel.tools.append(editPrompt);
      }
    }else{
      const manualPlan={manual:true,baseId:null,prompt:existing?.prompt||''};
      const field=el('textarea');field.className='image-prompt-text';field.setAttribute('aria-label','编辑图片提示词');
      field.placeholder='可直接输入提示词';field.value=reviewed;promptPanel.body.append(field);
      const planLabel=promptPlan?'重新生成提示词':'生成图片提示词';
      const planBtn=button(planLabel,async()=>{
        planBtn.disabled=edit.disabled=true;field.readOnly=true;planBtn.classList.add('is-generating');planBtn.textContent='提示词生成中';status.textContent='';
        try{
          const notes=reviewed.trim()!==promptText.trim()&&reviewed.trim()?reviewed.trim():project?.frame?.assetReferences?.[images.id]?.notes||'';
          await options.compile(null,notes,reading);draft.clear();if(reading.isConnected)render();
        }catch(e){if(reading.isConnected){showRetry(status,e,()=>planBtn.click());planBtn.disabled=false;field.readOnly=false;planBtn.textContent=planLabel;edit.disabled=!reviewed.trim()}}
        finally{planBtn.classList.remove('is-generating')}
      });
      planBtn.className='asset-plan-action';planBtn.dataset.generating='';planBtn.disabled=!!imageBusy;
      edit.disabled=!!imageBusy||!reviewed.trim();
      field.oninput=()=>{reviewed=field.value;draft.write({source:promptText,text:reviewed});edit.disabled=!!imageBusy||!reviewed.trim()};
      edit.onclick=async()=>{
        if(edit.disabled||!reviewed.trim())return;
        edit.disabled=planBtn.disabled=true;field.readOnly=true;edit.textContent='图片生成中';
        edit.setAttribute('aria-busy','true');edit.classList.add('is-generating');status.textContent='';
        try{await options.submit(promptPlan||manualPlan,reviewed.trim(),reading);draft.clear()}
        catch(e){if(reading.isConnected){showImageError(status,e,()=>edit.click());edit.textContent='生成图片';planBtn.disabled=edit.disabled=!!e.blockingImageTask;field.readOnly=false}}
        finally{edit.removeAttribute('aria-busy');edit.classList.remove('is-generating')}
      };
      reading.append(planBtn);
    }
    function imageChange(change,message,returnToList){
      return write(item.id,old=>branch?{...old,branches:(old.branches||[]).map(b=>b.id===branch.id?change(b):b)}:change(old),message,returnToList);
    }
    const toolbar=el('div',null,'asset-actions'),versionPanel=el('div',null,'asset-version-panel');
    addTaskPreview(toolbar,'assets',images.id,images.name);
    sheet.dataset.view='overview';
    if(branches.length){
      const select=el('select');select.setAttribute('aria-label','图片版本组');
      select.add(new Option('当前角色图片',''));
      const archived=el('optgroup');archived.label='历史图片';
      for(const group of branches)archived.append(new Option(group.name,group.id));
      select.append(archived);
      select.value=branch?.id||'';select.onchange=()=>{const id=select.value||null;navigate(()=>{branchId=id;render()})};
      versionPanel.append(select);
    }
    if(nativeMode){
      const preparingImage=preparing.get(keyFor(project.id,images.id));
      const unresolved=imageTask&&needsTaskResolution(imageTask)&&!['queued','running','pending'].includes(imageTask.status);
      if(unresolved||imageTask?.queuePaused){
        imageAction=button(unresolved?'核对原任务':'查看已暂停任务',()=>void openImageTask(imageTask));
      }else if(preparingImage||imageTask){
        edit.disabled=true;edit.classList.add('is-generating');edit.setAttribute('aria-busy','true');
        edit.textContent=imageTask?.status==='queued'?'排队中':preparingImage||'图片生成中';
        if(active){edit.classList.remove('icon-button','version-add');edit.setAttribute('aria-label',edit.textContent)}
      }
    }
    const imageTools=el('div',null,'asset-image-tools');
    if(active){
      const previewMatches=preview?.assetId===images.id&&preview.revisionId===active.id&&preview.path===active.imagePath;
      let img=previewMatches?preview.img:el('img',null,'asset-preview');
      const imageAlt=revision=>[item.name,branch?.name,revision.name].filter(Boolean).join(' · ');
      const imageSnapshot=revision=>({img,assetId:images.id,revisionId:revision.id,path:revision.imagePath});
      img.alt=imageAlt(active);
      let stagePreview;
      const download=el('a','下载图片');download.href=img.src;download.download=active.file?.name||active.name;
      if(nativeMode)download.onclick=async e=>{e.preventDefault();try{await desktopCall('production.download',{projectId:project.id,path:active.imagePath,name:images.name})}catch(err){status.textContent=err.message}};
      if(revisionAvailable(active)){
        const viewport=button('',()=>viewMedia({src:img.src,name:img.alt,download}));viewport.className='asset-image-frame';
        viewport.setAttribute('aria-label','预览原图 · '+item.name);viewport.disabled=true;viewport.append(img);
        const photo=el('div',null,'asset-photo'),box=el('div',null,'asset-photo-surface');
        box.append(viewport);photo.append(box);picture.append(photo);
        const upload=button(''),caption=el('span','上传到资料库');
        upload.append(el('span','⇧'),caption);upload.className='library-upload';upload.disabled=!nativeMode;
        imageTools.append(upload);
        if(!nativeMode)upload.title='连接桌面资料库后可上传';
        else libraryUploadButton(upload,caption,{projectId:images.projectId,assetId:images.id,revisionId:active.id},error=>{status.textContent=error});
        const size=()=>{if(!img.naturalWidth||!photo.clientWidth||!photo.clientHeight)return;
          const scale=Math.min(photo.clientWidth/img.naturalWidth,photo.clientHeight/img.naturalHeight);
          box.style.width=Math.floor(img.naturalWidth*scale)+'px';box.style.height=Math.floor(img.naturalHeight*scale)+'px'};
        const readyPreview=()=>{
          download.href=img.src;viewport.disabled=false;size();
          if(fadeVersion===active.id){fadeVersion=undefined;fadeMedia(img)}
        };
        if(previewMatches){active.file=img.src;readyPreview()}
        else{img.addEventListener('load',readyPreview,{once:true});void loadRevisionImage(images.projectId,active,img)}
        photoObserver=new ResizeObserver(size);photoObserver.observe(photo);size();
        stagePreview=revision=>{
          const previous=img;
          let cancelled=false;
          const ready=(async()=>{
            if(revision.id!==active.id||!img.complete||!img.naturalWidth){
              const url=await nativeAssetRevisionURL(images.projectId,revision);
              if(!url||cancelled||!viewport.isConnected)return;
              const next=el('img',null,'asset-preview');
              next.alt=imageAlt(revision);next.src=url;
              await next.decode();
              if(cancelled||!viewport.isConnected)return;
              img.replaceWith(next);img=next;size();
              if(revision.id!==active.id)fadeMedia(img);
            }
            return imageSnapshot(revision);
          })().catch(()=>undefined);
          return {ready,rollback(){
            cancelled=true;
            if(img!==previous){img.replaceWith(previous);img=previous;size()}
          }};
        };
      }else picture.append(el('p','此版本图片缺失，可导入新版本。','asset-image-empty'));
      const bar=el('div',null,'asset-revisions');bar.setAttribute('role','group');bar.setAttribute('aria-label','使用的图片版本');
      const markSelection=id=>{
        for(const item of bar.querySelectorAll('.version-thumb'))item.setAttribute('aria-pressed',String(item.dataset.version===id));
      };
      revisions.forEach((v,i)=>{
        const label='V'+(i+1)+' · '+v.name;
        const selectVersion=async()=>{
          if(busy||!bar.isConnected)return;
          if(branch){editSelections.set(selectionKey,v.id);render();return;}
          if(editSource?.id===v.id){
            await navigate(()=>{
              editSelections.delete(selectionKey);
              render({preview:nativeMode&&img.naturalWidth?imageSnapshot(active):undefined});
            });
            return;
          }
          markSelection(v.id);
          if(nativeMode){
            setBusy(true);status.textContent='';
            const pendingPreview=stagePreview?.(v),scrollTop=area.scrollTop;
            let saved=false;
            try{
              // Let a ready photo paint before adoption wakes the desktop host.
              if(active.id!==v.id)await givePreviewTimeToPaint(pendingPreview?.ready);
              await saveReferenceSelection();
              const updated=await invoke('assets.adopt',{projectId:images.projectId,assetId:images.id,revisionId:v.id,useSelectedVersion:true});
              await refreshNative(undefined,updated);
              const decoded=await pendingPreview?.ready;
              if(!bar.isConnected)return;
              editSelections.set(selectionKey,v.id);
              render({preview:decoded});area.scrollTop=scrollTop;saved=true;
            }catch(error){
              pendingPreview?.rollback();
              if(bar.isConnected){markSelection(editSource?.id);showRetry(status,error,selectVersion)}
            }finally{setBusy(false);schedulePoll()}
            if(saved)area.querySelector('.asset-revisions [aria-pressed=true]')?.focus({preventScroll:true});
            return;
          }
          editSelections.set(selectionKey,v.id);
          if(images.active===v.id){render();return}
          fadeVersion=v.id;
          const ok=await imageChange(old=>({...old,active:v.id}),'');
          if(!ok){
            if(editSource)editSelections.set(selectionKey,editSource.id);
            else editSelections.delete(selectionKey);
            fadeVersion=undefined;
            markSelection(editSource?.id);
            return;
          }
          area.querySelector('.asset-revisions [aria-pressed=true]')?.focus({preventScroll:true});
        };
        const pick=button('',selectVersion);
        const thumb=revisionAvailable(v)?(v===active&&img.src?el('img'):lazyRevisionImage(images.projectId,v)):el('img');
        if(v===active&&img.src)thumb.src=img.src;thumb.alt=revisionAvailable(v)?'':'文件缺失';thumb.loading='lazy';
        pick.className='version-thumb';pick.append(thumb,el('span','V'+(i+1)));pick.title=label;pick.setAttribute('aria-label',label);
        pick.dataset.version=v.id;
        if(takeMediaArrival(images.projectId,'image',images.id,v.imagePath,arrivals.get(images.id)?.has(v.id)))pick.classList.add('feedback-arrival');
        pick.setAttribute('aria-pressed',String((branch?active:editSource)?.id===v.id));
        pick.disabled=!revisionAvailable(v)||(!nativeMode&&!db);bar.append(pick);
      });
      arrivals.delete(images.id);

      versionPanel.append(bar);
      if(item.kind==='角色'&&!branch&&!nativeMode){
        const note=el('input');note.maxLength=500;note.setAttribute('aria-label','本版调整说明');note.placeholder='本版调整说明';note.value=images.versionNotes?.[active.id]||'';
        const noteDraft=textDraft('asset-note',images.id,active.id);note.value=noteDraft.read()??note.value;
        note.oninput=()=>noteDraft.write(note.value);
        const saveNote=button('保存说明',()=>imageChange(old=>({...old,versionNotes:{...old.versionNotes,[active.id]:note.value.trim()}})));
        saveNote.disabled=!db;const notes=el('div',null,'asset-version-note');notes.append(note,saveNote);versionPanel.append(notes);
      }
    }
    if(!active){
      const waiting=edit.getAttribute('aria-busy')==='true',empty=el('p',waiting?'':'尚未生成','asset-image-empty');
      if(waiting){empty.classList.add('media-building');empty.setAttribute('aria-label','正在生成图片')}
      picture.append(empty);
    }
    const isImage=file=>/\.(png|jpe?g|webp)$/i.test(file.name)||/^image\/(png|jpeg|webp)$/.test(file.type);
    const origin=images.projectId;
    const stillSelected=()=>d.open&&visibleAsset()===images.id&&(!nativeMode||project?.id===origin);
    async function uploadLocalFiles(files,direction=''){
      const list=[...files].filter(isImage),turn=sequence;
      if(!stillSelected())return;
      if(!list.length)throw Error('请拖入 PNG、JPEG 或 WebP 图片。');
      const revisions=[];
      for(const file of list){
        const url=URL.createObjectURL(file);
        try{const preview=new Image();preview.src=url;await preview.decode()}finally{URL.revokeObjectURL(url)}
        revisions.push({id:crypto.randomUUID(),name:file.name,file});
      }
      if(turn!==sequence||!stillSelected())return;
      const latest=revisions.at(-1);
      const ok=await imageChange(old=>({...old,revisions:[...(old.revisions||[]),...revisions],active:latest.id,
        ...(direction?{direction,versionNotes:{...old.versionNotes,[latest.id]:direction}}:{})}),`已导入 ${revisions.length} 张图片，作为当前资产的新版本。`,false);
      if(!ok)throw Error('图片版本未能保存。');
      if(turn===sequence&&stillSelected()){arrivals.set(images.id,new Set(revisions.map(revision=>revision.id)));render()}
    }
    function uploadNativeFiles(read){
      let remaining;
      const retry=()=>runNative(async()=>{
        if(!stillSelected())return false;
        remaining??=await read();
        if(!remaining.length||!stillSelected())return false;
        while(remaining.length){
          await invoke('assets.upload',{projectId:origin,assetId:images.id,path:remaining[0]});
          remaining.shift();
        }
        return '';
      },retry,images.id);
      return retry();
    }
    function uploadDropped(files){
      if(!stillSelected()||busy)return;
      if(!nativeMode){
        const retry=()=>void uploadLocalFiles(files).catch(error=>{if(stillSelected())showRetry(status,error,retry)});
        return retry();
      }
      const paths=files.filter(isImage).map(file=>window.studio.pathForFile?.(file)||file.path).filter(Boolean);
      if(!paths.length){status.textContent='请拖入 PNG、JPEG 或 WebP 图片。';return}
      return uploadNativeFiles(()=>paths);
    }
    function createUpload(getDirection){
      const pick=el('input');pick.type='file';pick.accept='image/png,image/jpeg,image/webp';pick.hidden=true;pick.multiple=true;
      pick.onchange=()=>{
        const files=[...pick.files],direction=getDirection?.().trim();pick.value='';
        if(!files.length)return;
        const retry=()=>void uploadLocalFiles(files,direction).catch(error=>{if(stillSelected())showRetry(status,error,retry)});
        retry();
      };
      const upload=button('',async()=>{
        if(!nativeMode){pick.click();return}
        if(busy||!stillSelected())return;
        const choice=await chooseAssetImage(origin,item.kind);
        if(!choice||!upload.isConnected||!stillSelected())return;
        await uploadNativeFiles(async()=>choice.source==='library'?[await invoke('storage.assetSource',choice.entry)]:await desktopCall('dialog.files',{kind:'images'}));
      });upload.disabled=!db&&!nativeMode;upload.className='icon-button asset-upload';
      upload.title=getDirection?'导入成图':active?'导入图片版本':'导入资产图片';upload.setAttribute('aria-label',upload.title);
      upload.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5"/></svg>';
      return [upload,pick];
    }
    if(active&&!branch){
      const pencil=button('',()=>openVersion('modify'));
      pencil.className='icon-button version-pencil';pencil.disabled=edit.disabled||!revisionAvailable(active);
      markEditButton(pencil,'基于 V'+(revisions.indexOf(active)+1)+' 修改');
      if(imageBusy)imageTools.append(imageAction);
      else imageTools.append(editSource?pencil:edit);
    }
    if(!branch)imageTools.append(...createUpload());
    if(!active&&!branch){imageTools.classList.add('asset-empty-actions');imageTools.append(imageAction)}
    if(branch&&imageAction!==edit)imageTools.append(imageAction);
    if(imageTools.childElementCount)versionPanel.append(imageTools);
    picture.append(versionPanel,toolbar);
    const latest=activities.find(task=>task.targetId===images.id);
    if(latest?.status==='failed'){
      const feedback=el('p',null,'asset-job-feedback');
      feedback.setAttribute('role','status');
      const retry=!branch&&retryableTask(latest)?()=>{
        if(referencePicker?.changed()||reviewed!==promptText){
          showRetry(status,'当前参考或提示词有改动。请用当前设定生成图片，或恢复编辑后再重试原任务。');return;
        }
        if(stillSelected())return generateSavedAsset(origin,images.id,latest);
      }:undefined;
      showRetry(feedback,latest.error||'图片生成未完成。',retry);
      if(retry)feedback.querySelector('button').textContent='按原输入重试';
      picture.append(feedback);
    }else if(!active&&!imageBusy&&moodSubmitErrors.has(selectionKey)){
      const feedback=el('p',null,'asset-job-feedback');
      showImageError(feedback,moodSubmitErrors.get(selectionKey),()=>generateSavedAsset(origin,images.id,null,existing),'氛围资产已保存，图片未提交：');
      picture.append(feedback);
    }
  }
  function syncMoodStart(){
    const start=area.querySelector('.mood-composer button[type=submit]');
    if(!start)return;
    const pending=atmosphereJobs.has(project?.id);
    start.disabled=!nativeMode||pending;start.classList.toggle('is-generating',pending);
    start.setAttribute('aria-busy',String(pending));start.textContent=pending?'正在设计…':'设计氛围图';
  }
  function moodComposer(sheet){
    const id=project?.id,draft=textDraft('atmosphere-composer'),saved=draft.read()||{};
    sheet.dataset.view='create';
    const prepared=moodDesigns.get(id);
    if(prepared){
      const review=el('section',null,'asset-create-form mood-review'),actions=el('div',null,'asset-create-actions');
      review.setAttribute('aria-label','已保存的氛围设计');
      if(prepared.notice)review.append(el('small',prepared.notice));
      for(const asset of prepared.assets){
        const row=el('div',null,'mood-review-item');row.append(el('strong',asset.name),moodReferences(atmosphereInputSummary(project,asset)));review.append(row);
      }
      actions.append(button('返回',()=>{moodDesigns.delete(id);designingMood=!(prepared.assets.length);render()}));
      const generate=button('生成 '+prepared.assets.length+' 张氛围图',()=>{
        if(moodDesigns.get(id)!==prepared||!visibleBatch(id))return;
        moodDesigns.delete(id);selected=prepared.assets[0].id;branchId=null;designingMood=false;render();
        for(const asset of prepared.assets)void generateSavedAsset(id,asset.id,null,asset,prepared.notice);
      });
      generate.className='generate';actions.append(generate);review.append(actions);sheet.append(review);return;
    }
    const form=el('form',null,'asset-create-form mood-composer'),notes=el('textarea'),choices=el('fieldset'),actions=el('div',null,'asset-create-actions');
    form.setAttribute('aria-label','氛围取景');
    let count=saved.count===2?2:1;
    notes.value=saved.notes||'';notes.placeholder='例如：雨后的清晨，侧逆光';notes.rows=3;
    const label=el('label','氛围要求（选填）');label.append(notes);form.append(label);
    notes.oninput=()=>draft.write({notes:notes.value,count});
    choices.append(el('legend','数量'));
    for(const n of [1,2]){
      const b=button(n+' 张',()=>{count=n;for(const x of choices.querySelectorAll('button'))x.setAttribute('aria-pressed',String(x===b));notes.oninput()});
      b.setAttribute('aria-pressed',String(n===count));choices.append(b);
    }
    actions.append(choices);
    if(selected)actions.append(button('返回',()=>{
      designingMood=false;render();area.querySelector('[data-asset-add]')?.focus();
    }));
    const start=el('button',null,'generate');start.type='submit';start.dataset.generating='';
    actions.append(start);form.append(actions);sheet.append(form);syncMoodStart();
    if(designingMood)notes.focus({preventScroll:true});
    if(!nativeMode)form.append(el('small','连接桌面制作服务后可生成。'));
    form.onsubmit=async event=>{
      event.preventDefault();if(!id||atmosphereJobs.has(id))return;
      const input={projectId:id,count,notes:notes.value};
      atmosphereJobs.add(id);syncMoodStart();
      try{
        const result=await trackJob({station:'assets',projectId:id,title:'氛围图 · 图片提示词',key:'mood-plan',presentation:{minimized:false}},()=>invoke('frame.atmosphere.prepare',input));
        const ids=new Set(result.assetIds);
        const planned=result.project.assets.filter(asset=>ids.has(asset.id));
        if(!planned.length)throw Error('未收到氛围图设计，请重试。');
        const notice=planned.length<count?`本次实际新增 ${planned.length}/${count} 张氛围图。`:'';
        const additions=await nativeAssetEntries({...result.project,assets:planned});
        if(visibleBatch(id)){
          // Apply only the newly designed assets. Other edits may have finished while the model ran.
          project={...project,assets:[...project.assets.filter(asset=>!ids.has(asset.id)),...planned],frame:{...project.frame,
            assetReferences:{...project.frame.assetReferences,...Object.fromEntries(Object.entries(result.project.frame.assetReferences||{}).filter(([assetId])=>ids.has(assetId)))}}};
          const fresh=additions.filter(asset=>!entries.some(entry=>entry.id===asset.id));entries.push(...fresh);
          if(filter==='氛围图'){
            if(form.isConnected){moodDesigns.set(id,{assets:planned,notice});designingMood=true;render()}
            else{
              const items=area.querySelector('.asset-items'),detail=area.querySelector('.asset-detail');
              for(const asset of fresh)items.insertBefore(directoryRow(asset,detail),items.querySelector('[data-asset-add]'));
            }
          }
        }
      }catch(e){if(visibleBatch(id)&&filter==='氛围图')status.textContent=e.message}
      finally{
        atmosphereJobs.delete(id);
        if(visibleBatch(id))syncMoodStart();
      }
    };
  }
  function createAsset(sheet){
    sheet.replaceChildren();sheet.dataset.view='create';
    const form=el('form',null,'asset-create-form'),name=el('input'),note=el('textarea'),prompt=el('textarea'),extra=el('details',null,'asset-create-prompt');
    form.setAttribute('aria-label','新建角色');sheet.append(form);
    const kind='角色',draft=textDraft('new-asset',kind);
    name.required=true;name.maxLength=120;note.rows=3;prompt.rows=4;
    for(const [title,input] of [['角色名称',name],['角色描述',note]]){
      const label=el('label',title);label.append(input);form.append(label);
    }
    extra.append(el('summary','自定义图片提示词'),prompt);prompt.setAttribute('aria-label','图片提示词');form.append(extra);
    const previous=draft.read();if(previous){name.value=previous.name;note.value=previous.note;prompt.value=previous.prompt}
    extra.open=!!prompt.value;
    const actions=el('div',null,'asset-create-actions'),save=el('button','创建角色','asset-create-primary');
    save.type='submit';save.disabled=!name.value.trim();
    form.addEventListener('input',()=>{save.disabled=!name.value.trim();draft.write({kind,name:name.value,note:note.value,prompt:prompt.value})});
    actions.append(button('取消',()=>{render();area.querySelector('[data-asset-add]')?.focus()}),save);form.append(actions);
    form.onsubmit=e=>{e.preventDefault();if(!name.value.trim()){name.focus();return}
      if(nativeMode){runNative(async()=>{
        const result=await invoke('frame.asset.create',{projectId:project.id,kind:'character',name:name.value.trim(),description:note.value,prompt:prompt.value});
        selected=result.assets.find(a=>!project.assets.some(old=>old.id===a.id))?.id;
        branchId=null;filter=kind;draft.clear();return '';
      });return}
      const id='manual:'+crypto.randomUUID();
      write(id,old=>({...old,kind,name:name.value.trim(),note:note.value,prompt:prompt.value}),'').then(ok=>{if(ok)draft.clear()});
    };name.focus();
  }
  return {get visible(){return d.open},async open(remainsAtStation,x,y){
    const opening=beginEditor(d,x,y);if(!opening)return;
    const stillHere=()=>opening()&&remainsAtStation();
    await opening.painted;if(!stillHere())return;
    const turn=++sequence,nextId=activeProjectId();
    if(navigationProject!==nextId){
      navigationProject=nextId;filter=kinds[0];selected=null;branchId=null;designingMood=false;
      lastItem.clear();listPositions.clear();
    }
    await ready();let saved,data,error='';
    try{if(db)[saved,data]=await Promise.all([stored(db,false),stored(db,false,null,libraryKey)]);else error='本地存储不可用。'}
    catch{error='资产记录读取失败。'}
    let next=[];
    try{
      if(nativeMode){await refreshNative();next=entries}
      else next=await cabinetEntries(saved,data||{});
    }catch(err){error=err.message}
    if(!stillHere()||turn!==sequence)return;
    source=saved;library=data||{};entries=next;
    if(taskView?.targetId&&taskView.projectId===project?.id){
      const target=entries.find(a=>a.id===taskView.targetId||a.branches?.some(b=>b.id===taskView.targetId));
      if(target){filter=target.kind;selected=target.id;branchId=target.id===taskView.targetId?null:taskView.targetId}
    }
    taskView=null;
    if(!entries.some(a=>a.id===selected)){selected=null;branchId=null;if(!entries.some(a=>a.kind===filter))filter=kinds[0]}
    status.textContent=error||assetBatches.get(project?.id)?.message||'';render();revealEditor(d);schedulePoll();exit.focus({preventScroll:true});
  }};
}
