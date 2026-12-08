import {activeProjectId,getProject,invoke} from './production-link.js';
import {nativeAssetEntries} from './native-assets.js';

export function nativeSegmentRows(program){
  const segments=program?.segments||[];
  return {
    shots:segments.map(s=>({id:s.id,scene:s.title,duration:s.duration,sourceShotIds:s.sourceShotIds,adoptedTaskId:s.adoptedTaskId})),
    records:segments.map((s,i)=>({text:s.prompt,mode:i===0?'independent':s.continuityMode||'previous',refs:[...s.referenceAssetIds]})),
  };
}

export async function nativeShotPlan(){
  const projectId=activeProjectId();
  if(!projectId)throw Error('请先选择制片项目。');
  const [{selectedProject:project,tasks=[]},state]=await Promise.all([
    invoke('workbench.project',{projectId}),invoke('frame.state',{projectId}),
  ]);
  if(!project||project.id!==projectId||project.archivedAt)throw Error('项目不可用，请重新选择。');
  if(!project.frame)throw Object.assign(Error('此项目使用旧制作流程。'),{legacyId:projectId});
  const program=state.program,{shots,records}=nativeSegmentRows(program);
  const boundIds=new Set(records.flatMap(record=>record.refs));
  const assets=await nativeAssetEntries(project,{video:true,boundIds});
  const videoTasks=tasks.filter(task=>task.kind==='video'&&task.targetType==='segment');
  // The backend versions the entire program on a single prompt edit. Keep local
  // media/history attached to the same ordered segment identities across revisions.
  const scope=JSON.stringify([projectId,shots.map(s=>s.id)]);
  return {project,projectId,program,shots,assets,records,scope,state,videoTasks,error:'',demo:false};
}

// Reuse only media the user already adopted. Every input is rechecked by its owner handler.
export async function startProductionPlan(plan,resumeId,referenceAssetIds,schemeSettings){
  const project=await getProject(),projectId=project.id;
  if(projectId!==plan.projectId)throw Error('项目已切换，请重新打开分镜架。');
  const state=await invoke('frame.state',{projectId});
  const blocked=(station,message)=>Object.assign(Error(message),{station});
  if(!project.script?.trim())throw blocked('script','请先在剧本工位保存当前正文。');
  const selected=project.frame.breakdownCandidates?.find(candidate=>candidate.id===project.frame.selectedBreakdownId);
  if(!state.breakdownAvailable||!selected?.stageSheet&&!project.shots.length)throw blocked('shots','请先在分场工位采用当前剧本的分场。');
  try{return await invoke(resumeId?'frame.program.resume':'frame.program.generate',resumeId?{projectId,id:resumeId}:{projectId,schemeSettings,...(referenceAssetIds?{referenceAssetIds}:{})})}
  catch(e){if(!resumeId&&/请选择.*张已采用的资产图片/.test(e.message))throw Object.assign(e,{chooseRefs:true});if(/当前镜头内容或拆解来源/.test(e.message))throw blocked('shots',e.message);if(/参考资产不属于|选定的图片缺失|图片版本缺失|固定图片/.test(e.message))throw blocked('assets',e.message);throw e}
}

export async function saveNativeShots(plan,changed,records){
  for(const i of Array.from(changed)){
    const shot=plan.shots[i],record=records[i],program=plan.program;
    const referenceRevisionIds={};
    for(const id of record.refs){
      const selected=plan.assets.find(a=>a.id===id)?.active;
      const revision=record.refreshReferences?selected:undefined;
      if(revision)referenceRevisionIds[id]=revision;
    }
    const next=await invoke('frame.segment.save',{projectId:plan.projectId,programId:program.id,expectedRevision:program.revision,
      segmentId:shot.id,patch:{...(record.text!==program.segments[i].prompt?{prompt:record.text}:{}),continuityMode:record.mode,referenceAssetIds:record.refs},referenceRevisionIds});
    plan.program=next.program;delete record.refreshReferences;changed.delete(i);
  }
}

export async function generateSegment(plan,i){
  const segment=plan.shots[i],target={projectId:plan.projectId,programId:plan.program.id,expectedRevision:plan.program.revision,segmentId:segment.id};
  return invoke('frame.video.generate',{...target,regenerate:!!segment.adoptedTaskId});
}
