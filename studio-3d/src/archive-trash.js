import {removalControl} from './removal-control.js';
import {confirmAction} from './pixel-confirm.js';
import {nativeMode,invoke,trashState,changeArchived} from './production-link.js';

export function archiveTrash(root,refresh,transfer){
  const bin=root.querySelector('.desk-bin'),model=bin.querySelector('.bin-model');
  // Twelve tapered faces share a rim and a dark interior, viewed from above.
  for(let i=0;i<12;i++){
    const face=document.createElement('i');face.className='basket-face';
    face.style.setProperty('--side',i);model.append(face);
  }
  const dialog=document.createElement('dialog');
  dialog.className='archive-trash-window';
  dialog.innerHTML='<header><h2>回收站</h2><button type="button" aria-label="关闭回收站">×</button></header><input type="search" aria-label="搜索回收站项目" placeholder="搜索项目" hidden><ul></ul><p role="status"></p><footer><button type="button" class="cleanup" hidden>重试文件清理</button><button type="button" class="clear-trash" disabled>清空回收站</button></footer>';
  root.append(dialog);
  const list=dialog.querySelector('ul'),status=dialog.querySelector('p'),query=dialog.querySelector('input'),cleanup=dialog.querySelector('.cleanup');
  const clear=removalControl(dialog.querySelector('.clear-trash'),true),close=dialog.querySelector('header button');
  let items=[],busy=false,version=0;
  function setBusy(value){
    busy=value;clear.disabled=busy||!items.length;close.disabled=cleanup.disabled=busy;
    for(const action of list.querySelectorAll('button'))action.disabled=busy;
  }
  function render(){
    list.replaceChildren();query.hidden=items.length<=5;
    const q=query.hidden?'':query.value.trim().toLocaleLowerCase();
    const filtered=items.filter(p=>p.title.toLocaleLowerCase().includes(q));
    for(const p of filtered){
      const li=document.createElement('li'),name=document.createElement('strong'),restore=document.createElement('button'),purge=document.createElement('button');
      name.textContent=p.title;restore.textContent='恢复';restore.setAttribute('aria-label','恢复「'+p.title+'」');removalControl(purge);purge.title='永久删除';purge.setAttribute('aria-label','永久删除「'+p.title+'」');
      restore.onclick=()=>change(p,'restore');purge.onclick=()=>change(p,'purge');
      li.append(name,restore,purge);list.append(li);
    }
    status.textContent=filtered.length?'':q?'没有匹配的项目':'回收站是空的';
    setBusy(busy);
  }
  async function read(){
    const token=++version,state=await trashState();if(token!==version||!dialog.open)return;
    items=state.projects;cleanup.hidden=!state.pending;render();
  }
  async function change(p,action){
    if(busy)return;
    const previous=document.activeElement;
    setBusy(true);
    try{
      if(action==='purge'&&!await confirmAction('永久删除「'+p.title+'」及其项目文件？此操作无法恢复。','永久删除','删除项目'))return;
      await changeArchived(p,action);
      if(action==='restore'){
        dialog.close();root.inert=true;
        await refresh(p.id);await transfer(p.id,true);
      }else{await refresh();await read()}
    }
    catch(e){status.textContent=e.message}finally{
      root.inert=false;setBusy(false);
      if(dialog.open&&previous?.isConnected)previous.focus({preventScroll:true});
      else if(!dialog.open)bin.focus({preventScroll:true});
    }
  }
  clear.onclick=async()=>{
    if(busy||!items.length)return;
    const snapshot=[...items];
    setBusy(true);
    try{
      const accepted=await confirmAction(`永久删除回收站内的 ${snapshot.length} 个项目及其项目文件？此操作无法恢复。`,'清空回收站','清空回收站');
      if(!accepted)return;
      query.value='';
      status.textContent='正在清空回收站…';
      let failures=0,firstError='';
      for(const project of snapshot){
        try{await changeArchived(project,'purge')}
        catch(error){failures++;if(!firstError)firstError=error.message;}
      }
      await refresh();await read();
      if(failures)status.textContent=`已删除 ${snapshot.length-failures} 个，${failures} 个项目未删除。${firstError}`;
    }catch(e){status.textContent=e.message}
    finally{setBusy(false);(clear.disabled?close:clear).focus({preventScroll:true});}
  };
  bin.onclick=async()=>{
    if(dialog.open)return;items=[];query.value='';list.replaceChildren();cleanup.hidden=true;setBusy(false);status.textContent='读取中…';dialog.showModal();bin.setAttribute('aria-expanded','true');
    try{await read()}catch(e){if(dialog.open)status.textContent=e.message}
  };
  close.onclick=()=>dialog.close();
  dialog.onclose=()=>{++version;bin.setAttribute('aria-expanded','false');bin.focus({preventScroll:true})};
  dialog.oncancel=e=>{if(busy)e.preventDefault()};
  dialog.addEventListener('keydown',e=>{if(e.key==='Escape')e.stopPropagation()});
  query.oninput=()=>{if(!busy)render()};
  cleanup.onclick=async()=>{if(busy||!nativeMode)return;setBusy(true);try{await invoke('projects.cleanup');await read()}catch(e){status.textContent=e.message}finally{setBusy(false)}};
  return function removeButton(project,report,fileId){
    const btn=document.createElement('button');btn.type='button';btn.className='archive-remove';removalControl(btn);
    btn.title='移到回收站';btn.setAttribute('aria-label','将「'+project.title+'」移到回收站');
    btn.onclick=async()=>{
      if(busy||!await confirmAction('将「'+project.title+'」移到回收站？可以恢复。','移到回收站','移除项目'))return;
      busy=true;btn.disabled=true;
      try{
        await changeArchived(project,'archive');root.inert=true;
        try{await transfer(fileId,false)}finally{await refresh()}
      }
      catch(e){report(e.message)}finally{root.inert=false;busy=false;btn.disabled=false;bin.focus({preventScroll:true})}
    };
    return btn;
  };
}
