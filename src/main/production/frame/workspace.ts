import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import type {FrameProgramWorkspace,FrameSegmentPatch,FrameSegmentWorkspaceStatus,FrameVideoProgram,FrameVideoSegment} from '../../../shared/frame-types';
import {frameProgramRoute,frameSegmentRoute,setSelectedRouteProgram} from '../../../shared/frame-routes';
import {ensure} from '../../core/files';
import type {ProductionRuntime} from '../contracts';
import {isLocalMediaPreparation} from '../media-task-state';
import {createTaskRepository} from '../repositories';
import {frameSegmentPlanSignature} from './dependencies';
import {captureFrameReferenceBindings,remapFrameSegmentReferenceAliases,validateFrameReferenceBindings,type FrameReferenceReads} from './reference-bindings';
import {frameBreakdownAvailable,frameHash,framePreviousSegment,frameProgramDependencySignature,frameProgramInputSignature,frameSegmentBlockers,frameSegmentSignature,getFrameProgram,nextFrameProgramRevision,nextFrameProgramVersion,retainFrameSegmentContinuity,type FrameProject} from './state';
import {freezeFrameProgramStory} from './story-versions';
import {frameProgramSourceProject,frameProgramStoryAlignment,frameStoryValid} from './story-source';
import {framePlanningStorySignature,frameProgramMatchesPlanningStory} from './program-inputs';
import {framePlanningSourceText} from './production-context';
import {applyAtmospherePanels,ensureAtmospherePanelImage,prepareAtmospherePanels} from './atmosphere-panels';
import {selectFrameReferences} from './video-reference-selection';
import {currentFrameVideoPromptDocument,frameVideoPromptDocumentDuration,frameVideoSegmentPromptDuration,renderFrameVideoPromptDocument,validateFrameVideoPromptDocument,wholeSecondShotEnds} from '../../../shared/frame-video-prompt-document';
import {pinnedScriptReferenceAsset,selectableScriptReference} from './segment-script-references';

type WorkspaceRuntime=Pick<ProductionRuntime,'getProject'|'saveProject'|'isClosed'|'uid'|'timestamp'|'resolveAsset'|'projectRoot'> & {
  store:Parameters<typeof createTaskRepository>[0]&{put(kind:string,id:string,value:unknown):void;transaction<T>(work:()=>T):T};
  settings:{video:{model:string}};
};

export async function saveAtmosphereCrops(runtime:WorkspaceRuntime,input:Record<string,unknown>) {
  const original=runtime.getProject(input.projectId);
  ensure(original.frame&&!original.archivedAt&&!runtime.isClosed(),'请打开有效项目');
  const panels=input.panels as Parameters<typeof prepareAtmospherePanels>[2];
  ensure(Array.isArray(panels)&&panels.length>0&&panels.length<=9,'每次可裁剪一至九格');
  const crops=await prepareAtmospherePanels(runtime,original,panels);
  const project=runtime.getProject(original.id);
  ensure(project.frame&&!project.archivedAt&&!runtime.isClosed(),'项目已关闭或归档');
  const additions=crops.filter(crop=>!project.assets.some(asset=>asset.id===crop.id));
  if(additions.length){project.assets.push(...additions);runtime.saveProject(project);}
  return crops;
}

function editable(runtime:WorkspaceRuntime,input:Record<string,unknown>,scoped=false) {
  const project=runtime.getProject(input.projectId) as FrameProject;
  ensure(project.frame&&!project.archivedAt&&!runtime.isClosed(),'请打开有效项目');
  const program=getFrameProgram(project);
  ensure(program&&program.id===input.programId&&(scoped||program.revision===input.expectedRevision),'制作方案已变化，请刷新后保存');
  return {project,program};
}

export function frameSegmentEditSignature(project:FrameProject,program:FrameVideoProgram,segment:FrameVideoSegment):string {
  return frameHash([segment,program.storySnapshot?.id,framePreviousSegment(program,segment)?.id,frameSegmentSignature(project,program,segment)]);
}

