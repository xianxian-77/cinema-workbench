import {invoke,activeProjectId} from './production-link.js';
import {loadWorkspace} from './native-workspace.js';
import {closePage} from './page-close.js';
import {beginEditor,revealEditor} from './editor-motion.js';
import {showRetry} from './interaction-feedback.js';

export function openStoryUpdate(owner,projectId,onUpdated){
  if(!owner.open||!projectId||document.querySelector('.story-update-window[open]'))return;
  const dialog=document.createElement('dialog');
  dialog.className='script-window story-update-window';
  dialog.setAttribute('aria-labelledby','story-update-title');
  dialog.innerHTML='<header class="script-head"><h2 id="story-update-title">剧本变化与方案更新</h2><button type="button" class="exit" aria-label="关闭方案更新">×</button></header><div class="script-content"></div><p class="script-status" role="status"></p>';
  document.body.append(dialog);
  const host=dialog.querySelector('.script-content'),status=dialog.querySelector('[role=status]'),exit=dialog.querySelector('.exit');
  const close=()=>{if(dialog.open)dialog.close()};
  const anchor=owner.getBoundingClientRect();
  const opening=beginEditor(dialog,anchor.x+anchor.width/2,anchor.y+anchor.height/2);
  let mount,turn=0,adopting=false;
  const current=()=>dialog.open&&owner.open&&activeProjectId()===projectId;
  function fail(error,retry){
    if(!current())return;
    revealEditor(dialog);showRetry(status,error,retry);
  }
  async function refresh(){
    const token=++turn;
    const [ui,workspace,state]=await Promise.all([loadWorkspace(),invoke('workbench.project',{projectId}),invoke('frame.state',{projectId})]);
    if(!current()||token!==turn)return;
    const project=workspace.selectedProject;
    if(project?.id!==projectId)throw Error('项目已切换，请重新打开方案更新。');
    if(!mount)mount=ui.mountStoryUpdate(host);
    mount.render({project,state,tasks:workspace.tasks||[],run,act,adopt});
    revealEditor(dialog);
  }
  function reload(){void refresh().catch(error=>fail(error,reload))}
  async function run(action,fields){
    if(!current())return;
    const result=await invoke(action,{...fields,projectId});
    reload();return result;
  }
  async function act(action,fields){
    if(!current())return;
    try{const result=await invoke(action,fields);reload();return result}
    catch(error){fail(error,()=>act(action,fields))}
  }
  async function adopt(trigger,programId,expectedProgramId){
    if(!current()||adopting)return;
    adopting=true;status.textContent='';trigger.disabled=true;trigger.setAttribute('aria-busy','true');
    try{
      await invoke('frame.program.select',{projectId,programId,expectedProgramId});
      window.dispatchEvent(new Event('studio:progress'));
      if(current()){await onUpdated?.();close()}
    }catch(error){fail(error,()=>adopt(trigger,programId,expectedProgramId))}
    finally{adopting=false;trigger.disabled=false;trigger.removeAttribute('aria-busy')}
  }
  async function openTasks(){
    if(!current()||adopting||!await closePage(dialog)||!await closePage(owner))return;
    window.dispatchEvent(new Event('studio:open-task-center'));
  }
  exit.onclick=()=>{if(!adopting)close()};
  dialog.oncancel=event=>{if(adopting)event.preventDefault()};
  owner.addEventListener('close',close,{once:true});
  window.addEventListener('production:open-task-queue',openTasks);
  dialog.onclose=()=>{
    turn++;owner.removeEventListener('close',close);window.removeEventListener('production:open-task-queue',openTasks);
    mount?.dispose();dialog.remove();
  };
  void opening?.painted.then(()=>{if(current())reload()});
}
