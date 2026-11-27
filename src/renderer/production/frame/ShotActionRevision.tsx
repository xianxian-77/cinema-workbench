import {useRef,useState} from 'react';
import {ArrowRight,Clock3} from 'lucide-react';
import {useDirty,useProductionActions,useProductionData} from '../shared';
import {ScriptDialog} from './ScriptDialog';
import type {DeskShot} from './ShotDesk';

function ShotRobot(){
  return <svg className="shot-revision-robot" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <g className="shot-robot-head"><path d="M19 10V6l5-2"/><circle cx="25" cy="4" r="2" fill="#ffdb68"/><rect x="8" y="10" width="24" height="18" rx="5" fill="#fff7eb"/><path d="M5 16v7m30-7v7"/><rect x="12" y="14" width="16" height="9" rx="2" fill="#43353d"/><path d="M16 17v3m8-3v3" stroke="#75d2be" strokeWidth="2"/><path d="M18 25h4"/></g>
    <path d="M13 28h14v7H13z" fill="#51cdbc"/><path d="m12 30-5 3m20-3 5-3M16 35v2m8-2v2"/>
  </svg>;
}

/** Drafts belong to a concrete adopted shot, never to a candidate's display index. */
export function useShotActionRevision(available:boolean){
  const {project}=useProductionData(),{act,busy}=useProductionActions();
  const [target,setTarget]=useState<{projectId:string;shotId:string}|null>(null);
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const [errors,setErrors]=useState<Record<string,string>>({});
  const [pending,setPending]=useState('');
  const [completed,setCompleted]=useState('');
  const submitting=useRef(false);
  const keyOf=(id:string)=>`${project.id}:${id}`;
  const shot=target?.projectId===project.id?project.shots.find(item=>item.id===target.shotId):undefined;
  const key=shot?keyOf(shot.id):'';
  const instruction=drafts[key]||'';
  const count=[...instruction].length;
  const working=!!key&&pending===key;
  useDirty('frame-shot-action-requirements',project.shots.some(item=>!!drafts[keyOf(item.id)]?.trim()));
  const submit=async()=>{
    if(!shot||!available||submitting.current||busy||!instruction.trim()||count>5000)return;
    submitting.current=true;setPending(key);setCompleted('');setErrors(items=>({...items,[key]:''}));
    try{
      const result=await act('shots.refine',{projectId:project.id,shotId:shot.id,instruction,scope:'action'});
      if(result){
        setDrafts(items=>({...items,[key]:''}));setCompleted(key);
        setTarget(current=>current?.projectId===project.id&&current.shotId===shot.id?null:current);
      }else setErrors(items=>({...items,[key]:'本镜未能生成，修改要求已保留，可以重试。'}));
    }catch{
      setErrors(items=>({...items,[key]:'本镜未能生成，修改要求已保留，可以重试。'}));
    }finally{submitting.current=false;setPending('');}
  };
  const control=(row:DeskShot)=>{
    const id=keyOf(row.id),running=pending===id;
    return <div className="shot-action-tools"><button type="button" className="shot-refine-trigger" aria-label="修改当前镜头" aria-busy={running} data-complete={completed===id||undefined} disabled={!available||!!busy||!!pending} title={!available?'采用当前方案后可修改本镜':running?'正在生成本镜':'修改当前镜头'} onClick={()=>setTarget({projectId:project.id,shotId:row.id})}><ShotRobot/><span className="shot-refine-mark" aria-hidden="true">{completed===id?<svg viewBox="0 0 16 16"><path d="m3 8 3 3 7-7"/></svg>:<svg viewBox="0 0 16 16"><path d="M12.5 6A5 5 0 1 0 13 10M13 2v4H9"/></svg>}</span></button>{running&&<span role="status" className="shot-refine-status">本镜生成中</span>}{completed===id&&<span className="shot-refine-announcement" role="status">本镜已更新</span>}</div>;
  };
  const dialog=shot&&<ScriptDialog title="修改当前镜头" className="shot-action-dialog" showCancel={!working} onClose={()=>setTarget(null)} footer={<button type="button" className="script-primary" disabled={working||!!busy||!available||!instruction.trim()||count>5000} onClick={()=>void submit()}><ShotRobot/>{working?'正在生成本镜':'重新生成本镜'}<ArrowRight size={16}/></button>}>
    <section className="shot-revision-current"><header><strong>镜头 {String(project.shots.indexOf(shot)+1).padStart(2,'0')}</strong><span><Clock3 size={13}/>{shot.duration} 秒</span></header><p tabIndex={0}>{shot.action||shot.prompt}</p></section>
    <label className="shot-revision-note"><span>修改要求<ShotRobot/></span><textarea autoFocus aria-label="镜头修改要求" aria-invalid={count>5000||undefined} disabled={working} value={instruction} onChange={event=>setDrafts(items=>({...items,[key]:event.target.value}))} placeholder="例如：让红虫先停一下，再用身体顶开纸边…" rows={5}/><small data-over-limit={count>5000||undefined}>{count} / 5000</small></label>
    {!available&&<p className="script-feedback" role="alert">当前方案已变化，请回到当前采用镜头后重试。</p>}
    {errors[key]&&<p className="script-feedback" role="alert">{errors[key]}</p>}
    {working&&<p className="shot-revision-wait" role="status"><ShotRobot/>正在生成本镜</p>}
  </ScriptDialog>;
  return {control,dialog};
}