export function stageFrameProgramUpdate(store:WorkspaceRuntime['store'],project:FrameProject,program:FrameVideoProgram):void {
  const index=project.frame!.programs.findIndex(item=>item.id===program.id),previous=project.frame!.programs[index];
  ensure(previous,'找不到需要更新的制作方案');
  program.versionNumber=previous.versionNumber??previous.revision;
  program.revision=nextFrameProgramRevision(project.frame!.programs);
  program.dependencySignature=frameProgramDependencySignature(project,program);
  for(const task of createTaskRepository(store).project(project.id)){
    if(task.kind!=='video'||task.frame?.programId!==previous.id||task.frame.directInputs||!isLocalMediaPreparation(task)||store.get('frame-video-source',task.id))continue;
    store.put('frame-video-source',task.id,{projectId:project.id,program:previous});
  }
  project.frame!.programs[index]=program;
}

export function updateFrameProgram(runtime:Pick<WorkspaceRuntime,'store'|'saveProject'>,project:FrameProject,program:FrameVideoProgram):FrameProject {
  return runtime.store.transaction(()=>{
    stageFrameProgramUpdate(runtime.store,project,program);
    return runtime.saveProject(project);
  });
}

export function selectFrameProgram(runtime:Pick<WorkspaceRuntime,'saveProject'>,project:FrameProject,input:Record<string,unknown>):FrameProject {
  ensure(project.frame,'请先启用 FRAME 制作流程');
  ensure(!project.archivedAt,'请先恢复项目');
  ensure(input.expectedProgramId===undefined||(getFrameProgram(project)?.id??null)===input.expectedProgramId,'当前制作方案已变化，请重新预览后采用');
  ensure(input.expectedRoute===undefined||frameProgramRoute(project)===input.expectedRoute,'当前制作路线已切换，请重新预览后采用');
  const program=project.frame.programs.find(item=>item.id===input.programId);ensure(program,'找不到视频方案版本');
  if(input.expectedStorySignature!==undefined){
    const current=framePlanningStorySignature(project);
    ensure(input.expectedStorySignature===current&&frameProgramMatchesPlanningStory(project,program,current),'当前剧本或分场已变化，生成结果已保存在方案历史。');
  }
  if(project.frame.selectedProgramId===program.id&&frameProgramRoute(project)===(program.route||'direct'))return project;
  setSelectedRouteProgram(project.frame,program.route||'direct',program);
  runtime.saveProject(project);return project;
}

export function createFrameProgramDraft(runtime:WorkspaceRuntime,input:Record<string,unknown>):FrameProject {
  const project=runtime.getProject(input.projectId) as FrameProject;
  ensure(project.frame&&!project.archivedAt&&!runtime.isClosed(),'请打开有效项目');
  ensure(frameBreakdownAvailable(project),'请先采用一份分场方案');
  ensure(input.expectedProgramId===undefined||input.expectedProgramId===project.frame.selectedProgramId,'当前方案已变化，请刷新');
  const route=input.route??'direct';ensure(route==='direct'||route==='previs','请选择图片或白模路线');
  const program:FrameVideoProgram={id:runtime.uid(),revision:nextFrameProgramRevision(project.frame.programs),versionNumber:nextFrameProgramVersion(project.frame.programs),route,inputSignature:frameProgramInputSignature(project),scriptText:framePlanningSourceText(project),notes:'',createdAt:runtime.timestamp(),segments:[],planningReferenceAssetIds:[],planningReferenceBindings:[]};
  freezeFrameProgramStory(runtime,project,program);
  program.dependencySignature=frameProgramDependencySignature(project,program);
  project.frame.programs.push(program);setSelectedRouteProgram(project.frame,route,program);
  return runtime.saveProject(project);
}

function ids(value:unknown,label:string,limit=FRAME_PRODUCT_CAPACITY.narrativeItems):string[] {
  ensure(Array.isArray(value)&&value.length<=limit&&value.every(id=>typeof id==='string'&&!!id.trim()&&id.length<=1000)&&new Set(value).size===value.length,`${label}必须是不重复的有效标识列表`);
  return value as string[];
}

