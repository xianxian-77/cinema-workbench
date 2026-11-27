import {removalControl} from './removal-control.js';
import {confirmAction} from './pixel-confirm.js';
import {showRetry} from './interaction-feedback.js';

const historyIcon='<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="currentColor" d="M2 2h2v3h2V3h3V2h5v1h3v2h2v3h1v5h-1v3h-2v2h-3v1H9v-1H6v-2H4v-2h3v1h2v1h5v-1h2v-2h1V8h-1V6h-2V5H9v1H7v2h2v2H2zm8 5h2v4h3v2h-5z"/></svg>';
export function historyButton(name,onClick){
  const button=document.createElement('button');
  button.type='button';button.className='history-launch icon-button';
  button.innerHTML=historyIcon;button.setAttribute('aria-label',name);
  button.setAttribute('aria-haspopup','dialog');button.title='历史版本';button.onclick=onClick;
  return button;
}
export function versionHistory({title,className=''}){
  const dialog=document.createElement('dialog');
  dialog.className='script-window version-history '+className;
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML='<header class="script-head"><h2></h2><button type="button" class="exit" aria-label="关闭历史版本">×</button></header><div class="script-content"><nav class="version-history-list"></nav><article class="version-history-preview"></article></div><p class="script-status" role="status"></p>';
  dialog.querySelector('h2').textContent=title;
  const close=dialog.querySelector('.exit'),list=dialog.querySelector('nav'),preview=dialog.querySelector('article'),status=dialog.querySelector('[role=status]');
  document.body.append(dialog);
  let busy=false,trigger,parent;
  close.onclick=()=>{if(!busy)dialog.close()};
  dialog.oncancel=e=>{if(busy)e.preventDefault()};
  dialog.onclose=()=>{
    if(parent)delete parent.dataset.historyOpen;
    const returnTo=trigger?.isConnected?trigger:parent?.querySelector('.history-launch');
    returnTo?.focus({preventScroll:true});
  };
  return {dialog,open({versions,selectedId,previewId=selectedId,renderPreview,onSelect,onDelete,trigger:source}){
    if(dialog.open)return;
    trigger=source;parent=source.closest('dialog');if(parent)parent.dataset.historyOpen='';status.textContent='';list.replaceChildren();preview.replaceChildren();
    list.setAttribute('aria-label',title);
    const active=versions.find(v=>v.id===previewId)||versions[0];
    let adopted=selectedId,shown;
    function show(version){
      const changed=shown&&shown!==version.id;
      shown=version.id;preview.replaceChildren();renderPreview(preview,version);preview.scrollTop=0;mark();
      if(changed&&!matchMedia('(prefers-reduced-motion: reduce)').matches)
        preview.animate([{opacity:.83},{opacity:1}],{duration:160,easing:'ease-out'});
    }
    function mark(){
      for(const button of list.querySelectorAll('button[data-version-id]')){
        const current=button.dataset.versionId===adopted;
        button.setAttribute('aria-pressed',String(button.dataset.versionId===shown));
        button.toggleAttribute('data-adopted',current);
        button.querySelector('.version-check').hidden=!current;
        const remove=button.parentElement.querySelector('.version-remove');
        if(remove)remove.hidden=current;
      }
    }
    for(const version of versions){
      const row=document.createElement('div');row.className='version-history-row';
      const button=document.createElement('button');button.type='button';button.dataset.versionId=version.id;
      const number=document.createElement('strong'),label=document.createElement('span'),check=document.createElement('span');
      number.textContent=version.label;label.textContent=version.title||version.label;
      check.className='version-check';check.textContent='✓';check.setAttribute('aria-label','当前采用');
      button.append(number,label,check);
      if(version.createdAt){const time=document.createElement('time');time.textContent=new Date(version.createdAt).toLocaleString('zh-CN');button.append(time)}
      button.onclick=async()=>{
        if(busy)return;
        status.textContent='';
        if(shown!==version.id)show(version);
        if(version.id===adopted)return;
        busy=true;list.inert=true;close.disabled=true;button.setAttribute('aria-busy','true');
        status.textContent='正在采用 '+version.label+'…';
        try{await onSelect(version);adopted=version.id;mark();status.textContent=''}
        catch(error){showRetry(status,error,()=>button.click())}
        finally{busy=false;list.inert=false;close.disabled=false;button.removeAttribute('aria-busy')}
      };
      row.append(button);
      if(onDelete){
        const remove=document.createElement('button');remove.type='button';remove.className='version-remove';removalControl(remove);
        remove.setAttribute('aria-label','删除历史版本 '+version.label);remove.title='删除历史版本';
        remove.onclick=async()=>{
          if(busy||version.id===adopted)return;
          busy=true;status.textContent='';
          try{
            if(!await confirmAction('从剧本历史中删除 '+version.label+'？','删除','删除历史版本'))return;
            list.inert=true;close.disabled=true;remove.setAttribute('aria-busy','true');
            await onDelete(version);
            row.remove();
            if(shown===version.id){
              const remaining=versions.find(value=>value.id===adopted);
              if(remaining)show(remaining);else preview.textContent='暂无采用版本';
            }
            list.inert=false;
            (list.querySelector('[aria-pressed=true]')||close).focus({preventScroll:true});
          }catch(error){status.textContent=error.message}
          finally{busy=false;list.inert=false;close.disabled=false;remove.removeAttribute('aria-busy')}
        };
        row.append(remove);
      }
      list.append(row);
    }
    if(active)show(active);else preview.textContent='暂无历史版本';
    dialog.showModal();close.focus({preventScroll:true});
  }};
}
