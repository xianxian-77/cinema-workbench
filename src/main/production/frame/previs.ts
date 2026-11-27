import {promises as fs,statSync} from 'node:fs';
import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {promptSceneHeading,structuredVideoPromptShots,videoPromptLineMatches} from '../../../shared/video-prompt-timing';
import {currentFrameVideoPromptDocument,frameVideoSegmentPromptTimeline,renderFrameVideoPromptDocument,resolveFrameVideoStyleConcept,validateFrameVideoPromptDocument,wholeSecondShotEnds,type FrameVideoPromptDocument} from '../../../shared/frame-video-prompt-document';
import {frameProgramRoute,frameSegmentRoute,setSelectedRouteProgram} from '../../../shared/frame-routes';
import {parseChineseNumber} from '../../../shared/episode-label';
import {frameAutomationRunId,rememberFrameAutomationController} from './automation-context';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import Ajv2020 from 'ajv/dist/2020';
import sharp from 'sharp';
import {ensure,confined,atomicJson} from '../../core/files';
import {previsSkillDispatch,type PrevisSkillStage} from './previs-skill-dispatch';
import {readPrevisMethod} from '../previs-method';
import type {Store} from '../../core/store';
import type {ProductionSettings} from '../../../shared/production-types';
import type {ProductionRuntime, ProductionOptions} from '../contracts';
import type {FramePrevisTask,FrameProductionRoute} from '../../../shared/frame-previs';
import type {FrameVideoSegment} from '../../../shared/frame-types';
import type {PrevisObject,PrevisScene} from '../../../shared/previs-render-types';
import {projectSkillApplicationInstructions,projectSkillBinding} from '../skill-context';
import {promptHash} from '../prompt-compilation';
import {frameHash,frameProgramCurrent,frameStageSignatures,getFrameProgram,framePreviousSegment,retainFrameSegmentContinuity,type FrameProject} from './state';
import {updateFrameProgram} from './workspace';
import {framePrevisFormat,framePrevisBindingCurrent,framePrevisSourceSignature,framePrevisSourcePrompt,framePrevisSourcePromptDocument,framePrevisTaskSourceCurrent} from './previs-state';
import {frameProgramPlanningSettings} from '../../../shared/frame-planning';
import {renderPrevis,validatePrevisScene,validatePrevisShotTiming,previsSceneSchema} from '../previs-renderer';
import {preparePrevisGeometry,PrevisGeometryFailure,untouchedPrevisFailures} from '../previs-geometry';
import {previsSightTargets,PrevisOcclusionFailure} from '../previs-visibility';
import {PrevisMotionFailure} from '../previs-motion';
import {applyPrevisStructureRepair,structureFailures,readStructureRepair,structureRepairInstructions,structureRepairSchema} from './previs-structure-repair';
import {motionRepairSchema,applyPrevisMotionRepair,validatePlannedMotion} from './previs-motion-repair';
import {keyShotIntents,reviewPrevisKeyShots,type BlindAsk,type BlindResult} from '../previs-blind-review';
import {proposeBlindRetake} from './previs-blind-retake';
import {proposeBlindStaging} from './previs-blind-staging';
import {preparePrevisHandoff,previsSceneForEvidence} from '../previs-camera-samples';
import {assessPrevisShots,previsShotReviewSchema} from '../previs-shot-review';
import {priorPrevisGeometryNote} from '../previs-geometry-history';
import {applyCameraRevision,cameraPatchSchema,cameraRevisionShots,readCameraRevision} from './previs-camera-revision';
import {frameCameraConstraintInstructions,programCameraConstraints,reviewFrameCameraConstraints} from '../../../shared/frame-camera-constraints';
import {checkSegmentCamera,programCameraBudget,previsCameraRetryFeedback} from './program-camera';
import {briefForStoryEdit,storyEditPrompt,storyEditCapReviewPrompt,storyEditCapReviewSchema,assertStoryEditAlternative,storyEditSchema,validateStoryEdit,checkStoryEditConformity,storyEditNeedsCapReview,readStoryEditBasis,type StoryEditBasis,type StoryEditCut} from './previs-story-edit';
import {frameProductionContext} from './production-context';
import {intersectSourceRanges,validSourceRanges} from '../../../../resources/frame/source-coordinates.mjs';
import {frameDirector} from './prompts';
import {ensureFrameSegmentDialogue,frameSegmentDialogue,sourceDialogueCatalogSchema} from './previs-segment-dialogue';
import {frameAssetEffectiveInEpisode} from '../../../shared/frame-previs-assets';
import {frameAssetAdoptedUsable,frameAssetInEpisode} from '../../../shared/frame-asset-state';
import {groupProjectIds} from '../episodes';
import {createTaskRepository} from '../repositories';
import {checkPrevisReviewIdle,reviewPrevisInputs} from './previs-asset-review';
import {validSegmentPrompt} from './video';
import {selectFrameReferences} from './video-reference-selection';
import {freezeFrameProgramReferences,remapFrameReferenceAliases,resolveFrameSegmentReference} from './reference-bindings';
import {frameProgramSourceProject,frameStoryValid} from './story-source';
import type {FrameBusyWork,FrameControllers} from './ports';

export type FramePrevisPort = Pick<ProductionRuntime,'getProject'|'saveProject'|'projectRoot'|'resolveAsset'|'uid'|'timestamp'|'isClosed'|'closeStoreWhenIdle'|'withSubmissionLock'> & {
  store: Pick<Store,'get'|'list'|'put'|'query'|'transaction'>;
  options: Pick<ProductionOptions,'resourcesDir'|'emit'|'ffmpeg'|'ffprobe'|'previsRenderer'> & {core: Pick<ProductionOptions['core'],'runFrame'|'runConversation'>};
  active: Pick<FrameControllers,'get'|'set'|'has'|'delete'>;
  busyProjects: Pick<FrameBusyWork,'add'|'delete'|'has'>;
  busyScopes?: Pick<FrameBusyWork,'has'>;
  settings: {video:Pick<ProductionSettings['video'],'model'|'resolution'>};
};

function previsCameraSettings(project:FrameProject,program:NonNullable<ReturnType<typeof getFrameProgram>>){
  return program.schemeSettings?.route==='previs'?program.schemeSettings:programCameraConstraints(project,program.notes);
}
type Json=Record<string,any>;
type RenderedPrevis=Omit<Awaited<ReturnType<typeof renderPrevis>>,'blendHash'> & {blendHash?:string};
function compiledPromptLayout(segment:FrameVideoSegment){
  const document=currentFrameVideoPromptDocument(segment);
  if(document)return {title:document.sceneTitle,sceneIndex:parseChineseNumber(document.sceneNumber??''),shotOffset:document.shots[0].number-1};
  const {prompt}=segment;
  const heading=prompt.split(/\r?\n/u).find(line=>promptSceneHeading.test(line))?.trim();
  if(!heading)return;
  const separator=heading.search(/[|｜]/u);
  const sceneIndex=parseChineseNumber(heading.slice('分场'.length,separator));
  const firstShot=Number(structuredVideoPromptShots(prompt)[0]?.groups?.number.normalize('NFKC'));
  return {title:heading.slice(separator+1).trim(),sceneIndex,shotOffset:Number.isSafeInteger(firstShot)&&firstShot>0?firstShot-1:undefined};
}

function previsPromptLayout(segment:FrameVideoSegment,context:ReturnType<typeof frameProductionContext>,scene:PrevisScene,fps:number){
  const planned=(segment.executionPlan?.localRequest as Json|undefined)?.prompt_layout;
  const part=segment.executionPlan?.part as Json|undefined;
  const compiled=compiledPromptLayout(segment);
  const scenes=context.narrative_scenes??[];
  const associated=scenes.flatMap((candidate,index)=>candidate.shot_ids.some(id=>segment.sourceShotIds.includes(id))?[index+1]:[]);
  const sceneIndex=planned?.sceneIndex??compiled?.sceneIndex??part?.scene_index??(associated.length===1?associated[0]:undefined);
  const title=String(planned?.title||compiled?.title||scenes[(sceneIndex??0)-1]?.heading||segment.title).replace(/[｜\r\n]+/gu,' ').trim()||'本段';
  const shotOffset=compiled?.shotOffset??planned?.shotOffset??0;
  const ends=wholeSecondShotEnds(scene.shots.map(shot=>shot.endFrame/fps),segment.duration);
  ensure(ends,'正式提示词每镜至少1秒，白模镜头数量超过本段总秒数，请重新规划');
  const shots=scene.shots.map((shot,index)=>({id:shot.id,number:shotOffset+index+1,
    duration_sec:ends[index]-(ends[index-1]??0),rendered_duration_sec:Number(((shot.endFrame-shot.startFrame+1)/fps).toFixed(9))}));
  return {prompt_layout:{title,sceneIndex,shotOffset},shots};
}

type PrevisPromptReply={
  document:Pick<FrameVideoPromptDocument,'overview'|'references'|'assetConsistency'|'notes'> & {shots:Pick<FrameVideoPromptDocument['shots'][number],'camera'|'action'>[]};
  warnings:string[];
  shot_review?:unknown;
};

function previsPromptResponseSchema(shotCount:number,review:boolean){
  const text={type:'string',maxLength:FRAME_PRODUCT_CAPACITY.promptChars};
  const list={type:'array',items:text};
  return {type:'object',additionalProperties:false,required:review?['document','warnings','shot_review']:['document','warnings'],properties:{
    document:{type:'object',additionalProperties:false,required:['overview','references','notes','shots'],properties:{
      overview:text,references:list,assetConsistency:text,notes:list,
      shots:{type:'array',minItems:shotCount,maxItems:shotCount,items:{type:'object',additionalProperties:false,required:['camera','action'],properties:{camera:text,action:text}}},
    }},
    warnings:list,...(review?{shot_review:previsShotReviewSchema}:{}),
  }};
}

type StagedTake={scene:PrevisScene;rendered:RenderedPrevis;shots:BlindResult[];changedShotIds:string[]};
type JointCamera={inputHash:string;reason:string;edits:Array<Pick<PrevisScene['shots'][number],'id'|'lens'|'keys'>>;rendered?:RenderedPrevis};
interface SavedPrevisTask extends FramePrevisTask {
  request:Json; rules:string; method:string; ruleHash:string; methodHash:string;
  images:Array<{id:string;path:string;hash:string;sourceHash:string;sourcePath:string;revisionId:string}>;
  plan?:Json; scene?:unknown; cameraBaseScene?:unknown; rendered?:RenderedPrevis;
  revisionBaseline?:{taskId:string;revision:number;sceneHash:string;filePath?:string};
  storyCuts?:StoryEditCut[];
  shotReview?:ReturnType<typeof assessPrevisShots> & {videoHash:string};
  blindReview?:{videoHash:string;shots:BlindResult[];retakeReason?:string;stagingReviewed?:boolean;stagingPending?:string[];jointPending?:string;jointCamera?:JointCamera};
  cameraPlanRejected?:boolean; rawPlan?:string; rawPlanRepair?:string; rawPrompt?:string; automaticReview?:{detail:string;checkedAt:string};
}
const kind='frame-previs-task';
const running=(task:FramePrevisTask)=>task.status==='planning'||task.status==='rendering';
function summary(task:SavedPrevisTask):FramePrevisTask {
  const {request:_request,rules:_rules,method:_method,ruleHash:_ruleHash,methodHash:_methodHash,images:_images,plan,scene,cameraBaseScene:_base,revisionBaseline:_revisionBase,rendered,cameraPlanRejected:_cameraRejected,rawPlan:_rawPlan,rawPlanRepair:_rawPlanRepair,rawPrompt:_rawPrompt,shotReview:_shotReview,blindReview:_blind,storyCuts:_storyCuts,automaticReview:_review,...result}=task;
  return {...result,...(rendered?{cameraShots:cameraRevisionShots(scene,plan)}:{})};
}
export function framePrevisTasks(runtime:{getProject:FramePrevisPort['getProject'];store:Pick<Store,'list'>},projectId:string):FramePrevisTask[]{
 const project=runtime.getProject(projectId),program=getFrameProgram(project);
 return runtime.store.list<SavedPrevisTask>(kind).filter(task=>task.projectId===projectId).sort((a,b)=>a.revision-b.revision||a.createdAt.localeCompare(b.createdAt)).map(task=>{
   const segment=program?.segments.find(row=>row.id===task.segmentId);
   const active=!!program&&segment?.route==='previs';
   const current=active&&framePrevisTaskSourceCurrent(project,program,segment,task.id,task.sourceSignature,task.request?.context?.segments?.[0]);
   const binding=segment?.previs;
   return {...summary(task),current,...(binding?.taskId===task.id?{bindingCurrent:active&&binding.sourceSignature===task.sourceSignature&&framePrevisBindingCurrent(project,program,segment)}:{})};
 });
}
export function recoverFramePrevisTasks(store:Pick<Store,'list'|'put'>){for(const task of store.list<SavedPrevisTask>(kind))if(running(task)){task.status='interrupted';task.error='白模任务已中断，计划与实际产物保留；继续时先核对当前版本。';task.updatedAt=new Date().toISOString();store.put(kind,task.id,task);}}
function save(runtime:FramePrevisPort,task:SavedPrevisTask){task.updatedAt=runtime.timestamp();runtime.store.put(kind,task.id,task);if(!runtime.isClosed())runtime.options.emit();}
function getTask(runtime:FramePrevisPort,input:Record<string,unknown>){const task=typeof input.id==='string'?runtime.store.get<SavedPrevisTask>(kind,input.id):undefined;ensure(task&&task.projectId===input.projectId,'找不到本集白模任务');return task;}
function currentTarget(runtime:FramePrevisPort,task:SavedPrevisTask){
  const project=runtime.getProject(task.projectId) as FrameProject,program=getFrameProgram(project),segment=program?.segments.find(row=>row.id===task.segmentId);
  ensure(!runtime.isClosed()&&!project.archivedAt,'项目已关闭或归档，结果已保留');
  const runId=frameAutomationRunId(task.projectId);
  if(runId)ensure(project.frame?.automation?.id===runId&&project.frame.automation.status==='running','自动制作已暂停或更换轮次，已保留白模任务');
  ensure(program&&segment&&segment.route==='previs','当前白模路线或片段来源已变化，请先切换到当前白模路线并核对片段');
  return {project,program,segment};
}
function current(runtime:FramePrevisPort,task:SavedPrevisTask,attached=false){
  const target=attached?currentTarget(runtime,task):(()=>{
    const project=runtime.getProject(task.projectId) as FrameProject;
    ensure(!runtime.isClosed()&&!project.archivedAt,'项目已关闭或归档，结果已保留');
    const program=project.frame?.programs.find(row=>row.id===task.programId);
    const segment=program?.segments.find(row=>row.id===task.segmentId);
    ensure(program&&segment&&segment.route==='previs','找不到白模任务原有的片段来源，已有文件保留');
    return {project,program,segment};
  })();
  ensure(framePrevisTaskSourceCurrent(target.project,target.program,target.segment,task.id,task.sourceSignature,task.request?.context?.segments?.[0]),'白模来源已变化，旧成果保留；可人工核对后明确采用历史白模，或按当前内容重新制作');
  return target;
}
function matchingRevisionScene(history:SavedPrevisTask[],project:FrameProject,program:NonNullable<ReturnType<typeof getFrameProgram>>,segment:FrameVideoSegment,images:SavedPrevisTask['images'],ruleHash:string,expectedPlan?:Json){
  const {resolution}=framePrevisFormat(frameProgramSourceProject(project,program));
  const expectedHash=expectedPlan&&frameHash(expectedPlan);
  for(const row of history){
    if(!row.plan?.plan?.shots||!row.scene||row.ruleHash!==ruleHash||(expectedHash&&frameHash(row.plan)!==expectedHash))continue;
    if(!framePrevisTaskSourceCurrent(project,program,segment,row.id,row.sourceSignature,row.request?.context?.segments?.[0]))continue;
    if(!Array.isArray(row.images)||row.images.length!==images.length||row.images.some((img,i)=>
      img.id!==images[i].id||img.revisionId!==images[i].revisionId||img.sourceHash!==images[i].sourceHash))continue;
    try{
      const scene=validatePrevisScene(row.scene,{duration:segment.duration,fps:24,...resolution});
      validatePrevisShotTiming(row.plan.plan.shots,scene);
      return {task:row,scene};
    }catch{continue;} // An older task may contain an incomplete scene.
  }
}
async function freezeRevisionScene(directory:string,baseline:{task:SavedPrevisTask;scene:PrevisScene}){
  const filePath=path.join(directory,'baseline-scene.json');
  await atomicJson(filePath,baseline.scene);
  return {taskId:baseline.task.id,revision:baseline.task.revision,sceneHash:frameHash(baseline.scene),filePath};
}
async function checkInputs(runtime:FramePrevisPort,task:SavedPrevisTask,acceptHistorical=false,attached=false){
  const {project,program,segment}=acceptHistorical?currentTarget(runtime,task):current(runtime,task,attached);
  if(!acceptHistorical)ensure(promptHash(await projectSkillApplicationInstructions(runtime,frameProgramSourceProject(project,program),'video'))===task.ruleHash,'项目 Skill 内容已变化，请重新制作白模');
  for(const image of task.images){
    if(!acceptHistorical){const selected=resolveFrameSegmentReference(project,segment,image.id);ensure(selected&&(selected.binding||frameAssetAdoptedUsable(project,selected.asset))&&selected.revision.id===image.revisionId,'白模参考图版本已变化');}
    const frozen=await runtime.resolveAsset(project.id,image.path);
    ensure(promptHash(await fs.readFile(frozen.filename))===image.hash,'白模冻结参考图内容已变化，不能采用旧任务');
    if(!acceptHistorical){const source=await runtime.resolveAsset(project.id,image.sourcePath);ensure(promptHash(await fs.readFile(source.filename))===image.sourceHash,'白模参考图内容已变化，不能继续或采用旧任务');}
  }
}
async function methodResources(runtime:FramePrevisPort){
  const root=path.join(runtime.options.resourcesDir||path.resolve('resources'),'frame','content','blender-previs');
  const camera=JSON.parse(await fs.readFile(path.join(root,'assets/camera-styles.json'),'utf8'));
  const inherit=camera.presets.find((p:{id:string})=>p.id===camera.default_preset);
  ensure(inherit?.id==='inherit_project','白模摄影默认配置须继承当前项目');
  return {root,inherit,method:await readPrevisMethod(root),stage:await fs.readFile(path.join(root,'references/host-previs-stage.md'),'utf8'),schema:JSON.parse(await fs.readFile(path.join(root,'assets/output.schema.json'),'utf8')),requestSchema:JSON.parse(await fs.readFile(path.join(root,'assets/request.schema.json'),'utf8'))};
}

