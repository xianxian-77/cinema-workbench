import {PlanChoice} from '../app/PlanChoice';
import {useEffect,useRef,useState} from 'react';
import {ArrowRight,RectangleHorizontal,RectangleVertical} from 'lucide-react';
import type {AutomationPolicy,ProductionProject} from '../../shared/production-types';
import {validCanvasSize} from '../../shared/project-format';
import {AutomationPolicyFields} from '../production/AutomationPolicyFields';
import type {Action} from '../production/shared';
import {finishProjectSetup} from './creation-flow';
import {AUTOMATION_SUBMISSION_LIMIT,AUTOMATION_RETRY_LIMIT} from '../../shared/frame-automation-budget';

export function ProjectFirstSetup({project,act,busy,onDirty}:{project:ProductionProject;act:Action;busy:boolean;onDirty:(dirty:boolean)=>void}){
  const canvas=project.canvasSize||{width:1920,height:1080};
  const [long,setLong]=useState(String(Math.max(canvas.width,canvas.height))),[short,setShort]=useState(String(Math.min(canvas.width,canvas.height)));
  const [vertical,setVertical]=useState(canvas.height>canvas.width),[policy,setPolicy]=useState<AutomationPolicy>(project.frameProductionPolicy||{mode:'manual',maxSubmissions:20,maxRetries:1});
  const [submitting,setSubmitting]=useState(false),[message,setMessage]=useState(''),lock=useRef(false);
  const width=Number(vertical?short:long),height=Number(vertical?long:short),valid=validCanvasSize({width,height})&&Number(long)>Number(short);
  const changed=width!==canvas.width||height!==canvas.height||policy.mode!==(project.frameProductionPolicy?.mode||'manual')||policy.maxSubmissions!==(project.frameProductionPolicy?.maxSubmissions??20)||policy.maxRetries!==(project.frameProductionPolicy?.maxRetries??1);
  useEffect(()=>{onDirty(changed&&!submitting);return()=>onDirty(false);},[changed,submitting,onDirty]);
  return <form className="first-setup" onSubmit={async e=>{e.preventDefault();if(lock.current||busy||!valid)return;lock.current=true;setSubmitting(true);setMessage('');try{if(!await finishProjectSetup(project,width,height,policy,act))setMessage('未能进入制作，项目与设置已保留，可重试。');}catch(error){setMessage(String(error));}finally{lock.current=false;setSubmitting(false);}}}>
    <header><span className="script-window-dots" aria-hidden="true"><i/><i/><i/></span><h2>制作设置</h2></header>
    <fieldset disabled={busy||submitting} className="first-setup-fields"><legend className="sr-only">制作设置</legend>
      <div className="setup-format"><div className="setup-canvas" aria-hidden="true"><i style={{aspectRatio:valid?width/height:16/9,width:vertical?'auto':'80%',height:vertical?'77%':'auto',maxHeight:'82%'}}/></div>
      <div><h3>画幅</h3><div className="setup-pixels"><label>长边<input aria-label="长边像素" type="number" min="64" max="8192" step="2" required value={long} onChange={e=>setLong(e.target.value)}/></label><label>短边<input aria-label="短边像素" type="number" min="64" max="8192" step="2" required value={short} onChange={e=>setShort(e.target.value)}/></label><small>px</small></div>
      <div className="setup-orientation">{[false,true].map(v=><PlanChoice type="button" key={String(v)} active={v===vertical} onClick={()=>setVertical(v)}>{v?<RectangleVertical size={17}/>:<RectangleHorizontal size={17}/>} {v?'竖屏':'横屏'}</PlanChoice>)}</div></div></div>
      {!valid&&<p role="alert">长边须大于短边，两边均为 64–8192 的偶数像素。</p>}
      <AutomationPolicyFields value={policy} onChange={setPolicy}/>
    </fieldset>
    <footer>{message&&<small role="alert">{message}</small>}<button className="script-primary" disabled={busy||submitting||!valid||!Number.isSafeInteger(policy.maxSubmissions)||policy.maxSubmissions<1||policy.maxSubmissions>AUTOMATION_SUBMISSION_LIMIT||!Number.isSafeInteger(policy.maxRetries)||policy.maxRetries<0||policy.maxRetries>AUTOMATION_RETRY_LIMIT}>{submitting?'正在准备…':policy.mode==='draft-auto'?'开始自动制作':'进入制作'}<ArrowRight size={16}/></button></footer>
  </form>;
}
