import {frameSceneSegmentCounts,frameSegmentSceneIndices} from '../../src/shared/frame-scene-progress';

export const previsReady=segment=>!!(segment.prompt?.trim()&&segment.previs);
const previsChecks=new Set([
  '正在编码并完整解码检查白模视频','重整白模结构','联合校正白模动作与接触',
  '校正白模几何','补正遗漏的白模几何','校正白模动作','校正白模构图',
  '独立核对关键镜头','复核补拍机位','复核关键镜头造型与表演','复核局部补拍的作用点与机位',
]);

const stageLabels = {planning:'规划中',writing:'逐段生成',structured:'生成图文提示词',saving:'保存方案',rendering:'白模预演',checking:'校验中'};

function sceneProgress(counts,mapping,current,completedAt){
  if(!current)return;
  if(mapping){
    const numbers=mapping[current-1]||[];
    if(!numbers.length)return;
    const relevant=mapping.map(scenes=>scenes.some(number=>numbers.includes(number)));
    const total=relevant.filter(Boolean).length,completed=relevant.filter((included,index)=>included&&completedAt(index)).length;
    if(numbers.length===1)return {number:numbers[0],completed,total};
    return {numbers,completed,total};
  }
  if(!counts)return;
  let offset=0;
  for(const [i,total] of counts.entries()){
    if(current<=offset+total)return {number:i+1,completed:Array.from({length:total},(_,index)=>completedAt(offset+index)).filter(Boolean).length,total};
    offset+=total;
  }
}

export function progressLabels(progress){
  const {stage,completed,total,current,unit='段',scene}=progress;
  const label=stageLabels[stage]||'运行中';
  if(scene){
    const numbers=scene.numbers;
    const range=!numbers?scene.number:numbers.every((n,i)=>n===numbers[0]+i)?numbers[0]+'–'+numbers.at(-1):numbers.join('、');
    return {stage:label+' · 第 '+range+' 场 · 已完成 '+scene.completed+' / '+scene.total+' 段',count:'全片 '+completed+' / '+total+' 段'};
  }
  return {stage:current?label+' · 第 '+current+' '+unit:label,
    count:total?'已完成 '+completed+' / '+total+' '+unit:completed?'已完成 '+completed+' '+unit:''};
}

export function promptProgress(task){
  const total=Number.isInteger(task.totalSegments)&&task.totalSegments>0?task.totalSegments:undefined;
  const completed=Number.isInteger(task.completedSegments)?Math.max(0,Math.min(task.completedSegments,total??Infinity)):0;
  const stage=task.workflow==='structured'?(task.phase==='finalizing'||task.status==='completed'?'saving':'structured'):task.phase==='repairing'||task.status==='completed'||(total!==undefined&&completed===total)?'checking':
    task.phase==='segment'?'writing':'planning';
  const index=Number.isInteger(task.segmentIndex)?task.segmentIndex:-1;
  const current=index>=0&&index<(total??Infinity)&&task.phase!=='planning'&&completed!==total?index+1:undefined;
  const scene=sceneProgress(task.sceneSegmentCounts,task.segmentSceneIndices,current,index=>index<completed);
  return {stage,completed,total,current,scene,unit:'段'};
}

export function previsProgress(program,task){
  const stage=task.status==='review'||task.status==='completed'||previsChecks.has(task.phase)?'checking':
    task.phase==='根据实际白模编写正式提示词'?'writing':task.status==='rendering'?'rendering':'planning';
  const segments=program.segments,completed=segments.filter(previsReady).length;
  const index=segments.findIndex(segment=>segment.id===task.segmentId);
  const current=index<0?undefined:index+1;
  const slots=segments.map(segment=>segment.executionPlan?.part);
  const scene=sceneProgress(frameSceneSegmentCounts(slots),frameSegmentSceneIndices(slots),current,index=>previsReady(segments[index]));
  return {stage,completed,total:segments.length,current,scene,unit:'段'};
}