export async function setFrameRoute(runtime:FramePrevisPort,input:Record<string,unknown>){
  const route=input.route as FrameProductionRoute;ensure(route==='direct'||route==='previs','制作路线无效');
  const project=runtime.getProject(input.projectId) as FrameProject;ensure(project.frame&&!project.archivedAt,'请打开有效项目');
  const program=getFrameProgram(project);
  if(typeof input.segmentId==='string'){
    const original=program?.segments.find(row=>row.id===input.segmentId);ensure(program&&original,'找不到当前片段');
    if(frameSegmentRoute(project,original)===route)return project;
    const revised=structuredClone(program),segment=revised.segments.find(row=>row.id===input.segmentId)!;
    segment.route=route;retainFrameSegmentContinuity(segment);
    if(route!=='previs'&&segment.previs){
      const prompt=framePrevisSourcePrompt(segment);
      const document=framePrevisSourcePromptDocument(segment);
      segment.prompt=videoPromptLineMatches(prompt,/@视频\d+/gu,true).length?'':prompt;
      if(segment.prompt&&document)segment.promptDocument=document;
      else delete segment.promptDocument;
      if(!segment.prompt)segment.executionPlan={...segment.executionPlan,routeSourcePrompt:prompt};
      delete segment.previs;
    }
    return updateFrameProgram(runtime,project,revised);
  }else{
    const previous=frameProgramRoute(project);
    if(previous===route&&(program||project.frame.productionRoute===route))return project;
    project.frame.routePlanning||={};
    if(program)project.frame.routePlanning[previous]=frameProgramPlanningSettings(program);
    if(!project.frame.routePlanning[route]&&project.frame.routePlanning[previous])project.frame.routePlanning[route]=structuredClone(project.frame.routePlanning[previous]);
    const routePrograms=project.frame.programs.filter(row=>(row.route||'direct')===route);
    const remembered=routePrograms.find(row=>row.id===project.frame!.lastProgramByRoute?.[route]);
    const selected=remembered||routePrograms.findLast(row=>frameProgramCurrent(project,row))||routePrograms.at(-1);
    setSelectedRouteProgram(project.frame,route,selected);
  }
  runtime.saveProject(project);return project;
}

function segmentForModel(segment:FrameVideoSegment,previous?:FrameVideoSegment) {
  const {routeSnapshots:_legacySnapshots,previs,adoptedTaskId,adoptedPlayback,videoAcceptance,promptCompilation,textReview,...current}=segment as FrameVideoSegment & {routeSnapshots?:unknown;videoAcceptance?:unknown};
  const local=segment.executionPlan?.localRequest as Json|undefined;
  const prompt=framePrevisSourcePrompt(segment);
  const document=framePrevisSourcePromptDocument(segment);
  if(document)current.promptDocument=document;
  else delete current.promptDocument;
  if(!local)return {...current,prompt};
  const neighbors=local.neighbors as Json|undefined,continuity=local.continuity_plan as Json|undefined;
  // The outline predates later continuity edits. Its old tail must not overrule the current segment.
  const previousState=previous?.endState||'';
  return {...current,prompt,executionPlan:{...segment.executionPlan,localRequest:{...local,
    ...(neighbors?{neighbors:{...neighbors,previous:previousState}}:{}),
    ...(continuity?{continuity_plan:{...continuity,start:previousState||segment.startState||continuity.planned_start||'',
      previous_actual:previousState,end:segment.endState||continuity.end}}:{})}}};
}

function segmentShotsForPrevis(script:string,segment:FrameVideoSegment,context:ReturnType<typeof frameProductionContext>) {
  const saved=(segment.executionPlan?.localRequest as Json|undefined)?.production_context?.approved_shots;
  const coords=segment.sourceCoordinateSystem,expected=context.source_coordinates,ranges=segment.sourceAbsoluteRanges;
  const exact=coords?.sourceHash===expected.source_hash&&coords.version===expected.version&&
    coords.offsetUnit===expected.offset_unit&&coords.interval===expected.interval&&validSourceRanges(script,ranges);
  return context.approved_shots.filter(shot=>segment.sourceShotIds.includes(shot.id)).flatMap((shot):Json[]=>{
    const binding=shot.source_binding;
    if(exact&&binding?.status==='exact'){
      const overlap=intersectSourceRanges(binding.ranges,ranges);
      if(!overlap.length)return [];
      const length=(spans:Array<{start:number;end:number}>)=>spans.reduce((n,span)=>n+span.end-span.start,0);
      if(length(overlap)===length(binding.ranges))return [shot];
      const text=overlap.map(range=>script.slice(range.start,range.end)).join('\n');
      // An adopted shot can cover more than one video segment, especially on older direct-route plans.
      return [{...shot,source_text:text,action:text,visual:text,dialogue:shot.dialogue&&text.includes(shot.dialogue)?shot.dialogue:undefined,
        source_binding:{...binding,ranges:overlap},authority:'source_range_events_only',owned_source_text:text}];
    }
    const scoped=Array.isArray(saved)?saved.find(row=>row.id===shot.id&&row.authority==='source_range_events_only'):undefined;
    return scoped&&typeof scoped.owned_source_text==='string'&&scoped.owned_source_text.trim()
      ?[{...shot,source_text:scoped.owned_source_text,action:scoped.owned_source_text,visual:scoped.owned_source_text,
        source_binding:scoped.source_binding,authority:scoped.authority}]:[shot];
  });
}

export async function startFramePrevis(runtime:FramePrevisPort,input:Record<string,unknown>):Promise<FramePrevisTask>{
 return runtime.withSubmissionLock('frame-previs:'+input.projectId,async()=>{
  const project=runtime.getProject(input.projectId) as FrameProject,program=getFrameProgram(project),segment=program?.segments.find(row=>row.id===input.segmentId);
  ensure(project.frame&&!project.archivedAt&&program&&segment&&segment.route==='previs','请先规划当前白模片段，或将本段切换为白模路线');
  ensure(!program.storySnapshot||frameStoryValid(program.storySnapshot,project.id),'方案故事快照无效，请核对来源');
  const sourceProject=frameProgramSourceProject(project,program);
  ensure(sourceProject.script.trim(),'白模方案缺少原稿正文');
  const cameraRevision=readCameraRevision(input.cameraRevision);
  const pending=framePrevisTasks(runtime,project.id).find(row=>row.segmentId===segment.id&&running(row));
  if(pending){
    ensure(pending.current,'本段另一版白模仍在运行，请等待或停止原任务');
    if(cameraRevision)ensure(pending.cameraRevision?.baseTaskId===cameraRevision.baseTaskId&&pending.cameraRevision.shotId===cameraRevision.shotId&&pending.notes===input.notes,'本段正在执行其他白模修改，请等待任务完成');
    return pending;
  }
  ensure(!runtime.busyProjects.has(project.id),'当前分集正在处理，请稍后重试');
  let launched=false,inputsDirectory:string|undefined;runtime.busyProjects.add(project.id);
  try{
  const notes=input.notes===undefined?'':input.notes;ensure(typeof notes==='string'&&[...notes].length<=FRAME_PRODUCT_CAPACITY.instructionChars,'白模修改要求超过产品容量，原文保留，请分批处理');
  const history=runtime.store.list<SavedPrevisTask>(kind).filter(row=>row.projectId===project.id&&row.segmentId===segment.id).sort((a,b)=>b.revision-a.revision);
  const latestTask=history[0],base=cameraRevision&&history.find(row=>row.id===cameraRevision.baseTaskId);
  if(cameraRevision){
    ensure(notes.trim(),'请填写选定镜头的摄影机修改要求');
    ensure(base?.plan&&base.scene&&base.rendered&&['review','completed'].includes(base.status),'找不到所选的已渲染白模版本');
    const latestRendered=history.find(row=>row.rendered&&['review','completed'].includes(row.status)&&framePrevisTaskSourceCurrent(project,program,segment,row.id,row.sourceSignature,row.request?.context?.segments?.[0]));
    ensure(base.id===latestRendered?.id||base.id===segment.previs?.taskId,'所选白模已被更新，请重新选择要修改的镜头');
    await checkInputs(runtime,base);
    await verifyPrevisRender(runtime,project.id,base.rendered);
    const scene=validatePrevisScene(base.scene);
    validatePrevisShotTiming(base.plan.plan.shots,scene);
    ensure(scene.shots.some(shot=>shot.id===cameraRevision.shotId),'所选镜头不在当前白模中');
  }
  const beforeReview=input.reviewedReferences?frameHash(project):undefined;
  const reviewedAssets=reviewPrevisInputs(runtime,project,program,segment.referenceAssetIds,input.reviewedReferences,segment);
  const resources=await methodResources(runtime),rules=await projectSkillApplicationInstructions(runtime,sourceProject,'video'),sourceSignature=framePrevisSourceSignature(project,program,segment);
  const id=runtime.uid(),directory=await confined(runtime.projectRoot(project.id),`frame/previs/${id}`,true);await fs.mkdir(path.join(directory,'inputs'),{recursive:true});
  inputsDirectory=directory;
  const images:SavedPrevisTask['images']=[];
  for(const assetId of segment.referenceAssetIds){
    const selected=resolveFrameSegmentReference(project,segment,assetId),asset=selected?.asset,revision=selected?.revision;
    ensure(asset&&revision&&frameAssetEffectiveInEpisode(project,asset)&&(selected?.binding||frameAssetAdoptedUsable(project,asset)),`请核对参考图「${asset?.name||assetId}」`);
    if(base){
      const original=base.images[images.length];
      ensure(original?.id===assetId&&original.revisionId===revision.id&&base.images.length===segment.referenceAssetIds.length,'正式图片版本或顺序已变化，请按当前参考图制作白模');
      const source=await runtime.resolveAsset(project.id,original.path),filename=path.join(directory,'inputs',`${images.length+1}.jpg`);
      await fs.copyFile(source.filename,filename);
      images.push({...original,path:filename});continue;
    }
    const bytes=await runtime.resolveAsset(project.id,revision.imagePath).then(source=>fs.readFile(source.filename)).catch(()=>{throw new Error(`「${asset.name}」的已采用图片无法读取，请在资产中重新导入`);});
    const resized=await sharp(bytes,{limitInputPixels:100_000_000}).rotate().resize({width:1536,height:1536,fit:'inside',withoutEnlargement:true}).jpeg({quality:85}).toBuffer().catch(()=>{throw new Error(`「${asset.name}」的图片无法解码，请在资产中更换图片`);});
    const filename=path.join(directory,'inputs',`${images.length+1}.jpg`);await fs.writeFile(filename,resized);
    images.push({id:assetId,path:filename,hash:promptHash(resized),sourceHash:promptHash(bytes),sourcePath:revision.imagePath,revisionId:revision.id});
  }
  const {aspectRatio,resolution}=framePrevisFormat(sourceProject);
  const context=frameProductionContext(sourceProject,sourceProject.script);
  const productionContext={...context,camera_constraints:previsCameraSettings(sourceProject,program),approved_shots:context.approved_shots.map(shot=>{
    const original=sourceProject.shots.find(row=>row.id===shot.id) as (typeof project.shots[number]&{specialCamera?:Record<string,unknown>})|undefined;
    const special=original?.specialCamera;
    if(!special||shot.source_binding?.status!=='exact')return shot;
    const camera={shot_size:shot.shot_size,camera_angle:shot.camera_angle,camera_movement:shot.camera_movement};
    const verified=reviewFrameCameraConstraints([{camera,special_camera:special,duration_sec:shot.duration_sec}],{}).specialShotCount===1;
    return verified?{...shot,special_camera:special}:shot;
  })};
  const previous=framePreviousSegment(program,segment),modelSegment=segmentForModel(segment,previous);
  const segmentShots=segmentShotsForPrevis(sourceProject.script,segment,productionContext);
  const request={schema_version:'1.0',stage:'previs',scope:'segments',operation:'plan',instruction:notes||'根据当前资料制作本段白模，保留剧情、时长和正式资产身份。',additional_files:[],baseline_plan:null,review_notes:notes?[{shot_id:null as string|null,time_seconds:null,problem:notes}]:[],
    camera_style:{preset:resources.inherit.id,intensity:null,coverage:null,technique_overrides:[],notes:sourceProject.styleGoal||''},
    context:{source:{project_id:project.parentProjectId||project.id,episode_id:project.id,program_id:program.id,program_revision:program.revision,program_content_hash:frameHash(program.segments),input_signature:program.inputSignature,segment_ids:[segment.id],asset_revision_ids:images.map(image=>image.revisionId),style_binding_hash:promptHash(projectSkillBinding(sourceProject))},
      script_text:sourceProject.script,aspect_ratio:aspectRatio,target_duration_sec:productionContext.target_duration_sec,fps:24,resolution,density:productionContext.density,notes:program.notes,structured_timeline_candidate:{...programCameraBudget(program,segment.id,previsCameraSettings(sourceProject,program)),production_context:productionContext,segment_shots:segmentShots,neighbors:previous?[{id:previous.id,prompt:previous.prompt,executionPlan:previous.executionPlan,endState:previous.endState}]:[]},
      segments:[modelSegment],
      adopted_assets:images.map((image,index)=>{const {asset}=resolveFrameSegmentReference(project,segment,image.id)!;return {...asset,revisions:undefined,alias:`@图片${index+1}`,revision_id:image.revisionId,file_hash:image.sourceHash,reference_notes:project.frame!.assetReferences?.[asset.id]?.notes};}),frozen_rule_files:[{role:'完整项目风格',hash:promptHash(rules),content_in:'请求前完整项目 Skill 正文'}]}};
  const baseline=cameraRevision?undefined:matchingRevisionScene(history,project,program,segment,images,promptHash(rules));
  const prior=baseline?.task;
  let revisionBaseline:SavedPrevisTask['revisionBaseline'];
  if(cameraRevision&&base){
    request.operation='revise';request.scope='shot_patch';request.baseline_plan=base.plan as any;
    Object.assign(request.review_notes[0],{shot_id:cameraRevision.shotId});
  }else if(prior&&baseline){
    revisionBaseline=await freezeRevisionScene(directory,baseline);
    request.baseline_plan=prior.plan as any;request.operation='revise';
    if(prior.shotReview&&prior.shotReview.videoHash===prior.rendered?.videoHash){
      for(const shot of prior.shotReview.shots){
        if(shot.observation&&shot.frames.length&&(shot.action==='unclear'||shot.specialCamera==='unclear'))
          request.review_notes.push({shot_id:shot.shotId,time_seconds:null,problem:'上版实际画面审片意见，重审本镜切点和拍法：'+shot.observation});
      }
    }
    if(prior.status==='failed'&&!prior.rendered){
      const problem=await priorPrevisGeometryNote(runtime.projectRoot(project.id),prior.id);
      if(problem)request.review_notes.push({shot_id:null,time_seconds:null,problem});
    }
  }
  const task:SavedPrevisTask={id,projectId:project.id,programId:program.id,segmentId:segment.id,revision:(latestTask?.revision||0)+1,status:'planning',phase:cameraRevision?'修改所选镜头摄影机':'编制空间、动作与摄影',createdAt:runtime.timestamp(),updatedAt:runtime.timestamp(),sourceSignature,notes,request,rules,ruleHash:promptHash(rules),method:resources.method,methodHash:promptHash(resources.method),images,...(revisionBaseline?{revisionBaseline}:{}),...(base?{cameraRevision,cameraBaseScene:base.scene}:{})};
  if(base?.storyCuts)task.storyCuts=structuredClone(base.storyCuts);
  const validateRequest=new Ajv2020({allErrors:true,strict:false}).compile(resources.requestSchema);ensure(validateRequest(request),'白模请求契约无效：'+JSON.stringify(validateRequest.errors));
  await atomicJson(path.join(directory,'request.json'),request);
  runtime.store.transaction(()=>{
    if(reviewedAssets.length){
      ensure(beforeReview===frameHash(runtime.getProject(project.id)),'准备期间项目已变化，请重新核对参考图');
      const group=groupProjectIds(runtime.store,project.id);
      const blocking=new Set(createTaskRepository(runtime.store).blocking(group,'image').map(task=>task.targetId));
      checkPrevisReviewIdle(reviewedAssets,group,blocking,runtime.busyScopes);
      runtime.saveProject(project);
    }
    current(runtime,task,true);save(runtime,task);
  });
  launched=true;void executeFramePrevis(runtime,task.id);return summary(task);
  }finally{
    if(!launched){
      runtime.busyProjects.delete(project.id);runtime.closeStoreWhenIdle();
      if(inputsDirectory)await fs.rm(inputsDirectory,{recursive:true,force:true}).catch(()=>{});
    }
  }
 });
}

