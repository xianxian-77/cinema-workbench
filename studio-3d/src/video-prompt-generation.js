import {getProject,invoke} from './production-link.js';
import {loadWorkspace} from './native-workspace.js';
import {textDraft} from './text-draft.js';
import {trackJob} from './task-indicator.js';
import {showRetry} from './interaction-feedback.js';

export function openPrevisPrompt(owner,projectId,segmentId,onUpdated){
  const d=document.createElement('dialog');
  d.className='script-window previs-window';
  d.innerHTML='<div class="script-head"><h2 id="previs-title">白模方案 · 视频提示词</h2><button class="exit" aria-label="关闭白模方案">×</button></div><section class="previs-mount"></section><p class="script-status" role="status"></p>';
  d.setAttribute('aria-labelledby','previs-title');document.body.append(d);
  const host=d.querySelector('.previs-mount'),status=d.querySelector('[role=status]');
  let render,dispose,timer,reading=0,acting=false;
  const closed=()=>{if(d.open)d.close()};
  const draft=textDraft('previs-prompt',projectId,segmentId);
  async function refresh(){
    const token=++reading;clearTimeout(timer);
    const [ui,project,state]=await Promise.all([loadWorkspace(),getProject(),invoke('frame.state',{projectId})]);
    if(!d.open||token!==reading)return;
    const segment=state.program?.segments.find(s=>s.id===segmentId);
    if(project.id!==projectId||!segment||(segment.route||state.program.route)!=='previs')throw Error('当前片段已切换，请重新打开白模方案。');
    if(!render)({render,dispose}=ui.mountPrevis(host));
    render({project,state,segment,run,disabled:acting,draft});
    if(state.previsTasks?.some(t=>t.segmentId===segmentId&&['planning','rendering'].includes(t.status)))
      timer=setTimeout(()=>refresh().catch(fail),2500);
  }
  function fail(error,retry=()=>refresh().catch(fail)){
    if(!d.open)return;
    showRetry(status,error,()=>{status.textContent='';retry()});
  }
  async function run(action,fields){
    if(acting)return;acting=true;status.textContent='';host.inert=true;
    try{
      const call=()=>invoke(action,{projectId,...fields});
      const job=action==='frame.previs.generate'||action==='frame.previs.resume';
      const result=job?await trackJob({projectId,station:'video',targetId:segmentId,key:'previs:'+segmentId,title:'白模与视频提示词'},call):await call();
      if(action==='frame.previs.adopt'){await onUpdated();closed()}
      return result;
    }catch(error){fail(error,()=>run(action,fields))}finally{acting=false;host.inert=false;if(d.open)refresh().catch(fail)}
  }
  d.querySelector('.exit').onclick=closed;owner.addEventListener('close',closed,{once:true});
  d.onclose=()=>{reading++;clearTimeout(timer);owner.removeEventListener('close',closed);dispose?.();d.remove()};
  d.showModal();refresh().catch(fail);
}
