import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {createTaskRepository} from '../repositories';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {selectFrameReferences} from './video-reference-selection';
import {ensure} from '../../core/files';
import type {ProductionRuntime} from '../contracts';
import {videoAcceptancePort,type MediaExecutionPort,type VideoAcceptancePort} from '../media-execution-port';
import type {ProductionTask,VideoResult} from '../../../shared/production-types';
import type {FrameVideoSegment,FrameVideoTaskInput} from '../../../shared/frame-types';
import {blocksNewSubmission,type ProductionQueue} from '../queue';
import {getFrameProgram,framePreviousSegment,frameSegmentBlockers,frameSegmentInputMatches,frameSegmentSignature,frameSegmentVideo,frameContinuityVideo,frameVideoAdoptionReady,frameVideoTaskMatches,frameHistoricalAdoptionSignature,type FrameProject,type FrameTask} from './state';
import {extractVideoTailFrame} from './video-tail-frame';
import {copyVideoReference} from './video-reference-frame';
import {freezeAutomation} from '../draft-core';
import {isLocalMediaPreparation} from '../media-task-state';
import {framePrevisBindingCurrent} from './previs-state';
import {previsVideoInput,validatePrevisVideo,validateMotionAliases} from './previs-video';
import {frameHash} from './state';
import {frameSegmentRoute} from '../../../shared/frame-routes';
import {frameVideoTaskInProgram} from '../../../shared/frame-program';
import {promptFileHash,promptHash} from '../prompt-compilation';
import {ensureAssetReferenceImage} from './asset-reference';
import {inspectVideoMedia,mediaContentHash,videoRequiresAudio} from '../media-validation';
import {copyTaskPauses} from '../../../shared/task-pause';
import {submitFrameVideoRevision} from './video-revision-submit';
import {frameSegmentReferenceInRoute,resolveFrameSegmentReference,validateFrameReferenceBindings} from './reference-bindings';
import type {Store} from '../../core/store';
import type {ProductionSettings} from '../../../shared/production-types';
import {frameProgramSourceProject} from './story-source';
import {projectSkillBinding} from '../skill-context';

export type FrameVideoBuildPort=Pick<ProductionRuntime,'getProject'|'getTask'|'saveProject'|'projectRoot'|'resolveAsset'|'uid'|'timestamp'> & {
  store:Pick<Store,'get'|'query'>;
  settings:Pick<ProductionSettings,'image'|'video'>;
  options:{ffprobe:string};
};
export type FrameVideoSubmissionPort = FrameVideoBuildPort & Pick<ProductionRuntime,'saveTask'|'withSubmissionLock'> & {
  queue: Pick<ProductionQueue,'refresh'>;
};
export type FrameVideoAdoptionPort = VideoAcceptancePort & Pick<ProductionRuntime,'saveProject'|'timestamp'> & {
  store: Parameters<typeof createTaskRepository>[0];
};