export async function resumeFramePrevis(runtime:FramePrevisPort,input:Record<string,unknown>){
 return runtime.withSubmissionLock('frame-previs:'+input.projectId,async()=>{
  const task=getTask(runtime,input);if(running(task))return summary(task);
  ensure(['failed','cancelled','interrupted'].includes(task.status),'白模任务已完成，请预览采用或另建修改版');
  ensure(!runtime.busyProjects.has(task.projectId)&&!runtime.active.has(task.id),'原任务正在停止，请稍后继续');
  runtime.busyProjects.add(task.projectId);
  try {
    await checkInputs(runtime,task);
    current(runtime,task);
    // Older failed tasks have the original plan and camera error but no typed retry marker.
    if(!task.scene&&task.rawPlan&&/特殊机位有摄影关系依据的镜头为|超过设定的单镜上限/u.test(task.error||''))task.cameraPlanRejected=true;
    task.status=task.scene?'rendering':'planning';delete task.error;save(runtime,task);
    void executeFramePrevis(runtime,task.id);
    return summary(task);
  }catch(error){
    runtime.busyProjects.delete(task.projectId);runtime.closeStoreWhenIdle();throw error;
  }
 });
}
export function cancelFramePrevis(runtime:FramePrevisPort,input:Record<string,unknown>){const task=getTask(runtime,input);if(running(task)){task.status='cancelled';task.error='已停止，已完成的计划与白模文件保留。';save(runtime,task);runtime.active.get(task.id)?.abort();}return summary(task);}

async function verifyPrevisRender(runtime:FramePrevisPort,projectId:string,rendered:NonNullable<SavedPrevisTask['rendered']>){
  const movie=await runtime.resolveAsset(projectId,rendered.videoPath);
  ensure(promptHash(await fs.readFile(movie.filename))===rendered.videoHash,'白模视频已变化，请重新制作');
  let expected=rendered.blendHash;
  if(!expected){
    // Older tasks stored the original project hash in their render report.
    ensure(typeof rendered.reportPath==='string'&&rendered.reportPath.trim(),'旧白模缺少对应工程的渲染记录，请重新制作');
    const report=await runtime.resolveAsset(projectId,rendered.reportPath);
    const evidence=JSON.parse(await fs.readFile(report.filename,'utf8'));
    ensure(evidence.videoHash===rendered.videoHash&&typeof evidence.blendHash==='string','旧白模缺少对应工程的渲染记录，请重新制作');
    expected=evidence.blendHash;
  }
  const blend=await runtime.resolveAsset(projectId,rendered.blendPath);
  ensure(promptHash(await fs.readFile(blend.filename))===expected,'白模工程已变化，请重新制作');
  rendered.blendHash=expected;
}

function hasPrevisMediaReferences(prompt:string){
  const references=[...prompt.matchAll(/@视频(\d+)/gu)];
  return references.length>0&&references.every(match=>match[1]==='1')&&!/@音频\d+/u.test(prompt);
}

function planJsonValues(raw:string) {
  const values=raw.match(/"(?:\\[\s\S]|[^"\\])*"|[^\s{}[\],:"]+/gu)??[];
  return JSON.stringify(values.map(token=>{
    try {return JSON.parse(token);} catch {return token;}
  }));
}

