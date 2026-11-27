import {flushSync} from 'react-dom';
/** Capture the aperture of the selected window and unveil the mounted destination. */
let active=false;
export function enterWorkspace(source:HTMLElement|undefined,change:()=>unknown|Promise<unknown>){
  if(!source||matchMedia('(prefers-reduced-motion: reduce)').matches){void change();return;}
  if(active)return;
  active=true;
  const root=document.documentElement, title=source.querySelector<HTMLElement>('h3');
  const release=()=>{active=false;delete root.dataset.workspaceEntry;if(title)title.style.removeProperty('view-transition-name');};
  const update=async()=>{await change();flushSync(()=>{});};
  if(typeof document.startViewTransition==='function'){
    root.dataset.workspaceEntry='true';
    if(title)title.style.viewTransitionName='project-title';
    const transition=document.startViewTransition(update);
    void transition.finished.then(release,release);
  } else {
    void update().then(()=>{document.querySelector('.production-root')?.animate([{opacity:.38,transform:'translateY(7px)'},{opacity:1,transform:'none'}],{duration:220,easing:'cubic-bezier(.2,.8,.2,1)'});}).finally(release);
  }
}
