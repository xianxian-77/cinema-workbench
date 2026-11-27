export const clipFiles=(tasks,segment)=>tasks.filter(t=>t.kind==='video'&&t.targetType==='segment'&&t.targetId===segment.id&&t.status==='completed'&&t.filePath)
  .sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt));
export function selectedClip(versions,choice,adopted){
  return versions.find(t=>t.id===choice)||versions.find(t=>t.id===adopted)||versions.at(-1);
}
export function cutScope(plan){
  return plan.projectId?JSON.stringify([plan.projectId,plan.program?.id??null]):plan.scope;
}
export function legacyCutBelongsToPlan(plan,draft){
  if(!plan.program?.id||!draft?.clips?.length)return false;
  const tasks=new Map(plan.videoTasks.map(task=>[task.id,task]));
  return draft.clips.every(clip=>{
    const task=tasks.get(clip.take);
    return task?.projectId===plan.projectId&&task.frame?.programId===plan.program.id&&task.targetId===(clip.segmentId??plan.program.segments[clip.shot]?.id);
  });
}
export function adoptedCutSources(plan){
  const ready=new Set(plan.state?.readySegmentIds||[]);
  const tasks=new Map(plan.videoTasks.map(task=>[task.id,task]));
  return (plan.program?.segments||[]).flatMap((segment,shot)=>{
    const task=tasks.get(segment.adoptedTaskId);
    if(!ready.has(segment.id)||!task||task.projectId!==plan.projectId||task.targetId!==segment.id||task.kind!=='video'||task.targetType!=='segment'||task.status!=='completed'||!task.filePath)return [];
    const duration=task.mediaValidation?.videoDuration??task.sourceDuration??segment.duration;
    const playback=segment.adoptedPlayback??{inSeconds:0,outSeconds:segment.duration};
    return [{shot,segmentId:segment.id,take:task.id,title:segment.title,duration,in:playback.inSeconds,out:playback.outSeconds,sourceIn:playback.inSeconds,sourceOut:playback.outSeconds,volume:1,path:task.filePath,hash:task.mediaValidation?.hash}];
  });
}
export function followCutSelections(draft,sources){
  const byShot=new Map(sources.map(source=>[source.shot,source]));
  const bySegment=new Map(sources.filter(source=>source.segmentId).map(source=>[source.segmentId,source]));
  let changed=false;
  const clips=draft.clips.map(clip=>{
    const s=clip.segmentId?bySegment.get(clip.segmentId):byShot.get(clip.shot);
    if(!s)return clip;
    if(s.take===clip.take&&s.shot===clip.shot&&(!s.segmentId||s.segmentId===clip.segmentId&&s.in===clip.sourceIn&&s.out===clip.sourceOut&&s.duration===clip.duration&&s.title===clip.title&&s.path===clip.path&&s.hash===clip.hash))return clip;
    const start=clip.in===clip.sourceIn?s.in:Math.max(s.in,clip.in);
    const end=clip.out===(clip.sourceOut??clip.duration)?s.out:Math.min(clip.out,s.out);
    changed=true;
    return {...clip,...s,volume:clip.volume,in:start<end?start:s.in,out:start<end?end:s.out};
  });return {draft:{...draft,clips},changed};
}
