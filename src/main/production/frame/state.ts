import type {ProductionProject, ProductionTask} from '../../../shared/production-types';
import type {FrameProjectState, FrameSegmentWorkspaceStatus, FrameStage, FrameVideoProgram, FrameVideoSegment, FrameVideoTaskInput} from '../../../shared/frame-types';
import {frameAssetInEpisode,framePlanningReferenceUsable} from '../../../shared/frame-asset-state';
import {frameCreativeReferenceSnapshots} from '../../../shared/frame-references';
import {frameCompletedAssetReferenceProject} from '../../../shared/frame-reference-basis';
import {frameProgramRoute,frameSegmentRoute} from '../../../shared/frame-routes';
import {framePrevisBindingCurrent} from './previs-state';
import {frameHash} from './hash';
import {frameProgramDependencySignature,frameSegmentDependencySignature,framePreviousSegment,shotProductionDependencyFields,frameScriptDependencySource} from './dependencies';
import {frameStageProgress} from '../../../shared/frame-workflow';
import {frameSelectedProgram} from '../../../shared/frame-program';
import {frameSegmentReferenceAvailable} from './reference-bindings';
import {frameStoryValid} from './story-source';
import {frameVideoModelCapabilities} from '../../../shared/video-model-capabilities';
import {selectFrameReferences} from './video-reference-selection';
import {frameVideoSegmentPromptDuration} from '../../../shared/frame-video-prompt-document';
export {frameHash} from './hash';
export {frameProgramDependencySignature,framePreviousSegment} from './dependencies';

