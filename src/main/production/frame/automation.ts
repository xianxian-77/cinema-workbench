import {createTaskRepository} from '../repositories';
import type {ProductionOptions, ProductionRuntime} from '../contracts';
import type {Store} from '../../core/store';
import type {ProductionProject,ProductionRequest,ProductionTask} from '../../../shared/production-types';
import type {FrameStage} from '../../../shared/frame-types';
import {ensure} from '../../core/files';
import {frameHash,frameProgramDependencySignature,frameStageSignatures,frameStageReady,getFrameProgram,frameSegmentVideo,frameVideoTaskMatches,frameBreakdownAvailable,frameVideosReady,frameSelectedStageBreakdown} from './state';
import {frameRequiredAssets,frameAssetReferenceCurrent,frameAssetSelectionSignature,frameDefaultPlanningReferenceIds,framePlanningCharacter,framePlanningReferenceUsable} from '../../../shared/frame-asset-state';
import {frameProgramPlanningSettings} from '../../../shared/frame-planning';
import {projectSkillApplicationInstructions, type SkillApplicationScope} from '../skill-context';
import {inspectProject} from '../assistant-audit';
import {projectExportReady} from '../automation';
import {framePrevisTasks} from './previs';
import {preparePrevisHandoff} from '../previs-camera-samples';
import type {assessPrevisShots} from '../previs-shot-review';
import type {PrevisScene,PrevisRenderResult} from '../../../shared/previs-render-types';

import {framePrevisBindingCurrent} from './previs-state';
import {framePromptTask,frameDirector,interruptFramePromptTasks} from './prompts';
import {hasUnresolvedSubmission,type ProductionQueue} from '../queue';
import {framePlanningSourceText,frameProductionContext} from './production-context';
import {frameProgramSourceProject} from './story-source';
import {frameProgramInputSemanticSignature} from './program-inputs';
import {projectContentInputs} from './content-inputs';
import {frameProgramRoute,frameSegmentRoute} from '../../../shared/frame-routes';
import {addTaskPause,taskPauseSources} from '../../../shared/task-pause';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {promptHash} from '../prompt-compilation';
import {automationPolicy,frameAutomationUsedSubmissions,policyHash} from '../draft-core';
import {AUTOMATION_SUBMISSION_LIMIT,AUTOMATION_RETRY_LIMIT,validateFrameAutomationBudget,type FrameAutomationBudgetUpdate} from '../../../shared/frame-automation-budget';
import {frameAutomationOwnsController,withFrameAutomationContext} from './automation-context';
import {frameAutomationModelCalls,frameAutomationUsedModelCalls} from '../skill-metrics';
import type {FrameBusyWork,FrameControllers} from './ports';

