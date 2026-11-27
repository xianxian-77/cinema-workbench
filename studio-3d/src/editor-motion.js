// Mount the real window in the click handler, before storage or service reads.
export function beginEditor(dialog,x,y){
  if(dialog.open)return null;
  const token=Symbol(),close=()=>dialog.close();
  dialog.openingToken=token;dialog.dataset.opening='';dialog.setAttribute('aria-busy','true');
  const intercept=e=>{
    if(dialog.openingToken!==token)return;
    if(e.type==='cancel'||e.target.closest('.exit')){e.preventDefault();e.stopImmediatePropagation();close()}
  };
  dialog.addEventListener('cancel',intercept,true);dialog.addEventListener('click',intercept,true);
  const closed=()=>{
    // A queued close from the preceding opening can arrive after showModal().
    if(dialog.open&&dialog.openingToken===token)return;
    dialog.removeEventListener('close',closed);
    dialog.removeEventListener('click',intercept,true);dialog.removeEventListener('cancel',intercept,true);
    if(dialog.openingToken===token)revealEditor(dialog);
  };
  dialog.addEventListener('close',closed);
  dialog.showModal();
  const rect=dialog.getBoundingClientRect();dialog.style.transformOrigin=(x-rect.left)+'px '+(y-rect.top)+'px';
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
    dialog.animate([{transform:'translateY(4px) scale(.98)'},{transform:'none'}],{duration:150,easing:'ease-out'});
  const current=()=>dialog.open&&dialog.openingToken===token;
  current.painted=new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  return current;
}
export function revealEditor(dialog,x,y){
  if(!dialog.open&&Number.isFinite(x)&&Number.isFinite(y))beginEditor(dialog,x,y);
  delete dialog.openingToken;delete dialog.dataset.opening;dialog.removeAttribute('aria-busy');
}