async function executeFramePrevis(runtime:FramePrevisPort,id:string){
 const task=runtime.store.get<SavedPrevisTask>(kind,id)!,controller=new AbortController(),signal=controller.signal;
 rememberFrameAutomationController(task.projectId,controller);
 runtime.active.set(id,controller);runtime.busyProjects.add(task.projectId);
 const directory=path.join(runtime.projectRoot(task.projectId),'frame','previs',id);
 const assertCurrent=()=>{signal.throwIfAborted();return current(runtime,task);};
 try{
  const storedTimeline=task.request.context.structured_timeline_candidate;
  if(storedTimeline?.production_context && storedTimeline.production_context.camera_constraints===undefined){
    const {project,program}=assertCurrent();
    storedTimeline.production_context.camera_constraints=previsCameraSettings(project,program);
    save(runtime,task);
  }
  await fs.mkdir(directory,{recursive:true});await atomicJson(path.join(directory,'request.json'),task.request);
  await checkInputs(runtime,task);const resources=await methodResources(runtime);
  ensure(promptHash(resources.method)===task.methodHash,'白模方法已更新，旧任务保留，请新建版本');
  const run=runtime.options.core.runFrame;ensure(run,'白模制作需要应用内置 Codex');
  const dispatch=previsSkillDispatch(task.method,task.rules);
  const ask=async(prompt:string,schema:unknown,images:string[],stage:string,purpose:PrevisSkillStage,cwd=directory,independent=false)=>{
    assertCurrent();
    const result=await run.call(runtime.options.core,cwd,independent?prompt:`${dispatch(purpose)}\n\n${prompt}`,schema,{images,signal,stage,restartConversation:true,maxTokens:24576,executionContext:{projectId:task.projectId,stage,identity:task.id}});assertCurrent();return result.text;
  };
  const timeline=task.request.context.structured_timeline_candidate;
  const sourceSegment=task.request.context.segments[0];
  const localDialogue=sourceSegment.executionPlan?.localRequest?.source_dialogue;
  if(!Array.isArray(sourceSegment.sourceDialogue)&&!Array.isArray(localDialogue)&&!Array.isArray(timeline.source_dialogue)&&/^\s*原对白\s*[：:]/mu.test(sourceSegment.prompt)){
    const source=briefForStoryEdit(task.request,undefined,true).source;
    if(source){
      const director=await import(pathToFileURL(path.join(runtime.options.resourcesDir||path.resolve('resources'),'frame','video-program-director.mjs')).href);
      const scope={source_script:{text:source},source_units:[{id:'U0001',kind:'body',text:source}]};
      const reply=await ask(director.videoDialogueCatalogPrompt(scope),sourceDialogueCatalogSchema,[],'白模原稿对白核对','dialogue');
      const checked=director.validateVideoDialogueCatalog(reply,scope);
      ensure(checked.valid,'白模对白未能定位到本段原稿');
      timeline.source_dialogue=checked.output.map(({speaker,text}:Json)=>({speaker,text}));
      save(runtime,task);await atomicJson(path.join(directory,'request.json'),task.request);
    }
  }
  const dialogue=sourceSegment.sourceDialogue??localDialogue??timeline.source_dialogue;
  // Historical compiled prompts can contain narration incorrectly labelled as speech.
  // Preserve the stored source and give the model only the verified dialogue for this segment.
  const modelRequest=()=>{
    if(!Array.isArray(dialogue)||(!/^\s*原对白\s*[：:]/mu.test(sourceSegment.prompt)&&Array.isArray(localDialogue)))return task.request;
    const segment={...sourceSegment,prompt:sourceSegment.prompt.replace(/^\s*原对白\s*[：:][^\n]*/gmu,'')};
    return {...task.request,context:{...task.request.context,segments:[segment],source_dialogue:dialogue}};
  };
  if(task.cameraRevision&&!task.scene){
    const {shotId}=task.cameraRevision,inputs=assertCurrent(),settings=previsCameraSettings(inputs.project,inputs.program);
    const schema=cameraPatchSchema(resources.schema,shotId);
    task.request.context.structured_timeline_candidate={...task.request.context.structured_timeline_candidate,...programCameraBudget(inputs.program,inputs.segment.id,settings)};
    await atomicJson(path.join(directory,'request.json'),task.request);
    const request=modelRequest();
    const prompt=`按本次要求修改镜头 ${shotId} 的摄影机。输出该镜的摄影说明、特殊机位关系（普通镜填 null）、焦距和完整相机运动关键帧。关键帧覆盖原镜头首尾。切点、动作与接触时刻、主体和场景摆位、尺寸、参照物及其他镜头均已锁定。\n${frameCameraConstraintInstructions(settings)}\n当前请求：${JSON.stringify(request)}\n实际渲染的基线场景：${JSON.stringify(task.cameraBaseScene)}`;
    const reply=await ask(prompt,schema,task.images.map(image=>image.path),'白模单镜摄影修改','camera');
    await fs.writeFile(path.join(directory,'camera-revision-response.json'),reply);
    const result=applyCameraRevision(request,task.cameraBaseScene,schema,reply);
    checkSegmentCamera(inputs.program,inputs.segment.id,result.plan.plan.shots,settings);
    await atomicJson(path.join(directory,'plan.json'),result.plan);
    task.plan=result.plan;task.scene=result.scene;save(runtime,task);
  }else if(!task.scene){
    task.status='planning';task.phase='编制空间、动作与摄影';save(runtime,task);
    const schema={$schema:'https://json-schema.org/draft/2020-12/schema',$defs:resources.schema.$defs,type:'object',required:['task_package','scene'],properties:{task_package:resources.schema,scene:{anyOf:[previsSceneSchema,{type:'null'}]}},additionalProperties:false};
    const inputs=assertCurrent(),settings=previsCameraSettings(inputs.project,inputs.program);
    task.request.context.structured_timeline_candidate={...task.request.context.structured_timeline_candidate,...programCameraBudget(inputs.program,inputs.segment.id,settings)};
    await atomicJson(path.join(directory,'request.json'),task.request);
    const previousShots=task.cameraPlanRejected&&JSON.parse(task.rawPlanRepair||task.rawPlan!).task_package.plan.shots;
    const feedback=previousShots?previsCameraRetryFeedback(inputs.program,inputs.segment.id,previousShots,settings):'';
    const scope=settings.minSpecialShotPercent?'特殊机位按全片全部白模及图片路线实镜统一计数，各段无需单独取整。依照本段已采用的摄影关系取景，结合 camera_budget 核对全片。':'';
    const retry=feedback?'上次白模摄影校验及本次复试依据：\n'+feedback:'';
    const fps=task.request.context.fps,totalFrames=Math.round(inputs.segment.duration*fps);
    if(!task.storyCuts){
      task.phase='按剧情编排切点';save(runtime,task);
      let basis:StoryEditBasis|undefined;
      const editPrompt=storyEditPrompt(task.request,settings.maxShotSeconds);
      const editImages=task.images.map(image=>image.path);
      const referenceGuide=editImages.length?'随附图片按 formal_assets 的顺序对应编号及采用版本。若 audience_cue 依赖某个局部，在 camera 中用对应的 @图片编号标明实图能辨认的局部轮廓、它连在哪里，以及从哪侧可见其状态变化。若另一物与它交接，同时交代对方的可见接合面。在 cut_reason 中说明何时看清结果。参考图未提供的细节不冒充图证，事件和时序依据原稿。\n':'';
      const readCuts=async(prompt:string,stage:string,previous?:StoryEditCut[])=>{
        const cap=settings.maxShotSeconds;
        const schema=previous&&cap?storyEditCapReviewSchema(task.request,previous,cap,basis):storyEditSchema;
        const parse=(text:string)=>{
          const value=JSON.parse(text);
          const result=validateStoryEdit(value,totalFrames,fps,cap);
          if(!previous)basis=readStoryEditBasis(value);
          if(previous&&cap)assertStoryEditAlternative(task.request,previous,result,cap,basis);
          return result;
        };
        const visualPrompt=referenceGuide+prompt;
        const reply=await ask(visualPrompt,schema,editImages,stage,'edit');
        try {return parse(reply);}
        catch(error){
          const correction=await ask(visualPrompt+'\n上一稿：'+reply+'\n逐帧核对并修正：'+(error instanceof Error?error.message:String(error)),schema,editImages,'白模剪辑校正','edit');
          return parse(correction);
        }
      };
      let cuts=await readCuts(editPrompt,'白模叙事剪辑');
      if(settings.maxShotSeconds&&storyEditNeedsCapReview(cuts,fps,settings.maxShotSeconds))
        cuts=await readCuts(storyEditCapReviewPrompt(task.request,cuts,settings.maxShotSeconds,basis),'白模剪辑复核',cuts);
      else if(cuts.length>=3&&cuts.every(cut=>cut.frames===cuts[0].frames)&&!briefForStoryEdit(task.request).user_locked_prior_timing?.cuts)
        cuts=await readCuts(editPrompt+'\n首稿所有镜头等长。独立复核每个动作起势、接触、反应和揭示的可读时间，先按事件重新安排切点，再核对总帧。若原作确需等拍，在各镜 cut_reason 说明该节拍的依据。','白模剪辑复核');
      await atomicJson(path.join(directory,'story-edit.json'),{fps,totalFrames,cuts});
      task.storyCuts=cuts;task.phase='按切点编制摄影与场面调度';save(runtime,task);
    }
    let frame=1;
    const cutList=task.storyCuts.map(cut=>{
      const startFrame=frame;frame+=cut.frames;
      return {...cut,startFrame,endFrame:frame-1,duration_sec:Number((cut.frames/fps).toFixed(6))};
    });
    const editDecision='本段剧情剪辑稿是实际拍摄与渲染的时间表。使用表内镜号、秒数和首末帧，落实每镜动作、摄影与切点所需的信息。旧版和上游估时仅供参考。逐镜输出对应的代理动作、可见目标和真实相机关键帧。\n'+JSON.stringify(cutList);
    const adoptedShots=task.request.context.structured_timeline_candidate.segment_shots;
    const sourceEvents:Json[]=briefForStoryEdit(task.request).events;
    const shotReferences=new Map(sourceEvents.map(event=>[event.source_id,event.reference_images]));
    const adoptedCameras=Array.isArray(adoptedShots)&&adoptedShots.length
      ?'当前采用的镜头是本段拍摄依据，优先于旧白模 baseline_plan。按剧情顺序保留来源事件与拍摄要求。每个新切点交代观众刚看清什么、下一镜接什么；同一来源允许细拆，相邻来源可合拍。suggested_seconds 仅为上游估时；原稿明确锁定的持续时间、连续动作及本段总长须保留。每个实际拍摄镜使用本地镜号（如 shot01），在 source_shot_ids 回填涉及的来源 UUID，计划与 Blender 共用实际镜号。\n'+JSON.stringify(adoptedShots.map((shot:Json)=>({
        source_shot_id:shot.id,suggested_seconds:shot.duration_sec,action:shot.action,camera:shot.camera_angle,movement:shot.camera_movement,special:shot.special_camera,
        reference_images:shotReferences.get(shot.id)
      })))
      :'';
    // Older revisions stored the prior plan but no scene snapshot. Match that exact plan before resuming.
    if(task.request.operation==='revise'&&task.request.baseline_plan&&!task.revisionBaseline){
      const history=runtime.store.list<SavedPrevisTask>(kind).filter(row=>row.projectId===task.projectId&&row.segmentId===task.segmentId&&row.revision<task.revision).sort((a,b)=>b.revision-a.revision);
      const baseline=matchingRevisionScene(history,inputs.project,inputs.program,inputs.segment,task.images,task.ruleHash,task.request.baseline_plan);
      ensure(baseline,'上一版白模计划缺少对应的同源场景，请按当前片段新建白模版本');
      task.revisionBaseline=await freezeRevisionScene(directory,baseline);
      save(runtime,task);
    }
    const planningRequest:Json={...modelRequest()};
    if(task.revisionBaseline){
      const baselinePath=task.revisionBaseline.filePath??path.join(directory,'baseline-scene.json');
      const {filename}=await runtime.resolveAsset(task.projectId,baselinePath);
      const scene=JSON.parse(await fs.readFile(filename,'utf8'));
      ensure(frameHash(scene)===task.revisionBaseline.sceneHash,'白模修订基线数据已变化，请重新制作');
      planningRequest.baseline_scene=scene;planningRequest.baseline_revision=task.revisionBaseline.revision;
    }
    task.rawPlan=await ask(`${resources.stage.split('## 提示词回流')[0]}\n${frameCameraConstraintInstructions(settings)}\n${scope}\n${retry}\n${adoptedCameras}\n${editDecision}\ntask_package.plan.shots 与 scene.shots 必须逐镜对应，镜头数量、顺序和 id 完全相同。每镜 duration_sec 是秒数；把截至该镜的累计秒数乘以 fps 后四舍五入，得到该镜 endFrame（含）。第一镜 startFrame=1，之后每镜从上一镜 endFrame+1 开始，末镜结束于 frameCount。\n本段规格：${JSON.stringify({duration:task.request.context.segments[0].duration,fps:24,...task.request.context.resolution})}\n当前请求：${JSON.stringify(planningRequest)}\n前${task.images.length}张是正式资产，后两张仅是白模精度示例，不作为正式视频参考。`,schema,[...task.images.map(image=>image.path),path.join(resources.root,'assets/blockout-character-reference.png'),path.join(resources.root,'assets/blockout-environment-reference.jpg')],'白模计划','plan');
    delete task.rawPlanRepair;delete task.cameraPlanRejected;
    save(runtime,task);await fs.writeFile(path.join(directory,'planning-response.json'),task.rawPlan);
    let value:Json;
    try { value=JSON.parse(task.rawPlan); }
    catch(error) {
      if(!(error instanceof SyntaxError))throw error;
      task.phase='修复白模计划格式';save(runtime,task);
      task.rawPlanRepair=await ask('仅修复上一份白模计划的 JSON 分隔符、转义或括号。保持已有字段、文字、数值与顺序；不要重新编制计划。只返回完整 JSON。\n解析错误：'+error.message+'\n原始响应：'+task.rawPlan,schema,[],'白模计划格式修复','format');
      save(runtime,task);await fs.writeFile(path.join(directory,'planning-response-repaired.json'),task.rawPlanRepair);
      try { value=JSON.parse(task.rawPlanRepair); }
      catch(cause){throw new Error('白模计划格式修复后仍无法解析，已保留两次返回，可重试。',{cause});}
      // An automatic syntax repair may change delimiters, but not authored values or keys.
      ensure(planJsonValues(task.rawPlan)===planJsonValues(task.rawPlanRepair),'白模计划格式修复更改了原有内容，已保留两次返回，可重试。');
    }
    const validate=new Ajv2020({allErrors:true,strict:false}).compile<Json>(resources.schema);
    ensure(validate(value.task_package),'白模任务包结构不完整：'+JSON.stringify(validate.errors));
    ensure(JSON.stringify(value.task_package.source)===JSON.stringify(task.request.context.source)||frameHash(value.task_package.source)===frameHash(task.request.context.source),'白模计划来源与当前片段不一致');
    ensure(value.task_package.status==='ready'&&value.task_package.plan,'白模资料仍需补充：'+JSON.stringify(value.task_package.questions));
    ensure(!(value.task_package.questions||[]).some((row:Json)=>row.blocking),'白模仍有未解决的执行问题');
    const plan=value.task_package;
    ensure(!(plan.change_proposals||[]).some((proposal:Json)=>proposal.requires_user_adoption&&['story','duration'].includes(proposal.kind)),'计划包含尚未采用的剧情或时长变更，请调整要求后制作新版；当前方案未改变');
    const spec=plan.plan.spec;ensure(spec.planned_duration_sec===task.request.context.segments[0].duration&&spec.fps===24&&spec.width===task.request.context.resolution.width&&spec.height===task.request.context.resolution.height,'白模任务计划规格与本段预算不一致');
    ensure(plan.plan.shots.every((shot:Json)=>shot.segment_id===task.segmentId),'白模镜头不属于当前选段');
    if(adoptedShots?.length){
      const expected=new Set<string>(adoptedShots.map((shot:Json)=>shot.id)),covered=new Set<string>();
      for(const shot of plan.plan.shots){
        ensure(shot.source_shot_ids.length&&shot.source_shot_ids.every((id:string)=>expected.has(id)),'白模拍摄镜没有对应本段已采用的来源镜头：'+shot.id);
        for(const id of shot.source_shot_ids)covered.add(id);
      }
      ensure(covered.size===expected.size,'白模计划漏掉已采用的来源镜头：'+[...expected].filter(id=>!covered.has(id)).join('、'));
    }
    const scene=await validatePlannedMotion(value.scene,{duration:task.request.context.segments[0].duration,fps:24,...task.request.context.resolution},task.storyCuts,briefForStoryEdit(task.request,undefined,true).source,(prompt,schema,images,stage)=>ask(prompt,schema,images,stage,'motion'));
    const formalRevisions=new Map(task.images.map(image=>[image.id,image.revisionId]));
    for(const asset of plan.plan.assets){
      if(asset.source_asset_id===null){
        ensure(asset.source_revision_id===null,'无来源的白模代理声明了素材版本：'+asset.label);
        continue;
      }
      ensure(formalRevisions.has(asset.source_asset_id)&&formalRevisions.get(asset.source_asset_id)===asset.source_revision_id,
        '白模计划引用了本段未提供的素材或版本：'+asset.label);
      ensure(scene.objects.some(object=>object.id===asset.proxy_id),'采用素材未绑定到实际白模代理：'+asset.label);
    }
    validatePrevisShotTiming(plan.plan.shots,scene);
    const latest=assertCurrent();
    try {checkSegmentCamera(latest.program,latest.segment.id,plan.plan.shots,previsCameraSettings(latest.project,latest.program));}
    catch(error){task.cameraPlanRejected=true;throw error;}
    checkStoryEditConformity(task.storyCuts,scene.shots);
    await atomicJson(path.join(directory,'plan.json'),plan);
    task.plan=plan;task.scene=preparePrevisGeometry(scene,{plan:plan.plan,anchors:task.request.context.structured_timeline_candidate?.production_context?.scale_anchors,assets:task.request.context.adopted_assets});save(runtime,task);
  }else if(task.plan?.plan?.shots!==undefined){
    const scene=validatePrevisScene(task.scene);
    validatePrevisShotTiming(task.plan.plan.shots,scene);
    if(task.storyCuts)checkStoryEditConformity(task.storyCuts,scene.shots);
    if(!task.rendered&&!task.cameraRevision)task.scene=preparePrevisGeometry(scene,{plan:task.plan.plan,anchors:task.request.context.structured_timeline_candidate?.production_context?.scale_anchors,assets:task.request.context.adopted_assets});
    const inputs=assertCurrent();checkSegmentCamera(inputs.program,inputs.segment.id,task.plan.plan.shots,previsCameraSettings(inputs.project,inputs.program));
  }
  assertCurrent();
  const renderer=runtime.options.previsRenderer||renderPrevis;let progressAt=0;
  const render=(scene:ReturnType<typeof validatePrevisScene>,folder='render')=>{
      const setOnlyShotIds=(task.plan?.plan?.shots??[]).filter((shot:Json)=>shot.special_camera).map((shot:Json)=>shot.id);
      return renderer({directory:path.join(directory,folder),allowedRoot:runtime.projectRoot(task.projectId),resourcesDir:runtime.options.resourcesDir||path.resolve('resources'),scene,setOnlyShotIds,cameraRevisionShotId:task.cameraRevision?.shotId,sightTargets:previsSightTargets(scene,task.plan?.plan,task.cameraRevision?.shotId),ffmpeg:runtime.options.ffmpeg,ffprobe:runtime.options.ffprobe,signal,onProgress:message=>{if(Date.now()-progressAt>750){progressAt=Date.now();task.phase=message;save(runtime,task);}}});
  };
  if(task.rendered){
    await verifyPrevisRender(runtime,task.projectId,task.rendered);
  }else{
    task.status='rendering';task.phase='Blender 建模与渲染';save(runtime,task);
    const physicsInputs=()=>{
      const brief=briefForStoryEdit(task.request,undefined,true);
      return {source:task.request.context.source,segment:{title:brief.title,source:brief.source,start_state:brief.start_state,end_state:brief.end_state,
          events:brief.events,user_requirements:brief.user_requirements},scale_anchors:timeline.production_context?.scale_anchors,
        adopted_assets:task.request.context.adopted_assets.map(({id,alias,name,kind,revision_id,reference_notes}:Json)=>({id,alias,name,kind,revision_id,reference_notes}))};
    };
    const repaired=new Set<string>();
    const repairStructure=async(error:PrevisGeometryFailure,reason:string)=>{
      repaired.add('structure');await checkInputs(runtime,task);assertCurrent();
      task.phase='重整白模结构';save(runtime,task);
      const base=validatePrevisScene(task.scene),failures=structureFailures(base,error);
      const context={plan:task.plan!.plan,anchors:task.request.context.structured_timeline_candidate?.production_context?.scale_anchors,assets:task.request.context.adopted_assets};
      const source=briefForStoryEdit(task.request,undefined,true).source||'';
      const images=task.images.map(image=>image.path);
      const prompt=structureRepairInstructions+'\n返工原因：'+reason+'\n当前请求：'+JSON.stringify(physicsInputs())+'\n本段原稿：'+source+
        '\n原计划：'+JSON.stringify(context.plan)+'\n实测基线场景：'+JSON.stringify({...base,geometryChecks:undefined})+'\n失败条件与原索引：'+JSON.stringify(failures);
      const getPatch=(feedback:string)=>ask(prompt+feedback,structureRepairSchema,images,'白模结构修订','geometry');
      try{
        const first=await getPatch('');
        let patch;
        try {patch=readStructureRepair(first);}
        catch(invalid){
          await atomicJson(path.join(directory,'geometry-structure-rejected.json'),{reply:first,error:String(invalid)});
          patch=readStructureRepair(await getPatch('\n上次返回未通过结构校验：'+String(invalid)+'。请据实提交一项可重测的修改，或在 unresolved 说明无法修复的具体测量。'));
        }
        await atomicJson(path.join(directory,'geometry-structure-repair.json'),{audit:error.auditPath,reason,failures,patch});
        const result=applyPrevisStructureRepair(base,context,failures,patch,source);
        if(result.contacts.length||result.additionalContacts.length||result.ownerships.length){
          const rows=result.contacts.map(item=>({proposal:item,original:base.geometryChecks![item.checkIndex]}));
          const reviewSchema={type:'object',additionalProperties:false,required:['accepted','reason'],properties:{accepted:{type:'boolean'},reason:{type:'string',minLength:1,maxLength:700}}};
          const review=JSON.parse(await ask('独立核对每处支点修订与本段原稿、正式参考图及失败帧实测的关系。引文须具体支持同一主体、承力部位和方向；改为侧面抵靠时，另有可信的垂直承重关系；不可用无关引文、虚构支撑或远端接触替代真实支撑。独立驱动部件的归属须由当前正式角色资产及本段原文证实为同一身体的真实部位。全部一致才 accepted=true。原稿：'+source+'\n请求：'+JSON.stringify(physicsInputs())+'\n原计划：'+JSON.stringify(context.plan)+'\n修订：'+JSON.stringify(rows)+'\n新增接触：'+JSON.stringify(result.additionalContacts)+'\n部件归属：'+JSON.stringify(result.ownerships)+'\n结构：'+JSON.stringify(result.scene.objects),reviewSchema,images,'白模承力关系核对','geometry'));
          ensure(review.accepted===true,'支点修订未通过原稿核对：'+String(review.reason||''));
          await atomicJson(path.join(directory,'geometry-structure-review.json'),review);
        }
        await checkInputs(runtime,task);assertCurrent();
        task.plan={...task.plan,plan:result.plan};task.scene=result.scene;
        await atomicJson(path.join(directory,'plan.json'),task.plan);save(runtime,task);
      }catch(problem){
        assertCurrent();signal.throwIfAborted();
        throw new Error(error.message+'；'+reason+'；'+(problem instanceof Error?problem.message:String(problem)));
      }
    };
    // Keep the last geometry-tested scene as the durable resume point. A motion candidate
    // stays provisional until the renderer has independently rechecked its constraints.
    let motionCandidate:{
      scene:ReturnType<typeof validatePrevisScene>; failure:PrevisMotionFailure; patch:unknown; joint:boolean;
    }|undefined;
    while(!task.rendered){
      const baseline=validatePrevisScene(task.scene);
      try {
        const scene=motionCandidate?.scene??baseline;
        task.rendered=await render(scene);
        task.scene=scene;
        break;
      }catch(error){
        if(motionCandidate){
          const candidate=motionCandidate;
          if(error instanceof PrevisGeometryFailure){
            const measurements=error.audit.checks.filter(check=>check.violationCount>0);
            const diagnostic={audit:error.auditPath,geometry:measurements,motion:candidate.failure.findings,patch:candidate.patch};
            const name=candidate.joint?'motion-joint-rejected.json':'motion-geometry-regression.json';
            await atomicJson(path.join(directory,name),diagnostic);
            if(candidate.joint)throw error;
            await checkInputs(runtime,task);assertCurrent();
            task.phase='联合校正白模动作与接触';save(runtime,task);
            const prompt='从以下几何已通过的原场景出发，重新提出一次完整动作补丁。原先的动作仍需修正；上次补丁造成的新实测偏差只作反例。遵守原支撑、接触、碰撞和尺寸规则，按相同节拍、锁定端点和主体返回动作补丁。附图来自原场景停滞区间。'
              +'\n剧情：'+JSON.stringify(physicsInputs().segment)+'\n动作实测：'+JSON.stringify(candidate.failure.findings)
              +'\n上次动作补丁：'+JSON.stringify(candidate.patch)+'\n该补丁引入的几何实测：'+JSON.stringify(measurements)
              +'\n几何已通过的基线场景：'+JSON.stringify(baseline);
            const patch=JSON.parse(await ask(prompt,motionRepairSchema,candidate.failure.imagePaths,'白模动作与几何联合校正','motion'));
            await atomicJson(path.join(directory,'motion-joint-repair.json'),{...diagnostic,proposed:patch});
            const scene=applyPrevisMotionRepair(baseline,candidate.failure.findings,patch,task.cameraRevision?.shotId,task.storyCuts,briefForStoryEdit(task.request,undefined,true).source);
            ensure(frameHash(scene)!==frameHash(candidate.scene),'联合校正重复了已测出几何偏差的动作');
            await checkInputs(runtime,task);assertCurrent();
            motionCandidate={scene,failure:candidate.failure,patch,joint:true};
            continue;
          }
          if(error instanceof PrevisMotionFailure){
            // Motion is checked only after Blender geometry passes on this candidate.
            task.scene=candidate.scene;save(runtime,task);
            await atomicJson(path.join(directory,'motion-retest.json'),{scene:candidate.scene,motion:error.findings,images:error.imagePaths});
          }else if(!candidate.joint&&error instanceof PrevisOcclusionFailure){
            // Allow the normal bounded camera correction to retain the candidate motion.
            task.scene=candidate.scene;save(runtime,task);
          }
          if(candidate.joint)throw error;
          motionCandidate=undefined;
        }
        if(error instanceof PrevisGeometryFailure&&!task.cameraRevision&&!repaired.has('geometry')){
          repaired.add('geometry');
          await checkInputs(runtime,task);assertCurrent();
          // Only correct object poses and dimensions. Source scale, physical tolerances,
          // object identities, references, shot cuts and the camera cannot be amended by repair.
          task.phase='校正白模几何';save(runtime,task);
          const scene=validatePrevisScene(task.scene);
          const failures=error.audit.checks.filter(r=>r.violationCount>0);
          const checks=failures.map(({kind,subjectId,otherId,axis,expectedMeters,toleranceMeters,start,end,violationCount,firstViolation,worstViolation})=>({kind,subjectId,otherId,axis,expectedMeters,toleranceMeters,start,end,violationCount,firstViolation,worstViolation}));
          const props=previsSceneSchema.properties.objects.items.properties;
          const repairSchema={type:'object',additionalProperties:false,required:['edits'],properties:{edits:{type:'array',minItems:0,maxItems:scene.objects.length,items:{type:'object',additionalProperties:false,required:['id','dimensions','keys'],properties:{id:props.id,dimensions:props.dimensions,keys:props.keys}}}}};
          type PoseEdit=Pick<PrevisObject,'id'|'dimensions'|'keys'>;
          const validatePatch=new Ajv2020({strict:false}).compile<{edits:PoseEdit[]}>(repairSchema);
          const initial=new Map(scene.objects.map(obj=>[obj.id,frameHash([obj.dimensions,obj.keys])]));
          const edits=new Map<string,PoseEdit>();
          const applyPatch=(raw:string)=>{
            const patch=JSON.parse(raw);
            ensure(validatePatch(patch),'白模几何校正未返回有效姿态');
            const seen=new Set<string>();
            for(const edit of patch.edits){
              const obj=scene.objects.find(o=>o.id===edit.id);
              ensure(obj&&!seen.has(edit.id),'白模几何校正对象不匹配');seen.add(edit.id);
              obj.dimensions=edit.dimensions;obj.keys=edit.keys;edits.set(edit.id,edit);
            }
            validatePrevisScene(scene);
            const changed=new Set([...edits.values()].filter(edit=>frameHash([edit.dimensions,edit.keys])!==initial.get(edit.id)).map(edit=>edit.id));
            return untouchedPrevisFailures(scene,changed,failures);
          };
          const instructions='按 Blender 实测逐项修正所有冲突。firstViolation 和 worstViolation 给出出错的帧和物体，subjectTranslationWorldMeters（如有）为将 subject 在该帧移出冲突的世界位移，单位米。移动 other 则反向。使用局部坐标和父级变换计算关键帧，一组姿态必须同时满足全部接触、行走和避障关系；检查动作端点及关键帧之间的路径。优先调运动轨迹与摆位，保持来源尺寸、身份、支点、接触时序与摄影。不要用缩小物体掩盖穿入。只返回要改的对象、尺寸及其完整关键帧。';
          const sources='\n请求：'+JSON.stringify(physicsInputs());
          const images=task.images.map(image=>image.path);
          let untouched=applyPatch(await ask(instructions+sources+'\n场景：'+JSON.stringify(scene)+'\n测量：'+JSON.stringify(checks),repairSchema,images,'白模几何校正','geometry'));
          const summary=()=>({edits:[...edits.values()],untouched:untouched.map(({subjectId,otherId})=>({subjectId,otherId}))});
          await atomicJson(path.join(directory,'geometry-repair.json'),{checks,...summary()});
          if(untouched.length&&edits.size){
            await checkInputs(runtime,task);assertCurrent();
            task.phase='补正遗漏的白模几何';save(runtime,task);
            const missed=untouched.map(row=>checks[failures.indexOf(row)]);
            const supplement='上次校正未调整以下实测问题的相关代理。场景已合入第一轮修改。在此基础上补全缺项，保持已修动作和其余对象，勿撤回前一轮改动。';
            untouched=applyPatch(await ask(instructions+'\n'+supplement+sources+'\n已校正场景：'+JSON.stringify(scene)+'\n遗漏测量：'+JSON.stringify(missed),repairSchema,images,'白模几何补正','geometry'));
            await checkInputs(runtime,task);assertCurrent();
            await atomicJson(path.join(directory,'geometry-repair-supplement.json'),{missed,...summary()});
          }
          if(untouched.length){
            await repairStructure(error,`姿态校正遗漏 ${untouched.length} 项（${untouched.slice(0,3).map(r=>r.subjectId+(r.otherId?' / '+r.otherId:'')).join('、')}）`);
          }else{task.scene=validatePrevisScene(scene);save(runtime,task);}
        }else if(error instanceof PrevisGeometryFailure&&!task.cameraRevision&&!repaired.has('structure')){
          await repairStructure(error,'重测后仍有实际几何偏差');
        }else if(error instanceof PrevisMotionFailure&&!repaired.has('motion')){
          if(task.cameraRevision&&error.findings.some(f=>f.shotId!==task.cameraRevision!.shotId))throw error;
          repaired.add('motion');await checkInputs(runtime,task);assertCurrent();
          task.phase='校正白模动作';save(runtime,task);
          const scene=validatePrevisScene(task.scene);
          const evidence=error.findings.map(f=>({...f,source:task.storyCuts?.find(c=>c.id===f.shotId)}));
          const instruction=task.cameraRevision?'单镜修摄影：edits 必须为空，仅修所选镜的摄影。':
            '优先落实剧情动作或反应，使用该节拍 objectIds 或其实际活动子部件。保留节拍首末姿态，edits 中每项提供 shotId、节拍 startFrame、objectId 及节拍内的中间姿态。若剧情是亮暗、显色等状态变化，在对应代理 colorKeys 写 frame/color RGB 0–1 并可让 keys 为空；不为此平移几何。若问题源自遮挡或摄影揭示停滞，可以同时提供对应镜全部相机关键帧。';
          const prompt=`根据实渲和代理轨迹修正对应动作段。stationary-proxy 表示排除摄影机运动后的指定部件没有可见变化；stationary-camera 表示摄影揭示的相机没有实际移动。若证据 allowHold=true，已在实渲中看到开始与结束变化，可在 holds 只返回该区间 shotId、firstFrame、lastFrame 和逐字引自本镜剪辑或本段原文的 reason，保护之间确有依据的稳定状态。其他情况修代理轨迹或相机；unchanged-picture 表示连续画面近似未变。保持原文事件、接触支点、切点和有依据的静止。避免摇摄、任意环境晃动或全员摇摆凑运动。附图为失败区间中间帧。${instruction}\n证据：${JSON.stringify(evidence)}\n场景：${JSON.stringify(scene)}`;
          const source=briefForStoryEdit(task.request,undefined,true).source;
          const requestPatch=async(detail:string)=>JSON.parse(await ask(prompt+detail,motionRepairSchema,error.imagePaths,'白模动作校正','motion'));
          const apply=(patch:unknown)=>applyPrevisMotionRepair(scene,error.findings,patch,task.cameraRevision?.shotId,task.storyCuts,source);
          await atomicJson(path.join(directory,'motion-geometry-baseline.json'),{scene,motion:error.findings,images:error.imagePaths});
          let reply=await requestPatch(''),proposed:ReturnType<typeof validatePrevisScene>;
          try{proposed=apply(reply);}catch(invalid){
            // Reject a no-op before spending another full Blender render.
            reply=await requestPatch('\n上一补丁：'+JSON.stringify(reply)+'\n修正：'+(invalid instanceof Error?invalid.message:String(invalid)));
            proposed=apply(reply);
          }
          motionCandidate={scene:proposed,failure:error,patch:reply,joint:false};
          await atomicJson(path.join(directory,'motion-repair.json'),{evidence,patch:reply});
        }else if(error instanceof PrevisOcclusionFailure&&!repaired.has('camera')&&(!task.cameraRevision||error.findings.every(row=>row.shotId===task.cameraRevision!.shotId))){
          repaired.add('camera');
          await checkInputs(runtime,task);assertCurrent();
          task.phase='校正白模构图';save(runtime,task);
          const scene=validatePrevisScene(task.scene),shotProps=previsSceneSchema.properties.shots.items.properties;
          const required=new Set(error.findings.map(row=>row.shotId));
          const schema={type:'object',additionalProperties:false,required:['shots'],properties:{shots:{type:'array',minItems:required.size,maxItems:required.size,items:{type:'object',additionalProperties:false,required:['id','keys'],properties:{id:shotProps.id,keys:shotProps.keys}}}}};
          const firstFrames=error.findings.map((row,index)=>({...row,image:index+1}));
          const prompt=`请核对随附的实际失败帧。逐镜读取可见性测量：offscreen 表示目标外包框在画外，background-dominates 表示关键动作帧几乎全是同一背景面，occluded 表示目标前方的采样视线被近物拦住，featureless-target 表示整幅采样只打在主体同一平面、无法呈现计划要求的轮廓或空间，intermittent 表示目标仅在零星帧可辨。旧记录只有 blockerId 时表示该遮挡物在整镜遮住目标。只校正列出的镜头：将目标及剧情需要的停靠点、接触处或空间参照纳入画幅，保留原有视点、景别意图、前景边缘及切点；静镜通过调整固定位置和朝向解决，移动镜遵守原本载体与运动方向。不得移动代理或改剧情。返回每个受影响镜头的全部相机关键帧。附图编号、对应渲染帧及测量：${JSON.stringify(firstFrames)}。对应摄影计划：${JSON.stringify(task.plan?.plan?.shots.filter((row:Json)=>required.has(row.id)))}。真实代理与相机：${JSON.stringify(scene)}`;
          const reply=JSON.parse(await ask(prompt,schema,error.imagePaths,'白模构图校正','camera'));
          const validate=new Ajv2020({strict:false}).compile<{shots:Array<Pick<typeof scene.shots[number],'id'|'keys'>>}>(schema);
          ensure(validate(reply),'白模构图校正未返回有效的相机关键帧');
          for(const edit of reply.shots){
            const shot=scene.shots.find(row=>row.id===edit.id);
            ensure(shot&&required.delete(edit.id)&&frameHash(shot.keys)!==frameHash(edit.keys),'白模构图校正未调整对应镜头');
            shot.keys=edit.keys;
          }
          task.scene=validatePrevisScene(scene);save(runtime,task);
          await atomicJson(path.join(directory,'camera-occlusion-repair.json'),{evidence:firstFrames,edits:reply.shots});
        }else throw error;
        await checkInputs(runtime,task);assertCurrent();
      }
    }
    const {setOnlyFrames:_setOnlyFrames,...publicRender}=task.rendered;
    Object.assign(task,publicRender);save(runtime,task);
  }
  assertCurrent();await checkInputs(runtime,task);
  const savedBlind=task.blindReview?.videoHash===task.rendered.videoHash?task.blindReview:undefined;
  const revisitBlind=!!savedBlind&&!savedBlind.stagingReviewed&&!task.cameraRevision&&savedBlind.shots.some(row=>!row.readable);
  if(!task.prompt||revisitBlind){
    const scene=validatePrevisScene(task.scene);
    const intents=keyShotIntents(scene.shots,task.storyCuts,task.plan?.plan?.shots);
    if(intents.length&&(!savedBlind||revisitBlind)){
      const blindAsk:BlindAsk=(prompt,schema,images,phase,cwd)=>ask(prompt,schema,images,phase==='observe'?'白模匿名观片':'白模观片核对','format',cwd,true);
      const audit=(candidate:typeof scene,previewPaths:string[])=>reviewPrevisKeyShots({shots:candidate.shots,previewPaths,intents,ask:blindAsk});
      task.phase='独立核对关键镜头';save(runtime,task);
      const previous=task.rendered;
      const matched=savedBlind?.shots.length===intents.length&&intents.every(intent=>savedBlind.shots.some(row=>row.id===intent.id&&row.intent===intent.intent));
      const initial=matched?savedBlind.shots:await audit(scene,previous.previewPaths);
      const baselineFile=revisitBlind?'blind-review-staging-baseline.json':'blind-review-original.json';
      await atomicJson(path.join(directory,baselineFile),{videoHash:previous.videoHash,videoPath:previous.videoPath,blendPath:previous.blendPath,shots:initial});
      const missed=initial.filter(row=>!row.readable&&(!task.cameraRevision||task.cameraRevision.shotId===row.id));
      let observed=initial,bestScene=scene,bestRender=previous;
      const reasons:string[]=savedBlind?.retakeReason?[savedBlind.retakeReason]:[];
      const retainBest=()=>{
        assertCurrent();
        if(task.rendered!==bestRender){delete task.prompt;delete task.promptDocument;delete task.rawPrompt;delete task.shotReview;}
        task.scene=bestScene;task.rendered=bestRender;
        const {setOnlyFrames:_setOnly,...publicRender}=bestRender;Object.assign(task,publicRender);
      };
      const measureCandidate=async(candidate:PrevisScene,kind:'retake'|'staging'|'joint-camera',reason:string,targets:BlindResult[],parentVideoHash=bestRender.videoHash,joint?:JointCamera)=>{
        await checkInputs(runtime,task);assertCurrent();
        const evidenceFile=path.join(directory,'blind-review-'+kind+'.json');
        let rendered:RenderedPrevis;
        try{
          if(joint?.rendered){
            await verifyPrevisRender(runtime,task.projectId,joint.rendered);rendered=joint.rendered;
          }else{
            rendered=await render(candidate,'render-blind-'+kind);
            if(joint){joint.rendered=rendered;save(runtime,task);}
          }
        }catch(error){
          signal.throwIfAborted();
          if(!(error instanceof PrevisGeometryFailure||error instanceof PrevisMotionFailure||error instanceof PrevisOcclusionFailure))throw error;
          reasons.push('补拍实测未通过：'+error.message);
          await atomicJson(evidenceFile,{baseVideoHash:bestRender.videoHash,parentVideoHash,targets:targets.map(row=>row.id),reason,accepted:false,error:error.message});
          return;
        }
        const shots=await audit(candidate,rendered.previewPaths);
        await checkInputs(runtime,task);assertCurrent();
        const retained=observed.filter(row=>row.readable).every(row=>shots.some(next=>next.id===row.id&&next.readable));
        const improved=shots.some(row=>row.readable&&targets.some(old=>old.id===row.id&&!old.readable));
        const accepted=retained&&improved;
        await atomicJson(evidenceFile,{baseVideoHash:bestRender.videoHash,parentVideoHash,targets:targets.map(row=>row.id),videoHash:rendered.videoHash,videoPath:rendered.videoPath,blendPath:rendered.blendPath,shots,accepted,reason});
        if(accepted){observed=shots;bestScene=candidate;bestRender=rendered;}
        return {scene:candidate,rendered,shots};
      };
      const jointFile=path.join(directory,'blind-review-joint-input.json');
      let stagedTake:StagedTake|undefined;
      if(matched&&savedBlind?.jointPending&&!task.cameraRevision){
        const record:StagedTake=JSON.parse(await fs.readFile(jointFile,'utf8'));
        ensure(frameHash(record)===savedBlind.jointPending,'联合补拍的输入记录已变化');
        await verifyPrevisRender(runtime,task.projectId,record.rendered);
        stagedTake=record;
      }else if(missed.length){
        let stagingShotIds=matched?savedBlind?.stagingPending:undefined;
        if(!stagingShotIds){
          task.phase='复核补拍机位';save(runtime,task);
          const patch=await proposeBlindRetake(scene,missed,previous.previewPaths,(p,s,im)=>ask(p,s,im,'白模关键镜头补拍','camera'));
          reasons.push(patch.reason);
          if(patch.scene){
            const targets=missed.filter(row=>patch.cameraShotIds.includes(row.id));
            await measureCandidate(patch.scene,'retake',patch.reason,targets);
          }
          stagingShotIds=patch.stagingShotIds;
        }
        const staging=observed.filter(row=>!row.readable&&stagingShotIds.includes(row.id));
        if(staging.length&&!task.cameraRevision){
          retainBest();
          task.blindReview={videoHash:bestRender.videoHash,shots:observed,retakeReason:reasons.join('；'),stagingPending:staging.map(row=>row.id)};
          save(runtime,task);
          await checkInputs(runtime,task);assertCurrent();
          task.phase='复核关键镜头造型与表演';save(runtime,task);
          const brief=briefForStoryEdit(task.request,undefined,true);
          const references=task.images.map((image,index)=>({filePath:image.path,label:'@图片'+(index+1)+' '+(brief.formal_assets[index]?.name||image.id)}));
          const staged=await proposeBlindStaging(bestScene,staging,bestRender.previewPaths,{source:brief.source??'',plan:task.plan?.plan,cuts:task.storyCuts,references},
            (p,s,im)=>ask(p,s,im,'白模关键镜头造型与表演补拍','motion'));
          reasons.push(staged.reason);
          if(staged.scene){
            const targeted=staging.filter(row=>staged.changedShotIds.includes(row.id));
            const measured=await measureCandidate(staged.scene,'staging',staged.reason,targeted);
            if(measured)stagedTake={...measured,changedShotIds:staged.changedShotIds};
          }
        }
      }
      if(stagedTake){
        const take=stagedTake;
        const jointTargets=take.shots.filter(row=>!row.readable&&take.changedShotIds.includes(row.id)
          &&(row.framing==='occluded'||row.framing==='contact_unclear')&&observed.some(old=>old.id===row.id&&!old.readable));
        if(jointTargets.length){
          // The staged take may have failed to beat the accepted master. It is still a
          // physically checked camera source; keep both identities through the final comparison.
          retainBest();
          await atomicJson(jointFile,take);
          const inputHash=frameHash(take);
          let camera=savedBlind?.jointCamera?.inputHash===inputHash?savedBlind.jointCamera:undefined;
          task.blindReview={videoHash:bestRender.videoHash,shots:observed,retakeReason:reasons.join('；'),jointPending:inputHash,jointCamera:camera};
          task.phase='复核局部补拍的作用点与机位';save(runtime,task);
          await checkInputs(runtime,task);assertCurrent();
          if(!camera){
            const patch=await proposeBlindRetake(take.scene,jointTargets,take.rendered.previewPaths,
              (p,s,im)=>ask(p,s,im,'白模局部补拍摄影校正','camera'),true);
            const edits=patch.scene?.shots.filter(shot=>patch.cameraShotIds.includes(shot.id)).map(({id,lens,keys})=>({id,lens,keys}))??[];
            camera={inputHash,edits,reason:patch.reason};task.blindReview.jointCamera=camera;save(runtime,task);
          }
          reasons.push(camera.reason);
          const sourceHash=take.rendered.videoHash;
          if(camera.edits.length){
            const scene=structuredClone(take.scene),targets=jointTargets.filter(row=>camera.edits.some(edit=>edit.id===row.id));
            ensure(targets.length===camera.edits.length,'联合补拍的摄影校正超出需修订的镜头');
            for(const edit of camera.edits)Object.assign(scene.shots.find(shot=>shot.id===edit.id)!,edit);
            await measureCandidate(validatePrevisScene(scene),'joint-camera',camera.reason,targets,sourceHash,camera);
          }else await atomicJson(path.join(directory,'blind-review-joint-camera.json'),{baseVideoHash:bestRender.videoHash,parentVideoHash:sourceHash,targets:jointTargets.map(r=>r.id),accepted:false,reason:camera.reason});
        }
      }
      retainBest();
      task.blindReview={videoHash:bestRender.videoHash,shots:observed,retakeReason:reasons.join('；')||undefined,stagingReviewed:true};
      await atomicJson(path.join(directory,'blind-review.json'),task.blindReview);save(runtime,task);
    }
  }
  if(!task.prompt){
    task.phase='根据实际白模编写正式提示词';save(runtime,task);
    const fullScene=validatePrevisScene(task.scene),sceneShots=fullScene.shots;
    const [{formatVideoSceneNumber},layoutRules]:[{formatVideoSceneNumber:(index?:number)=>string},string]=await Promise.all([
      import(pathToFileURL(path.join(resources.root,'../../video-prompt-layout.mjs')).href),
      fs.readFile(path.join(resources.root,'references/host-prompt-layout.txt'),'utf8'),
    ]);
    const {prompt_layout,shots}=previsPromptLayout(sourceSegment,timeline?.production_context??{},fullScene,task.rendered.fps);
    const styleConcept=resolveFrameVideoStyleConcept(timeline?.production_context?.adopted_visual_settings?.world_style,task.request.camera_style?.notes);
    const sceneNumber=formatVideoSceneNumber(prompt_layout.sceneIndex)||undefined;
    const heading=`分场${sceneNumber??''}｜${prompt_layout.title.replace(/[|｜]/gu,'／')}`;
    const handoffLayout=`${layoutRules}\n本段正式提示词排版与实渲染镜长：${JSON.stringify({heading,styleConcept,prompt_layout,shots})}`;
    const {images:handoffImages,samples:sampleMap,setOnlySamples=[]}=await preparePrevisHandoff(sceneShots,task.rendered.previewPaths,task.images.map(image=>image.path),task.rendered.setOnlyFrames);
    const sampledScene=previsSceneForEvidence(fullScene,sampleMap.flatMap(row=>row.frame===undefined?[]:[row.frame]));
    const promptSchema=previsPromptResponseSchema(shots.length,false);
    const handoffSchema=previsPromptResponseSchema(shots.length,true);
    const readPromptReply=(raw:string,schema:typeof promptSchema)=>{
      const result:unknown=JSON.parse(raw);
      const validate=new Ajv2020({strict:false}).compile<PrevisPromptReply>(schema);
      ensure(validate(result),'白模回流的提示词文档结构或镜头数量不符合实际渲染');
      ensure(result.document.overview.trim()&&result.document.shots.every(shot=>shot.camera.trim()&&shot.action.trim()),'白模回流未返回完整提示词');
      const document:FrameVideoPromptDocument={version:1,sceneTitle:prompt_layout.title,...(sceneNumber?{sceneNumber}:{}),...(styleConcept?{styleConcept}:{}),...result.document,
        shots:shots.map((shot,index)=>({...result.document.shots[index],number:shot.number,duration:shot.duration_sec}))};
      ensure(validateFrameVideoPromptDocument(document),'白模回流未返回有效提示词文档或超出长度限制');
      const prompt=renderFrameVideoPromptDocument(document);
      return {...result,document,prompt};
    };
    task.rawPrompt=await ask(`${resources.stage.split('## 提示词回流')[1]}\n关键镜独立盲看结果：${JSON.stringify(task.blindReview?.shots??[])}。不可把未读清的作用关系当作白模已实现；保留剧本对正式视频的要求。正式参考图数量：${task.images.length}。完整画面采样：${JSON.stringify(sampleMap)}。同机位空景（pairedImage 指向完整画面）：${JSON.stringify(setOnlySamples)}。逐镜在 shot_review.frames 写实际看过的完整画面的渲染帧号，observation 写画面证据。动作写 visible 或 unclear；特殊机位逐镜写 visible、unclear 或 not_requested。正式提示词正文必须用字面引用 @视频1 说明本段白模中可用的运动、空间或机位关系。无镜号的采样不可用来证明特定镜头。原对白按本段 source_dialogue 的说话人、逐字内容及次数写成“说话人：「原话」”。\n当前请求：${JSON.stringify(modelRequest())}\n任务计划：${JSON.stringify(task.plan)}\n已执行场景（密集轨迹仅列采样和首尾姿态）：${JSON.stringify(sampledScene)}\n实际产物信息：${JSON.stringify(task.rendered)}\n${handoffLayout}\n返回中文 document、warnings 和 shot_review。`,handoffSchema,handoffImages,'白模提示词回流','handoff');
    save(runtime,task);await fs.writeFile(path.join(directory,'prompt-response.json'),task.rawPrompt);
    let result=readPromptReply(task.rawPrompt,handoffSchema);
    const shotReview={videoHash:task.rendered.videoHash,...assessPrevisShots(task.plan?.plan?.shots||[],sceneShots,sampleMap,result.shot_review)};
    for(const blind of task.blindReview?.shots||[]){
      const row=shotReview.shots.find(shot=>shot.shotId===blind.id);
      if(row&&!blind.readable){row.action='unclear';row.observation=blind.reason+'；'+blind.observation;row.frames=blind.frames;}
    }
    await atomicJson(path.join(directory,'visual-review.json'),shotReview);
    task.shotReview=shotReview;
    if(!hasPrevisMediaReferences(result.prompt)){
      const originalWarnings=result.warnings;
      const corrected=await ask(`${resources.stage.split('## 提示词回流')[1]}\n上一条返回未按本次实际素材编号引用。仅修复正式提示词的媒体引用。必须在正文用 @视频1 界定这段已渲染白模可供参考的动作、空间或摄影；依据所附采样保留看不清及未实现的镜头，如实说明限制。不得新增其他视频或音频。保留原剧情、对白、时长、正式图片编号及所有警告。正式图片数量：${task.images.length}。白模采样：${JSON.stringify(sampleMap)}。同机位空景及完整帧对照：${JSON.stringify(setOnlySamples)}。上一条返回：${task.rawPrompt}\n${handoffLayout}`,promptSchema,handoffImages,'白模提示词引用修正','handoff');
      await fs.writeFile(path.join(directory,'prompt-response-reference-repair.json'),corrected);
      result=readPromptReply(corrected,promptSchema);
      ensure(hasPrevisMediaReferences(result.prompt),'提示词须明确引用本段真实白模 @视频1，不可引用未提供素材');
      result.warnings=[...new Set([...originalWarnings,...result.warnings])];
    }
    const selected=selectFrameReferences(result.prompt,task.images.map(image=>image.id));
    ensure(JSON.stringify(selected.referenceIds)===JSON.stringify(task.images.map(image=>image.id)),'回流图片引用与本段素材不一致，请核对后重新制作');
    ensureFrameSegmentDialogue({...sourceSegment,sourceDialogue:dialogue},result.prompt);
    ensure(validSegmentPrompt({prompt:result.prompt} as FrameVideoSegment),'完整提示词超过视频接口长度，请精简本段摄影描述');
    task.prompt=result.prompt;
    task.promptDocument=result.document;
    task.warnings=[...(task.blindReview?.shots.filter(row=>!row.readable).map(row=>row.id+'：'+row.reason)||[]),...(task.rendered?.warnings||[]),...result.warnings,'白模已实际渲染，数值及采样检查不代表全程空间、表演和成片质量已通过；请预览核对。'];
  }
  assertCurrent();task.status='review';task.phase='白模与匹配提示词已生成，待预览采用';delete task.error;save(runtime,task);
 }catch(error){task.status=signal.aborted?(runtime.isClosed()?'interrupted':'cancelled'):'failed';task.error=error instanceof Error?error.message:String(error);if(error&&typeof error==='object'&&'logPath' in error&&typeof error.logPath==='string')task.logPath=error.logPath;save(runtime,task);}
 finally{runtime.active.delete(id);runtime.busyProjects.delete(task.projectId);runtime.closeStoreWhenIdle();}
}