export function frameSavedPromptDuration(segment:Pick<FrameVideoSegment,'prompt'|'promptDocument'>,requested?:number):number|undefined {
  const seconds=frameVideoSegmentPromptDuration(segment);
  if(seconds===undefined)return requested;
  ensure(Number.isFinite(seconds)&&seconds>0&&seconds<=FRAME_PRODUCT_CAPACITY.targetDurationSec,'请核对提示词的逐镜时长');
  ensure(requested===undefined||requested===seconds,'片段时长与提示词逐镜时长不一致，请同时调整切点');
  return seconds;
}

function patchSegment(project:FrameProject,segment:FrameVideoSegment,patch:FrameSegmentPatch,program:FrameVideoProgram) {
  for(const key of ['title','prompt','startState','endState'] as const)if(patch[key]!==undefined){
    ensure(typeof patch[key]==='string'&&[...patch[key]!].length<=FRAME_PRODUCT_CAPACITY.promptChars,'文本超过产品容量，原稿保留，请分批处理');
    segment[key]=patch[key];
  }
  if(patch.duration!==undefined)ensure(Number.isFinite(patch.duration)&&patch.duration>0&&patch.duration<=FRAME_PRODUCT_CAPACITY.targetDurationSec,'片段时长无效');
  const currentDocument=patch.duration!==undefined&&patch.duration!==segment.duration&&patch.prompt===undefined&&patch.promptDocument===undefined&&frameSegmentRoute(project,segment)==='direct'
    ?currentFrameVideoPromptDocument(segment):undefined;
  if(currentDocument&&patch.duration!==undefined){
    const total=frameVideoPromptDocumentDuration(currentDocument);
    let elapsed=0;
    const ends=wholeSecondShotEnds(currentDocument.shots.map(shot=>(elapsed+=shot.duration)*patch.duration!/total),patch.duration);
    ensure(ends,`本段有 ${currentDocument.shots.length} 个镜头，请输入至少这么多的整数秒，或先减少镜头。`);
    const document={...currentDocument,shots:currentDocument.shots.map((shot,index)=>({...shot,duration:ends[index]-(ends[index-1]??0)}))};
    ensure(validateFrameVideoPromptDocument(document),'调整后的提示词超过容量，原文未修改');
    segment.promptDocument=document;segment.prompt=renderFrameVideoPromptDocument(document);segment.duration=patch.duration;
  }else if(patch.promptDocument!==undefined){
    ensure(validateFrameVideoPromptDocument(patch.promptDocument),'请核对结构化提示词的内容和逐镜时长');
    const prompt=renderFrameVideoPromptDocument(patch.promptDocument),duration=frameVideoPromptDocumentDuration(patch.promptDocument);
    ensure(patch.prompt===undefined||patch.prompt===prompt,'提示词正文与结构化内容不一致');
    ensure(patch.duration===undefined||patch.duration===duration,'片段时长与提示词逐镜时长不一致，请同时调整切点');
    segment.promptDocument=structuredClone(patch.promptDocument);
    segment.prompt=prompt;segment.duration=duration;
  }else if(patch.prompt!==undefined||patch.duration!==undefined){
    segment.duration=frameSavedPromptDuration(segment,patch.duration)??segment.duration;
  }
  if(patch.continuityMode!==undefined){ensure(patch.continuityMode==='previous'||patch.continuityMode==='independent','接续方式无效');segment.continuityMode=patch.continuityMode;}
  if(patch.sourceShotIds!==undefined){
    const sourceShotIds=ids(patch.sourceShotIds,'来源镜头'),source=frameProgramSourceProject(project,program);ensure(sourceShotIds.every(id=>source.shots.some(shot=>shot.id===id)),'来源镜头不属于本方案故事');
    if(frameHash(sourceShotIds)!==frameHash(segment.sourceShotIds)){
      delete segment.sourceUnitIds;delete segment.sourceRanges;delete segment.sourceOrigins;delete segment.sourceAbsoluteRanges;delete segment.sourceCoordinateSystem;delete segment.sourceDialogue;delete segment.textReview;delete segment.executionPlan;delete segment.previs;
    }
    segment.sourceShotIds=sourceShotIds;
  }
  if(patch.referenceAssetIds!==undefined){
    segment.referenceAssetIds=ids(patch.referenceAssetIds,'参考资产',FRAME_PRODUCT_CAPACITY.referenceSelectionItems);
    ensure(segment.referenceAssetIds.every(id=>project.assets.some(asset=>asset.id===id)||selectableScriptReference(project,id)||
      segment.referenceBindings?.some(binding=>binding.assetId===id&&pinnedScriptReferenceAsset(project.id,binding))),'参考资产不属于当前项目');
  }
  if(patch.prompt!==undefined||patch.promptDocument!==undefined)segment.promptAuthorship='manual';
}

