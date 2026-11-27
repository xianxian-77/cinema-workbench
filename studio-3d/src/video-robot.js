import {closePage} from './page-close.js';
import {invoke} from './production-link.js';
let load;
function feedbackUI(){
  if(load)return load;
  const css=document.createElement('link');css.rel='stylesheet';css.href='video-feedback.min.css';
  const script=document.createElement('script');script.src='video-feedback.min.js';
  load=Promise.all([css,script].map(node=>new Promise((resolve,reject)=>{
    node.onload=resolve;node.onerror=reject;document.head.append(node);
  }))).then(()=>window.InkVideoFeedback).catch(()=>{
    load=null;css.remove();script.remove();throw Error('复看面板加载失败，请重新打开。');
  });
  return load;
}
export function videoRobot(monitor,pid,take,onRetake,versionLabel=''){
  const button=document.createElement('button');button.className='video-robot';button.type='button';
  button.title=take?'和 Codex 复看这版视频':'成片后可用 Codex 复看';button.setAttribute('aria-label','Codex 视频复看');
  button.innerHTML='<svg viewBox="0 0 20 18" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M9 0h3v2h-1v2h6v2h2v7h-2v2h-4v2H7v-2H3v-2H1V6h2V4h6zm-5 6v7h12V6zm2 2h2v2H6zm6 0h2v2h-2zm-4 3h4v1H8z"/></svg> Codex';
  button.disabled=!pid||!take?.frame||take.status!=='completed'||!take.filePath;
  monitor.querySelector('h3').append(button);
  button.onclick=async()=>{
    const owner=button.closest('dialog'),d=document.createElement('dialog');
    d.className='video-feedback-window';d.setAttribute('aria-label','Codex 视频复看');d.innerHTML='<header><strong>Codex · 视频复看</strong><span class="review-version"></span><button type="button" aria-label="关闭视频复看">×</button></header><section class="feedback-mount" aria-label="复看内容"><p role="status">正在读取视频…</p></section>';
    d.querySelector('.review-version').textContent=versionLabel;
    document.body.append(d);let unmount;const close=()=>d.close();owner.addEventListener('close',close,{once:true});d.querySelector('button').onclick=close;
    d.onclose=()=>{owner.removeEventListener('close',close);unmount?.();d.remove();if(button.isConnected)button.focus({preventScroll:true})};
    d.showModal();const mount=d.querySelector('.feedback-mount');
    try{
      const [ui,state]=await Promise.all([feedbackUI(),invoke('workbench.project',{projectId:pid})]);
      if(!d.open)return;
      if(state.selectedProject?.id!==pid||!state.tasks.some(t=>t.id===take.id&&t.projectId===pid))throw Error('这版成片已不可用。');
      async function openResult(projectId,stage,focus){
        if(projectId!==pid)return;
        const station=focus?.kind==='asset'?'assets':focus?.kind==='breakdown'?'shots':focus?.kind==='frame-prompt'?'prompts':focus?.kind==='script'?'script':stage===4?'edit':'video';
        const task=state.tasks.find(t=>t.id===focus?.taskId||t.id===focus?.id);
        d.close();if(!await closePage(owner))return;
        window.dispatchEvent(new CustomEvent('studio:task-view',{detail:{projectId,station,targetId:task?.targetId||focus?.id,id:task?.id,revisionId:focus?.revisionId}}));
        window.dispatchEvent(new CustomEvent('studio:visit',{detail:station}));
      }
      mount.replaceChildren();unmount=ui.mount(mount,state.selectedProject,state.tasks,take.id,onRetake,openResult);
    }catch(e){if(d.open)mount.textContent=e.message}
  };
}
