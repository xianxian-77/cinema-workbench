import {useEffect} from 'react';
import {appendFlight} from './append-flight';

type Origin={button:HTMLButtonElement;at:number;used:boolean};
let origin:Origin|undefined;
const active=new Set<AbortController>();
/** Targets are existing output surfaces. A request animation never invents a result. */
export function generationDestination(action:string){
  if(action==='shots.refine')return '.comparison .action .reading-block';
  if(action==='frame.script.breakdown')return '.shot-versions,.shot-review,.shot-document-heading';
  if(/^(frame\.script\.(generate|revise)|scripts\.generate)$/.test(action))return '.script-candidate-tabs,.script-paper-bar';
  if(action==='frame.program.rewritePrompts'||action==='frame.program.addAudio')return '.frame-prompt-editor,.frame-version-tabs';
  if(action==='frame.asset.plan')return '.asset-prompt textarea';
  if(action==='frame.previs.generate')return '.frame-previs-preview,.frame-previs .frame-history,.frame-previs h3';
  if(/^(frame\.(program|segment)\.generate)$/.test(action))return '.frame-prompt-editor,.frame-version-tabs,.frame-main h2';
  if(/^(frame\.video\.generate|videos\.generate)$/.test(action))return '.frame-video-preview,.production-video-frame';
  if(/^(frame\.asset\.generate|assets\.generate|tasks\.batch|tasks\.retry|frame\.atmosphere\.prepare)$/.test(action))return '.asset-version-strip,.frame-editor-preview,.frame-image-button,.production-asset-image,.frame-asset-grid,.production-assets-workbench';
  if(action==='edits.brief')return 'textarea[aria-label="剪辑要求"]';
  if(action==='生成验证提示词')return '.trial-prompt-editor textarea';
  return '';
}
export function useGenerationFlight(){
  useEffect(()=>{
    const click=(event:MouseEvent)=>{
      origin=undefined;
      const button=event.target instanceof Element?event.target.closest<HTMLButtonElement>('button'):null;
      if(!button||button.disabled||button.hasAttribute('data-local-generation'))return;
      if(button.closest('.app-nav-primary,.app-nav-secondary')||button.hasAttribute('data-open-project')){active.forEach(controller=>controller.abort());return;}
      const label=button.getAttribute('aria-label')||button.textContent||'';
      if(/追加/.test(label)||!/(生成|拆解|规划|编写|设计|重写|补齐|按当前风格重试)/.test(label))return;
      origin={button,at:Date.now(),used:false};
    };
    document.addEventListener('click',click,true);
    return()=>{document.removeEventListener('click',click,true);origin=undefined;active.forEach(controller=>controller.abort());active.clear();};
  },[]);
}
export function startGenerationFlight(action:string,count=3){
  const ticket=origin,selector=generationDestination(action);
  if(!selector||!ticket||ticket.used||Date.now()-ticket.at>30000||!ticket.button.isConnected)return async(_success:boolean)=>{};
  ticket.used=true;
  const source=ticket.button;
  const local=source.closest('.asset-editor,.frame-asset-card,.production-video-card,.frame-panel,.frame-previs,.trial-grid,.openfilm-panel');
  const visible=(root:ParentNode|null)=>Array.from(root?.querySelectorAll<HTMLElement>(selector)||[]).find(el=>el.getClientRects().length>0);
  const target=visible(local)||visible(document);
  if(!target)return async(_success:boolean)=>{};
  const controller=new AbortController();active.add(controller);
  controller.signal.addEventListener('abort',()=>active.delete(controller),{once:true});
  const finish=appendFlight(source,target,action==='shots.refine'?1:Math.min(3,count||3),controller.signal,'regeneration-flight');
  // Long-running jobs hand off to the existing waiting UI; these sheets are only a submission cue.
  const timer=setTimeout(()=>controller.abort(),1800);
  return async(success:boolean)=>{try{await finish([],success);}finally{clearTimeout(timer);controller.abort();}};
}