export type FrameProject = ProductionProject & {frame?: FrameProjectState};
export type FrameTask = ProductionTask & {targetType?: 'shot' | 'segment'; frame?: FrameVideoTaskInput};
export function newFrameState(): FrameProjectState {return {version:1,programs:[]};}
export const getFrameProgram=frameSelectedProgram;
export function nextFrameProgramRevision(programs:Pick<FrameVideoProgram,'revision'>[]):number {
  // Revision numbers stay unique even when a legacy or concurrently imported
  // history row reused an older number. The next number must move forward by
  // both the real maximum and the number of retained versions.
  return Math.max(programs.length,...programs.map(program=>Number(program.revision)||0))+1;
}
export function nextFrameProgramVersion(programs:FrameVideoProgram[]):number {
  return Math.max(0,...programs.map(program=>program.versionNumber??program.revision))+1;
}
export function frameScriptSignature(project: FrameProject): string {return frameHash(frameScriptDependencySource(project));}
export function frameSelectedStageBreakdown(project:FrameProject) {
  const frame=project.frame,candidate=frame?.breakdownCandidates?.find(item=>item.id===frame.selectedBreakdownId);
  return candidate?.stageSheet?candidate:undefined;
}
export function frameBreakdownAvailable(project: FrameProject): boolean {
  const stage=frameSelectedStageBreakdown(project);
  if(!stage)return !!project.frame&&project.shots.length>0;
  return !!stage.output.scenes.length&&!!stage.sourceText&&stage.sourceText===project.script.trim();
}
function frameContentSignatures(project:FrameProject){
  const hasScript = !!project.script.trim();
  const script = hasScript ? frameScriptSignature(project) : '';
  const shots = project.shots.length ? frameHash([project.shots.map(shot => [shot.id,shot.order,shot.scriptSegment,shot.title,shot.duration,shot.assetIds,shot.dialogue,shot.action,shot.scene,shot.cameraMovement,shot.continuity,...(shot.prompt?[{visualPrompt:shot.prompt}]:[]),...(shot.locationReferenceNotes?[shot.locationReferenceNotes]:[]),...(shot.propReferenceNotes?[{propReferences:shot.propReferenceNotes}]:[]),...(shot.timeOfDay?[{timeOfDay:shot.timeOfDay}]:[]),...shotProductionDependencyFields(project,shot)])]) : '';
  const episodeAssets = project.assets.filter(asset => frameAssetInEpisode(project, asset));
  const hiddenIds = new Set(project.assets.filter(asset => !frameAssetInEpisode(project, asset)).map(asset => asset.id));
  const completedProject={...project,frame:project.frame?{...project.frame,assetReferences:{...project.frame.assetReferences}}:undefined};
  for(const asset of project.assets)if(completedProject.frame){const saved=frameCompletedAssetReferenceProject(project,asset).frame?.assetReferences?.[asset.id];if(saved)completedProject.frame.assetReferences![asset.id]=saved;else delete completedProject.frame.assetReferences![asset.id];}
  const references = completedProject.frame?.assetReferences;
  const visibleReferences = references ? Object.entries(references).filter(([id]) => !hiddenIds.has(id)) : [];
  const episodeReferences = visibleReferences.length ? Object.fromEntries(visibleReferences) : undefined;
  const assets = episodeAssets.length ? frameHash(['frame-assets-v3',episodeAssets.map(asset => {
    const reference=asset.revisions.find(revision => revision.id === asset.referenceRevisionId)||asset.revisions.find(revision => revision.id === asset.adoptedRevisionId);
    const adopted=asset.revisions.find(revision=>revision.id===asset.adoptedRevisionId);
    const creative=frameCreativeReferenceSnapshots(frameCompletedAssetReferenceProject(project,asset),references?.[asset.id]?.creativeReferenceIds||[]);
    return [asset.id,asset.name,asset.description,asset.prompt,asset.purpose,asset.parentAssetId,asset.adoptedRevisionId,asset.referenceRevisionId,reference?.imagePath,...(reference?.id!==adopted?.id?[{adoptedImage:adopted?.imagePath}]:[]),...(creative.length?[{creativeReferences:creative}]:[]),...(asset.breakdownDescriptionReview?[{descriptionReview:asset.breakdownDescriptionReview}]:[])];
  }),episodeReferences]) : '';
  return {script,shots,assets};
}
/** Planning binds both branch outputs: current shots and current character/atmosphere images. */
export function frameProgramInputSignature(project:FrameProject):string {
  const {shots,assets}=frameContentSignatures(project);
  return shots||assets?frameHash(['frame-program-input-v2',shots,assets]):'';
}
export function frameStageSignatures(project: FrameProject,tasks?:ProductionTask[],verifiedExport?:boolean): Partial<Record<FrameStage,string>> {
  const {script,shots,assets}=frameContentSignatures(project);
  const stage=frameSelectedStageBreakdown(project);
  const breakdown=stage?(frameBreakdownAvailable(project)?frameHash(['frame-stage-sheet-v1',stage.id,stage.scriptSignature,stage.stageSheet]):''):shots;
  const program = getFrameProgram(project);
  const prompts = ((shots||breakdown)&&assets||program?.storySnapshot&&frameStoryValid(program.storySnapshot,project.id)) && program?.segments.length && program.segments.every(segment=>frameSegmentReady(project,segment)) ? frameHash([frameProgramRoute(project),program.segments.map(segment=>frameSegmentSignature(project,program,segment))]) : '';
  const video = program?.segments.length && program.segments.every(segment => tasks?frameSegmentVideo(project,segment,tasks):prompts&&segment.adoptedTaskId) ? frameHash([program.segments.map(segment => [segment.id,segment.adoptedTaskId,segment.adoptedPlayback])]) : '';
  const exported=tasks?.find(task=>task.id===project.lastExportTaskId&&task.projectId===project.id&&task.kind==='export'&&task.status==='completed'&&task.filePath);
  const edit=project.lastExportTaskId&&verifiedExport?frameHash([project.openFilm,project.timeline,project.lastExportTaskId,exported?.exportSignature]):'';
  return {script,shots:breakdown,assets,prompts,video,edit};
}
export function frameWorkflowProgress(project:FrameProject,tasks?:ProductionTask[],verifiedExport?:boolean){
  const signatures=frameStageSignatures(project,tasks,verifiedExport);
  const progress=frameStageProgress(project.frame,signatures);
  progress.ready.assets=project.assets.some(asset=>frameAssetInEpisode(project,asset)&&framePlanningReferenceUsable(project,asset));
  return {signatures,...progress};
}
export function frameStageReady(project:FrameProject,stage:FrameStage):boolean{
 return frameWorkflowProgress(project).ready[stage]??false;
}
export function frameVideosReady(project:FrameProject,tasks:ProductionTask[]):boolean {
  const segments=getFrameProgram(project)?.segments;
  return !!segments?.length&&segments.every(segment=>!!frameSegmentVideo(project,segment,tasks));
}
export function frameSegmentBlockers(project:FrameProject,program:FrameVideoProgram,segment:FrameVideoSegment,model?:string,referenceIds=segment.referenceAssetIds):FrameSegmentWorkspaceStatus['blockers'] {
  const blockers:FrameSegmentWorkspaceStatus['blockers']=[];
  const add=(code:string,message:string,assetId?:string)=>blockers.push({code,message,...(assetId?{assetId}:{})});
  if(segment.preparationIssue?.prompt===segment.prompt)add('prompt-review',segment.preparationIssue.message);
  if(!segment.prompt.trim())add('prompt-empty','请补齐本段视频提示词');
  const promptDuration=frameVideoSegmentPromptDuration(segment);
  if(promptDuration!==undefined&&promptDuration!==segment.duration)add('prompt-duration','提示词逐镜时长与片段时长不一致，请编辑并保存本段后再生成');
  if(model!==undefined){
    const {maxDurationSec,maxImages}=frameVideoModelCapabilities(model);
    if(!Number.isInteger(segment.duration)||segment.duration<4||segment.duration>maxDurationSec)add('duration',`本段为 ${segment.duration} 秒，当前模型支持 4–${maxDurationSec} 秒整数。请调整本段时长`);
    const tailFrameCount=framePreviousSegment(program,segment)?1:0;
    if(referenceIds.length+tailFrameCount>maxImages)add('references-limit',tailFrameCount
      ?`本段接续上一段时，参考图和尾帧合计最多${maxImages}张，请减少引用图片`
      :`本段实际参考图最多${maxImages}张，请减少引用图片`);
  }
  if(!referenceIds.length)add('references-empty','请为本段选择参考图片');
  for(const id of referenceIds){
    const asset=project.assets.find(item=>item.id===id);
    if(asset?.purpose==='atmosphere'&&!asset.atmospherePanel)add('atmosphere-sheet','整张氛围联系表不能用于视频，请选择裁好的单格',id);
    else if(!frameSegmentReferenceAvailable(project,segment,id))add('reference-missing',`本段参考图「${segment.referenceBindings?.find(binding=>binding.assetId===id)?.name||asset?.name||id}」的所选版本不可用，请重新选择`,id);
  }
  if(frameSegmentRoute(project,segment)==='previs'&&!framePrevisBindingCurrent(project,program,segment))add('previs-review','请采用与本段匹配的白模及提示词');
  return blockers;
}
export function frameSegmentPlanBlockers(project:FrameProject,program:FrameVideoProgram,segment:FrameVideoSegment,model?:string):FrameSegmentWorkspaceStatus['blockers'] {
  if(!segment.prompt.trim())return frameSegmentBlockers(project,program,segment,model);
  try{return frameSegmentBlockers(project,program,segment,model,selectFrameReferences(segment.prompt,segment.referenceAssetIds).referenceIds);}
  catch(error){return [{code:'reference-alias',message:error instanceof Error?error.message:String(error)}];}
}
export function frameSegmentSubmissionReady(project:FrameProject,segment:FrameVideoSegment,model?:string):boolean {
  const program=getFrameProgram(project);
  if(!program?.segments.includes(segment)||!segment.prompt.trim())return false;
  return !frameSegmentPlanBlockers(project,program,segment,model).length;
}
export const frameSegmentReady=frameSegmentSubmissionReady;
export function frameSegmentSignature(project: FrameProject, program: FrameVideoProgram, segment: FrameVideoSegment): string {
  return frameSegmentDependencySignature(project,program,segment,frameSegmentRoute(project,segment));
}

