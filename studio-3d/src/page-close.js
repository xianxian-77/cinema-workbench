// Navigation and close controls await the same write before changing the active project.
export function saveOnClose(dialog,save,status,{
  close=()=>dialog.close(),
  exit=dialog.querySelector('.script-head > .exit,.video-editor-actions > button'),
}={}){
  let closing;
  dialog.saveAndClose=()=>{
    if(!dialog.open)return true;
    if(closing)return closing;
    let indicator;
    const timer=setTimeout(()=>{
      indicator=document.createElement('span');
      indicator.className='close-save-feedback';
      indicator.setAttribute('role','status');
      indicator.textContent='正在保存…';
      status.before(indicator);
      exit?.setAttribute('aria-busy','true');
    },150);
    closing=(async()=>{
      try{if(await save()===false)return false;close();return true}
      catch(error){status.hidden=false;status.textContent=error.message||'无法保存，请重试。';return false}
    })().finally(()=>{
      clearTimeout(timer);
      indicator?.remove();
      exit?.removeAttribute('aria-busy');
      closing=null;
    });
    return closing;
  };
  return dialog.saveAndClose;
}
export async function closePage(dialog){
  if(dialog.open&&dialog.hasAttribute('data-opening')){dialog.close();return true}
  if(dialog.saveAndClose)return dialog.saveAndClose();
  const exit=dialog.querySelector(':scope > .script-head > .exit');
  if(exit){
    if(dialog.inert||exit.disabled)return false;
    exit.click();return !dialog.open;
  }
  if(dialog.requestClose)dialog.requestClose();else dialog.close();return !dialog.open;
}
