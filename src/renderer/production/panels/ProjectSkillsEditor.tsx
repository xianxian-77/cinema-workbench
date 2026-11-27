import type {ProductionAction} from '../../../shared/production-commands';
import {useEffect,useState} from 'react';
import type {ProjectSkillBinding, ProductionProject} from '../../../shared/production-types';
import type {SkillRecord} from '../../../shared/types';
import {Button} from '../shared';

export function ProjectSkillsEditor({project, skills, busy, act, formId, onValidity}: {project:ProductionProject; skills:SkillRecord[]; busy:string; act:(action:ProductionAction,payload:Record<string,unknown>)=>Promise<unknown>;formId?:string;onValidity?:(valid:boolean)=>void}) {
  const [selected,setSelected]=useState<Record<string,ProjectSkillBinding['role']>>(()=>Object.fromEntries(project.skillBindings?.map(row=>[row.id,row.role]) || (project.skillId?[[project.skillId,'project-style']]:[])));
  const [allowDraft,setAllowDraft]=useState(false);
  const chosen=skills.filter(skill=>selected[skill.id]);
  const pending=chosen.some(skill=>skill.quality.human!=='approved');
  const primary=chosen.filter(skill=>selected[skill.id]==='project-style').length;
  const valid=!!chosen.length&&primary===1&&(!pending||allowDraft);
  useEffect(()=>{onValidity?.(valid);return()=>onValidity?.(false);},[valid,onValidity]);
  const apply=()=>valid&&!busy?act('skills.bindMany',{projectId:project.id,skills:chosen.map(skill=>({id:skill.id,version:skill.version,role:selected[skill.id]})),allowUnreviewed:allowDraft}):undefined;
  const fields=<form id={formId} onSubmit={event=>{event.preventDefault();void apply();}}>
    {skills.map(skill=><div key={skill.id} className="production-note">
      <label><input type="checkbox" checked={!!selected[skill.id]} onChange={event=>setSelected(previous=>{const next={...previous};if(event.target.checked)next[skill.id]='visual-reference';else delete next[skill.id];return next;})}/>{skill.title} · v{skill.version}</label>
      {selected[skill.id] && <label>规则职责<select aria-label={`${skill.title} 的规则职责`} value={selected[skill.id]} onChange={event=>setSelected({...selected,[skill.id]:event.target.value as ProjectSkillBinding['role']})}>
        <option value="project-style">项目主风格</option><option value="visual-reference">补充视觉证据</option><option value="asset-method">资产一致性方法</option>
      </select></label>}
      <p>行为{skill.quality.behavior==='passed'?'已通过':skill.quality.behavior==='failed'?'未通过':'未验证'} · {skill.quality.human==='approved'?'已复核':'待人工复核'}</p>
    </div>)}
    {pending && <label><input type="checkbox" checked={allowDraft} onChange={event=>setAllowDraft(event.target.checked)}/>使用上述待复核版本作为项目草稿规则，保留原验证状态</label>}
    {primary!==1 && <p>需要且只能选择一个项目主风格。</p>}
    {!formId&&<Button disabled={!!busy||!valid} onClick={()=>void apply()}>应用这 {chosen.length} 个 Skill 到项目</Button>}
  </form>;
  return formId?<section className="project-skills-editor">{fields}</section>:<details className="production-reference-record project-skills-editor"><summary>组合多个 Skill · 已应用 {project.skillBindings?.length || (project.skillId?1:0)} 个</summary>{fields}</details>;
}