export function frameSegmentInputMatches(project:FrameProject,program:FrameVideoProgram,segment:FrameVideoSegment,signature:string|undefined,current=frameSegmentSignature(project,program,segment)):boolean {
  if(!signature)return false;
  if(signature===current)return true;
  if(program.dependencySignature!==undefined)return false;
  const previous = framePreviousSegment(program,segment);
  const route=frameSegmentRoute(project,segment);
  const previousId = previous?.adoptedTaskId || previous?.continuityTaskId;
  if(previousId && previous?.continuityFrames?.[previousId])return false;
  return signature===frameHash([program.inputSignature,frameProgramInputSignature(project),route,segment.id,segment.duration,segment.prompt,segment.startState,segment.endState,segment.referenceAssetIds.map(id => [id,project.assets.find(asset => asset.id === id)?.adoptedRevisionId]),previous?.adoptedTaskId||previous?.continuityTaskId||null,...((previous?.adoptedPlayback||previous?.continuityPlayback)?['previous-playback',previous.adoptedPlayback||previous.continuityPlayback]:[]),...(route==='previs'?['previs',segment.previs]:[])]);
}
export function frameProgramCurrent(project:FrameProject,program:FrameVideoProgram,programInputSignature?:string):boolean {
  return program.dependencySignature!==undefined?program.dependencySignature===frameProgramDependencySignature(project,program):program.inputSignature===(programInputSignature??frameProgramInputSignature(project));
}
export function frozenFrameVideoSignature(project:FrameProject,program:FrameVideoProgram,segment:FrameVideoSegment,input:FrameVideoTaskInput|undefined):string|undefined {
  const previous=framePreviousSegment(program,segment);
  if(!previous||previous.id!==input?.previousSegmentId||!input.previousTaskId||!input.tailFramePath)return undefined;
  return frameSegmentDependencySignature(project,program,segment,frameSegmentRoute(project,segment),{taskId:input.previousTaskId,playback:input.previousPlayback,referenceFrame:input.previousReferenceFrame});
}
export function frameHistoricalAdoptionSignature(project:FrameProject,program:FrameVideoProgram,segment:FrameVideoSegment):string {
  return frameHash(['historical-video-adoption-v1',framePreviousSegment(program,segment)?.id,frameSegmentDependencySignature(project,program,segment,frameSegmentRoute(project,segment),null)]);
}
export function frameVideoTaskMatches(project:FrameProject,program:FrameVideoProgram,segment:FrameVideoSegment,task:ProductionTask):boolean {
  const input=task.frame;
  return !!input&&!input.revision&&!!input.inputSignature&&(frameSegmentInputMatches(project,program,segment,input.inputSignature)||input.inputSignature===frozenFrameVideoSignature(project,program,segment,input));
}
export function frameSegmentVideo(project: FrameProject, segment: FrameVideoSegment, tasks: ProductionTask[]): ProductionTask | undefined {
  const program = getFrameProgram(project); if (!program) return undefined;
  const index = program.segments.findIndex(item => item.id === segment.id);
  if (index < 0) return undefined;
  const adopted=tasks.find(task=>task.id===segment.adoptedTaskId);
  const frozen=frozenFrameVideoSignature(project,program,segment,adopted?.frame);
  const historical=segment.adoptedHistorical;
  const accepted=!!historical&&historical.taskInputSignature===adopted?.frame?.inputSignature&&(historical.scopedSignature!==undefined?historical.scopedSignature===frameHistoricalAdoptionSignature(project,program,segment):historical.currentSignature===frameSegmentSignature(project,program,segment)||historical.currentSignature===frozen);
  let first=index;
  while(!accepted&&!(frozen&&adopted?.frame?.inputSignature===frozen)&&first>0&&framePreviousSegment(program,program.segments[first]))first--;
  for (let at = first; at <= index; at++) {
    const item=program.segments[at],taskId=item.adoptedTaskId||item.continuityTaskId,task=tasks.find(candidate => candidate.id === taskId) as FrameTask | undefined;
    if (!task || task.projectId!==project.id || task.targetType!=='segment' || task.targetId!==item.id || task.status!=='completed' || !task.filePath) return undefined;
    const playback=item.adoptedPlayback||item.continuityPlayback;
    if(playback&&playback.mediaHash!==task.mediaValidation?.hash)return undefined;
    if(at<index)continue;
    if(!frameVideoTaskMatches(project,program,item,task)&&!accepted)return undefined;
  }
  return tasks.find(task => task.id === segment.adoptedTaskId);
}
export function frameContinuityVideo(project: FrameProject, segment: FrameVideoSegment, tasks: ProductionTask[]): ProductionTask | undefined {
  const taskId=segment.adoptedTaskId||segment.continuityTaskId;
  const task=tasks.find(candidate=>candidate.id===taskId) as FrameTask|undefined;
  if(!task||task.projectId!==project.id||task.targetType!=='segment'||task.targetId!==segment.id||task.status!=='completed'||!task.filePath)return undefined;
  const story=getFrameProgram(project)?.storySnapshot;
  const aspectRatio=frameStoryValid(story,project.id)?story.creative.aspectRatio:project.aspectRatio;
  if(task.sourceAspectRatio&&task.sourceAspectRatio!==aspectRatio)return undefined;
  return task;
}
export function retainFrameSegmentContinuity(segment:FrameVideoSegment):void {
  if(segment.adoptedTaskId)segment.continuityTaskId=segment.adoptedTaskId;
  if(segment.adoptedPlayback)segment.continuityPlayback=segment.adoptedPlayback;
  delete segment.adoptedTaskId;delete segment.adoptedPlayback;delete segment.adoptedHistorical;delete segment.promptCompilation;
}
export function frameVideoAdoptionReady(project:FrameProject,segment:FrameVideoSegment,task:ProductionTask,tasks:ProductionTask[]):boolean {
  const program=getFrameProgram(project);
  if(!program||task.targetId!==segment.id||!isCompletedSegmentTask(project,task))return false;
  if(!frameVideoTaskMatches(project,program,segment,task))return false;
  const frozen=frozenFrameVideoSignature(project,program,segment,task.frame);
  if(frozen&&task.frame?.inputSignature===frozen)return true;
  const previous=framePreviousSegment(program,segment);
  return !previous||!!frameContinuityVideo(project,previous,tasks);
}