export async function saveFrameSegment(runtime:WorkspaceRuntime,input:Record<string,unknown>):Promise<FrameProject> {
  const scoped=input.segmentId!==undefined&&typeof input.expectedSegmentEditSignature==='string';
  const {project,program}=editable(runtime,input,scoped);
  ensure(input.patch&&typeof input.patch==='object'&&!Array.isArray(input.patch),'请提供需要保存的片段内容');
  const patch=input.patch as FrameSegmentPatch;
  const original=input.segmentId===undefined?undefined:program.segments.find(segment=>segment.id===input.segmentId);
  ensure(input.segmentId===undefined||original,'找不到当前片段');
  const editSignature=original&&frameSegmentEditSignature(project,program,original);
  if(scoped)ensure(editSignature===input.expectedSegmentEditSignature,'本段内容或依赖已在其他位置更新，草稿未覆盖，请刷新后核对');
  if(input.expectedPrompt!==undefined)ensure(original?.prompt===input.expectedPrompt,'本段已保存的提示词有新版本，草稿未覆盖原文');
  if(original&&!Object.keys(patch).length&&input.referenceRevisionIds===undefined&&input.refreshReferences!==true&&input.atmospherePanels===undefined)return project;
  const segment:FrameVideoSegment=original?structuredClone(original):{id:runtime.uid(),title:'新片段',order:program.segments.length,duration:5,prompt:'',sourceShotIds:[],referenceAssetIds:[],referenceBindings:[],route:program.route==='previs'?'previs':'direct',continuityMode:'independent'};
  patchSegment(project,segment,patch,program);
  if(original&&patch.referenceAssetIds!==undefined&&patch.prompt===undefined&&patch.promptDocument===undefined&&frameHash(original.referenceAssetIds)!==frameHash(segment.referenceAssetIds)){
    remapFrameSegmentReferenceAliases(segment,original.referenceAssetIds,segment.referenceAssetIds);
  }
  const requestedPanels=input.atmospherePanels as Parameters<typeof prepareAtmospherePanels>[2]|undefined;
  const selections=requestedPanels?.length===0&&!segment.referenceAssetIds.some(id=>project.assets.some(asset=>asset.id===id&&asset.purpose==='atmosphere'))?undefined:requestedPanels;
  if(original&&requestedPanels!==undefined&&selections===undefined&&!Object.keys(patch).length&&input.referenceRevisionIds===undefined&&input.refreshReferences!==true)return project;
  const panels=selections===undefined?[]:await prepareAtmospherePanels(runtime,project,selections);
  if(selections!==undefined){
    ensure(original,'请先选择需要引用氛围宫格的片段');
    applyAtmospherePanels(project,segment,panels);
    ensure(segment.referenceAssetIds.length<=FRAME_PRODUCT_CAPACITY.referenceSelectionItems,'本段素材超过容量');
    ensure([...segment.prompt].length<=FRAME_PRODUCT_CAPACITY.promptChars,'提示词已达字数上限，请精简后再添加氛围图');
  }
  if(original&&segment.prompt!==original.prompt){
    ensure([...segment.prompt].length<=FRAME_PRODUCT_CAPACITY.promptChars,'更新素材编号后提示词超过字数，原文未修改');
    segment.promptAuthorship='manual';delete segment.textReview;
    if(segment.preparationIssue&&patch.prompt===undefined&&patch.promptDocument===undefined)segment.preparationIssue.prompt=segment.prompt;
    else delete segment.preparationIssue;
  }
  if(segment.promptDocument&&!currentFrameVideoPromptDocument(segment))delete segment.promptDocument;
  const referenceProject=panels.length?{...project,assets:[...project.assets,...panels.filter(panel=>!project.assets.some(asset=>asset.id===panel.id))]}:project;
  if(patch.referenceAssetIds!==undefined||input.referenceRevisionIds!==undefined||input.refreshReferences===true||selections!==undefined){
    const revisionIds=(input.referenceRevisionIds||{}) as Record<string,string>;
    ensure(Object.keys(revisionIds).every(id=>segment.referenceAssetIds.includes(id)),'固定图片版本必须属于本段引用');
    const keep=(segment.referenceBindings||[]).filter(binding=>input.refreshReferences!==true&&segment.referenceAssetIds.includes(binding.assetId)&&
      (revisionIds[binding.assetId]===undefined||binding.creativeReference&&binding.revisionId===revisionIds[binding.assetId]));
    const refresh=segment.referenceAssetIds.filter(id=>!keep.some(binding=>binding.assetId===id));
    for(const panel of panels){
      if(!refresh.includes(panel.id))continue;
      const revisionId=revisionIds[panel.id]||panel.adoptedRevisionId;
      await ensureAtmospherePanelImage(runtime,project.id,panel,panel.revisions.find(revision=>revision.id===revisionId)?.imagePath);
    }
    segment.referenceBindings=[...keep,...await captureFrameReferenceBindings(runtime,referenceProject,refresh,revisionIds,{allowMissing:true,checkSource:frameSegmentRoute(project,segment)==='previs'})];
    for(const panel of panels)ensure(segment.referenceBindings.some(binding=>binding.assetId===panel.id),`氛围裁图「${panel.name}」未能绑定图片，请取消选择或换一个版本`);
  }else if(segment.referenceBindings===undefined){
    segment.referenceBindings=await captureFrameReferenceBindings(runtime,project,segment.referenceAssetIds,{}, {allowMissing:true,checkSource:frameSegmentRoute(project,segment)==='previs'});
  }
  const fresh=editable(runtime,input,!!original);
  if(original){
    const latest=fresh.program.segments.find(item=>item.id===original.id);
    ensure(latest&&editSignature===frameSegmentEditSignature(fresh.project,fresh.program,latest),'保存期间本段内容或依赖已变化，草稿未覆盖，请刷新后核对');
  }else ensure(frameHash(fresh.program)===frameHash(program),'保存期间方案已变化，请刷新后核对');
  for(const binding of segment.referenceBindings||[]){
    if(!binding.creativeReference||original?.referenceBindings?.some(previous=>previous.assetId===binding.assetId&&previous.imageHash===binding.imageHash))continue;
    const selected=selectableScriptReference(fresh.project,binding.assetId);
    const originalImage=selectableScriptReference(project,binding.assetId);
    ensure(selected&&originalImage&&selected.imagePath===originalImage.imagePath&&(!selected.contentHash||selected.contentHash===binding.imageHash)&&selected.type===binding.creativeReference.type,'保存期间剧本参考图已变化，请重新选择');
  }
  if(!original||patch.sourceShotIds!==undefined){
    const chosenShots=(source:FrameProject)=>segment.sourceShotIds.map(id=>source.shots.find(shot=>shot.id===id));
    ensure(frameStoryValid(program.storySnapshot,project.id)||frameHash(chosenShots(fresh.project))===frameHash(chosenShots(project)),'保存期间本段来源镜头已变化，请重新核对');
  }
  const next=structuredClone(fresh.program),index=next.segments.findIndex(item=>item.id===segment.id);
  if(original&&frameHash(original)===frameHash(segment))return fresh.project;
  for(const panel of panels)if(!fresh.project.assets.some(asset=>asset.id===panel.id))fresh.project.assets.push(panel);
  retainFrameSegmentContinuity(segment);
  if(index<0)next.segments.push(segment);else next.segments[index]=segment;
  next.segments.sort((left,right)=>left.order-right.order);
  if(original){
    runtime.store.put('frame-segment-revision',runtime.uid(),{projectId:fresh.project.id,programId:fresh.program.id,programRevision:fresh.program.revision,segmentId:original.id,previous:original,createdAt:runtime.timestamp()});
  }
  return updateFrameProgram(runtime,fresh.project,next);
}

