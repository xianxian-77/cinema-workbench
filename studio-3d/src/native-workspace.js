import {confirmAction} from './pixel-confirm.js';
import {mountSessionTasks} from './task-indicator.js';
import {activeProjectId,invoke} from './production-link.js';
import {saveOnClose} from './page-close.js';
// Keep production jobs and the WebGL scene alive in the same trusted renderer.
const routes=new Map([['任务中心','jobs'],['对话助手','jobs'],['风格资产','skills'],['图片资产库','images'],['团队资料库','library'],['设置','settings']]);
let assets,active;
export async function loadWorkspace(){
  if(assets)return assets;
  const css=document.createElement('link'),script=document.createElement('script');
  css.rel='stylesheet';css.href='workspace-panels.min.css';css.media='not all';script.src='workspace-panels.min.js';
  const loaded=element=>new Promise((resolve,reject)=>{element.onload=resolve;element.onerror=()=>reject(Error('工作区加载失败，请重试。'));document.head.append(element)});
  assets=Promise.all([loaded(css),loaded(script)]).then(()=>({
    css,mount:window.InkWorkspace.mount,mountPrevis:window.InkWorkspace.mountPrevis,mountStoryUpdate:window.InkWorkspace.mountStoryUpdate,
    mountTaskRecovery:window.InkWorkspace.mountTaskRecovery,
  })).catch(error=>{assets=null;css.remove();script.remove();throw error});
  return assets;
}
export async function openWorkspace(title,{trigger,quiet,setQuiet,home,enterWorkspaceProject,current,attention}){
  if(!current()||active)return;
  const root=document.createElement('dialog');root.id='ink-workspace';root.setAttribute('aria-label',title);
  root.dataset.panel=routes.get(title);
  root.innerHTML='<header class="workspace-caption"><button type="button" class="workspace-back" hidden>←</button><strong></strong><button type="button" aria-label="关闭工作窗">×</button></header><iframe title="工作区内容"></iframe><p role="alert" hidden></p>';
  const pane=root.querySelector('iframe'),exit=root.querySelector('[aria-label="关闭工作窗"]'),notice=root.querySelector('p');
  const caption=root.querySelector('strong'),back=root.querySelector('.workspace-back');
  function setCaption(name=title,label='',go){
    caption.textContent=name;
    root.setAttribute('aria-label',name);
    back.hidden=!go;
    back.setAttribute('aria-label',label);
    back.title=label;
    back.onclick=go||null;
    if(back.hidden&&document.activeElement===back)exit.focus({preventScroll:true});
  }
  setCaption();
  active=root;document.body.append(root);root.showModal();exit.focus();
  const frame=pane.contentWindow,doc=pane.contentDocument;
  // The isolated stylesheet and UI belong to this same-origin local work window.
  frame.studio=window.studio;frame.inkConfirm=confirmAction;
  doc.documentElement.lang='zh-CN';doc.body.className='in-workspace embedded-tools';
  if(title==='团队资料库')doc.body.classList.add('workspace-library');
  const base=doc.createElement('base');base.href=document.baseURI;doc.head.append(base);
  const host=doc.createElement('div');host.id='root';doc.body.append(host);
  let unmount;
  function close(){
    if(active!==root)return;
    unmount?.();root.close();root.remove();active=null;window.dispatchEvent(new Event('studio:workspace-return'));trigger.focus({preventScroll:true});
  }
  saveOnClose(root,async()=>!frame.InkWorkspace||await frame.InkWorkspace.saveWorkspacePages(),notice,{close,exit});
  exit.onclick=root.saveAndClose;root.oncancel=e=>{e.preventDefault();root.saveAndClose()};
  root.saveWorkspacePages=()=>frame.InkWorkspace?.saveWorkspacePages()??true;
  function resource(tag,url){
    return new Promise((resolve,reject)=>{
      const el=doc.createElement(tag);el.onload=resolve;el.onerror=()=>reject(Error('工作区加载失败，请重新打开。'));
      if(tag==='script')el.src=url;else{el.rel='stylesheet';el.href=url}doc.head.append(el);
    });
  }
  async function openProject(id,stage,focus){
    const state=await invoke('workbench.project',{projectId:id});
    if(!state.selectedProject?.frame)return false;
    // The original result viewer owns specialized historical / previs targets.
    if(focus?.programId||focus?.revisionId||focus?.kind==='task')return false;
    if(active!==root)return true;
    close();await enterWorkspaceProject(id,stage,focus);return true;
  }
  const taskView=title==='任务中心'?'tasks':title==='对话助手'?'conversations':undefined;
  try{await Promise.all([resource('link','workspace-panels.min.css'),resource('script','workspace-panels.min.js')]);
    if(active!==root)return;
    const atArchive=document.body.classList.contains('at-archive');
    unmount=frame.InkWorkspace.mount(host,routes.get(title),{openProject,setCaption,label:atArchive?'返回项目菜单':'返回制片楼',close,home:()=>{close();home()},quiet:quiet(),setQuiet,taskView,
      preferredProjectId:atArchive?undefined:activeProjectId(),
      initialTaskAttention:attention?.attention??!!(attention?.kind||attention?.backendId),
      mountSessionTasks:host=>mountSessionTasks(host,row=>window.dispatchEvent(new CustomEvent('studio:open-task',{detail:row})),{expand:!!attention&&!attention.kind})})}
  catch(error){if(active===root){notice.hidden=false;notice.textContent=error.message}}
}