export function frameAutomationInput(project:ProductionProject){
 const route=frameProgramRoute(project),program=getFrameProgram(project);
 if(program)return frameHash([route,program,frameProgramDependencySignature(project,program)]);
 const hasBreakdown=frameBreakdownAvailable(project),planning=project.frame?.routePlanning?.[route];
 const ids=planning?.referenceAssetIds??frameDefaultPlanningReferenceIds(project);
 const scopedIds=new Set([...ids,...(!hasBreakdown||!ids.length?frameRequiredAssets(project).map(asset=>asset.id):[])]);
 const assets=project.assets.filter(asset=>scopedIds.has(asset.id)).map(asset=>[asset.id,asset.prompt,asset.description,asset.adoptedRevisionId,asset.referenceRevisionId,frameAssetSelectionSignature(project,asset)]);
 const content=hasBreakdown?frameProgramInputSemanticSignature(project,ids):project.frame?projectContentInputs(project,'frame.script.breakdown'):project.script;
 return frameHash([route,content,planning,assets]);
}
type PrevisReviewEvidence={taskId:string;videoHash?:string;shotReview?:(ReturnType<typeof assessPrevisShots>&{videoHash:string})};
type Dispatch=(request:ProductionRequest)=>Promise<unknown>;
export type FrameAutomationPort = Parameters<typeof inspectProject>[0] & Pick<ProductionRuntime,'saveProject'|'saveTask'|'uid'|'isClosed'|'closeStoreWhenIdle'> & {
  store: Pick<Store,'get'|'list'|'query'|'put'|'transaction'>;
  options: Pick<ProductionOptions,'resourcesDir'|'ffmpeg'|'ffprobe'> & {core:Pick<ProductionOptions['core'],'runFrame'|'runConversation'>};
  active: Pick<FrameControllers,'get'|'set'|'delete'>;
  busyProjects: Pick<FrameBusyWork,'has'>;
  queue: Pick<ProductionQueue,'pauseTask'|'resumeTask'|'refresh'>;
};
class AutomaticRetryExhausted extends Error {}
function requireRetryBudget(available:boolean,detail:string):void{if(!available)throw new AutomaticRetryExhausted(detail);}
class AutomaticReviewRejected extends Error {
 constructor(detail:string,readonly requiresUserAdoption:boolean){super('自动检查待处理：'+detail);}
}
export function createFrameAutomation(runtime:FrameAutomationPort,dispatch:Dispatch){
 const working=new Set<string>();
 const submissions=(id:string)=>runtime.store.get<{count:number}>('submission-ledger',id)?.count||0;
 const save=(project:ProductionProject)=>{project.frame!.automation!.updatedAt=runtime.timestamp();runtime.saveProject(project);};
 const call=(action:string,projectId:string,payload:Record<string,unknown>={})=>dispatch({action,payload:{projectId,...payload}});
 const exportTasks=(projectId:string,runId:string)=>createTaskRepository(runtime.store).query({projectIds:[projectId],kinds:['export'],frameAutomationRunId:runId});
 for(const stored of runtime.store.list<ProductionProject>('project'))if(stored.frame?.automation?.status==='running'){
  const project=runtime.getProject(stored.id),run=project.frame!.automation!;
  run.status='paused';run.detail='上次运行已中断；继续前核对原任务，不自动重新提交。';save(project);
  for(const task of createTaskRepository(runtime.store).project(project.id))if(task.projectId===project.id&&task.frameAutomationRunId===run.id&&['queued','running','pending'].includes(task.status)){addTaskPause(task,`frame:${run.id}`);runtime.saveTask(task);}
 }
 async function step(id:string){
  if(working.has(id)||runtime.isClosed())return;
  let project=runtime.getProject(id),run=project.frame?.automation;if(!run||run.status!=='running')return;
  working.add(id);const runId=run.id,controller=new AbortController();runtime.active.set('frame-auto:'+id,controller);
  const current=()=>{controller.signal.throwIfAborted();const fresh=runtime.getProject(id);ensure(!runtime.isClosed()&&!fresh.archivedAt&&fresh.frame?.automation?.id===runId&&fresh.frame.automation.status==='running','自动制作已停止');return fresh;};
  const note=(stage:string,detail:string)=>{const fresh=current();fresh.frame!.automation!.stage=stage;fresh.frame!.automation!.detail=detail;save(fresh);};
  const inRun=<T>(work:()=>T)=>withFrameAutomationContext(id,work,runId);
  const own=async(action:string,payload:Record<string,unknown>={})=>{current();const value=await inRun(()=>call(action,id,payload));const fresh=current();fresh.frame!.automation!.inputSignature=frameAutomationInput(fresh);save(fresh);return value;};
  const rewriteSegment=async(segmentId:string,instructions?:string)=>{
   const before=current(),program=getFrameProgram(before);ensure(program,'缺少当前制作方案');
   const signature=frameAutomationInput(before),existing=new Set(before.frame!.programs.map(item=>item.id));
   await own('frame.segment.generate',{programId:program.id,segmentId,...(instructions?{instructions}:{})});
   const fresh=current();ensure(fresh.frame!.selectedProgramId===program.id&&frameAutomationInput(fresh)===signature,'修复期间上游内容已变化，候选已保留，请重新核对');
   const candidates=fresh.frame!.programs.filter(item=>!existing.has(item.id)&&item.basedOnProgramId===program.id&&item.segments.some(segment=>segment.id===segmentId));
   ensure(candidates.length===1,'未找到本轮对应的修复候选，已有方案保留');
   await own('frame.program.select',{programId:candidates[0].id});
  };
  async function review(stage:string,data:unknown,images:string[]=[],assetScope?:SkillApplicationScope,evidenceIdentity?:unknown,previs?:PrevisReviewEvidence){
   const before=current(),signature=frameAutomationInput(before);
   const scope:SkillApplicationScope=assetScope||(stage==='script'?'script':stage==='edit'?'edit':'video');
   const program=getFrameProgram(before),source=program&&['prompts','previs','video','edit'].includes(stage)?frameProgramSourceProject(before,program):before;
   const script=source===before?framePlanningSourceText(before):source.script;
   const rules=await projectSkillApplicationInstructions(runtime,source,scope);
   const execute=runtime.options.core.runFrame||runtime.options.core.runConversation;ensure(execute,'自动验收需要支持图片的文字模型');
   const guide=await fs.readFile(path.join(runtime.options.resourcesDir||path.resolve('resources'),'frame','content','automatic-review','SKILL.md'),'utf8');
   const evidenceKey=runId+':'+stage+':'+frameHash([signature,evidenceIdentity??data,await Promise.all(images.map(async file=>promptHash(await fs.readFile(file))))]);
   const rejection=runtime.store.get<{detail:string;requiresUserAdoption:boolean}>('frame-auto-review-rejection',evidenceKey);
   if(rejection)throw new AutomaticReviewRejected(rejection.detail,rejection.requiresUserAdoption);
   const retryKey='review:'+evidenceKey;
   while(true){
    const latest=current(),state=latest.frame!.automation!;
    requireRetryBudget((state.attempts[retryKey]||0)<=state.maxRetries,'当前内容的自动检查已达到本轮重试上限');
    ensure(frameAutomationUsedModelCalls(runtime.store,id,state)<state.maxModelCalls,'本轮文字调用预算已用完');
    note(stage,'正在核对本阶段实际内容；异常在本轮预算内重试，不记录人工确认。');
    let result:{passed:boolean;detail:string;selectedId:string;requiresUserAdoption?:boolean};
    try{
     const raw=(await inRun(()=>execute.call(runtime.options.core,runtime.projectRoot(id),`自动验收当前制作产物。\n${guide}\n\n本阶段项目 Skill：\n${rules}\n用户事实与参数：${JSON.stringify({script,context:frameProductionContext(source,script),stage})}\n待检查数据：${JSON.stringify(data)}\n实际附图仅代表提供的可见样本。\n若检查不通过，requiresUserAdoption 只有在保持原稿剧情、角色、事实、片段时长完全不变且仅需修复当前表现或提示词时才为 false；涉及剧情、时长变更或不确定则为 true。`,{type:'object',properties:{passed:{type:'boolean'},detail:{type:'string'},selectedId:{type:'string'},requiresUserAdoption:{type:'boolean'}},required:['passed','detail','selectedId'],additionalProperties:false},{images,signal:controller.signal,stage:'自动检查 · '+stage,executionContext:{projectId:id,stage:'自动检查 · '+stage,identity:runId}}))).text;
     result=JSON.parse(raw);ensure(typeof result.passed==='boolean'&&typeof result.detail==='string'&&result.detail.trim()&&typeof result.selectedId==='string','自动验收缺少有效依据');
    }catch(error){
     const fresh=current();ensure(frameAutomationInput(fresh)===signature,'验收期间内容已变化，已保留结果，请重新继续');
     const detail=error instanceof Error?error.message:String(error),failures=(fresh.frame!.automation!.attempts[retryKey]||0)+1;
     fresh.frame!.automation!.attempts[retryKey]=failures;save(fresh);
     runtime.store.put('frame-automatic-review',runtime.uid(),{projectId:id,runId,stage,signature,passed:false,status:'error',detail,...previs,checkedAt:runtime.timestamp()});
     requireRetryBudget(failures<=fresh.frame!.automation!.maxRetries,`自动检查异常，已达到本轮重试上限：${detail}`);
     continue;
    }
    ensure(frameAutomationInput(current())===signature,'验收期间内容已变化，已保留结果，请重新继续');
    runtime.store.put('frame-automatic-review',runtime.uid(),{projectId:id,runId,stage,signature,...result,...previs,checkedAt:runtime.timestamp()});
    if(!result.passed){
     const rejection={detail:result.detail,requiresUserAdoption:result.requiresUserAdoption!==false};
     runtime.store.put('frame-auto-review-rejection',evidenceKey,rejection);throw new AutomaticReviewRejected(rejection.detail,rejection.requiresUserAdoption);
    }
    return result;
   }
  }

  async function accept(stage:FrameStage,detail:string){
   const acceptedSignatures=async(project:ProductionProject)=>{
    if(stage!=='video'&&stage!=='edit')return frameStageSignatures(project);
    const tasks=createTaskRepository(runtime.store).adopted(project);
    const exported=stage==='edit'&&project.lastExportTaskId?runtime.store.get<ProductionTask>('task',project.lastExportTaskId):undefined;
    if(exported)tasks.push(exported);
    const verifiedExport=stage==='edit'?await projectExportReady(runtime,project,project.lastExportTaskId):undefined;
    return frameStageSignatures(project,tasks,verifiedExport);
   };
   const fresh=current(),signatures=await acceptedSignatures(fresh);
   ensure(signatures[stage],'当前阶段内容尚未完成');
   const program=getFrameProgram(fresh);
   if(program&&!program.constraintReview&&(stage==='prompts'||stage==='video'||stage==='edit')){
    const director=await frameDirector(runtime),report=director.validateSourceConstraints({segments:[]},{source_script:{text:frameProgramSourceProject(fresh,program).script},notes:program.notes});
    program.constraintReview=report.review;program.qualityWarnings=[...new Set([...(program.qualityWarnings||[]),...report.warnings])] as string[];
    save(fresh);
   }
   void detail;
   ensure((await acceptedSignatures(current()))[stage]===signatures[stage],'检查期间上游已变化');
  }
  async function check(stage:string,targetId?:string,candidate?:{revisionId?:string;taskId?:string}){
   const before=current(),signature=frameAutomationInput(before),audit=await inspectProject(runtime,before,stage,targetId,{...candidate,expectedOutput:true});
   ensure(frameAutomationInput(current())===signature,'检查期间上游已变化');ensure(!audit.value.issues.some(row=>row.severity==='error'),audit.value.issues.filter(row=>row.severity==='error').map(row=>row.message).join('；'));
   if(stage==='assets'||stage==='video'||stage==='edit')ensure(audit.images.length,'未获得可检查的实际画面');
   const sheet=stage==='shots'?frameSelectedStageBreakdown(before)?.stageSheet:undefined;
   return review(stage,{audit:audit.value,...(sheet?{stageSheet:sheet}:{shots:before.shots}),assets:targetId?before.assets.filter(row=>row.id===targetId):undefined},audit.images,stage==='assets'?before.assets.find(asset=>asset.id===targetId)?.kind:undefined,sheet?undefined:{targetId,candidate});
  }
  async function media(kind:'image'|'video',targetId:string){
   const fresh=current(),state=fresh.frame!.automation!,tasks=createTaskRepository(runtime.store).query({projectIds:[id],kinds:[kind],targetIds:[targetId]});
   const rejected=runtime.store.get<{revisionIds:string[];taskIds:string[]}>('frame-auto-rejected',`${runId}:${kind}:${targetId}`);
   if(rejected){
    const repairKey=`repair:${kind}:${targetId}`,used=state.attempts[repairKey]||0;
    if(new Set(kind==='image'?rejected.revisionIds:rejected.taskIds).size>used){
     requireRetryBudget(used<state.maxRetries,'当前不合格候选已达到本轮内容修复上限');
     state.attempts[repairKey]=used+1;save(fresh);
    }
   }
   const pending=tasks.find(row=>hasUnresolvedSubmission(row)||['queued','running','pending','unknown'].includes(row.status));
   if(pending){ensure(pending.status!=='unknown'&&!hasUnresolvedSubmission(pending)||['running','pending'].includes(pending.status), '原生成请求结果不明，请先查询或人工核对');ensure(!pending.queuePaused,'原任务或所属批次已暂停，请先从对应入口继续，再继续自动制作');return;}
   const program=kind==='video'?getFrameProgram(fresh):undefined;
   const segment=program?.segments.find(row=>row.id===targetId);
   if(program&&segment){const completed=tasks.findLast(row=>row.status==='completed'&&row.filePath&&!rejected?.taskIds.includes(row.id)&&frameVideoTaskMatches(fresh,program,segment,row));if(completed)return completed;}
   if(kind==='video')ensure(program&&segment,'当前制作方案或片段已变化');
   const attempts=state.attempts[`${kind}:${targetId}`]||0;
   requireRetryBudget(attempts<=state.maxRetries,`「${targetId}」已达到本轮重试上限`);
   ensure(frameAutomationUsedSubmissions(runtime.store,id,state,submissions(id))<state.maxSubmissions,'本轮自动制作已达到提交预算');
   state.attempts[`${kind}:${targetId}`]=attempts+1;save(fresh);note(kind==='image'?'assets':'video','提交当前一项生成；保存任务后等待结果。');
   const task=await own(kind==='image'?'frame.asset.generate':'frame.video.generate',kind==='image'?{assetId:targetId}:{programId:program!.id,expectedRevision:program!.revision,segmentId:targetId,regenerate:true}) as ProductionTask;
   const updated=current();updated.frame!.automation!.taskIds.push(task.id);save(updated);return undefined;
  }
  async function checkMedia(stage:'assets'|'video',targetId:string,candidate:{revisionId?:string;taskId?:string}){
   try{return await check(stage,targetId,candidate);}catch(error){
    if(!(error instanceof AutomaticReviewRejected)||error.requiresUserAdoption)throw error;
    const fresh=current(),state=fresh.frame!.automation!,kind=stage==='assets'?'image':'video',key=`repair:${kind}:${targetId}`;
    const recordKey=`${runId}:${kind}:${targetId}`,rejected=runtime.store.get<{revisionIds:string[];taskIds:string[]}>('frame-auto-rejected',recordKey)||{revisionIds:[],taskIds:[]};
    if(candidate.revisionId)rejected.revisionIds.push(candidate.revisionId);if(candidate.taskId)rejected.taskIds.push(candidate.taskId);
    runtime.store.put('frame-auto-rejected',recordKey,rejected);
    requireRetryBudget((state.attempts[key]||0)<state.maxRetries,`${error.message}；已达到本轮内容修复上限`);
    state.attempts[key]=(state.attempts[key]||0)+1;save(fresh);
    await media(kind,targetId);return undefined;
   }
  }
  try{
   ensure(!project.archivedAt,'项目已归档');
   const pendingPrompt=run.pendingPrompt,completedPrompt=framePromptTask(runtime,pendingPrompt?.taskId);
   // Only acknowledge this run's completed background task. Restoring the old
   // selection must reproduce the original input, so user edits cannot be hidden.
   if(pendingPrompt&&completedPrompt?.status==='completed'){
    const completedProgram=getFrameProgram(project);
    ensure(project.frame!.promptTaskId===completedPrompt.id&&completedProgram&&completedProgram.id===completedPrompt.programId&&frameAutomationInput({...project,frame:{...project.frame!,selectedProgramId:pendingPrompt.previousProgramId}})===run.inputSignature,'上游内容已变化，自动制作已暂停；核对后继续将按新版本检查');
    run.inputSignature=frameAutomationInput(project);delete run.pendingPrompt;save(project);
   }
   ensure(frameAutomationInput(project)===run.inputSignature,'上游内容已变化，自动制作已暂停；核对后继续将按新版本检查');
   if(runtime.busyProjects.has(id))return;
   ensure(project.script.trim(),'请先填写或导入剧本，再开始自动制作');
   if(!frameStageReady(project,'shots')){
    note('shots','核对分场与原文。');
    if(!frameBreakdownAvailable(project)){
     const beforeIds=new Set(project.frame!.breakdownCandidates?.map(row=>row.id));await own('frame.script.breakdown');project=current();
     const candidates=(project.frame!.breakdownCandidates||[]).filter(row=>!beforeIds.has(row.id));
     const result=await review('shots',{candidates});ensure(candidates.some(row=>row.id===result.selectedId),'自动选案未指向已有分场');await own('frame.script.breakdown.select',{candidateId:result.selectedId});
    }
    const result=await check('shots');await accept('shots',result.detail);return;
   }
   if(!frameStageReady(project,'prompts')){
    const program=getFrameProgram(project),route=frameProgramRoute(project);
    const planning=program?frameProgramPlanningSettings(program):project.frame!.routePlanning?.[route];
    const savedIds=planning?.referenceAssetIds;
    const roleIds=savedIds?.filter(assetId=>{
     const asset=project.assets.find(row=>row.id===assetId);
     return !asset||framePlanningCharacter(asset);
    });
    const planningIds=roleIds?.length||savedIds?.length===0?roleIds!:frameDefaultPlanningReferenceIds(project);
    const selectedAssets=planningIds.map(assetId=>{
     const asset=project.assets.find(row=>row.id===assetId&&framePlanningCharacter(row));
     ensure(asset,'方案所选参考已移除，请重新选择参考图');return asset;
    });
    const needed=planningIds.length?selectedAssets.filter(asset=>!framePlanningReferenceUsable(project,asset)):savedIds?.length===0?[]:frameRequiredAssets(project).filter(framePlanningCharacter);
    if(!planningIds.length&&!needed.length&&!program?.segments.length)throw Error('没有可用于方案的参考图，请准备一张资产图片');
    const asset=needed.sort((first,second)=>Number(!!first.parentAssetId)-Number(!!second.parentAssetId))[0];
    if(asset){
     note('assets',`准备方案需要的参考图：${asset.name}。`);
     const rejected=runtime.store.get<{revisionIds:string[]}>('frame-auto-rejected',`${runId}:image:${asset.id}`);
     const existing=asset.revisions.at(-1);
     if(existing&&!rejected?.revisionIds.includes(existing.id)&&frameAssetReferenceCurrent(project,asset,existing)){if(!await checkMedia('assets',asset.id,{revisionId:existing.id}))return;await own('assets.adopt',{assetId:asset.id,revisionId:existing.id});await own('assets.setReferenceRevision',{assetId:asset.id,revisionId:existing.id});return;}
     const task=await media('image',asset.id);if(!task)return;
     project=current();const revision=project.assets.find(row=>row.id===asset.id)!.revisions.find(row=>row.imagePath===task.filePath);ensure(revision,'已完成图片尚未登记版本');
     const result=await checkMedia('assets',asset.id,{revisionId:revision.id});if(!result)return;await own('assets.adopt',{assetId:asset.id,revisionId:revision.id});await own('assets.setReferenceRevision',{assetId:asset.id,revisionId:revision.id});
     runtime.store.put('frame-auto-asset-check',`${runId}:${asset.id}`,{revisionId:revision.id,detail:result.detail});return;
    }
    if(!program?.segments.length){
     const task=framePromptTask(runtime,project.frame!.promptTaskId);
     if(task?.status==='running')return;
     const resume=task&&(task.route||'direct')===route&&['failed','cancelled','interrupted'].includes(task.status)&&!task.resumeBlockedReason;
     // User pauses and process interruptions continue the original attempt;
     // only a fresh generation or an explicitly failed attempt spends retries.
     const updated=current(),attempts=updated.frame!.automation!.attempts.prompts||0;
     if(!resume||task.status==='failed'||attempts===0){
      requireRetryBudget(attempts<=updated.frame!.automation!.maxRetries,'视频提示词已达到本轮重试上限');updated.frame!.automation!.attempts.prompts=attempts+1;save(updated);
     }
     const started=await inRun(()=>call(resume?'frame.program.resume':'frame.program.generate',id)) as {id:string};
     const fresh=current(),previousProgramId=project.frame!.selectedProgramId;
     if(frameSelectedStageBreakdown(project))fresh.frame!.automation!.inputSignature=frameAutomationInput({...fresh,frame:{...fresh.frame!,selectedProgramId:previousProgramId}});
     fresh.frame!.automation!.pendingPrompt={taskId:started.id,previousProgramId};save(fresh);
     return;
    }
    for(const segment of program.segments){
     if(segment.route!=='previs'){
      if(!segment.prompt.trim()){await rewriteSegment(segment.id);return;}
      continue;
     }
     if(framePrevisBindingCurrent(project,program,segment))continue;
     const tasks=framePrevisTasks(runtime,id).filter(row=>row.segmentId===segment.id&&row.current),task=tasks.at(-1);
     if(task&&['planning','rendering'].includes(task.status))return;
     if(task&&['review','completed'].includes(task.status)){
      ensure(task.previewPaths?.length,'白模没有实际采样画面');
      const record=runtime.store.get<{scene?:PrevisScene;rendered?:PrevisRenderResult;shotReview?:PrevisReviewEvidence['shotReview']}>('frame-previs-task',task.id);
      const {images,samples,setOnlySamples}=await preparePrevisHandoff(record?.scene?.shots??[],task.previewPaths,[],record?.rendered?.setOnlyFrames);
      const videoHash=record?.rendered?.videoHash;
      const shotReview=videoHash&&record?.shotReview?.videoHash===videoHash?record.shotReview:undefined;
      const evidence={taskId:task.id,videoHash,shotReview};
      await review('previs',{task,...evidence,samples,setOnlySamples,scope:'按 samples 的图片序号核对镜号、帧号及动作阶段。若有 shotReview，将该视频回流时的逐镜观察与本次实图对照；在 detail 写明差异、原记录未确认及此次未见的部分。setOnlySamples 的空景仅与 pairedImage 比较布景和遮挡。缺少镜号的旧采样只按画面描述。检查提示词与已有剧情、时长和白模一致。'},images,undefined,undefined,evidence);
      ensure(current().frame!.automation!.previsAdoption==='automatic-draft','白模已完成自动检查，请人工预览并采用准确版本后继续自动制作。');
      await own('frame.previs.adopt',{id:task.id});return;
     }
     const key='previs:'+segment.id,attempts=run.attempts[key]||0;
     if(!task||task.status==='failed'||attempts===0){requireRetryBudget(attempts<=run.maxRetries,'白模已达到本轮重试上限');run.attempts[key]=attempts+1;save(project);}
     note('previs','制作本段白模，保存工程、预览和匹配提示词。');
     await own(task?'frame.previs.resume':'frame.previs.generate',task?{id:task.id}:{segmentId:segment.id});return;
    }
    let result;
    try{result=await review('prompts',{program});}catch(error){
     if(!(error instanceof AutomaticReviewRejected)||error.requiresUserAdoption||program.segments.some(segment=>frameSegmentRoute(current(),segment)==='previs'))throw error;
     const fresh=current(),state=fresh.frame!.automation!,key='repair:prompts';
     requireRetryBudget((state.attempts[key]||0)<state.maxRetries,`${error.message}；已达到本轮内容修复上限`);
     state.attempts[key]=(state.attempts[key]||0)+1;save(fresh);
     for(const segment of program.segments){
      const state=current().frame!.automation!;ensure(frameAutomationUsedModelCalls(runtime.store,id,state)<state.maxModelCalls,'本轮文字调用预算已用完');
      await rewriteSegment(segment.id,'仅修复自动检查指出的问题，保持完整原稿剧情、人物、事实、对白、片段时长及未涉及内容不变。检查意见：'+error.message);
     }
     return;
    }
    await accept('prompts',result.detail);return;
   }
   if(!frameVideosReady(project,createTaskRepository(runtime.store).adopted(project))){
    const program=getFrameProgram(project)!;
    for(const segment of program.segments){
     if(frameSegmentVideo(project,segment,createTaskRepository(runtime.store).project(project.id)))continue;
     const task=await media('video',segment.id);if(!task)return;
     if(!await checkMedia('video',segment.id,{taskId:task.id}))return;await own('frame.video.adopt',{programId:program.id,expectedRevision:program.revision,segmentId:segment.id,taskId:task.id});return;
    }
    await accept('video','逐段元数据与实际采样画面检查通过；全程动作与声音仍待最终审阅。');return;
   }
   if(!project.openFilm){await own('edits.prepare');return;}
   const edit=await own('edits.read') as import('../../../shared/openfilm-types').OpenFilmProjectInfo;
   const staleClips=new Set(edit.clips.filter(clip=>clip.sourceId&&clip.stale).map(clip=>clip.id));
   const blocking=edit.issues.filter(issue=>issue.severity==='error');
   if(blocking.length&&blocking.every(issue=>issue.clipId&&staleClips.has(issue.clipId))){
    await own('edits.save',{expectedHash:edit.hash,operations:[{type:'sync-sources'}]});
    const updated=await own('edits.read') as import('../../../shared/openfilm-types').OpenFilmProjectInfo;
    ensure(!updated.issues.some(issue=>issue.severity==='error'),updated.issues.filter(issue=>issue.severity==='error').map(issue=>issue.message).join('；'));
    return;
   }
   ensure(!blocking.length,blocking.map(issue=>issue.message).join('；'));
   if(!await projectExportReady(runtime,project,project.lastExportTaskId)){
    const tasks=exportTasks(id,runId);
    if(tasks.some(row=>['queued','running','pending'].includes(row.status)))return;
    const failed=tasks.find(row=>row.status==='failed'),fresh=current(),currentRun=fresh.frame!.automation!;
    ensure(!failed||currentRun.attempts[`retry-export:${failed.id}`]===1,'导出失败。处理原因后，继续自动制作可重试导出。');
    if(failed)delete currentRun.attempts[`retry-export:${failed.id}`];
    currentRun.stage='edit';currentRun.detail='正在导出当前剪辑。';save(fresh);
    await own('edits.export');return;
   }
   const result=await check('edit');await accept('edit',result.detail);project=current();project.frame!.automation!.status='completed';project.frame!.automation!.stage='edit';project.frame!.automation!.detail='自动草稿已导出，等待人工最终验收；自动记录不替代人工确认。';save(project);
  }catch(error){
   if(!runtime.isClosed()){project=runtime.getProject(id);if(project.frame?.automation?.id===runId&&project.frame.automation.status==='running'){project.frame.automation.status='paused';project.frame.automation.detail=error instanceof Error?error.message:String(error);project.frame.automation.retryExhausted=error instanceof AutomaticRetryExhausted;save(project);}}
  }finally{working.delete(id);runtime.active.delete('frame-auto:'+id);runtime.closeStoreWhenIdle();}
 }
 return {
  tick(){for(const project of runtime.store.query<{id:string}>("SELECT id FROM records WHERE kind='project' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.frame.automation.status') END='running' ORDER BY rowid DESC"))void step(project.id);},
  async action(action:string,input:Record<string,unknown>){
   const project=runtime.getProject(input.projectId);ensure(project.frame&&!project.archivedAt,'请先打开有效 FRAME 项目');
   if(action==='frame.automation.pause'){
    const run=project.frame.automation;ensure(run?.status==='running','当前没有运行中的自动制作');run.status='paused';run.detail='本轮已暂停；手动任务和已提交的远端请求不受影响。';save(project);runtime.active.get('frame-auto:'+project.id)?.abort();
    const owns=(id:string)=>frameAutomationOwnsController(project.id,run.id,runtime.active.get(id));
    if(owns('frame-direct:'+project.id))runtime.active.get('frame-direct:'+project.id)?.abort();
    for(const task of framePrevisTasks(runtime,project.id))if(owns(task.id)&&['planning','rendering'].includes(task.status))await call('frame.previs.cancel',project.id,{id:task.id});
    const promptTaskId=project.frame.promptTaskId;
    if(promptTaskId&&owns(promptTaskId)&&framePromptTask(runtime,promptTaskId)?.status==='running')await call('frame.program.cancel',project.id,{id:promptTaskId});
    for(const task of createTaskRepository(runtime.store).project(project.id))if(task.projectId===project.id&&task.frameAutomationRunId===run.id&&['queued','running','pending'].includes(task.status))runtime.queue.pauseTask(task.id,`frame:${run.id}`);return runtime.getProject(project.id);
   }
   ensure(!working.has(project.id),'上一操作正在保存结果，请稍后继续');
   if(action==='frame.automation.start'){
    ensure(!project.frame.automation||project.frame.automation.status!=='running','自动制作正在运行');
    ensure(project.frame.automation?.status!=='paused','已有暂停的自动制作；请继续原轮次或追加额度后继续，累计次数不清零');
    const maxSubmissions=Number(input.maxSubmissions),maxRetries=Number(input.maxRetries??1),maxModelCalls=Number(input.maxModelCalls??100);
    ensure(Number.isSafeInteger(maxSubmissions)&&maxSubmissions>=1&&maxSubmissions<=AUTOMATION_SUBMISSION_LIMIT,`本轮提交预算须为 1–${AUTOMATION_SUBMISSION_LIMIT}`);ensure(Number.isSafeInteger(maxRetries)&&maxRetries>=0&&maxRetries<=AUTOMATION_RETRY_LIMIT,`重试上限须为 0–${AUTOMATION_RETRY_LIMIT}`);ensure(Number.isSafeInteger(maxModelCalls)&&maxModelCalls>=1&&maxModelCalls<=AUTOMATION_SUBMISSION_LIMIT,`文字调用预算须为 1–${AUTOMATION_SUBMISSION_LIMIT}`);
    project.frame.automation={id:runtime.uid(),status:'running',stage:'script',detail:'已启动受预算限制的自动草稿。',startedAt:runtime.timestamp(),updatedAt:runtime.timestamp(),maxSubmissions,maxRetries,maxModelCalls,submissionBaseline:submissions(project.id),modelCallBaseline:frameAutomationModelCalls(runtime.store,project.id),budgetScope:'run',inputSignature:frameAutomationInput(project),attempts:{},taskIds:[],previsAdoption:'automatic-draft'};
   }else{
    ensure(action==='frame.automation.resume'&&project.frame.automation?.status==='paused','当前没有暂停的自动制作');
    const run=project.frame.automation,source=`frame:${run.id}` as const;
    const paused=createTaskRepository(runtime.store).query({projectIds:[project.id],frameAutomationRunId:run.id,statuses:['queued','running','pending']}).filter(task=>task.queuePaused);
    ensure(!paused.some(task=>taskPauseSources(task).some(value=>value!==source)),'本轮任务仍被单独暂停或批次暂停，请先继续原任务或所属批次');
    runtime.store.transaction(()=>{
     if(run.budgetScope!=='run'){
      run.olderModelCalls=Math.max(0,frameAutomationUsedModelCalls(runtime.store,project.id,run)-frameAutomationModelCalls(runtime.store,project.id,run.id));
      run.olderSubmissions=Math.max(0,frameAutomationUsedSubmissions(runtime.store,project.id,run,submissions(project.id))-createTaskRepository(runtime.store).frameRunSubmissions(project.id,run.id));
      run.budgetScope='run';
     }
     if(input.budget!==undefined){
     const budget=input.budget as FrameAutomationBudgetUpdate,policy=automationPolicy(project.automationPolicy);
     ensure(budget&&typeof budget==='object'&&!Array.isArray(budget)&&Object.keys(budget).every(key=>['runId','maxSubmissions','maxModelCalls','maxRetries','projectMaxSubmissions'].includes(key)),'追加预算参数无效');
     ensure(budget.runId===run.id,'自动制作轮次已变化，请重新读取预算');
     const previous={maxSubmissions:run.maxSubmissions,maxModelCalls:run.maxModelCalls,maxRetries:run.maxRetries,projectMaxSubmissions:policy.maxSubmissions};
     validateFrameAutomationBudget(previous,budget);
     ensure(!run.retryExhausted||budget.maxRetries>run.maxRetries,'每项重试与修复额度已用完，请追加对应次数后继续');
     const oldPolicyHash=policyHash(policy);
      if(budget.maxRetries>run.maxRetries)delete run.retryExhausted;
      run.maxSubmissions=budget.maxSubmissions;run.maxModelCalls=budget.maxModelCalls;run.maxRetries=budget.maxRetries;
      project.automationPolicy={...policy,maxSubmissions:budget.projectMaxSubmissions};
      for(const task of paused)if(!task.budgetReservation&&task.automation?.policyHash===oldPolicyHash){task.automation.policy={...project.automationPolicy};task.automation.policyHash=policyHash(project.automationPolicy);runtime.saveTask(task);}
      runtime.store.put('frame-auto-budget-change',runtime.uid(),{projectId:project.id,runId:run.id,changedAt:runtime.timestamp(),previous,next:{maxSubmissions:run.maxSubmissions,maxModelCalls:run.maxModelCalls,maxRetries:run.maxRetries,projectMaxSubmissions:budget.projectMaxSubmissions},used:{submissions:frameAutomationUsedSubmissions(runtime.store,project.id,run,submissions(project.id)),modelCalls:frameAutomationUsedModelCalls(runtime.store,project.id,run),projectSubmissions:submissions(project.id)}});
     }
     const failedExport=exportTasks(project.id,run.id).find(task=>task.status==='failed');
     if(failedExport)run.attempts[`retry-export:${failedExport.id}`]=1;
     run.status='running';delete run.pendingPrompt;run.inputSignature=frameAutomationInput(project);run.detail='继续原任务与剩余步骤；预算累计不清零。';
     save(project);
    });
    for(const task of paused)runtime.queue.resumeTask(task.id,source);
    runtime.queue.refresh();
    void step(project.id);return project;
   }
   save(project);void step(project.id);return project;
  }
 };
}

/** 关闭工作台时中断正在运行的整集提示词任务，保留已保存计划与片段。 */
export function interruptFramePromptWork(runtime:Parameters<typeof interruptFramePromptTasks>[0]):void{interruptFramePromptTasks(runtime);}
