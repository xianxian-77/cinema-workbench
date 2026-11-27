import {desktopCall,getProject,invoke} from './production-link.js';
import {atmosphereEditReferences} from './atmosphere-edit-references.js';
import {textDraft} from './text-draft.js';
import {trackJob} from './task-indicator.js';
import {blocksGeneration,needsTaskResolution} from '../../src/shared/task-state';

export function openAtmosphereTileEditor(owner,{projectId,asset,assets=[],revisionId,appliedRevisionId,onRefresh,onChoose}){
  const dialog=document.createElement('dialog');
  dialog.className='video-prompt-editor atmosphere-tile-editor';
  dialog.setAttribute('aria-label','编辑氛围裁图');
  dialog.innerHTML='<form><header><h3>编辑氛围裁图</h3><button type="button" aria-label="关闭裁图编辑">×</button></header><div class="atmosphere-tile-versions" role="group" aria-label="预览版本"></div><div class="atmosphere-tile-preview"><span role="status"></span></div><label>修改描述<textarea rows="3" required></textarea></label><p class="atmosphere-tile-status" role="status"></p><footer><button type="button" data-task hidden>查看任务</button><button type="button" data-choose>选中，待应用</button><button type="submit" class="generate">生成修改版</button></footer></form>';
  const form=dialog.querySelector('form'),strip=form.querySelector('.atmosphere-tile-versions'),preview=form.querySelector('.atmosphere-tile-preview'),prompt=form.querySelector('textarea'),status=form.querySelector('.atmosphere-tile-status');
  const choose=form.querySelector('[data-choose]'),submit=form.querySelector('[type=submit]'),taskButton=form.querySelector('[data-task]');
  const originalId=asset.revisions.find(item=>item.number===1)?.id||asset.revisions[0]?.id;
  let selected=revisionId||originalId,task,submittedId,submitting=false,timer,reading=false,activityVersion=0,previewRequest=0,previewReady=false;
  const imageUrls=new Map();
  function imageUrl(path){
    if(!imageUrls.has(path))imageUrls.set(path,desktopCall('production.asset',{projectId,path}).catch(error=>{imageUrls.delete(path);throw error;}));
    return imageUrls.get(path);
  }
  const draft=textDraft('atmosphere-tile-edit',projectId,asset.id);
  try{prompt.value=draft.read()||'';}catch{}
  prompt.oninput=()=>{try{draft.write(prompt.value);}catch{}paintActions();};
  const active=()=>task&&blocksGeneration(task);
  const references=atmosphereEditReferences(dialog,{projectId,targetId:asset.id,assets,imageUrl,onChange:paintActions});
  form.insertBefore(references.section,prompt.parentElement);
  function paintActions(){
    references.setLocked(submitting||!!active());
    submit.disabled=submitting||!!active()||references.pending()||!previewReady||!prompt.value.trim();
    submit.textContent=submitting?'提交中…':active()?needsTaskResolution(task)?'待核实':'生成中…':'生成修改版';
    choose.disabled=!previewReady;
    taskButton.hidden=!task||!needsTaskResolution(task);
  }
  function selectVersion(id){
    selected=id;
    for(const button of strip.children)button.setAttribute('aria-pressed',String(button.dataset.revisionId===id));
    void loadPreview();
  }
  function renderVersions(){
    const revisions=[...asset.revisions].sort((left,right)=>left.number-right.number);
    if(!revisions.some(revision=>revision.id===selected))selected=revisions[0]?.id;
    const latest=revisions.at(-1);
    strip.replaceChildren(...revisions.map(revision=>{
      const button=document.createElement('button'),thumb=document.createElement('img'),caption=document.createElement('span');
      button.type='button';button.dataset.revisionId=revision.id;thumb.alt='';
      caption.textContent=[`V${revision.number}`,revision.id===originalId?'原图':null,revision.id===appliedRevisionId?'本段在用':null,revision===latest&&revision.id!==originalId?'最新结果':null].filter(Boolean).join(' · ');
      button.append(thumb,caption);button.onclick=()=>selectVersion(revision.id);
      if(revision.imagePath)void imageUrl(revision.imagePath).then(url=>{if(button.isConnected)thumb.src=url;}).catch(()=>{});
      return button;
    }));
    selectVersion(selected);
  }
  async function loadPreview(){
    const request=++previewRequest,revision=asset.revisions.find(item=>item.id===selected);
    const message=document.createElement('span');message.setAttribute('role','status');
    previewReady=false;message.textContent='正在读取预览…';preview.replaceChildren(message);paintActions();
    const current=()=>dialog.open&&request===previewRequest;
    try{
      if(!revision?.imagePath)throw Error('没有图片');
      const url=await imageUrl(revision.imagePath);
      if(!current())return;
      const image=new Image();image.alt='氛围裁图预览';image.src=url;
      await image.decode();
      if(!current())return;
      preview.replaceChildren(image);previewReady=true;
    }catch{
      if(current()){
        if(revision?.imagePath)imageUrls.delete(revision.imagePath);
        message.textContent='此版本图片不可用';
      }
    }finally{if(current())paintActions();}
  }
  const hasNewImage=()=>task?.status==='completed'&&task.filePath&&!asset.revisions.some(revision=>revision.imagePath===task.filePath);
  const schedule=()=>{clearTimeout(timer);if(dialog.open&&(active()||hasNewImage()))timer=setTimeout(refresh,needsTaskResolution(task)?3000:1500);};
  async function refresh(){
    if(reading||!dialog.open)return;
    reading=true;
    const version=activityVersion;
    try{
      const {tasks}=await invoke('workbench.projectActivity',{projectId});
      if(!dialog.open||submitting||version!==activityVersion)return;
      const edits=tasks.filter(item=>item.kind==='image'&&item.targetId===asset.id);
      const next=edits.find(item=>blocksGeneration(item))||edits.find(item=>item.id===task?.id)||edits[0];
      task=next||task;
      if(hasNewImage()){
        const project=await getProject(projectId);
        if(!dialog.open||version!==activityVersion)return;
        const latest=project.assets.find(item=>item.id===asset.id);
        if(!latest)throw Error('这张裁图已不可用');
        asset=latest;
        if(hasNewImage())throw Error('修改版正在同步…');
        if(task.id===submittedId){selected=asset.revisions.find(revision=>revision.imagePath===task.filePath)?.id||selected;submittedId=undefined;}
        onRefresh(asset);renderVersions();
      }
      status.textContent=task?.error||(task?.status==='completed'?'修改版已就绪':active()&&needsTaskResolution(task)?'请在任务中心核对原任务':'');
    }catch(error){if(dialog.open)status.textContent=error.message;}
    finally{reading=false;if(dialog.open){paintActions();schedule();}}
  }
  taskButton.onclick=()=>window.dispatchEvent(new CustomEvent('studio:open-task-center',{detail:{...task,projectId,station:'video'}}));
  choose.onclick=()=>{if(previewReady){onChoose(asset,selected);dialog.close();}};
  form.querySelector('header button').onclick=()=>dialog.close();
  form.onsubmit=async event=>{
    event.preventDefault();
    if(submit.disabled)return;
    submitting=true;activityVersion++;status.textContent='';paintActions();
    try{
      const editReferences=references.references();
      task=await trackJob({station:'video',title:'氛围裁图修改',projectId,targetId:asset.id,key:'atmosphere-edit:'+asset.id},()=>invoke('assets.generate',{
        projectId,assetId:asset.id,revisionId:selected,useRevisionAsBase:true,editSelectedRevision:true,changeRequest:prompt.value.trim(),
        ...(editReferences.length?{editReferences}:{}),
      }));
      submittedId=task?.id;
      if(task&&(task.status==='failed'||task.status==='cancelled')&&!needsTaskResolution(task))throw Error(task.error||'修改未完成');
      if(dialog.open)status.textContent='已提交修改任务';
    }catch(error){if(dialog.open)status.textContent=error.message;}
    finally{submitting=false;if(dialog.open){paintActions();void refresh();}}
  };
  const close=()=>dialog.close();
  owner.addEventListener('close',close,{once:true});
  dialog.addEventListener('close',()=>{clearTimeout(timer);references.dispose();owner.removeEventListener('close',close);dialog.remove();},{once:true});
  owner.append(dialog);dialog.showModal();references.render();renderVersions();void refresh();
}
