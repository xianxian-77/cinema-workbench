import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {frameAllowsReferenceDrafts} from '../../../shared/frame-references';
import {frameVideoModelCapabilities} from '../../../shared/video-model-capabilities';
import {createTaskRepository} from '../repositories';
import {ensure} from '../../core/files';
import {UNHANDLED} from '../contracts';
import type {FrameState,FrameVideoProgram} from '../../../shared/frame-types';
import {blocksNewSubmission} from '../queue';
import {newFrameState,getFrameProgram,frameBreakdownAvailable,frameScriptSignature,frameSelectedStageBreakdown,frameSegmentVideo,retainFrameSegmentContinuity,type FrameProject} from '../frame/state';
import {framePlanningStorySignature,frameProgramMatchesPlanningStory} from '../frame/program-inputs';
import {framePromptTask,startFrameProgram,resumeFrameProgram,cancelFrameProgram,removeFrameProgram} from '../frame/prompts';
import {generateFrameVideo,adoptFrameVideo} from '../frame/video';
import {captureVideoReference,readVideoReferenceTimeline,recoverVideoReferences} from '../frame/video-reference-frame';
import {selectFrameReferences} from '../frame/video-reference-selection';
import {cancelVideoPromptRevision,reviseVideoPrompt} from '../frame/video-revision';
import {regenerateFrameVideoRevision} from '../frame/video-revision-submit';
import {frameAssetInEpisode,frameAssetReferenceCurrent,frameAssetAdoptedRevision,frameDefaultPlanningReferenceIds,framePlanningCharacter,framePlanningReferenceRevision} from '../../../shared/frame-asset-state';
import {frameProgramPlanningSettings} from '../../../shared/frame-planning';
import {frameProgramRoute} from '../../../shared/frame-routes';
import {normalizeFrameCameraConstraints} from '../../../shared/frame-camera-constraints';
import {prepareFrameAtmosphere} from '../frame/atmosphere';
import {framePrevisTasks,generateFrameDirectSegment,rewriteFrameProgramPrompts,enrichFrameProgramAudio,setFrameRoute,startFramePrevis,resumeFramePrevis,cancelFramePrevis,adoptFramePrevis} from '../frame/previs';
import {automationPolicy,frameAutomationUsedSubmissions} from '../draft-core';
import {frameAutomationUsedModelCalls} from '../skill-metrics';
import {frameWorkflowProgress,frameAdoptableVideoTaskIds,frameSegmentPlanBlockers} from '../frame/state';
import {createFrameProgramDraft,saveFrameSegment,removeFrameSegment,reorderFrameSegments,readFrameProgramWorkspace,updateFrameProgram,saveAtmosphereCrops,selectFrameProgram,frameSavedPromptDuration,frameSegmentEditSignature} from '../frame/workspace';
import {frameReferenceImpacts} from '../frame/reference-bindings';
import {projectExportReady} from '../automation';
import {frameAtmospherePort,frameContentPort,framePrevisPort,framePromptPort,frameVideoAdoptionPort,frameVideoRegenerationPort,frameVideoRevisionPort,frameVideoSubmissionPort} from '../frame/ports';
import {needsFrameStageShots,prepareFrameStageShots} from '../frame/content';

type FrameStatePort = Parameters<typeof framePrevisTasks>[0] & Parameters<typeof framePromptTask>[0] & {
  store:Parameters<typeof createTaskRepository>[0];
  settings:{video:{model:string}};
};
type FrameActionPort = FrameStatePort & Parameters<typeof readFrameProgramWorkspace>[0] & Parameters<typeof projectExportReady>[0]
  & Parameters<typeof frameAtmospherePort>[0] & Parameters<typeof frameContentPort>[0] & Parameters<typeof framePrevisPort>[0] & Parameters<typeof framePromptPort>[0]
  & Parameters<typeof frameVideoAdoptionPort>[0] & Parameters<typeof frameVideoRegenerationPort>[0]
  & Parameters<typeof frameVideoRevisionPort>[0] & Parameters<typeof frameVideoSubmissionPort>[0];

type FrameStateReadPort = FrameStatePort & Parameters<typeof projectExportReady>[0];