function currentSegment(runtime:{getProject(id:unknown):import('../../../shared/production-types').ProductionProject},projectId:unknown,segmentId:unknown){
  const project=runtime.getProject(projectId) as FrameProject,program=getFrameProgram(project);
  ensure(project.frame&&program&&!project.archivedAt,'请先准备当前集视频方案');
  const segment=program.segments.find(item=>item.id===segmentId);ensure(segment,'找不到当前片段');
  return {project,program,segment};
}
function videoTaskSegment(runtime:Pick<MediaExecutionPort,'getProject'|'frameVideoSource'>,task:ProductionTask){
  const project=runtime.getProject(task.projectId) as FrameProject;
  const selected=getFrameProgram(project),original=project.frame?.programs.find(item=>item.id===task.frame?.programId);
  const saved=runtime.frameVideoSource?.(task.id);
  const snapshot=saved?.projectId===project.id&&saved.program.id===task.frame?.programId?saved.program:undefined;
  const program=snapshot??original??(task.frame?.programId?undefined:selected);
  ensure(project.frame&&program&&!project.archivedAt,'原视频方案已移除或项目已归档，未提交视频');
  const segment=program.segments.find(item=>item.id===task.targetId);
  ensure(segment,'找不到原视频任务的片段，未提交视频');
  if(program.id===selected?.id)return {project,program,segment};
  const source={...project,frame:{...project.frame,selectedProgramId:program.id,productionRoute:program.route||'direct' as const}};
  return {project:source,program,segment};
}
function checkSelectedRevision(program:ReturnType<typeof currentSegment>['program'],input:Record<string,unknown>):void {
  ensure((input.programId===undefined||input.programId===program.id)&&(input.expectedRevision===undefined||input.expectedRevision===program.revision),'当前制作方案已变化，请重新核对本段');
}
async function verifyVideoReferenceImages(runtime:VideoAcceptancePort,project:FrameProject,segment:FrameVideoSegment,task:ProductionTask,referenceIds:string[]) {
  for(const [index,assetId] of referenceIds.entries()){
    const selected=resolveFrameSegmentReference(project,segment,assetId);
    ensure(selected&&frameSegmentReferenceInRoute(project,segment,selected)&&selected.revision.id===task.inputRevisionIds[index],'视频任务的固定参考版本缺失或已变化，请重新准备');
    const {revision}=selected;
    const frozen=await runtime.resolveAsset(project.id,task.inputImagePaths![index]);
    const source=await runtime.resolveAsset(project.id,revision.imagePath);
    const frozenHash=promptHash(await fs.readFile(frozen.filename));
    ensure(frozenHash===promptHash(await fs.readFile(source.filename))&&(!selected?.binding||frozenHash===selected.binding.imageHash),'视频任务的参考图片内容已变化，请重新生成');
  }
}
async function verifiedFrozenImages(runtime:Pick<MediaExecutionPort,'projectRoot'|'resolveAsset'>,task:ProductionTask,count:number,signal:AbortSignal):Promise<string[]> {
  const inputs=task.frozenImageInputs,paths=task.inputImagePaths;
  ensure(inputs?.length===count&&paths&&paths.length>=count,'片段原始参考图缺失，请重新生成');
  const root=runtime.projectRoot(task.projectId),verified:string[]=[];
  for(const [index,input] of inputs.entries()){
    const filename=path.resolve(root,input.path);
    ensure(path.resolve(root,paths[index])===filename,'原任务冻结的参考图顺序已变化，请重新生成');
    const source=await runtime.resolveAsset(task.projectId,filename);
    ensure(await promptFileHash(source.filename,signal)===input.hash,'原任务冻结的参考图内容已变化，未提交视频');
    verified.push(source.filename);
  }
  return verified;
}
function resetVideoPreparation(task:ProductionTask,prompt:string,images:string[]):void {
  task.prompt=prompt;task.inputImagePaths=images;
  delete task.frame!.tailFramePath;delete task.frame!.tailFrameTimeSec;delete task.frame!.tailFrameSkippedBlackFrames;
}
function appendVideoTail(task:ProductionTask,tail:string,captured:Awaited<ReturnType<typeof extractVideoTailFrame>>):void {
  task.frame!.tailFramePath=tail;task.frame!.tailFrameTimeSec=captured.seconds;task.frame!.tailFrameSkippedBlackFrames=captured.skippedBlackFrames;task.inputImagePaths!.push(tail);
  task.prompt+='\n\n【相邻片段接续】\n@图片'+task.inputImagePaths!.length+(task.frame!.previousReferenceFrame?' 是紧邻上一段已采用视频中手动选取的接续画面':captured.skippedBlackFrames?' 是紧邻上一段已采用视频跳过片尾黑屏后的最后有效画面':' 是紧邻上一段已采用视频的实际尾帧')+'，仅用于开场姿态、位置、视线和光线衔接；随后继续本段既定动作，不重复上一段内容。原有角色场景参考仍有效，此图不代表精确首帧锁定。';
}
async function tailFrame(runtime: VideoAcceptancePort,project:FrameProject,segment:FrameVideoSegment,task:ProductionTask,output:string,signal:AbortSignal,playback?:FrameVideoSegment['adoptedPlayback'],reference?:FrameVideoTaskInput['previousReferenceFrame']) {
  ensure(task.filePath,'上一段还没有实际视频');
  const source=await runtime.resolveAsset(task.projectId,task.filePath);
  const validation=await validateFrameVideoMedia(runtime,project,segment,task,playback,signal);
  if(reference)return copyVideoReference(runtime,project.id,reference,validation.hash,output,signal);
  return extractVideoTailFrame({ffmpeg:runtime.options.ffmpeg,ffprobe:runtime.options.ffprobe,filename:source.filename,output,signal,playback:validation.playback});
}
function recordedDuration(task:ProductionTask,segment:FrameVideoSegment):number {
  return task.sourceDuration??task.mediaValidation?.videoDuration??segment.duration;
}
export async function validateFrameVideoMedia(runtime:VideoAcceptancePort,project:FrameProject,segment:FrameVideoSegment,task:ProductionTask,playback?:{inSeconds:number;outSeconds:number;mediaHash?:string},signal?:AbortSignal){
  ensure(task.filePath,'视频文件尚未下载');
  const source=await runtime.resolveAsset(project.id,task.filePath);
  const retained=segment.adoptedTaskId===task.id?segment.adoptedPlayback:segment.continuityTaskId===task.id?segment.continuityPlayback:undefined;
  const sourceDuration=recordedDuration(task,segment);
  const range=playback||retained||task.mediaValidation?.playback||{inSeconds:0,outSeconds:sourceDuration};
  const program=project.frame?.programs.find(item=>item.id===task.frame?.programId)||getFrameProgram(project),story=program?frameProgramSourceProject(project,program):project;
  const validation=await inspectVideoMedia({ffmpeg:runtime.options.ffmpeg,ffprobe:runtime.options.ffprobe,filename:source.filename,expectedDuration:sourceDuration,aspectRatio:task.sourceAspectRatio||story.aspectRatio,requireAudio:task.sourceRequiresAudio??videoRequiresAudio(story,segment.sourceShotIds),playback:range,expectedHash:playback?.mediaHash||task.mediaValidation?.hash||retained?.mediaHash,signal});
  const fresh=runtime.getTask(task.id);
  ensure(fresh.status==='completed'&&fresh.filePath===task.filePath,'验收期间视频任务已变化');
  fresh.mediaValidation=validation;runtime.saveTask(fresh);
  return validation;
}
export async function generateFrameVideo(runtime:FrameVideoSubmissionPort,input:Record<string,unknown>):Promise<ProductionTask> {
  const selected=currentSegment(runtime,input.projectId,input.segmentId);
  return runtime.withSubmissionLock(`frame-video:${selected.project.id}:${selected.segment.id}`,async()=>{
    const {project,program,segment}=currentSegment(runtime,input.projectId,input.segmentId);
    checkSelectedRevision(program,input);
    ensure(program.id===selected.program.id,'当前制作方案已变化，请重新核对本段');
    const tasks=createTaskRepository(runtime.store).project(project.id);
    const active=tasks.filter(task=>task.kind==='video'&&task.targetType==='segment'&&task.targetId===segment.id&&
      frameVideoTaskInProgram(task,program.id)&&blocksNewSubmission(task));
    const ratio=frameProgramSourceProject(project,program).aspectRatio||'16:9';
    const matching=active.find(task=>!task.frame?.revision&&task.executionSettings?.video?.model===runtime.settings.video.model&&
      task.executionSettings.video.resolution===runtime.settings.video.resolution&&task.executionSettings.video.ratio===ratio&&
      frameSegmentInputMatches(project,program,segment,task.frame?.inputSignature));
    if(matching)return matching;
    ensure(!active.length,'本段另一版视频任务尚未结束，请在任务中心处理原任务后再提交当前版本');
    const adopted=frameSegmentVideo(project,segment,tasks);
    if(adopted&&input.regenerate!==true)return adopted;
    const task=await buildFrameVideoTask(runtime,input);
    try{
      const latestProject=runtime.getProject(project.id) as FrameProject;
      const latestProgram=getFrameProgram(latestProject);
      const latestSegment=latestProgram?.segments.find(item=>item.id===segment.id);
      ensure(!latestProject.archivedAt&&latestProgram?.id===program.id&&latestSegment,
        '当前方案或片段已变化，未提交视频。请刷新后重新生成');
      const videoSettings=runtime.settings.video,frozenSettings=task.executionSettings!.video;
      ensure(task.frame?.inputSignature===frameSegmentSignature(latestProject,latestProgram,latestSegment)&&
        videoSettings.model===frozenSettings.model&&videoSettings.resolution===frozenSettings.resolution&&videoSettings.cliPath===frozenSettings.cliPath,
        '本段输入已变化，未提交视频。请刷新后核对提示词、参考图或视频设置');
      freezeAutomation(latestProject,task);
    }catch(error){
      // The input copies belong only to this unsaved request.
      const preparedImage=task.inputImagePaths?.[0];
      if(preparedImage)await fs.rm(path.dirname(path.dirname(preparedImage)),{recursive:true,force:true}).catch(()=>{});
      throw error;
    }
    runtime.saveTask(task);
    runtime.queue.refresh();
    return runtime.getTask(task.id);
  });
}

