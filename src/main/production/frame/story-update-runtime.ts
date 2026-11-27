import path from 'node:path';
import {promises as fs} from 'node:fs';
import type {ProductionProject, ProductionTask} from '../../../shared/production-types';
import type {FrameVideoProgram} from '../../../shared/frame-types';
import type {FrameStoryUpdateControlInput, FrameStoryUpdateGenerateInput, FrameStoryUpdateLibrary, FrameStoryUpdateMediaInput, FrameStoryUpdateReadInput, FrameStoryUpdateStartInput, FrameStoryUpdateTask,FrameStoryUpdateListInput,FrameStoryUpdateList} from '../../../shared/frame-story-update';
import type {ModelGateway} from '../../../shared/model-execution';
import {frameVideoModelCapabilities} from '../../../shared/video-model-capabilities';
import {ensure} from '../../core/files';
import {prepareLosslessAttachments} from '../../core/model-attachments';
import {projectSkillApplicationInstructions} from '../skill-context';
import {createFrameAssetLibrary, frameAssetLibraryRevision,frameAssetConfirmedMatch} from './asset-library';
import {captureFrameReferenceBindings} from './reference-bindings';
import {captureFrameAssetBasis} from './asset-basis';
import {createFrameStoryUpdateService} from './story-updates';
import {frameStoryProject, frameStoryValid} from './story-source';
import {frameProgramDependencySignature} from './dependencies';
import {frameHash} from './hash';
import {frameBreakdownAvailable, frameSelectedStageBreakdown, nextFrameProgramRevision, nextFrameProgramVersion} from './state';
import {frameStageStoryPreview} from './story-versions';
import {needsFrameStageShots} from './content';
import {assertPromptImageReferences, promptHash} from '../prompt-compilation';

export interface FrameStoryUpdateRuntimeHost {
  uid():string;
  timestamp():string;
  readVideoModel():string;
  getProject(id:string):ProductionProject;
  saveProject(project:ProductionProject):ProductionProject;
  projectRoot(id:string):string;
  resolveAsset(projectId:string,filename:string):Promise<{filename:string;root:string}>;
  getMediaTask(id:string):ProductionTask;
  runFrame:ModelGateway['runFrame'];
  prepareStageShots?(input:{projectId:string},signal:AbortSignal):Promise<void>;
  submitImage(input:{projectId:string;assetId:string;reviewedPrompt:string;requestId:string}):Promise<string>;
  records:{
    read(id:string):FrameStoryUpdateTask|undefined;
    find(projectId:string,requestId:string):FrameStoryUpdateTask|undefined;
    write(task:FrameStoryUpdateTask,expectedRevision?:number):void;
    recoverable():FrameStoryUpdateTask[];
    list(input:FrameStoryUpdateListInput):FrameStoryUpdateList;
  };
  beginOperation():void;
  endOperation():void;
  onBackgroundError(error:unknown):void;
}