async function readFrameStateAction(host:FrameStateReadPort,input:Record<string,unknown>):Promise<FrameState> {
  const project=host.getProject(input.projectId);
  ensure(project.frame,'请先启用 FRAME 制作流程');
  const valid=project.lastExportTaskId?await projectExportReady(host,project,project.lastExportTaskId):undefined;
  return readFrameState(host,project,valid);
}

export function createFrameActionHandler(host:FrameActionPort) {
  const previs=framePrevisPort(host),prompts=framePromptPort(host),atmosphere=frameAtmospherePort(host);
  const submitVideo=frameVideoSubmissionPort(host),adoptVideo=frameVideoAdoptionPort(host),reviseVideo=frameVideoRevisionPort(host),regenerateVideo=frameVideoRegenerationPort(host);
  const workspace={
    getProject:previs.getProject,saveProject:previs.saveProject,isClosed:previs.isClosed,uid:previs.uid,timestamp:previs.timestamp,
    resolveAsset:previs.resolveAsset,projectRoot:previs.projectRoot,
    store:{get:previs.store.get,query:previs.store.query,put:previs.store.put,transaction:previs.store.transaction},
    settings:previs.settings,
  };
  const state={getProject:workspace.getProject,store:{get:previs.store.get,list:previs.store.list,query:previs.store.query},settings:previs.settings};
  const exportVerifier={getTask:adoptVideo.getTask,getProject:workspace.getProject,projectRoot:workspace.projectRoot,resolveAsset:workspace.resolveAsset,store:state.store,options:adoptVideo.options};
  return (action:string,input:Record<string,unknown>)=>action==='frame.state'
    ?readFrameStateAction({...state,...exportVerifier},input)
    :dispatchFrameAction(action,input,{workspace,state,previs,prompts,atmosphere,submitVideo,adoptVideo,reviseVideo,regenerateVideo,prepareStageShots:request=>prepareFrameStageShots(frameContentPort(host),request)});
}

export function readFrameState(runtime:FrameStatePort,project:FrameProject,verifiedExport?:boolean):FrameState {
  ensure(project.frame,'请先启用 FRAME 制作流程');
  const planningStorySignature=framePlanningStorySignature(project);
  const program=getFrameProgram(project),task=framePromptTask(runtime,project.frame.promptTaskId,{project,signature:planningStorySignature});
  const tasks=createTaskRepository(runtime.store).project(project.id);
  const run=project.frame.automation,projectSubmissions=runtime.store.get<{count:number}>('submission-ledger',project.id)?.count||0;
  const automationUsage=run?{submissions:frameAutomationUsedSubmissions(runtime.store,project.id,run,projectSubmissions),modelCalls:frameAutomationUsedModelCalls(runtime.store,project.id,run),projectSubmissions,projectSubmissionLimit:automationPolicy(project.automationPolicy).maxSubmissions}:undefined;
  const progress=frameWorkflowProgress(project,tasks,verifiedExport);
  const adoptableVideoTaskIds=frameAdoptableVideoTaskIds(project,program,tasks);
  const frame={
    version:project.frame.version,
    programs:[],
    ...(project.frame.automation?{automation:project.frame.automation}:{}),
    ...(project.frame.productionRoute?{productionRoute:project.frame.productionRoute}:{}),
    ...(project.frame.routePlanning?{routePlanning:project.frame.routePlanning}:{}),
    ...(project.frame.clearedStages?{clearedStages:project.frame.clearedStages}:{}),
    ...(project.frame.promptTaskId?{promptTaskId:project.frame.promptTaskId}:{}),
  };
  const model=runtime.settings?.video?.model??'';
  const segmentPlans=program?.segments.map(segment=>({segmentId:segment.id,blockers:frameSegmentPlanBlockers(project,program,segment,model)}))||[];
  const segmentEditSignatures=program&&Object.fromEntries(program.segments.map(segment=>[segment.id,frameSegmentEditSignature(project,program,segment)]));
  return {frame,automationUsage,program,planningStorySignature,...(program?{programMatchesPlanningStory:frameProgramMatchesPlanningStory(project,program,planningStorySignature)}:{}),breakdownAvailable:frameBreakdownAvailable(project),maxSegmentDurationSec:frameVideoModelCapabilities(model).maxDurationSec,previsTasks:framePrevisTasks(runtime,project.id),promptTask:task?.projectId===project.id?task:undefined,readySegmentIds:(program?.segments || []).filter(segment=>frameSegmentVideo(project,segment,tasks)).map(segment=>segment.id),readySegmentPlanIds:segmentPlans.filter(item=>!item.blockers.length).map(item=>item.segmentId),segmentPlanBlockers:segmentPlans.filter(item=>item.blockers.length),segmentEditSignatures,adoptableVideoTaskIds,...progress};
}
export function handleFrameAction(action:'frame.state',input:Record<string,unknown>,runtime:FrameStateReadPort):Promise<FrameState>;
export function handleFrameAction(action:string,input:Record<string,unknown>,runtime:FrameActionPort):Promise<unknown|typeof UNHANDLED>;
export async function handleFrameAction(action:string,input:Record<string,unknown>,runtime:FrameStateReadPort|FrameActionPort):Promise<unknown|typeof UNHANDLED> {
  if(action==='frame.state')return readFrameStateAction(runtime,input);
  if(!('withSubmissionLock' in runtime))return UNHANDLED;
  return createFrameActionHandler(runtime)(action,input);
}