export function removeFrameSegment(runtime:WorkspaceRuntime,input:Record<string,unknown>):FrameProject {
  const {project,program}=editable(runtime,input);
  ensure(program.segments.some(segment=>segment.id===input.segmentId),'找不到当前片段');
  const next=structuredClone(program);next.segments=next.segments.filter(segment=>segment.id!==input.segmentId);
  next.segments.forEach((segment,index)=>{segment.order=index;});
  return updateFrameProgram(runtime,project,next);
}

export function reorderFrameSegments(runtime:WorkspaceRuntime,input:Record<string,unknown>):FrameProject {
  const {project,program}=editable(runtime,input),ordered=ids(input.segmentIds,'片段顺序');
  ensure(ordered.length===program.segments.length&&ordered.every(id=>program.segments.some(segment=>segment.id===id)),'顺序必须包含当前方案全部片段');
  const next=structuredClone(program);next.segments=ordered.map((id,index)=>({...next.segments.find(segment=>segment.id===id)!,order:index}));
  return updateFrameProgram(runtime,project,next);
}

export function frameSegmentWorkspaceStatus(project:FrameProject,program:FrameVideoProgram,segment:FrameVideoSegment,model:string,referenceIds?:string[]):FrameSegmentWorkspaceStatus {
  const route=frameSegmentRoute(project,segment),signature=frameSegmentPlanSignature(project,program,segment,route),blockers=frameSegmentBlockers(project,program,segment,model,referenceIds);
  return {segmentId:segment.id,signature,ready:!blockers.length,blockers,storyAlignment:frameProgramStoryAlignment(project,program,segment)};
}