export async function adoptFramePrevis(runtime:FramePrevisPort,input:Record<string,unknown>){
 return runtime.withSubmissionLock('frame-previs:'+input.projectId,async()=>{
  const task=getTask(runtime,input);ensure(task.status==='review'||task.status==='completed','请先完成白模渲染与提示词');
  const acceptHistorical=input.acceptHistorical===true;
  const baseline=currentTarget(runtime,task);
  const source=framePrevisSourceSignature(baseline.project,baseline.program,baseline.segment);
  await checkInputs(runtime,task,acceptHistorical,true);
  ensure(task.prompt&&task.rendered,'白模实际文件或提示词缺失');
  ensure(!(task.plan?.change_proposals||[]).some((proposal:Json)=>proposal.requires_user_adoption&&['story','duration'].includes(proposal.kind)),'白模含未采用的剧情或时长变更，不能直接采用');
  if(task.scene&&task.plan?.plan?.shots!==undefined){
    const scene=validatePrevisScene(task.scene);validatePrevisShotTiming(task.plan.plan.shots,scene);
    if(task.storyCuts)checkStoryEditConformity(task.storyCuts,scene.shots);
  }
  await verifyPrevisRender(runtime,task.projectId,task.rendered);
  const {project,program,segment}=acceptHistorical?currentTarget(runtime,task):current(runtime,task,true);
  ensure(program.id===baseline.program.id&&program.revision===baseline.program.revision&&framePrevisSourceSignature(project,program,segment)===source,'采用期间当前方案或片段已变化，请重新核对');
  ensure(Math.abs(task.rendered.duration-segment.duration)<.05,'历史白模时长与当前片段不一致，不能直接采用；请重新渲染对应时长');
  ensureFrameSegmentDialogue({...segment,sourceDialogue:segment.sourceDialogue??task.request.context.structured_timeline_candidate?.source_dialogue},task.prompt);
  const plannedShots:Json[]=task.plan?.plan?.shots||[];
  checkSegmentCamera(program,segment.id,plannedShots,previsCameraSettings(project,program));
  if(segment.previs?.taskId===task.id&&segment.previs.sourceSignature===task.sourceSignature&&segment.prompt===task.prompt&&frameHash(segment.promptDocument??null)===frameHash(task.promptDocument??null)&&framePrevisBindingCurrent(project,program,segment))return project;
  const next=structuredClone(program),selected=next.segments.find(row=>row.id===task.segmentId)!;
  const originalPromptDocument=framePrevisSourcePromptDocument(segment);
  selected.previs={taskId:task.id,revision:task.revision,videoPath:task.rendered.videoPath,videoHash:task.rendered.videoHash,blendPath:task.rendered.blendPath,fps:task.rendered.fps,duration:task.rendered.duration,frameStart:task.rendered.frameStart,frameEnd:task.rendered.frameEnd,sourceSignature:task.sourceSignature,promptHash:promptHash(task.prompt),originalPrompt:framePrevisSourcePrompt(segment),...(originalPromptDocument?{originalPromptDocument:structuredClone(originalPromptDocument)}:{}),purpose:'motion-camera'};
  selected.textReview={...selected.textReview,previsVisualReview:task.shotReview,previsCameraTask:task.id,previsCameraShots:plannedShots.map(({id,duration_sec,camera,special_camera})=>({id,duration_sec,camera,...(special_camera?{special_camera}:{})}))};
  selected.prompt=task.prompt;selected.route='previs';retainFrameSegmentContinuity(selected);
  if(task.promptDocument)selected.promptDocument=task.promptDocument;
  else delete selected.promptDocument;
  if(acceptHistorical){
    const currentSignature=framePrevisSourceSignature(project,next,selected);
    selected.previs.acceptedHistorical={sourceSignature:task.sourceSignature,currentSignature,promptHash:promptHash(task.prompt),duration:segment.duration,acceptedAt:runtime.timestamp()};
  }
  return runtime.store.transaction(()=>{const updated=updateFrameProgram(runtime,project,next);task.status='completed';task.phase='已采用白模与匹配提示词';task.adoptedProgramId=next.id;save(runtime,task);return updated;});
 });
}

