import {useEffect,useState} from 'react';
import type {ProductionProject,ProjectAspectRatio} from '../../shared/production-types';
import {projectAspectRatio,projectFormat,projectFormats,projectAspectRatios} from '../../shared/project-format';
import {ScriptDialog} from './frame/ScriptDialog';
import {Button,stamp} from './shared';

export function ProjectFormatDialog({project,busy,error,onClose,onSave,onDirty,onTasks}:{project:ProductionProject;busy:boolean;error?:string;onClose:()=>void;onSave:(ratio:ProjectAspectRatio)=>Promise<unknown>;onDirty:(dirty:boolean)=>void;onTasks:()=>void}) {
  const current=projectAspectRatio(project),format=projectFormat(project);
  const [ratio,setRatio]=useState<ProjectAspectRatio>(current);
  const [saving,setSaving]=useState(false);
  const changed=ratio!==current;
  useEffect(()=>{onDirty(changed);return()=>onDirty(false);},[changed,onDirty]);
  return <ScriptDialog title="画幅版本" busy={busy||saving} onClose={onClose} footer={<Button primary disabled={busy||saving||!changed} onClick={async()=>{setSaving(true);try{if(await onSave(ratio))onClose();}finally{setSaving(false);}}}>创建新画幅版本</Button>}>
    <p>当前画幅：{format.label} {current} · {format.width} × {format.height}</p>
    <label className="frame-field"><span>后续制作画幅</span><select aria-label="后续制作画幅" disabled={busy||saving} value={ratio} onChange={event=>setRatio(event.target.value as ProjectAspectRatio)}>{!projectAspectRatios.some(value=>value===current)&&<option value={current} disabled>历史画幅 {current}</option>}{projectAspectRatios.map(value=><option key={value} value={value}>{projectFormats[value].label} {value}</option>)}</select></label>
    <p>新版本用于整部作品及全部分集的后续制作。旧图片、视频、剪辑和任务历史保留原尺寸；已有图片可继续作为参考。相关方案、视频与导出需按新版本重新核对，切换不会自动提交生成。</p>
    <p>若有进行中或结果待核对的任务，请先到任务中心处理原请求。</p><Button disabled={saving} onClick={onTasks}>查看任务中心</Button>
    {error&&<p role="alert">{error}</p>}
    {!!project.formatVersions?.length&&<details><summary>画幅历史 · {project.formatVersions.length} 个版本</summary>{project.formatVersions.map(version=><p key={version.id}>{version.id===project.formatVersionId?'当前 · ':''}{version.aspectRatio} · {version.width} × {version.height} · {stamp(version.createdAt)}</p>)}</details>}
  </ScriptDialog>;
}