function isCompletedSegmentTask(project:FrameProject,task:ProductionTask):boolean {
  return task.projectId===project.id&&task.targetType==='segment'&&task.status==='completed'&&!!task.filePath;
}

export function frameAdoptableVideoTaskIds(project:FrameProject,program:FrameVideoProgram|undefined,tasks:ProductionTask[]):string[] {
  if(!program)return [];
  const segments=new Map(program.segments.map(segment=>[segment.id,segment]));
  return tasks.filter(task=>{const segment=segments.get(task.targetId);return !!segment&&frameVideoAdoptionReady(project,segment,task,tasks);}).map(task=>task.id);
}

/** Explicit video sources for editors; no mutation of narrative Shot records. */
export function frameVideoSources(project: FrameProject, tasks: ProductionTask[]) {
  const program=getFrameProgram(project);
  return (program?.segments || []).map(segment => {const playback=segment.adoptedPlayback||{inSeconds:0,outSeconds:segment.duration};return {sourceType:'segment' as const,sourceId:segment.id,title:segment.title,order:segment.order,duration:playback.outSeconds-playback.inSeconds,inSeconds:playback.inSeconds,outSeconds:playback.outSeconds,sourceShotIds:segment.sourceShotIds,task:frameSegmentVideo(project,segment,tasks)};});
}
