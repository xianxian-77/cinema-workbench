import type {ProductionProject,ProductionShot} from '../../../shared/production-types';
import type {FrameVideoProgram,FrameVideoSegment} from '../../../shared/frame-types';
import type {FrameProductionRoute} from '../../../shared/frame-previs';
import {frameAssetAdoptedRevision} from '../../../shared/frame-asset-state';
import {frameProjectCreativeReferences,frameCreativeReferenceSnapshots} from '../../../shared/frame-references';
import {frameHash} from './hash';
import {shotProductionFields} from '../../../shared/shot-production';
import type {FrameReferenceBinding} from '../../../shared/frame-reference-bindings';
import {resolveFrameSegmentReference} from './reference-bindings';
import {frameProgramSourceProject,frameStoryValid} from './story-source';
import {frameCompletedAssetReferenceProject} from '../../../shared/frame-reference-basis';

export function shotProductionDependencyFields(project:ProductionProject,shot:ProductionShot):unknown[] {
  const actual={...shotProductionFields(project,shot),sourceBreakdownShotId:shot.sourceBreakdownShotId};
  const fields=Object.fromEntries(Object.entries(actual).filter(([,value])=>value!==undefined&&value!==null&&value!==''&&(!Array.isArray(value)||value.length>0)));
  return Object.keys(fields).length?[{productionFields:fields}]:[];
}

import {framePreviousSegment} from '../../../shared/frame-program';
export {framePreviousSegment} from '../../../shared/frame-program';

export function frameScriptDependencySource(project:ProductionProject) {
  return [project.script,...frameCreativeDependencySource(project)];
}

export function frameCreativeDependencySource(project:ProductionProject) {
  const basis=project.frame?.completedReferenceBasis;
  const references=basis?.version===1&&basis.projectId===project.id?basis.scriptReferences:frameCreativeReferenceSnapshots(project,frameProjectCreativeReferences(project).map(reference=>reference.id));
  return [project.styleGoal,project.projectFramework,project.skillHash,project.aspectRatio,project.frame?.scriptSettings,project.frame?.creativeSettings,project.frame?.scriptNotes,...(references.length?[{creativeReferences:references}]:[]),...(project.formatVersionId?[{formatVersion:project.formatVersionId,canvasSize:project.canvasSize}]:[])];
}

function shots(project:ProductionProject,ids?:string[],explicitScope=false) {
  const selected=ids&&(explicitScope||ids.length)?ids.map(id=>project.shots.find(shot=>shot.id===id)):project.shots;
  return selected.map(shot=>shot?[shot.id,shot.order,shot.scriptSegment,shot.title,shot.duration,shot.assetIds,shot.dialogue,shot.action,shot.scene,shot.cameraMovement,shot.continuity,shot.locationReferenceNotes||'',shot.propReferenceNotes||'',...(shot.prompt?[{visualPrompt:shot.prompt}]:[]),...(shot.timeOfDay?[{timeOfDay:shot.timeOfDay}]:[]),...shotProductionDependencyFields(project,shot)]:null);
}

export {shots as frameStoryShotInputs};

function references(project:ProductionProject,ids:string[]) {
  const selected=[...new Set(ids)],seen=new Set(selected);
  for(let index=0;index<selected.length;index++){
    const asset=project.assets.find(item=>item.id===selected[index]);
    for(const id of [...(asset?.parentAssetId?[asset.parentAssetId]:[]),...(project.frame?.assetReferences?.[selected[index]]?.assetIds||[])]){
      if(!seen.has(id)){seen.add(id);selected.push(id);}
    }
  }
  return selected.map(id=>{
    const asset=project.assets.find(item=>item.id===id),revision=asset?frameAssetAdoptedRevision(asset):undefined;
    const referenceProject=asset?frameCompletedAssetReferenceProject(project,asset):project;
    const creative=frameCreativeReferenceSnapshots(referenceProject,referenceProject.frame?.assetReferences?.[id]?.creativeReferenceIds||[]);
    return [id,asset?.name,asset?.description,asset?.prompt,asset?.purpose,asset?.parentAssetId,asset?.adoptedRevisionId,asset?.referenceRevisionId,revision?.id,revision?.imagePath,referenceProject.frame?.assetReferences?.[id],...(creative.length?[{creativeReferences:creative}]:[]),...(asset?.breakdownDescriptionReview?[{descriptionReview:asset.breakdownDescriptionReview}]:[])];
  });
}

function fixedReferences(project:ProductionProject,ids:string[],bindings:FrameReferenceBinding[]) {
  return ids.map(id=>{
    const binding=bindings.find(item=>item.assetId===id);
    const resolved=resolveFrameSegmentReference(project,{referenceBindings:bindings} as FrameVideoSegment,id);
    return [id,binding||null,!!resolved];
  });
}