export async function buildFrameVideoTask(runtime:FrameVideoBuildPort,input:Record<string,unknown>):Promise<FrameTask> {
    const {project,program,segment}=currentSegment(runtime,input.projectId,input.segmentId);
    checkSelectedRevision(program,input);
    const story=frameProgramSourceProject(project,program);
    const settings={image:{...runtime.settings.image},video:{...runtime.settings.video}},model=settings.video.model;
    const selection=segment.prompt.trim()?selectFrameReferences(segment.prompt,segment.referenceAssetIds):undefined;
    const blockers=frameSegmentBlockers(project,program,segment,model,selection?.referenceIds);
    ensure(!blockers.length,blockers.map(blocker=>blocker.message).join('；'));
    const tasks=createTaskRepository(runtime.store).project(project.id);
    const signature=frameSegmentSignature(project,program,segment);
    const route=frameSegmentRoute(project,segment);
    const predecessor=framePreviousSegment(program,segment);
    const previous=predecessor?frameContinuityVideo(project,predecessor,tasks):undefined;
    ensure(!predecessor||previous,'请先完成并采用紧邻上一段的有效视频');
    ensure(selection?.referenceIds.length,'当前片段至少需要一张实际参考图');
    const referenceIds=selection.referenceIds,videoPrompt=selection.prompt;
    const previs=route==='previs';
    const previousPlayback=predecessor?.adoptedPlayback||predecessor?.continuityPlayback;
    const previousReferenceFrame=previous?predecessor?.continuityFrames?.[previous.id]:undefined;
    const directInputs:FrameVideoTaskInput['directInputs']=previs?undefined:{prompt:videoPrompt};
    if(directInputs&&previous&&predecessor){
      const hash=previousPlayback?.mediaHash||previous.mediaValidation?.hash||await mediaContentHash((await runtime.resolveAsset(project.id,previous.filePath!)).filename);
      const duration=recordedDuration(previous,predecessor);
      const playback=previousPlayback??previous.mediaValidation?.playback??{inSeconds:0,outSeconds:duration};
      directInputs.previous={duration,
        requiresAudio:previous.sourceRequiresAudio??videoRequiresAudio(story,predecessor.sourceShotIds),
        playback:{inSeconds:playback.inSeconds,outSeconds:playback.outSeconds},hash};
    }
    ensure(!previs||framePrevisBindingCurrent(project,program,segment),'白模与当前提示词、素材或镜头已不一致，请重新制作或采用匹配版本');
    const videos=previs?[previsVideoInput(segment.previs!)]:[];
    validateMotionAliases(videoPrompt,referenceIds.length,videos);
    const id=runtime.uid(),directory=path.join(runtime.projectRoot(project.id),'generations',id),inputDirectory=path.join(directory,'inputs');await fs.mkdir(inputDirectory,{recursive:true});
    const images:string[]=[],revisions:string[]=[],frozenImageInputs:NonNullable<ProductionTask['frozenImageInputs']>=[];
    await validateFrameReferenceBindings(runtime,project,segment,undefined,referenceIds);
    for(const assetId of referenceIds){
      const selected=resolveFrameSegmentReference(project,segment,assetId);
      ensure(selected&&frameSegmentReferenceInRoute(project,segment,selected),'本段引用的固定资产图片缺失或需要核对');
      const {asset,revision}=selected;
      const sourceFilename=await ensureAssetReferenceImage(runtime,project,asset,revision),source=await runtime.resolveAsset(project.id,sourceFilename);
      const destination=path.join(inputDirectory,`input-${images.length}${path.extname(source.filename)||'.png'}`);
      await fs.copyFile(source.filename,destination);
      const hash=await promptFileHash(destination);
      ensure(!selected.binding||hash===selected.binding.imageHash,'复制参考图片时内容已变化，请重新生成');
      images.push(destination);revisions.push(revision.id);frozenImageInputs.push({path:destination,hash});
    }
    for(const [at,video] of videos.entries()){
      const source=await validatePrevisVideo(runtime,project.id,video,segment.duration);
      const destination=path.join(inputDirectory,`motion-${at}.mp4`);await fs.copyFile(source,destination);video.path=destination;
      await validatePrevisVideo(runtime,project.id,video,segment.duration,undefined,{assetIds:referenceIds,revisionIds:revisions,paths:images});
    }
    // Freeze a task before starting asynchronous decoding or submitting anything.
    const appliedAt=runtime.timestamp();
    const task:FrameTask={id,projectId:project.id,kind:'video',targetType:'segment',targetId:segment.id,status:'queued',prompt:videoPrompt,inputRevisionIds:revisions,inputAssetReferenceIds:referenceIds,
      sourcePrompt:segment.prompt,sourceDuration:segment.duration,sourceRequiresAudio:videoRequiresAudio(story,segment.sourceShotIds),sourceAspectRatio:story.aspectRatio,sourceFormatVersionId:story.formatVersionId,submissionState:'not-submitted',inputImagePaths:images,frozenImageInputs,
      ...(videos.length?{inputVideos:videos}:{}),
      frame:{programId:program.id,segmentId:segment.id,inputSignature:signature,...(directInputs?{directInputs}:{}),...(previous&&predecessor?{previousTaskId:previous.id,previousSegmentId:predecessor.id,previousPlayback,...(previousReferenceFrame?{previousReferenceFrame:{...previousReferenceFrame}}:{})}:{})},
      executionSettings:{image:{...settings.image,aspectRatio:story.aspectRatio},video:{...settings.video,ratio:story.aspectRatio||'16:9'}},
      skillApplication:{status:'user-specified',projectId:project.id,binding:projectSkillBinding(story),basePrompt:segment.prompt,appliedAt},
      createdAt:appliedAt,updatedAt:appliedAt};
    return task;
}