type FrameActions = {
  workspace:Parameters<typeof readFrameProgramWorkspace>[0];
  state:FrameStatePort;
  previs:ReturnType<typeof framePrevisPort>;
  prompts:ReturnType<typeof framePromptPort>;
  atmosphere:ReturnType<typeof frameAtmospherePort>;
  submitVideo:ReturnType<typeof frameVideoSubmissionPort>;
  adoptVideo:ReturnType<typeof frameVideoAdoptionPort>;
  reviseVideo:ReturnType<typeof frameVideoRevisionPort>;
  regenerateVideo:ReturnType<typeof frameVideoRegenerationPort>;
  prepareStageShots(input:Record<string,unknown>):Promise<void>;
};

async function dispatchFrameAction(action:string,input:Record<string,unknown>,ports:FrameActions):Promise<unknown|typeof UNHANDLED> {
  const {workspace:runtime,state,previs,prompts,atmosphere,submitVideo,adoptVideo,reviseVideo,regenerateVideo}=ports;
  if(action==='frame.video.recoverReferences')return recoverVideoReferences(runtime,input);
  if(action==='frame.video.captureReference'||action==='frame.video.referenceTimeline'){
    const host={...submitVideo,options:adoptVideo.options};
    return action==='frame.video.captureReference'?captureVideoReference(host,input):readVideoReferenceTimeline(host,input);
  }
  if(action==='frame.program.workspace')return readFrameProgramWorkspace(runtime,input);
  if(action==='frame.atmosphere.crop')return saveAtmosphereCrops(runtime,input);
  if(action==='frame.program.referenceImpact')return frameReferenceImpacts(runtime.getProject(input.projectId),typeof input.programId==='string'?input.programId:undefined,typeof input.assetId==='string'?input.assetId:undefined);
  if(action==='frame.program.createDraft'||action==='frame.segment.save'||action==='frame.segment.remove'||action==='frame.program.reorderSegments'){
    const project=action==='frame.program.createDraft'?createFrameProgramDraft(runtime,input):action==='frame.segment.save'?await saveFrameSegment(runtime,input):action==='frame.segment.remove'?removeFrameSegment(runtime,input):reorderFrameSegments(runtime,input);
    return readFrameState(state,project);
  }
  if(action==='frame.video.revisePrompt')return reviseVideoPrompt(reviseVideo,input);
  if(action==='frame.video.cancelRevision')return cancelVideoPromptRevision(reviseVideo,input);
  if(action==='frame.video.regenerateRevision')return regenerateFrameVideoRevision(regenerateVideo,input);
  if(action==='frame.atmosphere.prepare')return prepareFrameAtmosphere(atmosphere,input);
  const supported=['frame.enable','frame.program.generate','frame.program.remove','frame.program.resume','frame.program.cancel','frame.program.save','frame.program.select','frame.program.rewritePrompts','frame.program.addAudio','frame.video.generate','frame.video.adopt','frame.route.set','frame.segment.continuity','frame.segment.generate','frame.previs.generate','frame.previs.resume','frame.previs.cancel','frame.previs.adopt'];
  if(!supported.includes(action))return UNHANDLED;
  const project=runtime.getProject(input.projectId) as FrameProject;
  if(action==='frame.enable'){
    if(project.frame)return readFrameState(state,project);
    ensure(!project.archivedAt,'请先恢复项目');
    ensure(!previs.busyProjects.has(project.id)&&!createTaskRepository(runtime.store).project(project.id).some(task=>task.projectId===project.id&&blocksNewSubmission(task)),'请先完成或核实当前制作任务，再切换流程');
    project.frame=newFrameState();project.automationPolicy={mode:'manual',maxSubmissions:project.automationPolicy?.maxSubmissions??500,maxRetries:0};runtime.saveProject(project);
    return readFrameState(state,project);
  }
  ensure(project.frame,'请先启用 FRAME 制作流程');
  ensure(!project.archivedAt,'请先恢复项目');
  switch(action){
    case 'frame.segment.continuity':{
      ensure(input.mode==='previous'||input.mode==='independent','请选择前段接续或独立片段');
      const current=getFrameProgram(project),original=current?.segments.find(segment=>segment.id===input.segmentId);
      ensure(current&&original,'请先选择要更新接续方式的片段');
      if((original.continuityMode||'previous')===input.mode)return readFrameState(state,project);
      const program=structuredClone(current),segment=program.segments.find(item=>item.id===original.id)!;
      segment.continuityMode=input.mode;retainFrameSegmentContinuity(segment);
      return readFrameState(state,updateFrameProgram(runtime,project,program));
    }
    case 'frame.route.set':await setFrameRoute(previs,input);return readFrameState(state,runtime.getProject(project.id));
    case 'frame.segment.generate':await generateFrameDirectSegment(previs,input);return readFrameState(state,runtime.getProject(project.id));
    case 'frame.program.rewritePrompts':await rewriteFrameProgramPrompts(previs,input);return readFrameState(state,runtime.getProject(project.id));
    case 'frame.program.addAudio':await enrichFrameProgramAudio(previs,input);return readFrameState(state,runtime.getProject(project.id));
    case 'frame.previs.generate':return startFramePrevis(previs,input);
    case 'frame.previs.resume':return resumeFramePrevis(previs,input);
    case 'frame.previs.cancel':return cancelFramePrevis(previs,input);
    case 'frame.previs.adopt':await adoptFramePrevis(previs,input);return readFrameState(state,runtime.getProject(project.id));
    case 'frame.program.generate':{
      const stage=frameSelectedStageBreakdown(project);
      if(stage){
        ensure(project.script.trim()&&frameBreakdownAvailable(project),'请先采用与当前剧本对应的分场方案');
        if(frameProgramRoute(project)==='direct'&&input.outlineOnly!==true&&input.historicalTaskId===undefined)return startFrameProgram(prompts,input);
        if(!needsFrameStageShots(project)){
          await ports.prepareStageShots(input);
          return startFrameProgram(prompts,input);
        }
        ensure(!prompts.isClosed(),'项目已关闭或归档');
        const route=frameProgramRoute(project),program=getFrameProgram(project);
        const planning=program?frameProgramPlanningSettings(program):project.frame.routePlanning?.[route];
        const settings=input.schemeSettings as FrameVideoProgram['schemeSettings'];
        if(settings){
          ensure(settings.route===route,'当前路线与生成设置不一致，请重新选择');
          if(settings.route==='previs')normalizeFrameCameraConstraints(settings);
          else ensure(['previous','independent'].includes(settings.continuity),'请选择片段承接方式');
        }
        const notes=input.notes===undefined?(planning?.notes??''):typeof input.notes==='string'?input.notes:'';
        ensure([...notes].length<=FRAME_PRODUCT_CAPACITY.instructionChars,'补充要求超过产品容量，原文保留，请分批处理');
        const defaults=frameDefaultPlanningReferenceIds(project);
        const rawIds=input.referenceAssetIds??planning?.referenceAssetIds??defaults;
        const ids=Array.isArray(rawIds)?rawIds.filter(id=>!String(id).startsWith('script-ref:')):rawIds;
        const allowDrafts=frameAllowsReferenceDrafts(project,route);
        const message=`请选择 1–${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张已采用的资产图片`;
        ensure(Array.isArray(ids)&&(allowDrafts||ids.length>0)&&ids.every(id=>typeof id==='string'),message);
        const roles=[...new Set(ids)].filter(id=>{
          const asset=project.assets.find(item=>item.id===id);
          if(!asset&&allowDrafts)return true;
          ensure(asset,'参考资产不属于当前分集的角色');
          return framePlanningCharacter(asset);
        });
        const referenceAssetIds=roles.length||allowDrafts?roles:defaults;
        ensure((allowDrafts||referenceAssetIds.length>0)&&referenceAssetIds.length<=FRAME_PRODUCT_CAPACITY.referenceSelectionItems,message);
        for(const id of allowDrafts?[]:referenceAssetIds){
          const asset=project.assets.find(item=>item.id===id)!;
          const revision=framePlanningReferenceRevision(project,asset);
          ensure(revision?.imagePath,`「${asset.name}」本版选定的图片不可用，请到资产柜重新选择`);
          try{await runtime.resolveAsset(project.id,revision.imagePath);}
          catch{throw Error(`「${asset.name}」本版选定的图片文件不可读取，请到资产柜恢复或重新选择`);}
        }
        const latest=runtime.getProject(project.id);
        ensure(latest.frame?.selectedBreakdownId===stage.id&&frameScriptSignature(latest)===frameScriptSignature(project)&&frameProgramRoute(latest)===route,'准备素材期间剧本、分场或制作路线已变化，请重试');
        const preparedInput={...input,notes,referenceAssetIds};
        await ports.prepareStageShots(preparedInput);
        const prepared=runtime.getProject(project.id);
        ensure(prepared.frame?.selectedBreakdownId===stage.id&&frameProgramRoute(prepared)===route,'准备分镜期间分场或制作路线已变化，请重试');
        return startFrameProgram(prompts,preparedInput);
      }
      return startFrameProgram(prompts,input);
    }
    case 'frame.program.remove':removeFrameProgram(prompts,input);return readFrameState(state,runtime.getProject(project.id));
    case 'frame.program.resume':return resumeFrameProgram(prompts,input);
    case 'frame.program.cancel':return cancelFrameProgram(prompts,input);
    case 'frame.video.generate':return generateFrameVideo(submitVideo,input);
    case 'frame.video.adopt':return adoptFrameVideo(adoptVideo,input);
    case 'frame.program.select':return readFrameState(state,selectFrameProgram(runtime,project,input));
    case 'frame.program.save':{
      const current=getFrameProgram(project);ensure(current&&current.id===input.programId,'当前视频方案已变化，请刷新');
      const hasPrompt=input.prompt!==undefined||input.segmentId!==undefined,hasSettings=input.notes!==undefined||input.planningReferenceAssetIds!==undefined,hasManualRequirements=input.manualRequirements!==undefined;
      ensure(hasPrompt||hasSettings||hasManualRequirements,'请提供需要保存的提示词、规划设置或人工保留要求');
      if(hasManualRequirements){
        ensure(input.expectedRevision===current.revision,'人工要求对应的方案版本已变化，请刷新后保存');
        ensure(Array.isArray(input.manualRequirements)&&input.manualRequirements.length<=FRAME_PRODUCT_CAPACITY.narrativeItems,'人工保留要求须为有效列表');
        const seen=new Set<string>();
        for(const value of input.manualRequirements){
          ensure(value&&typeof value==='object'&&typeof value.id==='string'&&value.id.trim()&&value.id.length<=1000&&!seen.has(value.id),'人工要求标识无效或重复');
          ensure(typeof value.text==='string'&&!!value.text.trim()&&[...value.text].length<=FRAME_PRODUCT_CAPACITY.instructionChars&&typeof value.locked==='boolean','人工要求须包含完整文本和保留选择');seen.add(value.id);
        }
      }
      const baseline=frameProgramPlanningSettings(current),notes=input.notes===undefined?baseline.notes:input.notes;
      ensure(typeof notes==='string'&&[...notes].length<=FRAME_PRODUCT_CAPACITY.instructionChars,'补充要求超过产品容量，原文保留，请分批处理');
      const ids=input.planningReferenceAssetIds===undefined?baseline.referenceAssetIds:input.planningReferenceAssetIds;
      ensure(Array.isArray(ids)&&ids.length<=FRAME_PRODUCT_CAPACITY.referenceSelectionItems&&ids.every(id=>typeof id==='string'&&!!id&&id.length<=100)&&new Set(ids).size===ids.length,`规划素材需要0–${FRAME_PRODUCT_CAPACITY.referenceSelectionItems}个不重复的资产标识`);
      const references=(value:FrameProject)=>ids.map(id=>{
        const asset=value.assets.find(item=>item.id===id);ensure(asset&&frameAssetInEpisode(value,asset),'规划素材不属于当前分集');
        const revision=frameAssetAdoptedRevision(asset);ensure(revision&&frameAssetReferenceCurrent(value,asset),`规划素材「${asset.name}」需要当前有效的已采用图片`);
        return {id:asset.id,revisionId:revision.id,path:revision.imagePath};
      });
      const checked=input.planningReferenceAssetIds===undefined?undefined:references(project);
      if(checked)for(const reference of checked)await runtime.resolveAsset(project.id,reference.path);
      const originalSegment=hasPrompt?current.segments.find(item=>item.id===input.segmentId):undefined;
      if(hasPrompt){
        ensure(typeof input.prompt==='string'&&!!input.prompt.trim()&&[...input.prompt].length<=FRAME_PRODUCT_CAPACITY.promptChars,'请输入完整提示词；超过产品容量时原文保留，请分批处理');
        ensure(originalSegment,'找不到视频片段');selectFrameReferences(input.prompt,originalSegment.referenceAssetIds);
      }
      const latest=runtime.getProject(project.id) as FrameProject,latestProgram=getFrameProgram(latest);
      ensure(!latest.archivedAt&&!runtime.isClosed(),'项目已关闭，请重新打开后保存');
      ensure(latestProgram?.id===current.id,'保存期间方案已变化，请刷新');
      if(input.expectedRevision!==undefined)ensure(latestProgram.revision===input.expectedRevision,'保存期间方案修订已变化，请核对原草稿');
      ensure(!hasSettings||JSON.stringify(frameProgramPlanningSettings(latestProgram))===JSON.stringify(baseline),'规划设置已在其他位置更新，请刷新后核对');
      if(checked)ensure(JSON.stringify(references(latest))===JSON.stringify(checked),'保存期间规划素材已变化，请刷新后核对');
      // Re-read after preflight so a concurrent video adoption is never overwritten.
      const program=structuredClone(latestProgram),segment=hasPrompt?program.segments.find(item=>item.id===input.segmentId):undefined;
      if(hasPrompt)ensure(segment&&segment.prompt===originalSegment!.prompt&&JSON.stringify(segment.referenceAssetIds)===JSON.stringify(originalSegment!.referenceAssetIds),'保存期间片段已变化，请刷新后核对');
      const duration=segment?frameSavedPromptDuration({...segment,prompt:input.prompt as string})??segment.duration:undefined;
      const promptChanged=!!segment&&(segment.prompt!==input.prompt||segment.duration!==duration);
      const manualChanged=hasManualRequirements&&JSON.stringify(program.manualRequirements||[])!==JSON.stringify(input.manualRequirements);
      if(manualChanged)program.manualRequirements=structuredClone(input.manualRequirements) as NonNullable<typeof program.manualRequirements>;
      if(hasSettings)program.planningSettings={notes,referenceAssetIds:[...ids]};
      if(promptChanged||manualChanged){
        if(promptChanged){
          if(segment!.prompt!==input.prompt){delete segment!.promptDocument;delete segment!.preparationIssue;}
          segment!.prompt=input.prompt as string;segment!.duration=duration!;segment!.promptAuthorship='manual';retainFrameSegmentContinuity(segment!);
        }
        return readFrameState(state,updateFrameProgram(runtime,latest,program));
      }else latest.frame!.programs[latest.frame!.programs.findIndex(item=>item.id===program.id)]=program;
      runtime.saveProject(latest);return readFrameState(state,latest);
    }
  }
  return UNHANDLED;
}