/** Compile a direct segment from its internal outline, without rebuilding sibling white models. */
export async function generateFrameDirectSegment(runtime:FramePrevisPort,input:Record<string,unknown>){
 return runtime.withSubmissionLock('frame-direct:'+input.projectId,async()=>{
  const project=runtime.getProject(input.projectId),selectedId=project.frame?.selectedProgramId,program=typeof input.candidateSourceId==='string'?project.frame?.programs.find(item=>item.id===input.candidateSourceId):getFrameProgram(project),segment=program?.segments.find(row=>row.id===input.segmentId);
  const instructions=String(input.instructions||'').trim();ensure([...instructions].length<=FRAME_PRODUCT_CAPACITY.instructionChars,'修改要求超过产品容量，原文保留，请分批处理');
  ensure(typeof input.programId!=='string'||input.programId===program?.id,'请先选择要修改的视频方案版本');
  if(input.adopt===true)ensure(program?.id===selectedId,'请先选择当前方案再生成提示词');
  ensure(!project.archivedAt&&program&&segment&&segment.route!=='previs','请先选择图片路线片段');
  ensure(!runtime.busyProjects.has(project.id),'当前集正在处理');
  const controller=new AbortController(),id='frame-direct:'+project.id;
  rememberFrameAutomationController(project.id,controller);
  runtime.active.set(id,controller);runtime.busyProjects.add(project.id);
  try{
    const director=await frameDirector(runtime),run=runtime.options.core.runFrame;ensure(run,'请配置内置 Codex');
    const sourceProject=frameProgramSourceProject(project,program);
    const rules=await projectSkillApplicationInstructions(runtime,sourceProject,'video');
    let selection:ReturnType<typeof selectFrameReferences>|undefined;
    if(segment.prompt.trim())try{selection=selectFrameReferences(segment.prompt,segment.referenceAssetIds);}catch(error){
      if((error as {code?:string}).code!=='VIDEO_REFERENCE_MISMATCH')throw error;
    }
    const eligibleIds=(selection?.referenceIds||segment.referenceAssetIds).filter(id=>{
      const asset=project.assets.find(item=>item.id===id);
      return !asset||(frameAssetInEpisode(project,asset)&&(asset.purpose!=='atmosphere'||!!asset.atmospherePanel?.rect));
    });
    const resolved=eligibleIds.map(id=>resolveFrameSegmentReference(project,segment,id));
    if(selection)ensure(resolved.every(Boolean),'本段实际引用的图片版本缺失，请重新选择');
    const references=resolved.filter(item=>item!==undefined);
    const referenceIds=references.map(item=>item.asset.id);
    const currentPrompt=remapFrameReferenceAliases(selection?.prompt||segment.prompt,selection?.referenceIds||segment.referenceAssetIds,referenceIds);
    const assets=references.map(selected=>selected!.binding?{...selected!.asset,name:selected!.binding.name,description:selected!.binding.description,prompt:selected!.binding.prompt,adoptedRevisionId:selected!.revision.id}:selected!.asset);
    const breakdownShots=segment.sourceShotIds.flatMap(id=>sourceProject.shots.find(shot=>shot.id===id)||[]).map(shot=>({scene:shot.scene,source:shot.scriptSegment,action:shot.action||shot.prompt,duration:shot.duration,continuity:shot.continuity}));
    const planned=segment.executionPlan?.localRequest as Json|undefined;
    const description=planned?.shot?.description||breakdownShots.map(shot=>shot.action||shot.source).filter(Boolean).join('\n')||currentPrompt||program.overview||segment.title;
    const editable=project.frame?.assetWorkflow==='simple'||planned?.production_context?.editable_prompt_drafts;
    const draft=editable&&assets.length===0;
    const currentRequest=director.videoDirectorInput({reference_mode:draft?'text':'images',shot:{id:segment.id,title:segment.title,description,dialogue:[],sound:''},duration:segment.duration,model:runtime.settings.video.model,resolution:runtime.settings.video.resolution,source_script:{title:project.title,text:sourceProject.script},notes:program.notes,project_style:sourceProject.styleGoal,visual_references:assets.map((asset,index)=>director.projectVideoReference(asset,project.frame?.assetReferences?.[asset.id]?.notes||'',index))},{allowReferenceDraft:draft,allowDraftTiming:editable});
    const promptLayout=planned?.prompt_layout??compiledPromptLayout(segment);
    const {adopted_visual_settings}=frameProductionContext(sourceProject,sourceProject.script);
    const request={...(planned?structuredClone(planned):{}),...currentRequest,prompt_layout:promptLayout,
      production_context:{...planned?.production_context,adopted_visual_settings,...(editable?{editable_prompt_drafts:true}:{})},current_breakdown_shots:breakdownShots,current_timeline:frameVideoSegmentPromptTimeline(segment)};
    const sourceRequest=director.videoDirectorInput({scope:'script',reference_mode:'images',source_script:{title:project.title,text:sourceProject.script},model:request.model,notes:program.notes,visual_references:request.visual_references,...(draft?{production_context:{target_duration_sec:segment.duration,approved_shots:[],allow_reference_drafts:true}}:{})});
    const storedIds=segment.sourceUnitIds||(segment.executionPlan?.part as Json|undefined)?.source_unit_ids;
    const sourceIds=storedIds?.filter((sourceId:string)=>sourceRequest.source_units.some((unit:Json)=>unit.id===sourceId));
    const speech=frameSegmentDialogue(segment)??(sourceIds?.length?sourceRequest.source_dialogue.filter((line:Json)=>sourceIds.includes(line.unit_id)):
      sourceRequest.source_dialogue.filter((line:Json)=>segment.prompt.includes(`${line.speaker}：「${line.text}」`)));
    request.source_script=sourceRequest.source_script;request.source_units=sourceRequest.source_units;request.constraint_source_unit_ids=sourceIds;
    request.shot={...request.shot,dialogue:speech.map((line:Json)=>({speaker:line.speaker,text:line.text}))};
    const images=await Promise.all(references.map(async selected=>{ensure(selected&&(selected.binding||frameAssetAdoptedUsable(project,selected.asset)),'片段图片已失效');return (await runtime.resolveAsset(project.id,selected.revision.imagePath)).filename;}));
    const directory=path.join(runtime.projectRoot(project.id),'frame','direct',runtime.uid());await fs.mkdir(directory,{recursive:true});
    const result=await run.call(runtime.options.core,directory,`${await director.videoDirectorSystemPrompt(request,{rootDir:director.rootDir})}\n完整项目 Skill：\n${rules}\n请求：${JSON.stringify(request)}\n当前用户修订（图片路线不带白模视频，保留事实与摄影要求，素材编号以本次请求为准）：${String(segment.executionPlan?.routeSourcePrompt||'')}${currentPrompt?`\n当前片段原提示词：\n${currentPrompt}`:''}${instructions?`\n本次修改要求（以当前片段为基线，未要求改动的内容保持原样）：\n${instructions}`:''}`,{type:'object',additionalProperties:true},{signal:controller.signal,images,stage:'本段图片路线提示词',maxTokens:12288,executionContext:{projectId:project.id,stage:'本段图片路线提示词',identity:segment.id}});
    await fs.writeFile(path.join(directory,'response.json'),result.text);controller.signal.throwIfAborted();
    const report=director.validateVideoDirectorOutput(result.text,request);ensure(report.valid,'本段返回结构待修正：'+JSON.stringify(report.errors));
    const constraints=director.validateSourceConstraints({segments:[]},sourceRequest);
    controller.signal.throwIfAborted();
    const fresh=runtime.getProject(project.id);
    ensure(fresh.frame&&!fresh.archivedAt&&!runtime.isClosed(),'项目已关闭或归档，返回内容已保留');
    const source=fresh.frame.programs.find(item=>item.id===program.id),current=source?.segments.find(item=>item.id===segment.id);
    ensure(source&&current&&current.prompt===segment.prompt&&current.duration===segment.duration&&current.route===segment.route&&frameHash([current.referenceAssetIds,current.referenceBindings])===frameHash([segment.referenceAssetIds,segment.referenceBindings]),'本段在生成期间已修改，原提示词和本次模型返回均已保留');
    const revised=structuredClone(source),target=revised.segments.find(row=>row.id===segment.id)!;
    target.referenceAssetIds=referenceIds;
    if(target.referenceBindings)target.referenceBindings=target.referenceBindings.filter(binding=>referenceIds.includes(binding.assetId));
    target.prompt=report.output.prompt;
    target.promptDocument=report.output.prompt_document;
    delete target.preparationIssue;
    target.promptAuthorship='generated';ensure(validSegmentPrompt(target),'完整提示词超过视频接口长度，请精简本段摄影描述');delete target.previs;retainFrameSegmentContinuity(target);
    revised.constraintReview=constraints.review;revised.qualityWarnings=[...new Set([...(revised.qualityWarnings||[]),...constraints.warnings])] as string[];
    return updateFrameProgram(runtime,fresh,revised);
  }finally{runtime.active.delete(id);runtime.busyProjects.delete(project.id);runtime.closeStoreWhenIdle();}
 });
}