/** Re-enter only local preparation; a submitted task is queried, never replayed through this executor. */
export async function executeFrameVideoTask(runtime:MediaExecutionPort,task:ProductionTask,signal:AbortSignal):Promise<void> {
  signal.throwIfAborted();
  ensure(isLocalMediaPreparation(runtime.getTask(task.id)),'原片段已进入提交阶段，请查询原任务，不能重复提交');
  if(task.frame?.revision) {
    const result = await submitFrameVideoRevision(runtime,task,signal);
    await completeFrameVideo(videoAcceptancePort(runtime),task,result);
    return;
  }
  await prepareFrameVideoTask(runtime,task,signal,{compilePrompt:false});
  const directory=path.join(runtime.projectRoot(task.projectId),'generations',task.id);
  runtime.reserveSubmission(task.id);
  runtime.recordTaskEvent(task.id,'submitting','已开始调用生成服务；费用与完成时间以服务返回为准。');
  const result=await runtime.submitVideo({prompt:task.prompt,images:task.inputImagePaths!,...(task.inputVideos?.length?{videos:task.inputVideos}:{}),duration:task.sourceDuration!,outputDir:directory,signal,executionSettings:task.executionSettings!.video});
  await completeFrameVideo(videoAcceptancePort(runtime),task,result);
}

