import type {ProductionAction} from '../../../shared/production-commands';
import {useEffect,useId,useRef,useState} from 'react';
import {Check} from 'lucide-react';
import type {SkillRecord} from '../../../shared/types';
import {useWorkbench} from '../../production/use-workbench';
import {call} from '../../production/shared';
import {ProjectSkillsEditor} from '../../production/panels/ProjectSkillsEditor';
import {ScriptDialog} from '../../production/frame/ScriptDialog';
import {PlanChoice} from '../../app/PlanChoice';

export function BindStyleDialog({asset,skills,onClose,onBound}:{asset:SkillRecord;skills:SkillRecord[];onClose:()=>void;onBound:(message:string)=>void}){
  const workbench=useWorkbench(true);
  const [id,setId]=useState(''),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const [mode,setMode]=useState<'single'|'combined'>('single'),[combinedValid,setCombinedValid]=useState(false);
  const formId=useId();
  const submitting=useRef(false);
  const projects=workbench.value?.projects.filter(project=>!project.parentProjectId)||[];
  const selected=workbench.value?.selectedProject;
  const project=selected?.id===id?selected:undefined;
  const bound=project?.skillId===asset.id && project?.skillVersion===asset.version;
  const {select}=workbench;
  useEffect(()=>{if(!id && projects.length===1)setId(projects[0].id);},[id,projects]);
  useEffect(()=>{
    if(!id)return;
    let current=true;
    setError('');
    void select(id).catch(e=>{if(current)setError(String(e));});
    return ()=>{current=false;};
  },[id,select]);
  const apply=async(action:ProductionAction,payload:Record<string,unknown>)=>{
    if(submitting.current||!project)return;
    submitting.current=true;setBusy(action);setError('');
    try{
      await call(action,payload);
      onBound('已保存「'+project.title+'」的风格绑定。');onClose();
      return true;
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{submitting.current=false;setBusy('');}
  };
  return <ScriptDialog title="绑定项目" onClose={onClose} busy={!!busy} footer={<button type={mode==='combined'?'submit':'button'} form={mode==='combined'?formId:undefined} className="script-primary"
    disabled={!project||!!busy||(mode==='combined'?!combinedValid:bound||asset.quality.human!=='approved')}
    onClick={mode==='single'?()=>void apply('skills.bind',{projectId:id,skillId:asset.id,expectedVersion:asset.version}):undefined}><Check size={15}/>{mode==='single'&&bound?'已绑定':'保存绑定'}</button>}>
    <div className="style-bind-form"><strong>{asset.title} <small>v{asset.version.replace(/^v/,'')}</small></strong>
      <label>项目<select aria-label="绑定到项目" value={id} disabled={!!busy} onChange={e=>setId(e.target.value)}>
        <option value="">选择项目</option>{projects.map(row=><option value={row.id} key={row.id}>{row.title}</option>)}</select></label>
      {workbench.value && !projects.length && <p>先创建一个项目，即可绑定风格。</p>}
      {project&&<p>当前绑定　{project.skillName || (project.skillId?skills.find(s=>s.id===project.skillId)?.title:'未绑定')}{project.skillVersion?' · v'+project.skillVersion:''}</p>}
      <div className="frame-version-tabs" role="group" aria-label="绑定方式"><PlanChoice active={mode==='single'} disabled={!!busy} onClick={()=>setMode('single')}>单一风格</PlanChoice><PlanChoice active={mode==='combined'} disabled={!!busy} onClick={()=>setMode('combined')}>组合规则</PlanChoice></div>
      {mode==='single'&&asset.quality.human!=='approved'&&<p>此版本需复核后才能作为单一风格绑定。</p>}
      {project&&<div hidden={mode!=='combined'}><ProjectSkillsEditor key={project.id+':'+project.skillHash} project={project} skills={skills} busy={busy} act={apply} formId={formId} onValidity={setCombinedValid}/></div>}
      {(error||workbench.error)&&<p role="alert" className="script-feedback">{error||workbench.error}</p>}
    </div>
  </ScriptDialog>;
}