export async function readFrameProgramWorkspace(runtime:WorkspaceRuntime,input:Record<string,unknown>):Promise<FrameProgramWorkspace> {
  const project=runtime.getProject(input.projectId) as FrameProject,program=getFrameProgram(project);
  ensure(project.frame&&program&&(!input.programId||program.id===input.programId),'请选择当前制作方案');
  const selected=input.segmentId===undefined?program.segments:program.segments.filter(segment=>segment.id===input.segmentId);
  ensure(input.segmentId===undefined||selected.length===1,'找不到需要核对的片段');
  const segments=[],reads:FrameReferenceReads=new Map();
  for(const segment of selected){
    let referenceIds:string[]|undefined,selectionError:string|undefined;
    if(segment.prompt.trim())try{({referenceIds}=selectFrameReferences(segment.prompt,segment.referenceAssetIds));}
    catch(error){selectionError=error instanceof Error?error.message:String(error);}
    const status=frameSegmentWorkspaceStatus(project,program,segment,runtime.settings.video.model,referenceIds);
    if(selectionError)status.blockers.push({code:'reference-alias',message:selectionError});
    else try{await validateFrameReferenceBindings(runtime,project,segment,reads,referenceIds);}
    catch(error){status.blockers.push({code:'reference-file',message:error instanceof Error?error.message:String(error)});}
    status.ready=!status.blockers.length;
    segments.push(status);
  }
  return {programId:program.id,revision:program.revision,segments};
}