/** Rewrite the selected program's existing segments in order, starting at the chosen segment. */
export async function rewriteFrameProgramPrompts(runtime:FramePrevisPort,input:Record<string,unknown>){
  const project=runtime.getProject(input.projectId),program=getFrameProgram(project);
  ensure(project.frame&&!project.archivedAt&&program,'请先准备当前视频方案');
  ensure(typeof input.programId!=='string'||input.programId===program.id,'请先选择要重写的视频方案版本');
  const ordered=program.segments.slice().sort((left,right)=>left.order-right.order);
  const start=typeof input.fromSegmentId==='string'?ordered.findIndex(segment=>segment.id===input.fromSegmentId):0;
  ensure(start>=0,'找不到要开始重写的视频片段');
  const instructions=String(input.instructions||'').trim();ensure([...instructions].length<=FRAME_PRODUCT_CAPACITY.instructionChars,'修改要求超过产品容量，原文保留，请分批处理');
  for(const segment of ordered.slice(start)){
    await generateFrameDirectSegment(runtime,{projectId:project.id,segmentId:segment.id,instructions,candidateSourceId:program.id});
  }
  return runtime.getProject(project.id);
}

/** Add only sound effects and music tracks; every non-audio prompt line remains untouched. */
function stripFramePromptAudio(value:string):string {
  // The compiler uses semicolons within one audio field; only a new label or sentence ends it.
  const tokens=videoPromptLineMatches(value,/(?<audio>(?<![^\s。！？!?；;：:，,｜|])(?:全段)?(?:声音|音效|配乐)[：:])|(?<silence>(?<![^\s。！？!?；;，,])无(?:音乐|配乐)(?![^\s。！？!?；;，,]))|(?<field>(?<![^\s。！？!?；;，,])(?:原对白|对白|画面文字|画面|动作|表演|结束(?:状态)?|接续|[^\s。！？!?；;，,：:]{1,30}(?=[：:]\s*[「『“‘"]))[：:])|(?<end>[。！？!?\r\n])/gu);
  const edits:{start:number;end:number}[]=[];
  for(const [index,token] of tokens.entries()){
    if(!token.groups?.audio&&!token.groups?.silence)continue;
    let start=token.index,end=token.groups.silence?token.index+token[0].length:tokens[index+1]?.index??value.length;
    const next=tokens[index+1],lineStart=Math.max(value.lastIndexOf('\n',start-1),value.lastIndexOf('\r',start-1))+1;
    const standalone=!value.slice(lineStart,start).trim();
    if(standalone)start=lineStart;
    if(next?.groups?.end&&next.index===end){
      if(!/[\r\n]/u.test(next[0]))end++;
      if(standalone)end+=value.slice(end).match(/^[ \t]*(?:\r\n|\n|\r)/u)?.[0].length??0;
    }
    if(token.groups.silence){
      if(!standalone&&/[，,]/u.test(value[start-1]??''))start--;
      else if(/[，,；;]/u.test(value[end]??''))end++;
    }
    const previous=edits.at(-1);
    if(previous&&start<=previous.end)previous.end=Math.max(previous.end,end);
    else edits.push({start,end});
  }
  let result='',cursor=0;
  for(const edit of edits){result+=value.slice(cursor,edit.start);cursor=edit.end;}
  return result+value.slice(cursor);
}

function framePromptWithoutAudio(segment:FrameVideoSegment){
  const document=currentFrameVideoPromptDocument(segment);
  if(!document)return {prompt:stripFramePromptAudio(segment.prompt)};
  const updated={...document,notes:document.notes.map(note=>stripFramePromptAudio(note).trim()).filter(Boolean),
    shots:document.shots.map(shot=>({...shot,action:stripFramePromptAudio(shot.action).trimEnd()}))};
  return {prompt:renderFrameVideoPromptDocument(updated),document:updated};
}

export async function enrichFrameProgramAudio(runtime:FramePrevisPort,input:Record<string,unknown>){
  return runtime.withSubmissionLock('frame-audio:'+input.projectId,async()=>{
    const project=runtime.getProject(input.projectId),program=getFrameProgram(project);
    ensure(project.frame&&program&&!project.archivedAt&&(!program.storySnapshot||frameStoryValid(program.storySnapshot,project.id))&&frameProgramSourceProject(project,program).script.trim(),'请先选择有可用原稿的视频方案');
    ensure(typeof input.programId!=='string'||input.programId===program.id,'请先选择要补齐音轨的视频方案版本');
    ensure(!runtime.busyProjects.has(project.id),'当前集正在处理');
    const run=runtime.options.core.runFrame||runtime.options.core.runConversation;
    ensure(run,'请配置内置 Codex');
    const id='frame-audio:'+project.id,controller=new AbortController();
    runtime.active.set(id,controller);runtime.busyProjects.add(project.id);
    const signature=(value:FrameProject,selected:NonNullable<ReturnType<typeof getFrameProgram>>)=>{
      const source=frameProgramSourceProject(value,selected);
      return frameHash({script:source.script,program:selected,route:value.frame?.productionRoute,formatVersionId:source.formatVersionId,
        ...(selected.segments.some(segment=>segment.referenceBindings===undefined)?{assets:frameStageSignatures(source).assets}:{}),style:projectSkillBinding(source),
        sources:selected.segments.map(segment=>framePrevisSourceSignature(value,selected,segment))});
    };
    const originalSignature=signature(project,program);
    const current=()=>{
      controller.signal.throwIfAborted();
      const latest=runtime.getProject(project.id),selected=getFrameProgram(latest);
      ensure(!runtime.isClosed()&&!latest.archivedAt,'项目已关闭或归档，返回内容已保留');
      ensure(latest.frame&&selected&&selected.id===program.id&&signature(latest,selected)===originalSignature,'音频生成期间方案或其使用的素材已变化，返回内容已保留，请重新核对');
      return {project:latest,program:selected,sourceProject:frameProgramSourceProject(latest,selected)};
    };
    const referenceHashes=async()=>{
      const hashes:Array<[string,string]>=[];
      const files:Array<[string,string]>=[];
      const identity=(filename:string)=>{const value=statSync(filename,{bigint:true});return [value.dev,value.ino,value.size,value.mtimeNs,value.ctimeNs].join(':');};
      for(const segment of program.segments)for(const assetId of segment.referenceAssetIds){
        const latest=current().project,selected=resolveFrameSegmentReference(latest,segment,assetId);
        ensure(selected&&(selected.binding||frameAssetAdoptedUsable(latest,selected.asset)),'音频方案引用的素材已变化，请重新核对');
        const source=await runtime.resolveAsset(project.id,selected.revision.imagePath);current();
        const before=identity(source.filename);
        hashes.push([segment.id+':'+assetId,promptHash(await fs.readFile(source.filename))]);current();
        ensure(before===identity(source.filename),'音频生成期间图片内容已变化，返回内容已保留');
        files.push([source.filename,before]);
      }
      return {hashes,verify:()=>{for(const [filename,before] of files)ensure(before===identity(filename),'音频生成期间图片内容已变化，返回内容已保留');}};
    };
    try{
    current();
    const directory=path.join(runtime.projectRoot(project.id),'frame','audio',runtime.uid());await fs.mkdir(directory,{recursive:true});current();
    const request={segments:program.segments.slice().sort((left,right)=>left.order-right.order).map((segment,index)=>({index:index+1,title:segment.title,duration:segment.duration,prompt:framePromptWithoutAudio(segment).prompt,startState:segment.startState||'',endState:segment.endState||''}))};
    const rules=await projectSkillApplicationInstructions(runtime,current().sourceProject,'video');current();
    const hashes=await referenceHashes();current();
    const director=await frameDirector(runtime),sourceRequest={source_script:{text:frameProgramSourceProject(project,program).script},notes:program.notes,source_units:undefined};
    current();
    const prompt=`你只为本集现有视频提示词补音频设计。不得改写、删减或重新排列任何画面、动作、表演、镜头、时间轴、参考图、连续状态或结束状态。逐段读取现有提示词，为每段的每个时间轴镜头设计具体“音效”和“配乐”。音效必须写环境底声、接触、摩擦、施力、碰撞、材质或食物反应等可听物理声；配乐存在时写原创配乐的情绪、速度、乐器或音色、强弱变化以及进入退出点；原稿要求无配乐时 music 写“无”，不得添加。服务表演且不能盖住动作拟音。不要引用现成歌曲、品牌、艺人或受版权保护的旋律。只输出JSON：{"tracks":[{"index":1,"sound_effects":"音效设计","music":"配乐设计或无"}]}。tracks数量必须等于段数，按index逐一对应。\n原稿明确约束：${JSON.stringify(director.sourceConstraints(sourceRequest))}\n完整项目风格规则：\n${rules}\n当前段数据：\n${JSON.stringify(request)}`;
    const schema={type:'object',additionalProperties:false,required:['tracks'],properties:{tracks:{type:'array',minItems:request.segments.length,maxItems:request.segments.length,items:{type:'object',additionalProperties:false,required:['index','sound_effects','music'],properties:{index:{type:'integer'},sound_effects:{type:'string'},music:{type:'string'}}}}}};
    const result=await run.call(runtime.options.core,directory,prompt,schema,{signal:controller.signal,maxTokens:8192,stage:'补齐音效与配乐',executionContext:{projectId:project.id,stage:'补齐音效与配乐',identity:program.id}});
    await fs.writeFile(path.join(directory,'response.json'),result.text);current();
    const body=result.text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
    const parsed=JSON.parse(body) as {tracks?:Array<{index?:number;sound_effects?:string;music?:string}>};
    const tracks=(parsed.tracks||[]).map((track,position)=>({index:Number(track.index)||position+1,sound_effects:String(track.sound_effects||'').trim(),music:String(track.music||'').trim()}));
    ensure(tracks.length===program.segments.length,'音频补全返回的段数不一致，原方案未修改');
    ensure(tracks.every((track,index)=>track.index===index+1&&track.sound_effects&&track.music),'音频补全缺少音效、配乐或段索引，原方案未修改');
    const audioCheck=director.validateSourceConstraints({segments:tracks.map(track=>({output:{timeline:[{audio:`音效：${track.sound_effects}；配乐：${track.music}`}]}}))},sourceRequest,{kinds:['no_music','sound_count']});
    ensure(audioCheck.valid,'音频方案违反原稿明确要求，原方案未修改：'+JSON.stringify(audioCheck.errors));
    const references=await referenceHashes();current();
    ensure(JSON.stringify(hashes.hashes)===JSON.stringify(references.hashes),'音频生成期间图片内容已变化，返回内容已保留');
    ensure(rules===await projectSkillApplicationInstructions(runtime,current().sourceProject,'video'),'音频生成期间规则已变化，返回内容已保留');
    references.verify();
    const latest=current(),next=structuredClone(latest.program);
    const review=director.validateSourceConstraints({segments:[]},sourceRequest);
    next.constraintReview=review.review;next.qualityWarnings=[...new Set([...(next.qualityWarnings||[]),...review.warnings])] as string[];
    for(const [index,segment] of next.segments.slice().sort((left,right)=>left.order-right.order).entries()){
      const track=tracks[index],{prompt:clean,document}=framePromptWithoutAudio(segment);
      const fullSegmentAudio=[`全段音效：${track.sound_effects.replace(/\s*[\r\n]+\s*/gu,'；')}`,`全段配乐：${track.music.replace(/\s*[\r\n]+\s*/gu,'；')}`];
      if(document){
        const updated={...document,notes:[...document.notes,...fullSegmentAudio]};
        ensure(validateFrameVideoPromptDocument(updated),'完整提示词超过视频接口长度，请精简本段音频描述');
        segment.promptDocument=updated;segment.prompt=renderFrameVideoPromptDocument(updated);
        segment.promptAuthorship='generated';retainFrameSegmentContinuity(segment);
        continue;
      }
      delete segment.promptDocument;
      const firstShot=structuredVideoPromptShots(clean)[0]?.index;
      const newline=clean.match(/\r\n|\n|\r/u)?.[0]??'\n';
      if(firstShot!==undefined){
        segment.prompt=[clean.slice(0,firstShot).trimEnd(),...fullSegmentAudio,'',clean.slice(firstShot)].filter((line,position)=>position>0||line).join(newline);
      }else{
        const audio=[`音效：${track.sound_effects}`,`配乐：${track.music}`];
        const lines=clean.split(/\r\n|\n|\r/u);
        const anchor=lines.findIndex(line=>/^【(?:结束状态|素材职责|本段设置)】/u.test(line.trim()));
        segment.prompt=(anchor<0?[...lines,...audio]:[...lines.slice(0,anchor),...audio,...lines.slice(anchor)]).join(newline);
      }
      segment.promptAuthorship='generated';retainFrameSegmentContinuity(segment);
      ensure(validSegmentPrompt(segment),'完整提示词超过视频接口长度，请精简本段音频描述');
    }
    await freezeFrameProgramReferences(runtime,latest.project,next);current();
    const fresh=current(),updated=updateFrameProgram(runtime,fresh.project,next);
    runtime.store.put('frame-audio-response',runtime.uid(),{projectId:project.id,programId:next.id,raw:result.text,createdAt:runtime.timestamp()});
    return updated;
    }finally{runtime.active.delete(id);runtime.busyProjects.delete(project.id);runtime.closeStoreWhenIdle();}
  });
}
