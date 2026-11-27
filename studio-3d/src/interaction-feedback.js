export function dropFiles(zone,label,receive,available=()=>true,highlight=zone){
  const clear=()=>delete highlight.dataset.fileDrop;
  zone.ondragover=event=>{
    if(!available()||!event.dataTransfer.types.includes('Files')){clear();return}
    event.preventDefault();
    event.dataTransfer.dropEffect='copy';
    highlight.dataset.fileDrop=label;
  };
  zone.ondragleave=event=>{if(!zone.contains(event.relatedTarget))clear()};
  zone.ondrop=event=>{
    const files=[...event.dataTransfer.files];
    clear();
    if(!files.length)return;
    event.preventDefault();
    if(available())receive(files);
  };
}

export function fadeMedia(media){
  const ready=()=>{
    if(media.isConnected&&!matchMedia('(prefers-reduced-motion: reduce)').matches)
      media.animate([{opacity:.78},{opacity:1}],{duration:180,easing:'ease-out'});
  };
  if(media.tagName==='VIDEO'){
    if(media.readyState>=2)ready();else media.addEventListener('loadeddata',ready,{once:true});
  }else if(media.complete&&media.naturalWidth)queueMicrotask(ready);
  else media.addEventListener('load',ready,{once:true});
}

export function showRetry(host,error,retry,label='重试'){
  const text=document.createElement('span');
  text.textContent=error?.message||String(error||'操作未完成。');
  text.className='inline-feedback-error';
  host.replaceChildren(text);
  if(!retry)return;
  const action=document.createElement('button');
  action.type='button';action.className='inline-feedback-retry';action.textContent=label;
  action.onclick=retry;
  host.append(' ',action);
}