export function createFrameStoryUpdateRuntime(host:FrameStoryUpdateRuntimeHost) {
  const libraryRuntime={readProject:host.getProject,saveProject:host.saveProject,uid:host.uid,timestamp:host.timestamp,captureBasis:(project:ProductionProject,references:{assetId:string;revisionId:string}[])=>captureFrameAssetBasis({resolveAsset:host.resolveAsset},project,references)};
  const library=createFrameAssetLibrary(libraryRuntime);
  function project(id:string) {
    const value=host.getProject(id);ensure(value.frame&&!value.archivedAt,'请先打开有效的制作项目');return value;
  }
  function readLibrary(projectId:string):FrameStoryUpdateLibrary {
    const first=library.read({projectId,offset:0,limit:200});
    const entries=[...first.entries],requirements=[...first.requirements],matches=[...first.matches];
    for(let offset=200;offset<Math.max(first.total,first.requirementTotal);offset+=200){
      const page=library.read({projectId,offset,limit:200});
      ensure(page.expectedRevision===first.expectedRevision,'资产目录已变化，请重新读取');entries.push(...page.entries);requirements.push(...page.requirements);matches.push(...page.matches);
    }
    return {entries,requirements,matches};
  }
  const service=createFrameStoryUpdateService({
    uid:host.uid,timestamp:host.timestamp,
    readVideoDurationLimits:()=>({minimum:4,maximum:frameVideoModelCapabilities(host.readVideoModel()).maxDurationSec}),
    readSource(projectId,storyId){
      const current=project(projectId),preview=frameStageStoryPreview(current);
      const source=preview?.id===storyId?preview:current.frame!.storyVersions?.find(item=>item.id===storyId);
      ensure(frameStoryValid(source,projectId),'找不到已保存且完整的故事版本');return source;
    },
    readAdoptedWorldStyle(source){
      return project(source.projectId).frame!.breakdownCandidates?.find(item=>item.id===source.breakdownCandidateId)?.stageSheet?.worldStyle;
    },
    async prepareSource(task,reserveModelCall,signal){
      const current=project(task.projectId),stage=frameSelectedStageBreakdown(current);
      ensure(stage&&stage.id===task.source.id&&stage.scriptSignature===task.source.scriptSignature&&frameBreakdownAvailable(current),'当前采用的分场已变化，请按当前故事发起更新');
      if(needsFrameStageShots(current)){
        ensure(frameStageStoryPreview(current)?.fingerprint===task.source.fingerprint,'来源分场快照已变化，不能继续原更新任务');
        ensure(current.frame!.selectedProgramId===task.expectedProgramId,'当前制作方案已变化，请刷新后发起更新');
        ensure(host.prepareStageShots,'当前环境不能准备制作分镜');
        reserveModelCall();signal.throwIfAborted();await host.prepareStageShots({projectId:task.projectId},signal);
      }
      const latest=project(task.projectId),frame=latest.frame!;
      const source=frame.storyVersions?.find(item=>item.id===frame.selectedStoryId);
      ensure(frame.selectedBreakdownId===stage.id&&frameBreakdownAvailable(latest)&&!needsFrameStageShots(latest)&&frameStoryValid(source,task.projectId)&&source.breakdownCandidateId===stage.id&&source.scriptSignature===task.source.scriptSignature&&source.shots.length,'未找到本次分场对应的制作分镜，请核对后继续');
      return source;
    },
    readSelection(projectId){
      const current=project(projectId),frame=current.frame!,story=frame.storyVersions?.find(item=>item.id===frame.selectedStoryId);
      const preview=frameStageStoryPreview(current);
      const complete=frameStoryValid(story,projectId)&&story.breakdownCandidateId===frame.selectedBreakdownId&&frameBreakdownAvailable(current);
      return {storyId:preview?.id??(complete?frame.selectedStoryId:undefined),programId:frame.selectedProgramId};
    },
    readProgram(projectId,programId){const program=project(projectId).frame!.programs.find(item=>item.id===programId);ensure(program,'找不到本项目的来源方案');return program;},
    readTask:host.records.read,findRequest:host.records.find,writeTask:host.records.write,listRecoverable:host.records.recoverable,
    readLibrary,
    persistRequirements(task){
      library.saveRequirements({projectId:task.projectId,storyId:task.source.id,expectedRevision:frameAssetLibraryRevision(project(task.projectId)),requirements:task.requirements});
    },
    async applyMatch(task,decision){
      const requirement=task.requirements.find(item=>item.id===decision.requirementId);ensure(requirement,'匹配需求不存在');
      const existingHuman=frameAssetConfirmedMatch(project(task.projectId).assetLibrary!,requirement.id);
      if(existingHuman&&decision.createSubject){
        library.match({projectId:task.projectId,expectedRevision:frameAssetLibraryRevision(project(task.projectId)),requirementId:requirement.id,rationale:decision.rationale,conflict:true},'model');return decision;
      }
      const resolved={...decision};
      if(decision.createSubject){
        const id=frameHash(['story-update-subject-v1',task.id,requirement.id]);
        const current=project(task.projectId),existing=current.assets.find(asset=>asset.id===id);
        if(existing)ensure(existing.library?.evidence?.storyId===task.source.id&&existing.library.evidence.projectId===task.projectId,'新增主体请求标识发生冲突');
        else createFrameAssetLibrary({...libraryRuntime,uid:()=>id}).saveSubject({projectId:task.projectId,expectedRevision:frameAssetLibraryRevision(current),kind:requirement.kind,...decision.createSubject,evidence:requirement.evidence},'model');
        resolved.subjectId=id;
      }
      library.match({projectId:task.projectId,expectedRevision:frameAssetLibraryRevision(project(task.projectId)),...resolved},'model');return resolved;
    },
    references:async(projectId,choices)=>{
      const current=project(projectId),seen=new Set<string>(),bindings=[];
      for(const choice of choices){const key=frameHash(choice);if(seen.has(key))continue;seen.add(key);bindings.push(...await captureFrameReferenceBindings({resolveAsset:host.resolveAsset},current,[choice.assetId],choice.revisionId?{[choice.assetId]:choice.revisionId}:{},{allowMissing:true}));}
      return bindings;
    },
    readMedia(projectId,taskId){
      const task=host.getMediaTask(taskId);ensure(task.projectId===projectId&&task.kind==='image','素材任务不属于本分集或不是图片任务');
      const asset=project(projectId).assets.find(item=>item.id===task.targetId);ensure(asset,'素材任务资产已不存在');
      const revision=asset.revisions.find(item=>item.imagePath===task.filePath);
      const status=task.status==='completed'&&revision?'ready':task.submissionState==='unknown'?'unknown':task.status==='failed'||task.status==='cancelled'?'failed':'pending';
      return {assetId:asset.id,revisionId:revision?.id,status,reason:task.error||(status==='ready'?'素材任务已有图片修订':'素材任务尚未取得可用图片')};
    },
    imagePrompt(projectId,assetId){const asset=project(projectId).assets.find(item=>item.id===assetId);ensure(asset,'需求素材不存在');return asset.prompt;},
    submitImage:host.submitImage,
    async readSkillRules(task){
      const source=frameStoryProject(project(task.projectId),task.source);
      const text=await projectSkillApplicationInstructions({projectRoot:host.projectRoot},source,'video');return {text,hash:promptHash(text)};
    },
    async runModel(request){
      const saved=host.records.read(request.taskId);ensure(saved,'更新任务不存在');
      ensure(saved.skillRules&&promptHash(saved.skillRules.text)===saved.skillRules.hash,'冻结 Skill 规则已变化，请核对任务来源');
      const directory=path.join(host.projectRoot(request.projectId),'.studio','story-update-images');
      const originals:string[]=[];
      for(const reference of request.references){
        request.signal.throwIfAborted();const source=await host.resolveAsset(request.projectId,reference.imagePath),bytes=await fs.readFile(source.filename,{signal:request.signal});
        ensure(promptHash(bytes)===reference.imageHash,'所选参考图片内容已变化，请重新核对素材');
        await fs.mkdir(directory,{recursive:true});const filename=path.join(directory,reference.imageHash+path.extname(source.filename));
        await fs.writeFile(filename,bytes,{signal:request.signal});originals.push(filename);
      }
      const images=await prepareLosslessAttachments(originals,directory,request.signal);
      const result=await host.runFrame(host.projectRoot(request.projectId),request.prompt,request.schema,{images,signal:request.signal,stage:'改稿更新制作方案',executionContext:{projectId:request.projectId,stage:request.phase,identity:request.taskId}});
      return result.text;
    },
    async publishCandidate(task,plan,references){
      const latest=project(task.projectId),frame=latest.frame!;
      const existing=frame.programs.find(item=>item.storyUpdateTaskId===task.id);if(existing)return existing.id;
      const saved=host.records.read(task.id);ensure(saved?.status==='running'&&saved.runId===task.runId&&saved.revision===task.revision,'更新任务已暂停或变化，未切换方案');
      const resolved=new Set(task.requirements.filter(requirement=>requirement.status==='resolved').map(requirement=>requirement.id));
      const route=task.basedOnProgram?.route||frame.productionRoute||'direct';
      const schemeSettings=task.basedOnProgram?.schemeSettings;
      const program:FrameVideoProgram={id:host.uid(),revision:nextFrameProgramRevision(frame.programs),inputSignature:task.source.fingerprint,scriptText:task.source.scriptText,storySnapshot:structuredClone(task.source),storyUpdateTaskId:task.id,basedOnProgramId:task.basedOnProgram?.id,notes:task.manualRequirements.map(requirement=>requirement.text).join('\n'),manualRequirements:structuredClone(task.manualRequirements),preservationConflicts:structuredClone(task.preservationConflicts),overview:plan.overview,createdAt:host.timestamp(),route,...(schemeSettings?.route===route?{schemeSettings:structuredClone(schemeSettings)}:{}),segments:plan.segments.map((segment,order)=>{
        const matches=segment.requirementIds.flatMap(requirementId=>task.matches.filter(match=>match.requirementId===requirementId));
        const ids=[...new Set(matches.filter(match=>match.revisionId).map(match=>match.subjectId))];
        const bindings=ids.flatMap(assetId=>{
          const selected=matches.filter(match=>match.subjectId===assetId&&match.revisionId),revisions=new Set(selected.map(match=>match.revisionId));
          ensure(revisions.size<=1,'同一片段不能为同一资产绑定不同图片修订，请拆分片段');
          const binding=references.find(reference=>reference.assetId===assetId&&reference.revisionId===selected[0]?.revisionId);return binding?[{...binding,selectionMode:'follow' as const}]:[];
        });
        if(segment.requirementIds.every(id=>resolved.has(id)))assertPromptImageReferences(segment.prompt,bindings.length);
        return {id:host.uid(),title:segment.title,order,route,duration:segment.duration,prompt:segment.prompt,...(segment.promptDocument?{promptDocument:structuredClone(segment.promptDocument)}:{}),promptAuthorship:'generated',sourceShotIds:segment.sourceShotIds,referenceAssetIds:ids,referenceBindings:structuredClone(bindings),continuityMode:segment.continuityMode,startState:segment.startState,endState:segment.endState};
      })};
      const segmentIds=new Map(plan.segments.map((segment,index)=>[segment.id,program.segments[index].id]));
      program.versionNumber=nextFrameProgramVersion(frame.programs);
      program.preservationConflicts=program.preservationConflicts?.map(conflict=>({...conflict,segmentIds:conflict.segmentIds.map(id=>segmentIds.get(id)!)}));
      program.planningReferenceAssetIds=[...new Set(program.segments.flatMap(segment=>segment.referenceAssetIds))];
      program.planningReferenceBindings=structuredClone(references.filter(reference=>program.planningReferenceAssetIds!.includes(reference.assetId)).map(reference=>({...reference,selectionMode:'follow' as const})));
      program.dependencySignature=frameProgramDependencySignature(latest,program);
      frame.programs.push(program);host.saveProject(latest);return program.id;
    },
  });
  function schedule(task:FrameStoryUpdateTask,allowIncomplete?:boolean) {
    if(task.status==='running'||task.status==='completed')return task;
    host.beginOperation();
    void service.resume({projectId:task.projectId,taskId:task.id,expectedRevision:task.revision,allowIncomplete}).catch(host.onBackgroundError).finally(host.endOperation);
    return service.read(task.projectId,task.id);
  }
  return {
    start:(input:FrameStoryUpdateStartInput)=>{
      ensure(project(input.projectId).frame?.assetWorkflow!=='simple','请用当前分场直接更新制作方案，无需启动旧版改稿任务');
      return schedule(service.start(input));
    },
    read:(input:FrameStoryUpdateReadInput)=>service.read(input.projectId,input.taskId),
    list:(input:FrameStoryUpdateListInput)=>{project(input.projectId);return host.records.list(input);},
    resume:(input:FrameStoryUpdateControlInput)=>schedule(controlled(input),input.allowIncomplete),
    pause:service.pause,
    attachMedia:(input:FrameStoryUpdateMediaInput)=>service.attachMedia(input),
    generateMissing:async(input:FrameStoryUpdateGenerateInput)=>{host.beginOperation();try{return await service.generateMissing(input);}finally{host.endOperation();}},
    recover:service.recover,
    close:service.close,
  };
  function controlled(input:FrameStoryUpdateControlInput){const task=service.read(input.projectId,input.taskId);ensure(task.revision===input.expectedRevision,'更新任务已变化，请刷新后继续');return task;}
}
