function sameList(left,right){
  return Array.isArray(left)&&Array.isArray(right)&&left.length===right.length&&left.every((value,index)=>value===right[index]);
}
function sameStructure(left,right){
  return Array.isArray(left)&&Array.isArray(right)&&JSON.stringify(left)===JSON.stringify(right);
}
function segmentSignature(segment){
  return JSON.stringify([
    segment.order,
    segment.title,
    segment.duration,
    segment.prompt,
    segment.sourceShotIds,
    segment.referenceAssetIds,
    segment.startState,
    segment.endState,
    segment.continuityMode,
  ]);
}

export function programVersionLabel(program,programs){
  if(!program)return '方案快照';
  const previous=program.basedOnProgramId?programs.find(item=>item.id===program.basedOnProgramId):programs
    .filter(item=>item.id!==program.id&&(item.versionNumber??item.revision)<(program.versionNumber??program.revision))
    .sort((left,right)=>(right.versionNumber??right.revision)-(left.versionNumber??left.revision))[0];
  if(!previous)return '整套方案';
  const byId=new Map((previous.segments||[]).map(segment=>[segment.id,segment]));
  const changed=(program.segments||[]).filter((segment,index)=>{
    const before=byId.get(segment.id)||previous.segments?.[index];
    return !before||segmentSignature(before)!==segmentSignature(segment);
  });
  const previousIds=new Set((previous.segments||[]).map(segment=>segment.id));
  const currentIds=new Set((program.segments||[]).map(segment=>segment.id));
  const added=(program.segments||[]).filter(segment=>!previousIds.has(segment.id)).length;
  const removed=(previous.segments||[]).filter(segment=>!currentIds.has(segment.id)).length;
  if(!changed.length&&!added&&removed)return `删除 ${removed} 个片段`;
  if(!changed.length&&added&&!removed)return `新增 ${added} 个片段`;
  if(changed.length===1){
    const title=String(changed[0].title||`片段${Number(changed[0].order)+1}`).trim();
    return `修改 ${title.length>12?title.slice(0,12)+'…':title}`;
  }
  if(changed.length>1&&changed.length<(program.segments||[]).length)return `修改 ${changed.length} 个片段`;
  if(changed.length&&(program.segments||[]).length)return '重新生成全部片段';
  if(JSON.stringify(previous.manualRequirements)!==JSON.stringify(program.manualRequirements)
    ||JSON.stringify(previous.planningSettings)!==JSON.stringify(program.planningSettings)
    ||previous.notes!==program.notes)return '规划调整';
  return '保存快照';
}

export function matchingSegmentIndex(previous,segments,fallback=0){
  if(!Array.isArray(segments)||!segments.length)return 0;
  if(!previous)return Math.max(0,Math.min(fallback,segments.length-1));
  let best=Math.max(0,Math.min(fallback,segments.length-1)),bestScore=0;
  segments.forEach((candidate,index)=>{
    let score=0;
    if(previous.sourceShotIds?.length&&sameList(previous.sourceShotIds,candidate.sourceShotIds))score+=1000;
    if(previous.sourceUnitIds?.length&&sameList(previous.sourceUnitIds,candidate.sourceUnitIds))score+=200;
    if(previous.sourceRanges?.length&&sameStructure(previous.sourceRanges,candidate.sourceRanges))score+=100;
    if(previous.sourceOrigins?.length&&sameStructure(previous.sourceOrigins,candidate.sourceOrigins))score+=50;
    if(previous.title&&previous.title===candidate.title)score+=20;
    score-=Math.abs(index-fallback);
    if(score>bestScore){bestScore=score;best=index;}
  });
  return bestScore>0?best:Math.max(0,Math.min(fallback,segments.length-1));
}
