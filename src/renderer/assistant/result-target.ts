import type {FramePrevisTask} from '../../shared/frame-previs';
import type {AssistantChatReference} from '../../shared/assistant-conversations';
import type {ProductionProject,ProductionTask} from '../../shared/production-types';
import {segmentTasks} from '../production/frame/model';

export type OutputGroup='剧本'|'分场'|'镜头'|'资产'|'视频提示词'|'白模'|'九宫格'|'视频';
export type OutputCitation={key:string;category:OutputGroup;title:string;identity:string;excerpt?:string;image?:string;assetKind?:'角色'|'场景'|'道具'|'氛围图'|'参考图';reference?:AssistantChatReference;sourceFile?:string};
export function projectOutputs(project:ProductionProject,tasks:ProductionTask[],previsTasks:FramePrevisTask[]=[]):OutputCitation[]{
  if(project.archivedAt)return [];
  const outputs:OutputCitation[]=[];
  if(project.script)outputs.push({key:'script:current',category:'剧本',title:'当前剧本',identity:'项目唯一当前正文',excerpt:project.script});
  for(const asset of project.assets)for(const r of [...asset.revisions].reverse()){
    if(!r.imagePath)continue;
    const title=asset.name+' · v'+r.number;
    outputs.push({key:'asset:'+asset.id+':'+r.id,category:'资产',assetKind:asset.purpose==='atmosphere'?'氛围图':({character:'角色',scene:'场景',prop:'道具'} as const)[asset.kind],title,identity:'资产 '+asset.id+'，图片版本 '+r.id,image:r.imagePath,sourceFile:r.imagePath,reference:{kind:'asset',id:asset.id,revisionId:r.id,label:title}});
  }
  for(const r of project.frame?.creativeReferences||[])if(r.imagePath)outputs.push({key:'ref:'+r.id,category:'资产',assetKind:'参考图',title:r.name,identity:'上传的参考图 '+r.id,image:r.imagePath,sourceFile:r.imagePath});
  for(const shot of project.shots){const title='镜头 '+shot.order+' · '+shot.title;outputs.push({key:'shot:'+shot.id,category:'镜头',title,identity:'镜头 ID '+shot.id,excerpt:[shot.scriptSegment,shot.action||shot.prompt,shot.dialogue,shot.scene,shot.timeOfDay,shot.shotSize,shot.cameraAngle,shot.cameraMovement,shot.sound?.join("；")].filter(Boolean).join('\n'),reference:{kind:'shot',id:shot.id,label:title}});}
  for(const candidate of project.frame?.breakdownCandidates||[])outputs.push({key:'breakdown:'+candidate.id,category:candidate.stageSheet?'分场':'镜头',title:candidate.title+' · '+(candidate.id===project.frame?.selectedBreakdownId?'已采用方案':'拆解方案'),identity:'分场候选 '+candidate.id,excerpt:candidate.stageSheet?.stages.map(stage=>[stage.name,stage.event,stage.visual,stage.performance].join('\n')).join('\n\n')??candidate.output.shots.map(shot=>shot.id+' '+shot.visual).join('\n')});
  for(const p of [...project.frame?.programs||[]].reverse())for(const seg of p.segments){
    if(seg.prompt?.trim())outputs.push({key:'plan:'+p.id+':'+seg.id,category:'视频提示词',title:seg.title+' · 方案 v'+p.revision,identity:'制作方案 '+p.id+'，片段 '+seg.id,excerpt:seg.prompt});
  }
  const seenPrevis=new Set<string>();
  for(const task of previsTasks){
    if(task.projectId!==project.id||!['review','completed'].includes(task.status)||!task.videoPath&&!task.blendPath)continue;
    const segment=project.frame?.programs.find(p=>p.id===task.programId)?.segments.find(s=>s.id===task.segmentId);
    seenPrevis.add(task.id);outputs.push({key:'previs:'+task.id,category:'白模',title:(segment?.title||'白模预演')+' · v'+task.revision,identity:'白模任务 '+task.id+'，制作方案 '+task.programId+'，片段 '+task.segmentId+'，工程 '+(task.blendPath||'未记录'),excerpt:task.prompt||task.notes,image:task.previewPaths?.[0]});
  }
  for(const p of project.frame?.programs||[])for(const seg of p.segments){const b=seg.previs;if(b&&!seenPrevis.has(b.taskId)){seenPrevis.add(b.taskId);outputs.push({key:'previs:'+b.taskId,category:'白模',title:seg.title+' · v'+b.revision,identity:'白模任务 '+b.taskId+'，制作方案 '+p.id+'，片段 '+seg.id+'，工程 '+b.blendPath,excerpt:b.originalPrompt});}}
  const projectTasks=tasks.filter(t=>t.projectId===project.id);
  const versions=new Map<string,number>();
  for(const t of projectTasks)if(t.status==='completed'&&t.kind!=='image'&&t.filePath){
    const shot=project.shots.find(s=>s.id===t.targetId);
    const programs=project.frame?.programs||[];
    const sourceProgram=programs.find(p=>p.id===t.frame?.programId);
    const seg=(sourceProgram?.segments||programs.flatMap(p=>p.segments)).find(s=>s.id===t.targetId);
    const exactSegment=t.kind==='video'&&t.targetType==='segment'&&t.frame?.segmentId===t.targetId;
    let name=t.kind==='export'?'成片':shot?'镜头 '+shot.order+' · '+shot.title:seg?.title||'视频片段';
    if(exactSegment){
      if(!versions.has(t.id)){
        const history=segmentTasks(projectTasks,t.targetId);
        history.forEach((task,i)=>versions.set(task.id,history.length-i));
      }
      name=(seg?.title||'视频片段')+' · 视频版本 '+versions.get(t.id);
    }
    outputs.push({key:'video:'+t.id,category:'视频',title:name,identity:'已完成任务 '+t.id+'，目标 '+t.targetId,excerpt:t.createdAt,
      ...(exactSegment?{reference:{kind:'video',id:t.targetId,revisionId:t.id,label:name} as const}:{})});
  }
  return outputs;
}
/** A mixed selection remains a discussion of all cited outputs; it does not silently designate one video for editing. */
export function messageReference(citations: OutputCitation[], playing: {segmentId:string;taskId:string;label:string}|null): AssistantChatReference|undefined {
  if (!citations.length) return playing ? {kind:'video',id:playing.segmentId,revisionId:playing.taskId,label:playing.label} : undefined;
  const first=citations[0].reference;
  return first?.kind==='video' && citations.length>1 ? undefined : first;
}
export function citationRequest(input:string,citations:OutputCitation[]):string{
  if(!citations.length)return input;
  const labels=citations.map(c=>c.title).join('、');
  return input+'\n\n〔引用产出〕'+labels+'\n'+citations.map((c,i)=>'引用 '+(i+1)+'：'+c.category+'「'+c.title+'」，'+c.identity+(c.excerpt?'\n引用正文：\n'+c.excerpt:'')).join('\n')+
    '\n请按用户本轮意图区分讨论和修改。用户指定修改哪一件就只改哪一件，其他引用均作参照。不凭引用的顺序推断修改目标；目标不清时先讨论。保留原版本；严格检查当前可用工具是否支持引用版本作为修改基线。白模和历史提示词若不能从引用版本分支，说明限制并仅作讨论，不得默默改用最新版，也不要调用不存在的工具。剧本改稿追加候选并继承排除要求。上传参考图是原始素材，不覆盖。不要代为采用、重做下游或声称改变了已经提交的任务。';
}