export function frameProgramDependencySignature(project:ProductionProject,program:FrameVideoProgram):string {
  const story=program.storySnapshot;
  if(story){
    const storyId=story.id;
    if(!frameStoryValid(story,project.id))return frameHash(['invalid-story',storyId]);
    const source=frameProgramSourceProject(project,program);
    return frameHash(['frame-story-program-v1',story.fingerprint,shots(source),program.planningReferenceBindings===undefined?references(project,program.planningReferenceAssetIds||[]):fixedReferences(project,program.planningReferenceAssetIds||[],program.planningReferenceBindings),program.segments.map(segment=>[segment.id,segment.referenceBindings===undefined?references(project,segment.referenceAssetIds):fixedReferences(project,segment.referenceAssetIds,segment.referenceBindings)])]);
  }
  if(program.planningReferenceBindings!==undefined||program.segments.some(segment=>segment.referenceBindings!==undefined)){
    const pool=program.planningReferenceBindings===undefined?references(project,program.planningReferenceAssetIds||[]):fixedReferences(project,program.planningReferenceAssetIds||[],program.planningReferenceBindings);
    return frameHash(['frame-program-v4',frameCreativeDependencySource(project),shots(project),pool,program.segments.map(segment=>[segment.id,segment.referenceBindings===undefined?references(project,segment.referenceAssetIds):fixedReferences(project,segment.referenceAssetIds,segment.referenceBindings)])]);
  }
  const ids=[...new Set([...(program.planningReferenceAssetIds||[]),...program.segments.flatMap(segment=>segment.referenceAssetIds)])].sort();
  return frameHash(['frame-program-v3',frameCreativeDependencySource(project),shots(project),references(project,ids)]);
}

export function frameSegmentDependencySource(project:ProductionProject,segment:FrameVideoSegment,program?:FrameVideoProgram):unknown {
  const selected=program||project.frame?.programs.find(item=>item.id===project.frame?.selectedProgramId&&item.segments.some(row=>row.id===segment.id));
  if(selected?.storySnapshot){
    const story=selected.storySnapshot;
    const storyId=story.id;
    if(!frameStoryValid(story,project.id))return ['invalid-story',storyId];
    return [story.creative,shots(frameProgramSourceProject(project,selected),segment.sourceShotIds,true),segment.referenceBindings===undefined?references(project,segment.referenceAssetIds):fixedReferences(project,segment.referenceAssetIds,segment.referenceBindings)];
  }
  return [frameCreativeDependencySource(project),shots(project,segment.sourceShotIds,segment.referenceBindings!==undefined),segment.referenceBindings===undefined?references(project,segment.referenceAssetIds):fixedReferences(project,segment.referenceAssetIds,segment.referenceBindings)];
}

export function frameSegmentPlanSignature(project:ProductionProject,program:FrameVideoProgram,segment:FrameVideoSegment,route:FrameProductionRoute):string {
  const chain=[];
  let current:FrameVideoSegment|undefined=segment;
  const seen=new Set<string>();
  while(current&&!seen.has(current.id)){
    seen.add(current.id);
    chain.push([frameSegmentDependencySource(project,current,program),current.id,current.duration,current.prompt,current.startState,current.endState,current.continuityMode||'previous',current.route||route,...((current.route||route)==='previs'?['previs',current.previs]:[])]);
    current=framePreviousSegment(program,current);
  }
  const conflicts=program.preservationConflicts?.filter(conflict=>!conflict.segmentIds.length||conflict.segmentIds.some(id=>seen.has(id)));
  return frameHash(['frame-segment-plan-v1',route,chain,...(program.manualRequirements?.length?[program.manualRequirements]:[]),...(conflicts?.length?[conflicts]:[])]);
}

export function frameSegmentDependencySignature(project:ProductionProject,program:FrameVideoProgram,segment:FrameVideoSegment,route:FrameProductionRoute,frozen?:{taskId:string;playback?:FrameVideoSegment['adoptedPlayback'];referenceFrame?:import('../../../shared/frame-types').FrameContinuityFrame}|null):string {
  const previous=framePreviousSegment(program,segment);
  const legacy=program.dependencySignature===undefined&&!program.storySnapshot;
  const source=legacy
    ? [program.scriptText,project.aspectRatio,project.formatVersionId,project.canvasSize,shots(project,segment.sourceShotIds,true),segment.referenceBindings===undefined?references(project,segment.referenceAssetIds):fixedReferences(project,segment.referenceAssetIds,segment.referenceBindings)]
    : frameSegmentDependencySource(project,segment,program);
  const playback=frozen===undefined?previous?.adoptedPlayback||previous?.continuityPlayback:frozen?.playback;
  const predecessorId=frozen===undefined?previous?.adoptedTaskId||previous?.continuityTaskId:frozen?.taskId;
  const reference=frozen===undefined?(predecessorId?previous?.continuityFrames?.[predecessorId]:undefined):frozen?.referenceFrame;
  return frameHash([legacy?'frame-legacy-segment-v1':'frame-segment-v2',source,route,segment.id,segment.duration,segment.prompt,segment.startState,segment.endState,segment.continuityMode||'previous',predecessorId||null,...(playback?['previous-playback',playback]:[]),...(reference?['reference-frame',reference.mediaHash,reference.seconds,reference.imageHash]:[]),...(route==='previs'?['previs',segment.previs]:[])]);
}