export async function prepareFrameVideoTask(runtime:MediaExecutionPort,task:ProductionTask,signal:AbortSignal,{compilePrompt=true}:{compilePrompt?:boolean}={}):Promise<void> {
  const frame=task.frame;
  if(frame?.directInputs){
    const direct=frame.directInputs;
    signal.throwIfAborted();
    ensure(!runtime.getProject(task.projectId).archivedAt,'项目已归档，未提交视频');
    const count=task.inputRevisionIds.length;
    ensure(count>0&&task.inputAssetReferenceIds?.length===count&&task.executionSettings?.video&&Number.isInteger(task.sourceDuration)&&task.sourceDuration!>0&&direct.prompt.trim()&&!task.inputVideos?.length,'排队任务的原始输入不完整，未提交视频');
    ensure(!!direct.previous===!!frame.previousTaskId,'排队任务的接续来源不完整，未提交视频');
    const images=await verifiedFrozenImages(runtime,task,count,signal);
    resetVideoPreparation(task,direct.prompt,images);
    if(direct.previous){
      const previous=runtime.getTask(frame.previousTaskId);
      ensure(previous?.projectId===task.projectId&&previous.kind==='video'&&previous.targetType==='segment'&&previous.targetId===frame.previousSegmentId&&previous.status==='completed'&&previous.filePath,'排队任务引用的上一段视频不可用');
      const source=await runtime.resolveAsset(task.projectId,previous.filePath);
      const directory=path.join(runtime.projectRoot(task.projectId),'generations',task.id);
      await fs.mkdir(directory,{recursive:true});
      const tail=path.join(directory,'previous-tail.png');
      const {duration,requiresAudio,playback,hash}=direct.previous;
      const validation=await inspectVideoMedia({ffmpeg:runtime.ffmpeg,ffprobe:runtime.ffprobe,filename:source.filename,expectedDuration:duration,
        aspectRatio:task.executionSettings.video.ratio,requireAudio:requiresAudio,playback,expectedHash:hash,signal});
      const captured=frame.previousReferenceFrame?await copyVideoReference(runtime,task.projectId,frame.previousReferenceFrame,validation.hash,tail,signal):await extractVideoTailFrame({ffmpeg:runtime.ffmpeg,ffprobe:runtime.ffprobe,filename:source.filename,output:tail,signal,playback:validation.playback});
      appendVideoTail(task,tail,captured);
    }
    validateMotionAliases(task.prompt,task.inputImagePaths!.length,[]);
    signal.throwIfAborted();runtime.saveTask(task);
    return;
  }
  const {project,program,segment}=videoTaskSegment(runtime,task);
  ensure(task.sourcePrompt===undefined||task.sourcePrompt===segment.prompt,'当前片段的提示词已变化，请重新生成');
  ensure(task.sourceDuration===undefined||task.sourceDuration===segment.duration,'当前片段的时长已变化，请重新生成');
  const route=frameSegmentRoute(project,segment);
  const predecessor=framePreviousSegment(program,segment);
  const previous=predecessor?frameContinuityVideo(project,predecessor,runtime.projectTasks(project.id)):undefined;
  ensure(!predecessor||previous&&previous.id===task.frame?.previousTaskId,'前一段已采用视频已变化，请重新核对并生成');
  const selection=selectFrameReferences(segment.prompt,segment.referenceAssetIds);
  ensure(selection.referenceIds.length>0,'当前片段至少需要一张实际参考图');
  const referenceIds=selection.referenceIds,authoredPrompt=selection.prompt;
  const previs=route==='previs',videos=task.inputVideos||[];
  ensure(!previs||framePrevisBindingCurrent(project,program,segment),'白模引用已过期，请重新检查并采用');
  ensure(videos.length===(previs?1:0),'任务白模输入缺失或与所选路线不符');
  const expected=previs?previsVideoInput(segment.previs!):undefined;
  if(expected){
    ensure(frameHash({...videos[0],path:''})===frameHash({...expected,path:''}),'任务引用的白模版本已变化');
  }
  ensure(referenceIds.length===task.inputRevisionIds.length&&task.inputImagePaths&&task.inputImagePaths.length>=referenceIds.length,'片段原始参考图缺失，请重新生成');
  ensure(!task.inputAssetReferenceIds||referenceIds.every((id,index)=>id===task.inputAssetReferenceIds![index]),'当前片段的参考图片已变化，请重新生成');
  // Paused preparation must restart from the authored input, not accumulate the prior compilation or tail.
  const images=task.frozenImageInputs?await verifiedFrozenImages(runtime,task,referenceIds.length,signal):task.inputImagePaths.slice(0,referenceIds.length);
  if(!task.frozenImageInputs)await verifyVideoReferenceImages(videoAcceptancePort(runtime),project,segment,task,referenceIds);
  resetVideoPreparation(task,authoredPrompt,images);delete task.skillApplication;
  const directory=path.join(runtime.projectRoot(project.id),'generations',task.id);await fs.mkdir(directory,{recursive:true});
  if(previous){
    const tail=path.join(directory,'previous-tail.png'),captured=await tailFrame(videoAcceptancePort(runtime),project,predecessor!,previous,tail,signal,task.frame!.previousPlayback,task.frame!.previousReferenceFrame);
    appendVideoTail(task,tail,captured);
  }
  if(compilePrompt)await runtime.applySkill(task,signal);
  else {
    task.skillApplication={status:'user-specified',projectId:project.id,binding:projectSkillBinding(frameProgramSourceProject(project,program)),basePrompt:authoredPrompt,appliedAt:task.updatedAt};
    runtime.saveTask(task);
  }
  validateMotionAliases(task.prompt,task.inputImagePaths.length,videos);
  if(expected){
    await runtime.validatePrevis(project.id,expected,segment.duration,signal,{assetIds:referenceIds,revisionIds:task.inputRevisionIds,paths:task.inputImagePaths});
    await runtime.validatePrevis(project.id,videos[0],segment.duration,signal);
  }
  signal.throwIfAborted();if(compilePrompt)runtime.assertSkillCurrent(task);
}
/** Returns undefined for legacy tasks. Completion saves results, adoption remains an explicit action. */
export async function completeFrameVideo(runtime:VideoAcceptancePort,task:ProductionTask,result:VideoResult,{recoverCancelled=false,signal}:{recoverCancelled?:boolean;signal?:AbortSignal}={}):Promise<ProductionTask|undefined> {
  if(task.targetType!=='segment')return undefined;
  const fresh=runtime.getTask(task.id) as FrameTask;
  fresh.remoteId=result.remoteId||fresh.remoteId;fresh.submissionState='submitted';fresh.error=result.error;
  if(result.filePath){
    fresh.filePath=result.filePath;
    try {
      const source=await runtime.resolveAsset(task.projectId,result.filePath);fresh.filePath=source.filename;
      if(result.status==='completed'){
        const project=runtime.getProject(task.projectId);
        const segment=project.frame?.programs.find(program=>program.id===task.frame?.programId)?.segments.find(segment=>segment.id===task.targetId);
        ensure(task.sourceDuration!==undefined||segment,'任务缺少原始片段时长');
        fresh.mediaValidation=await inspectVideoMedia({ffmpeg:runtime.options.ffmpeg,ffprobe:runtime.options.ffprobe,filename:source.filename,expectedDuration:task.sourceDuration??segment!.duration,aspectRatio:task.sourceAspectRatio||project.aspectRatio,requireAudio:task.sourceRequiresAudio??(segment?videoRequiresAudio(project,segment.sourceShotIds):true),signal});
      }
    }catch(error){
      if(signal?.aborted)return runtime.getTask(task.id);
      copyTaskPauses(fresh,runtime.getTask(task.id));
      fresh.status=runtime.getTask(task.id).status==='cancelled'?'cancelled':'failed';fresh.remoteResolution=result.status==='completed'?'completed':undefined;delete fresh.mediaValidation;fresh.error=`生成结果未通过媒体验收：${error instanceof Error?error.message:String(error)}`;
      return runtime.saveTask(fresh);
    }
  }
  if(signal?.aborted)return runtime.getTask(task.id);
  const finished=result.status==='completed'&&!!result.filePath;
  fresh.remoteResolution=result.status==='failed'?'failed':finished?'completed':undefined;
  copyTaskPauses(fresh,runtime.getTask(task.id));
  if(runtime.getTask(task.id).status==='cancelled'&&!(recoverCancelled&&finished))fresh.status='cancelled';
  else fresh.status=result.status==='completed'&&!finished?'pending':result.status;
  if(result.status==='completed'&&!finished)fresh.error='服务报告完成，尚未取得视频文件，请查询原任务';
  return runtime.saveTask(fresh);
}
export async function adoptFrameVideo(runtime:FrameVideoAdoptionPort,input:Record<string,unknown>) {
  const {project,program,segment}=currentSegment(runtime,input.projectId,input.segmentId),task=runtime.getTask(input.taskId) as FrameTask;
  checkSelectedRevision(program,input);
  ensure(task.projectId===project.id&&task.targetType==='segment'&&task.targetId===segment.id&&task.status==='completed'&&task.filePath,'请选择本片段已完成的视频版本');
  const signature=frameHistoricalAdoptionSignature(project,program,segment);
  const exact=frameVideoTaskMatches(project,program,segment,task);
  const adoptable=exact&&frameVideoAdoptionReady(project,segment,task,createTaskRepository(runtime.store).project(project.id));
  const acceptHistorical=!adoptable&&input.acceptHistorical===true;
  const sourceProgram=acceptHistorical?project.frame?.programs.find(item=>item.id===task.frame?.programId):undefined;
  const sourceSegment=sourceProgram?.segments.find(item=>item.id===segment.id);
  if(acceptHistorical){
    ensure(sourceProgram&&sourceSegment&&task.frame?.inputSignature,'找不到该视频对应的历史方案，不能作为历史结果采用');
    ensure((sourceSegment.route||sourceProgram!.route||'direct')===frameSegmentRoute(project,segment),'历史视频来自另一种制作路线，请切换到对应路线后再采用');
  }else{
    ensure(exact,'该视频与当前提示词、素材或前段版本不一致；如已人工核对该视频仍适用，请选择采用历史结果');
    ensure(adoptable,'本段原接续证据不全，请预览后明确采用历史结果');
  }
  const customRange=input.inSeconds!==undefined||input.outSeconds!==undefined;
  const playback=customRange?{inSeconds:Number(input.inSeconds??0),outSeconds:Number(input.outSeconds??recordedDuration(task,segment))}:undefined;
  const validation=await validateFrameVideoMedia(runtime,project,segment,task,playback);
  // Re-read after filesystem IO so adoption never replaces simultaneous edits.
  const fresh=currentSegment(runtime,input.projectId,input.segmentId);
  ensure(fresh.program.id===program.id&&fresh.segment.adoptedTaskId===segment.adoptedTaskId&&frameHash(fresh.segment.adoptedPlayback??null)===frameHash(segment.adoptedPlayback??null),'采用期间方案或本段已采用视频已变化，请核对后再采用');
  const freshSignature=frameSegmentSignature(fresh.project,fresh.program,fresh.segment);
  const scopedSignature=frameHistoricalAdoptionSignature(fresh.project,fresh.program,fresh.segment);
  if(acceptHistorical)ensure(task.frame?.inputSignature&&scopedSignature===signature,'采用期间当前提示词、素材或方案已变化，请重新核对历史结果');
  else ensure(frameVideoTaskMatches(fresh.project,fresh.program,fresh.segment,task),'采用期间片段或素材已变化');
  if(!acceptHistorical)ensure(frameVideoAdoptionReady(fresh.project,fresh.segment,task,createTaskRepository(runtime.store).project(project.id)),'采用期间片段输入已变化');
  fresh.segment.adoptedTaskId=task.id;fresh.segment.adoptedPlayback={...validation.playback,mediaHash:validation.hash};
  delete fresh.segment.continuityTaskId;
  delete fresh.segment.continuityPlayback;
  if(acceptHistorical)fresh.segment.adoptedHistorical={taskInputSignature:task.frame!.inputSignature!,currentSignature:freshSignature,scopedSignature,sourceProgramId:sourceProgram!.id,sourceProgramRevision:sourceProgram!.revision,acceptedAt:runtime.timestamp()};
  else delete fresh.segment.adoptedHistorical;
  return runtime.saveProject(fresh.project);
}
export function validSegmentPrompt(segment:FrameVideoSegment):boolean {return typeof segment.prompt==='string'&&!!segment.prompt.trim()&&[...segment.prompt].length<=FRAME_PRODUCT_CAPACITY.promptChars;}
