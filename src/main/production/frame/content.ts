import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {projectSkillEvidence,evidenceAttachmentContext} from '../skill-evidence';
import {promptFingerprint,promptGuidanceHash,promptReferenceFingerprint,promptTarget,promptHash} from '../prompt-compilation';
import {promises as fs} from 'node:fs';
import {assetMethodInstructions,stripPromptNegative,withOriginalityBoundary} from '../asset-method';
import {projectWorldModelGuidance} from '../world-model-context';
import {projectScaleGuidance,projectFrameworkContext,withProjectAssetScaleLock} from '../../../shared/project-framework';
import path from 'node:path';
import type {ProductionAsset, ProductionProject} from '../../../shared/production-types';
import type {FrameProjectState, FrameBreakdownCandidate, FrameBreakdownOutput} from '../../../shared/frame-types';
import {ensure} from '../../core/files';
import {readResourceText} from '../../core/resource-text';
import {readScriptFile} from '../script-file';
import {setFrameScript} from '../workspace-input';
import {checkedStoryInput} from '../../../shared/script-input';
import {UNHANDLED, type ProductionRuntime, type ProductionOptions} from '../contracts';
import type {Store} from '../../core/store';
import {text} from '../validation';
import {frameHash, frameProgramDependencySignature, frameProgramInputSignature, frameScriptSignature} from './state';
import {forgetFrameReferenceAssetUsage,inheritProjectCreativeReferences,prepareFrameInputReferences,rememberFrameReferenceAssetUsage} from './reference-inputs';
import {frameProjectCreativeReferences} from '../../../shared/frame-references';
import {frameSourceContext,frameSourceSceneTimes} from '../../../shared/frame-source';
import {frameAssetInputOrder,frameAssetDependencyRevision,frameAssetReferenceChoices} from '../../../shared/frame-asset-state';
import {frameScriptAssetSource} from './script-asset-source';
import {clearMissingFrameAssetSubjects} from './asset-library';
import {validateFrameAssetBasis} from './asset-basis';
import {frameNotes, frameIdea} from './creation';
import {frameSkillApplicationInstructions} from './skill-context';
import {projectSkillBinding} from '../skill-context';
import {normalizeFrameCreativeSettings} from '../../../shared/frame-screenplay';
import {FRAME_ASSET_PLAN_CONCURRENCY,FRAME_SCRIPT_MAX_CHARS,frameAssetWorkScope,frameProjectWorkPrefix} from '../../../shared/frame-production';
import {prepareFrameAtmosphere} from './atmosphere';
import {frameAssetPromptContext} from './asset-prompt-context';
import type {ModelExecutionContext} from '../../../shared/model-execution';
import {frameCreativeReferenceSnapshots,frameEffectiveCreativeReferenceIds,frameNormalizeReferenceScopes} from '../../../shared/frame-references';
import {retainFrameCompletedReferenceBasis} from '../../../shared/frame-reference-basis';
import {frameShotLocations} from './shot-locations';
import {frameShotProps} from './shot-props';
import {createPromptTiming} from './prompt-timing';
import {frameSourceUnits, normalizeFrameContentSettings, frameBreakdownPacingRequest, readFrameBreakdownCandidates, validateFrameSchema, type ContentRecord} from './content-validation';
import {groupProjectIds} from '../episodes';
import {ensureFrameStory} from './story-versions';
import {projectContentInputs} from './content-inputs';
import {frameAtmospherePort,type FrameBusyWork} from './ports';
import {remapFrameSegmentReferenceAliases} from './reference-bindings';
import {frameStageSheetOutput,frameStageSheetSchema,readFrameStageSheets} from './stage-sheet';

export type FrameContentPort = Pick<ProductionRuntime,'root'|'getProject'|'saveProject'|'projectRoot'|'resolveAsset'|'assetOf'|'uid'|'timestamp'|'isClosed'|'closeStoreWhenIdle'> & {
  store: Pick<Store,'get'|'query'|'put'|'transaction'>;
  options: Pick<ProductionOptions,'resourcesDir'|'emit'> & {core: Pick<ProductionOptions['core'],'runProduction'|'runFrame'|'runConversation'>};
  busyProjects: Pick<FrameBusyWork,'add'|'delete'|'has'>;
  busyScopes?: FrameBusyWork;
};

type FrameProject = ProductionProject & {frame?: FrameProjectState};
function frame(project: FrameProject): FrameProjectState {ensure(project.frame?.version === 1, '请先启用新版制作流程'); return project.frame;}
function removeDeletedAssetIds(ids:string[],removeIds:Set<string>):string[] {
  return [...new Set(ids.filter(id=>!removeIds.has(id)))];
}
function removeProgramAssetReferences(program:NonNullable<FrameProjectState['programs']>[number],removeIds:Set<string>):{programChanged:boolean;segments:Set<string>} {
  const referenceState=()=>frameHash([program.planningReferenceAssetIds,program.planningSettings?.referenceAssetIds,program.segments.map(segment=>segment.referenceAssetIds)]);
  const before=referenceState();
  const changedSegments=new Set<string>();
  program.planningReferenceAssetIds=removeDeletedAssetIds(program.planningReferenceAssetIds||[],removeIds);
  if(program.planningSettings)program.planningSettings.referenceAssetIds=removeDeletedAssetIds(program.planningSettings.referenceAssetIds,removeIds);
  if(program.planningReferenceBindings){
    const byId=new Map(program.planningReferenceBindings.map(binding=>[binding.assetId,binding])),bindings=program.planningReferenceAssetIds.map(id=>byId.get(id));
    if(bindings.every(Boolean))program.planningReferenceBindings=bindings as NonNullable<typeof program.planningReferenceBindings>;
    else delete program.planningReferenceBindings;
  }
  for(const segment of program.segments){
    const references=removeDeletedAssetIds(segment.referenceAssetIds,removeIds);
    if(frameHash(references)===frameHash(segment.referenceAssetIds))continue;
    changedSegments.add(segment.id);
    remapFrameSegmentReferenceAliases(segment,segment.referenceAssetIds,references);
    segment.referenceAssetIds=references;
    if(segment.referenceBindings){
      segment.referenceBindings=segment.referenceBindings.filter(binding=>references.includes(binding.assetId));
    }
  }
  return {programChanged:before!==referenceState(),segments:changedSegments};
}
function assetInputText(value:unknown,label:string):string {
  ensure(typeof value==='string'&&value.length<=FRAME_SCRIPT_MAX_CHARS,`${label}须为文本且不超过 ${FRAME_SCRIPT_MAX_CHARS} 字，原内容未修改`);
  return value;
}
function markLegacyShotVideosStale(project: FrameProject) {
  project.shots.forEach(shot => {shot.stale = Boolean(shot.videoPath || shot.draftTaskId);});
}
function sourceText(value: unknown) {const valueText=checkedStoryInput(value);ensure(valueText,'请先填写或导入剧本');return valueText;}
const simpleRoleLabel=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const simpleRoleLabels=(name:string,aliases:string[])=>[...new Set([name,...aliases].map(simpleRoleLabel))].filter(Boolean);
function readSimpleFrameRoles(rows:unknown[],script:string,assets:ProductionAsset[]) {
  const roles:Array<{row:number;name:string;description:string;aliases:string[];labels:string[]}>=[];
  const warnings:string[]=[];
  let skipped=0;
  const warn=(warning:string)=>{skipped++;if(warnings.length<4)warnings.push(warning);};
  for(const [index,value] of rows.entries()){
    const row=index+1;
    try{
      ensure(value&&typeof value==='object'&&!Array.isArray(value),'格式无效');
      const item=value as Record<string,unknown>;
      ensure(item.kind===undefined||item.kind==='character','仅支持角色');
      const name=text(item.name,'角色名称',120),description=text(item.description,'角色说明',FRAME_SCRIPT_MAX_CHARS);
      const quote=text(item.quote,'剧本依据',FRAME_SCRIPT_MAX_CHARS);
      ensure(script.includes(quote),'依据不在当前剧本中');
      ensure(item.aliases===undefined||Array.isArray(item.aliases),'角色别名格式无效');
      const aliases=[...new Set((item.aliases||[]).map(alias=>text(alias,'角色别名',120)))].filter(alias=>simpleRoleLabel(alias)!==simpleRoleLabel(name));
      roles.push({row,name,description,aliases,labels:simpleRoleLabels(name,aliases)});
    }catch(error){
      warn(`第 ${row} 项已跳过：${error instanceof Error?error.message:'格式无效'}`);
    }
  }
  const labelCounts=new Map<string,number>();
  for(const {labels} of roles)for(const label of labels)labelCounts.set(label,(labelCounts.get(label)||0)+1);
  const existingByLabel=new Map<string,Set<ProductionAsset>>();
  for(const asset of assets){
    if(asset.kind!=='character'||asset.purpose==='atmosphere'||asset.parentAssetId)continue;
    for(const label of simpleRoleLabels(asset.name,asset.aliases||[])){
      const matches=existingByLabel.get(label)||new Set<ProductionAsset>();
      matches.add(asset);
      existingByLabel.set(label,matches);
    }
  }
  const accepted=roles.filter(({row,name,labels})=>{
    const entry=`第 ${row} 项「${name.replace(/\s+/g,' ').slice(0,40)}」`;
    if(labels.some(label=>(labelCounts.get(label)||0)>1)){
      warn(`${entry}已跳过：本次提取中的角色名称或别名重叠`);
      return false;
    }
    const existing=[...new Set(labels.flatMap(label=>[...(existingByLabel.get(label)||[])]))];
    if(!existing.length)return true;
    if(existing.length!==1||existing[0].name.trim()!==name)warn(`${entry}已跳过：名称或别名与已有角色卡重叠`);
    return false;
  });
  if(skipped>warnings.length)warnings.push(`另有 ${skipped-warnings.length} 项已跳过`);
  if(!rows.length)warnings.push('剧本中没有识别到角色；可在资产页手动添加角色');
  return {accepted,warnings};
}
async function skillResource(runtime: FrameContentPort, skill: string, filename: string): Promise<string> {
  return readResourceText(path.join(runtime.options.resourcesDir || path.resolve('resources'), 'frame/content', skill, filename));
}
type FrameContinuation = {conversationVersion?:string;restartConversation?:boolean;continuationPrompt?:string};
type ContentTiming=ReturnType<typeof createPromptTiming>;
type GenerationInputs={prefix:string;images:string[]};
async function prepareGenerationInputs(runtime:FrameContentPort,project:ProductionProject,prompt:string,images:string[],continuing=false):Promise<GenerationInputs> {
  let prefix=await projectWorldModelGuidance(runtime)+'\n\n';
  if(!continuing){
    const evidence=await projectSkillEvidence(runtime,project,project.script+'\n'+prefix+prompt);
    prefix=evidenceAttachmentContext(evidence.context,images.length)+prefix;images=[...images,...evidence.images];
  }
  return {prefix,images};
}
async function generate(runtime: FrameContentPort, project: ProductionProject, prompt: string, schema: unknown, images: string[] = [],stage="剧本",continuation:FrameContinuation={},timing?:ContentTiming,prepared?:GenerationInputs,workload?:ModelExecutionContext['workload']): Promise<string> {
  const prepare=()=>prepareGenerationInputs(runtime,project,prompt,images,Boolean(continuation.continuationPrompt));
  const inputs=prepared||(timing?await timing.measure('evidence',0,prepare):await prepare());
  prompt=inputs.prefix+prompt;images=inputs.images;
  const core=runtime.options.core;
  ensure(!images.length || core.runFrame || core.runConversation, '当前模型连接不能传入参考图片，未降级为纯文字');
  const onTiming=timing?.observe(0);
  const executionContext:ModelExecutionContext={projectId:project.id,stage,identity:continuation.conversationVersion,...(workload?{workload}:{})};
  const run=()=>core.runFrame
    ? core.runFrame(runtime.projectRoot(project.id),prompt,schema,{images,stage,...continuation,onTiming,executionContext})
    : images.length && core.runConversation
      ? core.runConversation(runtime.projectRoot(project.id),prompt,schema,{images,stage,...continuation,onTiming,executionContext})
      : core.runProduction(runtime.projectRoot(project.id),prompt,schema,{executionContext});
  const result=timing?await timing.measure('model',0,run):await run();
  return result.text;
}
async function timedContent<T>(runtime:FrameContentPort,project:FrameProject,kind:string,work:(timing:ContentTiming)=>Promise<T>,assetId?:string):Promise<T> {
  const id=runtime.uid(),createdAt=runtime.timestamp();
  const timing=createPromptTiming(undefined,value=>runtime.store.put('frame-content-timing',id,{id,projectId:project.id,kind,assetId,createdAt,timing:value}));
  try{return await timing.measure('operation',0,()=>work(timing));}finally{timing.close();}
}
async function withProjectWork<T>(runtime: FrameContentPort, project: FrameProject, kind:string,work: (current: () => FrameProject,timing:ContentTiming) => Promise<T>): Promise<T> {
  const extracting=kind==='frame.asset.requirements.extract'&&project.frame?.assetWorkflow==='simple';
  const scope=extracting&&runtime.busyScopes?frameProjectWorkPrefix(project.id)+'character-extraction':project.id;
  const busy=scope===project.id?runtime.busyProjects:runtime.busyScopes!;
  ensure(!busy.has(scope), extracting?'当前集已有角色提取正在运行':'当前集正在生成文字，请等待完成');
  busy.add(scope); runtime.options.emit();
  const baselineOf = (value: FrameProject) => extracting?value.script:JSON.stringify(projectContentInputs(value,kind));
  const baseline = kind==='frame.script.breakdown'?undefined:baselineOf(project);
  const current = () => {
    const latest = runtime.getProject(project.id) as FrameProject;
    ensure(!latest.archivedAt && !runtime.isClosed(), '项目已关闭或进入回收站，生成结果未覆盖现有内容');
    if(baseline!==undefined)ensure(baselineOf(latest) === baseline, extracting?'角色提取期间剧本正文已变化，请按当前剧本重新提取':'生成期间原稿、创作参数、参考图或项目风格已变化，已保留生成候选，请核对后采用');
    return latest;
  };
  try {return await timedContent(runtime,project,kind,timing=>work(current,timing));} finally {busy.delete(scope); runtime.closeStoreWhenIdle(); runtime.options.emit();}
}
function assetPlanBaseRevision(asset:ProductionAsset,input:Record<string,unknown>){
  if(input.useRevisionAsBase===false||typeof input.baseCreativeReferenceId==='string'&&input.baseCreativeReferenceId)return undefined;
  const id=typeof input.revisionId==='string'?input.revisionId:asset.adoptedRevisionId;
  return asset.revisions.find(revision=>revision.id===id);
}
async function withAssetWork<T>(runtime: FrameContentPort, project: FrameProject, input:Record<string,unknown>, work: (current: () => FrameProject,timing:ContentTiming) => Promise<T>): Promise<T> {
  const assetId=String(input.assetId);
  const scope = frameAssetWorkScope(project.id, assetId);
  const scopes = runtime.busyScopes;
  if (scopes) {
    ensure(!scopes.has(scope), '这张资产正在编写方案，请等待当前任务完成');
    const active = [...scopes].filter(item => item.startsWith(frameProjectWorkPrefix(project.id))).length;
    ensure(active < FRAME_ASSET_PLAN_CONCURRENCY, `同一项目最多同时编写 ${FRAME_ASSET_PLAN_CONCURRENCY} 张资产的方案，请等待其中一个完成`);
  }
  const signature = (value: FrameProject) => {
    const settings = value.frame?.assetReferences?.[assetId];
    const target = value.assets.find(item => item.id === assetId);
    if(!target)return '';
    const base=assetPlanBaseRevision(target,input);
    const explicitReference=typeof input.baseCreativeReferenceId==='string'?input.baseCreativeReferenceId:'';
    const referenceIds=frameEffectiveCreativeReferenceIds(value,target);
    return JSON.stringify({
      context:frameAssetPromptContext(value,target,value.id,[],String(input.notes??settings?.notes??'')),
      target:[target.prompt,target.parentAssetId,target.frameLayout,target.library?.basis],
      base:base?[base.id,base.number,base.imagePath]:undefined,
      projectFramework: value.projectFramework,
      skill: projectSkillBinding(value),
      creativeReferences:frameCreativeReferenceSnapshots(value,explicitReference?referenceIds.filter(id=>id===explicitReference):referenceIds),
      references:frameAssetReferenceChoices(value,target).map(choice=>{
        const asset=value.assets.find(item=>item.id===choice.assetId);
        const image=asset?.revisions.find(revision=>revision.id===choice.revisionId)?.imagePath;
        return [choice,asset?.name,asset?.kind,asset?.description,image,choice.pinnedRevisionId?undefined:asset?.referenceRevisionId];
      }),
    });
  };
  const baseline = signature(project);
  const current = () => {
    const latest = runtime.getProject(project.id) as FrameProject;
    ensure(!latest.archivedAt && !runtime.isClosed(), '项目已关闭或进入回收站，生成结果未覆盖现有内容');
    ensure(signature(latest) === baseline, '生成期间当前资产、引用、剧本或项目风格已变化，已保留生成候选，请核对后重试');
    return latest;
  };
  scopes?.add(scope); runtime.options.emit();
  try { return await timedContent(runtime,project,'asset-plan',timing=>work(current,timing),assetId); }
  finally { scopes?.delete(scope); runtime.closeStoreWhenIdle(); runtime.options.emit(); }
}
function addSource(runtime: FrameContentPort, project: FrameProject, script: unknown, title?: string) {
  setFrameScript(project,script,title);
  return runtime.saveProject(project);
}
function configuredProject(runtime: FrameContentPort, project: FrameProject, input: Record<string,unknown>, scope: 'script' | 'breakdown', persist=true) {
  ensure(!runtime.busyProjects.has(project.id), '当前集正在生成文字，请等待完成');
  const key = scope === 'script' ? 'scriptSettings' : 'breakdownSettings';
  const state=frame(project);
  const previous=scope==='breakdown'&&state.scriptSettings?{...state.scriptSettings,count:state.breakdownSettings?.count??1}:state[key];
  state[key] = normalizeFrameContentSettings(input,scope,previous);
  if (scope==='script') {
    if (input.creative !== undefined) frame(project).creativeSettings=normalizeFrameCreativeSettings(input.creative);
    if (input.notes !== undefined) frame(project).scriptNotes = frameNotes(input.notes);
    if (input.idea !== undefined) project.brief = frameIdea(input.idea);
  }
  if(persist)runtime.saveProject(project);
  return project;
}
function applyBreakdown(runtime: FrameContentPort, project: FrameProject, candidate: FrameBreakdownCandidate) {
  const output = candidate.output;
  const previousBreakdown=frame(project).breakdownCandidates?.find(item=>item.id===frame(project).selectedBreakdownId)?.output;
  const assetMap = new Map<string,string>();
  const matchedAssetIds = new Set<string>();
  const field='characters' as const,kind='character' as const;
  if(!project.assetLibrary&&project.frame?.assetWorkflow!=='simple')for (const entity of output[field]) {
    const sourceKey = `frame:${kind}:${entity.id}`;
    const purpose='identity';
    // Model IDs restart/reorder on every breakdown. Identity belongs to the
    // existing named asset, not C001/C002; keep its adopted image and child boards.
    const entityAliases=[entity.name,...(entity.aliases||[])].map(value=>value.trim()).filter(Boolean);
    const matches=project.assets.filter(item=>item.kind===kind&&!item.parentAssetId&&!matchedAssetIds.has(item.id)&&(!item.purpose||item.purpose===purpose)&&(entityAliases.includes(item.name.trim())||item.aliases?.some(alias=>entityAliases.includes(alias.trim()))));
    const score=(item:ProductionAsset)=>Number(item.revisions.some(revision=>revision.id===item.adoptedRevisionId&&!!revision.imagePath))*8
      +Number(project.assets.some(child=>child.parentAssetId===item.id&&child.revisions.length>0))*4
      +Number(item.revisions.length>0)*2+Number(item.sourceKey===sourceKey);
    let asset = matches.sort((a,b)=>Number(!!(b.name.trim()===entity.name.trim()||b.aliases?.includes(entity.name.trim())))-Number(!!(a.name.trim()===entity.name.trim()||a.aliases?.includes(entity.name.trim())))||score(b)-score(a))[0];
    if (!asset) {asset = {id:runtime.uid(),kind,name:entity.name,description:entity.description,breakdownDescription:entity.description,prompt:entity.description,revisions:[],sourceKey:project.assets.some(item=>item.sourceKey===sourceKey)?`${sourceKey}:${runtime.uid()}`:sourceKey,purpose}; project.assets.push(asset);}
    else {
      const aliases=[...(asset.aliases||[]),...entityAliases].filter(alias=>alias!==asset.name);
      if(aliases.length)asset.aliases=[...new Set(aliases)];
      const previousEntity=previousBreakdown?.[field].find(item=>[asset.name,...(asset.aliases||[])].includes(item.name));
      const previousDescription=asset.breakdownDescription??previousEntity?.description;
      const extracted=/^(?:frame:(?:character|scene|prop):|breakdown:)/.test(asset.sourceKey||'');
      const canRefresh=extracted&&previousDescription!==undefined&&asset.description===previousDescription;
      if(!asset.revisions.length) {asset.description=entity.description;asset.prompt=entity.description;}
      else if(entity.description!==previousDescription&&entity.description!==asset.description){
        asset.breakdownDescriptionReview={candidateId:candidate.id,previous:asset.description,current:entity.description};
        if(canRefresh){
          if(asset.prompt===asset.description)asset.prompt=entity.description;
          asset.description=entity.description;
        }
        delete asset.promptCompilation;
        output.notes||=[];
        output.notes.push(`资产「${asset.name}」的当前剧情描述已变化，历史图片与人工描述保留；制作前核对已采用图片与新描述是否一致。`);
      }
      asset.breakdownDescription=entity.description;
    }
    matchedAssetIds.add(asset.id);
    assetMap.set(entity.id,asset.id);
  }
  frame(project).assetReferences ||= {};
  const sourceMap = new Map(frameSourceUnits(candidate.sourceText).map(unit=>[unit.id,unit.text]));
  const sourceTimes = frameSourceSceneTimes(candidate.sourceText);
  const propReferences=frameShotProps(output.shots,output.scenes,output.props,sourceMap);
  const oldShots = project.shots;
  const retained = new Set<string>();
  const referenceNotes:string[]=[];
  project.shots = output.shots.map((shot,index) => {
    const scene=output.scenes.find(item=>item.id===shot.scene_id)!;
    const segment=shot.source_ids.map(id=>sourceMap.get(id)).join('\n');
    const locations=Object.hasOwn(shot,'location_id')
      ? {ids:shot.location_id?[shot.location_id]:[]}
      : frameShotLocations(shot,scene,output.locations,segment);
    const props=Array.isArray(shot.prop_ids)
      ? {ids:shot.prop_ids}
      : propReferences.get(shot.id)!;
    const characterIds=Array.isArray(shot.character_ids)?shot.character_ids:scene.character_ids;
    if(locations.note)referenceNotes.push(locations.note);
    if(props.note)referenceNotes.push(props.note);
    const previous=oldShots.find(item=>!retained.has(item.id)&&item.scriptSegment===segment&&item.action===shot.visual);
    if (previous) retained.add(previous.id);
    const continuity=shot.start_state&&shot.end_state
      ? [...new Set([`${shot.start_state} → ${shot.visual} → ${shot.end_state}`,shot.continuity].filter(Boolean))].join('\n')
      : shot.continuity;
    const times = [...new Set(shot.source_ids.map(id => sourceTimes.get(id)).filter(Boolean))];
    return {id:previous?.id || runtime.uid(),order:index+1,title:`${scene.heading} · ${index+1}`,scriptSegment:segment,duration:shot.duration_sec,prompt:shot.visual,action:shot.visual,dialogue:shot.dialogue.map(line=>`${line.speaker}：${line.text}`).join('\n'),scene:scene.heading,...(times.length === 1 ? {timeOfDay: times[0]} : {}),assetIds:[...new Set([...locations.ids,...characterIds,...props.ids].map(id=>assetMap.get(id)).filter((id):id is string=>Boolean(id)))],...(locations.note?{locationReferenceNotes:locations.note}:{}),...(props.note?{propReferenceNotes:props.note}:{}),sourceBreakdownShotId:shot.id,shotSize:shot.shot_size,cameraAngle:shot.camera_angle,sound:[...(shot.sound||[])],narrativeStage:shot.stage,cameraMovement:shot.camera_movement || '',continuity,stale:false};
  });
  output.notes=[...new Set([...(output.notes || []),...referenceNotes])];
  if(candidate.creativeReferenceBasis&&frame(project).completedReferenceBasis){
    frame(project).completedReferenceBasis!.scriptReferences=structuredClone(candidate.creativeReferenceBasis);
  }
  frame(project).selectedBreakdownId=candidate.id;
  frame(project).breakdownSettings=structuredClone(candidate.settings);
  markLegacyShotVideosStale(project);
  ensureFrameStory(runtime,project);
  return runtime.saveProject(project);
}

function stageShotPreparation(project:FrameProject) {
  const state=project.frame;
  const candidate=state?.breakdownCandidates?.find(item=>item.id===state.selectedBreakdownId);
  if(!candidate?.stageSheet)return;
  const settings=candidate.sourceText===sourceText(project.script)?state?.scriptSettings??candidate.settings:candidate.settings;
  const pacing=frameBreakdownPacingRequest(settings),signature=frameHash(pacing);
  return candidate.output.shots.length&&project.shots.length&&candidate.stageShotTimingSignature===signature?undefined:{candidate,pacing,signature,durationSource:settings.durationSource};
}

export const needsFrameStageShots=(project:FrameProject):boolean=>!!stageShotPreparation(project);

export async function prepareFrameStageShots(runtime:FrameContentPort,input:Record<string,unknown>):Promise<void> {
  const project=runtime.getProject(input.projectId) as FrameProject;
  const preparation=stageShotPreparation(project);
  if(!preparation)return;
  const {candidate,pacing,signature}=preparation;
  ensure(!project.archivedAt,'请先恢复项目');
  await withProjectWork(runtime,project,'frame.program.prepareStageShots',async(current,timing)=>{
    const sourceContext=frameSourceContext(candidate.sourceText,[project.title]);
    const sourceProject={...project,script:candidate.sourceText};
    const [schemaText,guidance,contract,stepContract,references,skillInstructions]=await Promise.all([
      skillResource(runtime,'script-breakdown','assets/output.schema.json'),
      skillResource(runtime,'script-breakdown','SKILL.md'),
      skillResource(runtime,'script-breakdown','references/contract.md'),
      skillResource(runtime,'script-breakdown','references/host-step.md'),
      timing.measure('references',0,()=>prepareFrameInputReferences({projectRoot:runtime.projectRoot,resolveAsset:runtime.resolveAsset},project)),
      frameSkillApplicationInstructions(runtime,sourceProject,'video'),
    ]);
    const request={title:candidate.title,source_text:candidate.sourceText,...pacing,
      notes:typeof input.notes==='string'?input.notes:'',variant_count:1,visual_references:references.visualReferences,
      project_framework:projectFrameworkContext(project.projectFramework),scale_lock:projectScaleGuidance(project.projectFramework)};
    const prompt=[guidance,contract,stepContract,
      `## 本次制作使用的原稿与设置\n${JSON.stringify({request,source_segments:sourceContext.body,source_metadata:sourceContext.metadata,style:project.styleGoal,project_skill:skillInstructions,aspect_ratio:project.aspectRatio||'16:9'})}`,
      `## 已采用阶段（固定顺序）\n${JSON.stringify({sheet:candidate.stageSheet,scenes:candidate.output.scenes.map(({id,heading,source_ids})=>({id,heading,source_ids}))})}`,
      '本次是制作方案内部的分镜。逐场保留全部已采用的固定阶段编号、名称和顺序，不重新分场，不合并或新增阶段。每场至少一镜，镜头按场连续排列。按场内动作、对白停顿和信息变化安排镜头，完整保留原稿依据并核对全片时长。阶段秒数只作节奏参考，叙事阶段编号与已采用场次编号相互独立。只返回单案对象。',
    ].join('\n\n');
    ensure(prompt.length<=FRAME_PRODUCT_CAPACITY.requestChars,'制作分镜请求超过 600000 字容量；原稿与分场未截断');
    const schema=JSON.parse(schemaText);
    const raw=await generate(runtime,sourceProject,prompt,schema,references.images,'制作方案分镜',{},timing);
    const receiptId=runtime.uid(),createdAt=runtime.timestamp();
    runtime.store.put('frame-content-candidate',receiptId,{projectId:project.id,kind:'stage-shots',raw,createdAt});
    let output:FrameBreakdownOutput;
    try{
      const result=JSON.parse(raw);
      const scenes=candidate.output.scenes;
      ensure(Array.isArray(result?.scenes)&&result.scenes.length===scenes.length&&scenes.every((scene,index)=>result.scenes[index]?.id===scene.id&&result.scenes[index]?.heading===scene.heading),'制作分镜未按顺序使用全部已采用阶段');
      output=readFrameBreakdownCandidates(result,schema,sourceContext.units).accepted[0] as FrameBreakdownOutput;
      const covered=new Set<string>();
      let previousIndex=-1;
      for(const shot of output.shots){
        const index=scenes.findIndex(scene=>scene.id===shot.scene_id);
        ensure(index>=0&&index>=previousIndex,'制作分镜没有按已采用阶段顺序排列');
        previousIndex=index;
        covered.add(shot.scene_id);
      }
      ensure(covered.size===scenes.length,'制作分镜遗漏已采用阶段');
      output.scenes=output.scenes.map((scene,index)=>({...scene,heading:scenes[index].heading,source_ids:[...scenes[index].source_ids],action:scenes[index].action}));
      output.notes=[...new Set([...(output.notes||[]),...references.warnings])];
    }catch(error){
      const detail=error instanceof Error?error.message:String(error);
      runtime.store.put('frame-content-candidate',receiptId,{projectId:project.id,kind:'stage-shots',raw,createdAt,error:detail});
      throw new Error(`制作分镜无法保存：${detail}。已采用分场保留，可重新生成制作方案。`,{cause:error});
    }
    const latest=current(),fresh=stageShotPreparation(latest);
    ensure(fresh?.candidate.id===candidate.id&&fresh.signature===signature&&frameHash(fresh.candidate)===frameHash(candidate)&&frameHash(latest.shots)===frameHash(project.shots),'制作分镜期间采用的分场或镜头已变化，结果未覆盖当前选择');
    const selection=fresh.candidate;
    selection.output=output;
    selection.stageShotTimingSignature=signature;
    selection.settings={...selection.settings,targetDurationSec:pacing.target_duration_sec,durationSource:fresh.durationSource,density:pacing.density,pacing:pacing.pacing};
    applyBreakdown(runtime,latest,selection);
  });
}

/** All changes flow through the host's project repository. No browser database or second image queue. */
export async function handleFrameContentAction(action: string, input: Record<string, unknown>, runtime: FrameContentPort,options:{reuseIfCurrent?:boolean}={}): Promise<unknown | typeof UNHANDLED> {
  if (!action.startsWith('frame.script.') && !action.startsWith('frame.asset.')) return UNHANDLED;
  const project = runtime.getProject(input.projectId) as FrameProject;
  ensure(!project.archivedAt, '请先恢复项目'); const state = frame(project);
  if(action==='frame.script.breakdown'&&input.expectedText!==undefined)ensure(input.expectedText===project.script,'剧本已更新，未启动分场生成，请重新核对正文');
  if (action === 'frame.asset.plan' && runtime.assetOf(project, input.assetId).purpose === 'atmosphere')
    return (await prepareFrameAtmosphere(frameAtmospherePort(runtime), input, String(input.assetId))).project;
  switch (action) {
    case 'frame.script.settings': {
      ensure(input.scope === 'script' || input.scope === 'breakdown', '创作设置范围无效');
      ensure(input.settings && typeof input.settings === 'object' && !Array.isArray(input.settings), '创作设置无效');
      return configuredProject(runtime,project,{...input.settings as ContentRecord,creative:input.creative,notes:input.notes,idea:input.idea},input.scope);
    }
    case 'frame.script.save': {
      if (input.expectedText !== undefined) ensure(input.expectedText === project.script, '剧本已在其他位置更新，请刷新后核对；未覆盖现有正文');
      return addSource(runtime, project, input.text, typeof input.title === 'string' ? text(input.title, '标题', 120) : undefined);
    }
    case 'frame.script.import': {
      const expected = project.script;
      const result = await readScriptFile(input.path);
      const latest = runtime.getProject(project.id) as FrameProject; ensure(latest.script === expected && !latest.archivedAt, '导入期间剧本已变化，请重新导入');
      return addSource(runtime, latest, result.text, path.parse(result.name).name);
    }
    case 'frame.script.breakdown': return withProjectWork(runtime, configuredProject(runtime,project,input,'breakdown'),action, async (current,timing) => {
      const script = sourceText(project.script), signature = frameScriptSignature(project);
      ensure(script.trim(),'请先填写或导入剧本');
      const instructions = String(input.instructions || ''); ensure([...instructions].length <= FRAME_PRODUCT_CAPACITY.instructionChars, `拆解要求超过 ${FRAME_PRODUCT_CAPACITY.instructionChars} 字容量，请分批整理；输入未截断`);
      const baseCandidate=input.baseCandidateId?state.breakdownCandidates?.find(item=>item.id===input.baseCandidateId):undefined;
      if(input.baseCandidateId)ensure(baseCandidate,'找不到作为本次修改基础的拆解方案');
      const settings=state.breakdownSettings!;
      const schema=frameStageSheetSchema(settings.count);
      const guidance=await skillResource(runtime,'script-breakdown','references/stage-sheet.md');
      const sourceContext = frameSourceContext(script,[project.title]), units = sourceContext.units;
      const references=await timing.measure('references',0,()=>prepareFrameInputReferences({projectRoot:runtime.projectRoot,resolveAsset:runtime.resolveAsset},project));
      const skillInstructions=await frameSkillApplicationInstructions(runtime,project,'video');
      const previous=baseCandidate?.stageSheet??baseCandidate?.output.scenes.map(({heading,action,source_ids})=>({heading,action,source_ids}));
      const request={title:project.title,source_text:script,notes:instructions,...(previous?{base_breakdown:previous}:{}),variant_count:settings.count,visual_references:references.visualReferences,project_framework:projectFrameworkContext(project.projectFramework),scale_lock:projectScaleGuidance(project.projectFramework),project_framework_version:project.projectFramework?.version};
      const prompt=[guidance,
        `## 本次拆解请求数据\n${JSON.stringify({request,source_segments:sourceContext.body,source_metadata:sourceContext.metadata,style:project.styleGoal,project_skill:skillInstructions,aspect_ratio:project.aspectRatio||'16:9',creation_notes:state.scriptNotes||''})}`,
      ].join('\n\n');
      ensure(prompt.length<=FRAME_PRODUCT_CAPACITY.requestChars,'拆解请求超过 600000 字容量；原稿与原方案均未截断，请分批整理');
      current();
      const raw=await generate(runtime,project,prompt,schema,references.images,'故事分场',{},timing);
      const receiptId=runtime.uid(),createdAt=runtime.timestamp();
      runtime.store.put('frame-content-candidate',receiptId,{projectId:project.id,kind:'breakdown',raw,createdAt});
      current();
      let parsed:ReturnType<typeof readFrameStageSheets>;
      try{parsed=readFrameStageSheets(JSON.parse(raw),units,settings.count);}
      catch(error){
        const detail=error instanceof Error?error.message:String(error);
        runtime.store.put('frame-content-candidate',receiptId,{projectId:project.id,kind:'breakdown',raw,error:detail,createdAt});
        throw new Error(`拆解返回格式无法保存：${detail}。原稿与原始返回已保留，请重试。`,{cause:error});
      }
      const {accepted:variants,rejected}=parsed;
      if(rejected.length)runtime.store.put('frame-content-candidate',receiptId,{projectId:project.id,kind:'breakdown',raw,rejected,createdAt});
      const latest=current();
      runtime.store.put('frame-breakdown-history',runtime.uid(),{projectId:project.id,script,shots:latest.shots,output:{variants},createdAt});
      const title=project.episodeTitle||project.title;
      const candidates:FrameBreakdownCandidate[]=variants.map(stageSheet=>({id:runtime.uid(),title,createdAt,scriptSignature:signature,sourceText:script,
        sourceUnits:units,settings:structuredClone(settings),
        creativeReferenceBasis:frameCreativeReferenceSnapshots(project,references.visualReferences.map(reference=>reference.id)),output:{...frameStageSheetOutput(title,stageSheet),notes:references.warnings},stageSheet,
      }));
      frame(latest).breakdownCandidates=[...(frame(latest).breakdownCandidates||[]),...candidates];
      return runtime.saveProject(latest);
    });
    case 'frame.script.breakdown.remove': {
      const candidate=state.breakdownCandidates?.find(item=>item.id===input.candidateId);ensure(candidate,'找不到拆解方案');
      runtime.store.put('frame-removed-breakdown',runtime.uid(),{projectId:project.id,candidate:structuredClone(candidate),removedAt:runtime.timestamp()});
      state.breakdownCandidates=(state.breakdownCandidates||[]).filter(item=>item.id!==candidate.id);
      if(state.selectedBreakdownId===candidate.id){delete state.selectedBreakdownId;markLegacyShotVideosStale(project);}
      return runtime.saveProject(project);
    }
    case 'frame.script.breakdown.select': {
      const candidate=state.breakdownCandidates?.find(item=>item.id===input.candidateId);ensure(candidate,'找不到拆解候选方案');
      if(input.expectedBreakdownId!==undefined&&(candidate.sourceText!==project.script||(state.selectedBreakdownId??null)!==input.expectedBreakdownId))return project;
      if(candidate.stageSheet&&!candidate.output.shots.length){
        if(project.shots.length)ensureFrameStory(runtime,project);
        project.shots=[];
        state.selectedBreakdownId=candidate.id;
        state.breakdownSettings=structuredClone(candidate.settings);
        if(candidate.creativeReferenceBasis&&state.completedReferenceBasis)state.completedReferenceBasis.scriptReferences=structuredClone(candidate.creativeReferenceBasis);
        markLegacyShotVideosStale(project);
        return runtime.saveProject(project);
      }
      return applyBreakdown(runtime,project,candidate);
    }
    case 'frame.asset.requirements.extract': return withProjectWork(runtime,project,action,async(current,timing)=>{
      const script=sourceText(project.script),{scope,matches}=frameScriptAssetSource(project);
      const simple=state.assetWorkflow==='simple';
      const units=frameSourceUnits(script);
      const schema={
        type:'object',additionalProperties:false,required:['characters'],
        properties:{characters:{type:'array',items:{type:'object',additionalProperties:false,required:['name','description','quote','aliases'],properties:{name:{type:'string'},description:{type:'string'},quote:{type:'string'},aliases:{type:'array',items:{type:'string'}}}}}},
      };
      const prompt=[
        simple?'只从当前完整剧本提取出镜角色，为每个角色提供一段可用于生图的画面描述。':'只从当前完整剧本提取需要在画面中保持稳定视觉身份的角色资产需求。',
        '场景、道具、环境、服装状态和动作不建立资产需求，它们继续留在剧本、分场、镜头与视频提示词中。',
        '同名或称呼相近不能自动认定是同一角色；只有剧本明确指向同一身份时才合并。',
        '每项返回 name、description、quote、aliases。quote 必须逐字来自剧本，能够证明该角色出现；aliases 没有时返回空数组。',
        '只返回 JSON：{"characters":[{"name":"","description":"","quote":"","aliases":[]}]}。',
        `\n当前剧本：\n${script}`,
      ].join('\n');
      const raw=await generate(runtime,project,prompt,schema,[],simple?'剧本角色提取':'角色需求提取',{},timing);
      const latest=current();
      runtime.store.put('frame-content-candidate',runtime.uid(),{projectId:latest.id,kind:'asset-requirements',raw,createdAt:runtime.timestamp()});
      const parsed=JSON.parse(raw) as {characters?:unknown}|null;
      ensure(Array.isArray(parsed?.characters),'角色需求返回格式无效，原始结果已保留');
      if(simple){
        const {accepted,warnings}=readSimpleFrameRoles(parsed.characters,script,latest.assets);
        const latestFrame=frame(latest);
        const warningsChanged=JSON.stringify(latestFrame.characterExtractionWarnings||[])!==JSON.stringify(warnings);
        if(!accepted.length&&!warningsChanged)return latest;
        if(warnings.length)latestFrame.characterExtractionWarnings=warnings;
        else delete latestFrame.characterExtractionWarnings;
        for(const {name,description,aliases} of accepted)latest.assets.push({
          id:runtime.uid(),kind:'character',name,description,prompt:description,revisions:[],purpose:'identity',...(aliases.length?{aliases}:{}),
        });
        return runtime.saveProject(latest);
      }
      latest.assetLibrary ||= {schemaVersion:1,requirements:[],matches:[],operations:[]};
      const previous=latest.assetLibrary.requirements.filter(item=>item.kind==='character'&&item.evidence.projectId===latest.id&&matches(item.evidence.storyId));
      const names=new Set<string>();
      const extracted:NonNullable<typeof latest.assetLibrary.requirements>=[];
      for(const value of parsed.characters){
        ensure(value&&typeof value==='object'&&!Array.isArray(value),'角色需求项格式无效');
        const item=value as Record<string,unknown>;
        const name=text(item.name,'角色名称',120),description=text(item.description,'角色说明',FRAME_SCRIPT_MAX_CHARS),quote=text(item.quote,'剧本依据',FRAME_SCRIPT_MAX_CHARS);
        ensure(script.includes(quote),`角色「${name}」的剧本依据不在当前正文中`);
        ensure(!names.has(name),`角色「${name}」重复出现，请明确是否为同一身份`);
        names.add(name);
        const aliases=Array.isArray(item.aliases)?[...new Set(item.aliases.flatMap(alias=>typeof alias==='string'&&alias.trim()?[alias.trim()]:[]))]:[];
        const matchingIds=new Set([name,...aliases]);
        const candidateSubjectIds=latest.assets.filter(asset=>asset.kind==='character'&&!asset.parentAssetId&&!asset.library?.mergedIntoId&&[asset.name,...(asset.aliases||[])].some(alias=>matchingIds.has(alias))).map(asset=>asset.id);
        const sourceIds=units.filter(unit=>quote.includes(unit.text)||unit.text.includes(quote)).map(unit=>unit.id);
        const prior=previous.find(requirement=>requirement.name===name&&requirement.evidence.quote===quote);
        extracted.push({
          id:prior?.id||`${scope}:script:char:${frameHash([latest.id,name,quote]).slice(0,20)}`,
          kind:'character',name,traits:{},status:prior?.status||'pending',
          candidateSubjectIds:[...new Set([...(prior?.candidateSubjectIds||[]),...candidateSubjectIds])],
          evidence:{projectId:latest.id,storyId:scope,sourceIds:sourceIds.length?sourceIds:units.slice(0,1).map(unit=>unit.id),quote,rationale:`来自剧本角色提取：${description}；分场尚未生成时也可先准备角色母图，场景和道具不建立资产。`},
        });
      }
      ensure(extracted.length,'剧本中没有识别到角色；可在资产页手动新建角色');
      latest.assetLibrary.requirements=[
        ...latest.assetLibrary.requirements.filter(requirement=>!previous.includes(requirement)),
        ...extracted,
      ];
      return runtime.saveProject(latest);
    });
    case 'frame.asset.create': {
      const kind = input.kind; ensure(kind === 'character', '资产只支持角色；场景与道具保留在分场和镜头中');
      const name = text(input.name, '资产名称', 120), description = assetInputText(input.description || input.prompt || '', '资产描述');
      ensure(input.parentAssetId===undefined&&(input.purpose===undefined||input.purpose==='identity'),'角色资产用途无效，请在原角色卡中新增图片版本');
      const asset: ProductionAsset = {id: runtime.uid(), kind, name, description, prompt: assetInputText(input.prompt || description, '资产提示词'), revisions: [], purpose:'identity'};
      project.assets.push(asset); markLegacyShotVideosStale(project); return runtime.saveProject(project);
    }
    case 'frame.asset.remove': {
      const rootIds=groupProjectIds(runtime.store,project.id);
      const currentProject=runtime.getProject(project.id) as FrameProject;
      const target=runtime.assetOf(currentProject,input.assetId);
      const removeIds=new Set<string>();
      const pendingAssets=[target.id];
      while(pendingAssets.length){
        const id=pendingAssets.shift()!;
        if(removeIds.has(id))continue;
        removeIds.add(id);
        for(const asset of currentProject.assets)if(asset.parentAssetId===id&&!removeIds.has(asset.id))pendingAssets.push(asset.id);
      }
      const removedAssets=[...new Map(rootIds.flatMap(id=>(runtime.getProject(id) as FrameProject).assets.filter(asset=>removeIds.has(asset.id)).map(asset=>[asset.id,asset] as const))).values()];
      runtime.store.transaction(()=>{
        for(const asset of removedAssets)runtime.store.put('frame-removed-asset',runtime.uid(),{projectId:rootIds[0],removedFromProjectId:project.id,asset:structuredClone(asset),removedAt:runtime.timestamp()});
        for(const id of rootIds){
          const episode=runtime.getProject(id) as FrameProject;
          episode.assets=episode.assets.filter(asset=>!removeIds.has(asset.id));
          clearMissingFrameAssetSubjects(episode);
          for(const shot of episode.shots){
            const assetIds=removeDeletedAssetIds(shot.assetIds,removeIds);
            if(frameHash(assetIds)===frameHash(shot.assetIds))continue;
            shot.assetIds=assetIds;shot.stale=true;
          }
          for(const removedId of removeIds)delete episode.frame?.assetReferences?.[removedId];
          if(episode.frame?.routePlanning){
            for(const settings of Object.values(episode.frame.routePlanning))if(settings)settings.referenceAssetIds=removeDeletedAssetIds(settings.referenceAssetIds,removeIds);
          }
          for(const program of episode.frame?.programs||[]){
            if(episode.frame?.selectedProgramId!==program.id)continue;
            const remapped=removeProgramAssetReferences(program,removeIds);
            if(!remapped.programChanged)continue;
            program.dependencySignature=frameProgramDependencySignature(episode,program);
            program.inputSignature=frameProgramInputSignature(episode)||program.inputSignature;
          }
          runtime.saveProject(episode);
        }
      });
      runtime.options.emit();return runtime.getProject(project.id);
    }
    case 'frame.asset.plan': return withAssetWork(runtime, project, input, async (current,timing) => {
      const asset = runtime.assetOf(project, input.assetId);
      ensure(asset.kind==='character','场景和道具资产已移除；请在剧本、分场与镜头中描述场景和道具');
      const simple=state.assetWorkflow==='simple';
      const assetMethodGuidance=simple?'':await assetMethodInstructions(runtime,project);
      inheritProjectCreativeReferences(project,asset);
      const settings=state.assetReferences?.[asset.id];
      const skill = 'character-assets';
      const schema = JSON.parse(await skillResource(runtime, skill, 'assets/output.schema.json'));
      const plannedLayout=asset.frameLayout;
      ensure(asset.purpose!=='expression'&&asset.purpose!=='action','独立表情和动作资产已移除');
      const mode = 'identity';
      const guidance = [assetMethodGuidance,...(await Promise.all([
        skillResource(runtime, skill, 'SKILL.md'),
        skillResource(runtime, skill, `references/${mode}.md`),
      ]))].join('\n\n');
      const stageGuidance=await skillResource(runtime,'asset-stage','SKILL.md');
      const guidanceHash=await promptGuidanceHash(runtime.options.resourcesDir,'image');
      await validateFrameAssetBasis(runtime,project,asset);
      const referenceChoices=frameAssetReferenceChoices(project,asset);
      const referenceIds = referenceChoices.map(reference=>reference.assetId);
      const uploads:Array<{image:string;reference:{id:string;name:string;kind:string;purpose:string}}>=[];
      const explicitReference=typeof input.baseCreativeReferenceId==='string'?input.baseCreativeReferenceId:'';
      if(explicitReference)ensure(settings?.creativeReferenceIds?.includes(explicitReference),'所选参考图不属于当前资产');
      const creativeReferenceIds=explicitReference?[explicitReference]:settings?.creativeReferenceIds||[];
      ensure(creativeReferenceIds.length<=FRAME_PRODUCT_CAPACITY.referenceSelectionItems,`同一资产最多关联 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张上传参考图`);
      for(const id of creativeReferenceIds){
        const reference=project.frame?.creativeReferences?.find(item=>item.id===id);
        ensure(reference,`找不到上传参考图 ${id}`);
        const image=(await runtime.resolveAsset(project.id,reference.imagePath)).filename;
        uploads.push({image,reference:{
          id:reference.id,
          name:reference.name,
          kind:reference.type,
          purpose:`当前资产专用上传参考图。${reference.designMode==='preserve'?'保持参考图原貌':'结合当前剧情重新设计'}。${reference.note}`,
          ...(reference.designMode?{designMode:reference.designMode}:{}),
        }});
      }
      const requestedRevision=typeof input.revisionId==='string'?asset.revisions.find(item=>item.id===input.revisionId):undefined;
      if(input.revisionId!==undefined)ensure(requestedRevision,'所选图片版本已不存在，请重新选择');
      if(input.useRevisionAsBase===true)ensure(requestedRevision,'请选择用于编写提示词的图片版本');
      const ownRevision=assetPlanBaseRevision(asset,input);
      const base=ownRevision?{image:(await runtime.resolveAsset(project.id,ownRevision.imagePath)).filename,reference:{
          id:asset.id,
          name:asset.name,
          kind:asset.kind,
          purpose:requestedRevision?`本次明确选定的图片版本 ${requestedRevision.number}，以此版本为修改基线。`:'当前资产已上传或已采用的身份参考。',
      }}:undefined;
      const preparedReferences=await Promise.all(referenceChoices.map(async choice=>{
        const reference = runtime.assetOf(project, choice.assetId),pinned=choice.pinnedRevisionId,revision=reference.revisions.find(item=>item.id===choice.revisionId);
        ensure(revision,pinned?`参考资产「${reference.name}」固定的版本已不存在`:`参考资产「${reference.name}」尚未采用图片`);
        return {revisionId:revision.id,image:(await runtime.resolveAsset(project.id, revision.imagePath)).filename,reference:{id: reference.id, name: reference.name, kind:reference.kind, purpose: `已保存参考资产说明：${reference.description}`}};
      }));
      const ordered=frameAssetInputOrder(base,uploads,preparedReferences,!!requestedRevision);
      const images=ordered.map(item=>item.image),references=ordered.map(item=>item.reference);
      const uniqueImages=[...new Set(images)];
      const imageHashes=await Promise.all(uniqueImages.map(async filename=>promptHash(await fs.readFile(filename))));
      const baseAuthority=explicitReference?{
        kind:'reference' as const,id:explicitReference,policy:'selected_base_visible_structure_is_authoritative' as const,
      }:requestedRevision&&input.useRevisionAsBase===true?{
        kind:'revision' as const,id:asset.id,revisionId:requestedRevision.id,revisionNumber:requestedRevision.number,policy:'selected_base_visible_structure_is_authoritative' as const,
      }:undefined;
      const referenceBasis=await promptReferenceFingerprint(uniqueImages,referenceIds,[...(ownRevision?[ownRevision.id]:[]),...preparedReferences.map(item=>item.revisionId)],creativeReferenceIds,String(input.notes??settings?.notes??''),frameCreativeReferenceSnapshots(project,creativeReferenceIds));
      const skillInstructions=await frameSkillApplicationInstructions(runtime, project, asset.kind);
      const request = {
        ...frameAssetPromptContext(project,asset,project.id,references.map((reference,index)=>({...reference,image:uniqueImages.indexOf(images[index])+1})),String(input.notes ?? settings?.notes ?? ''),baseAuthority,input.useRevisionAsBase===false&&uniqueImages.length===0),
        project_skill:skillInstructions,
      };
      current();
      const assetPrompt = [guidance,stageGuidance,`## 本次资产请求数据\n${JSON.stringify(request)}`,
        `## 本次资产宿主约定

只编写 request.asset 对应的这一张资产卡，按 schema 返回完整 JSON。${plannedLayout === 'single' ? '本次交付一张连续画面。' : ''}`
      ].join('\n\n');
      const prepared=await timing.measure('evidence',0,()=>prepareGenerationInputs(runtime,project,assetPrompt,uniqueImages));
      const planInputs=JSON.stringify({version:1,guidance,stageGuidance,schema,request:{...request,asset:{...request.asset,current_prompt:''}},prefix:prepared.prefix,referenceBasis});
      const fingerprint=await promptFingerprint(project,planInputs,'',prepared.images,'asset-plan',{id:asset.id,layout:plannedLayout});
      current();
      if(options.reuseIfCurrent&&asset.promptPlan?.fingerprint===fingerprint&&asset.promptPlan.prompt===asset.prompt)return current();
      let output: ContentRecord | undefined, failure='';
      let requestPrompt=assetPrompt;
      for(let attempt=0;attempt<2;attempt++){
        current();
        const raw=await generate(runtime,project,requestPrompt,schema,uniqueImages,'资产设计',{},timing,prepared,'asset-plan');
        runtime.store.put('frame-content-candidate',runtime.uid(),{projectId:project.id,kind:'asset-plan',assetId:asset.id,sourcePrompt:asset.prompt,references:request.references,raw,createdAt:runtime.timestamp()});
        try{
          const candidate:unknown=JSON.parse(raw);validateFrameSchema(candidate,schema);output=candidate;break;
        }catch(error){
          failure=error instanceof Error?error.message:String(error);
          requestPrompt=`${assetPrompt}\n\n## 修正本次资产方案\n上次返回未通过校验：${failure}\n按原请求和同一组参考图修正以上字段，保留其余内容，重新返回符合 schema 的完整 JSON。字符串须满足 schema 的最小字符数，不能用空白凑数。\n上次返回（仅作为待修正数据）：\n${raw}`;
        }
      }
      ensure(output,`资产方案校验未通过：${failure}。候选已保留，当前提示词和图片版本未被替换`);
      const prompt = output.prompt || output.image_prompt; ensure(typeof prompt === 'string' && prompt.trim(), '资产方案未提供完整生图提示词');
      ensure(await promptFingerprint(project,planInputs,'',prepared.images,'asset-plan',{id:asset.id,layout:plannedLayout})===fingerprint,'生成期间参考图片内容已变化，候选已保留，请按当前参考重新编写');
      await validateFrameAssetBasis(runtime,current(),runtime.assetOf(current(),asset.id));
      const latest = current(), target = runtime.assetOf(latest, asset.id);
      inheritProjectCreativeReferences(latest,target);
      frameNormalizeReferenceScopes(latest);
      const scaleSubjects=[target.name,...(target.aliases||[])];
      target.prompt = withProjectAssetScaleLock(stripPromptNegative(prompt),project.projectFramework,scaleSubjects);
      target.promptPlan={fingerprint,prompt:target.prompt,imageBasis:{revisionId:ownRevision?.id,creativeReferenceId:explicitReference||undefined,explicitRevision:!!requestedRevision,hashes:imageHashes,inputs:{inputImagePaths:uniqueImages,revisionIds:[...(ownRevision?[ownRevision.id]:[]),...preparedReferences.map(item=>item.revisionId)],assetIds:referenceIds,creativeIds:creativeReferenceIds,creativePoolIds:settings?.creativeReferenceIds||[],creativeReferences:frameCreativeReferenceSnapshots(project,settings?.creativeReferenceIds||[]),notes:settings?.notes||''}}};
      delete target.promptCompilation;
      if(project.skillSnapshotPath&&await promptGuidanceHash(runtime.options.resourcesDir,'image')===guidanceHash) target.promptCompilation={fingerprint:await promptFingerprint(project,request.project_skill,withProjectAssetScaleLock(withOriginalityBoundary(`${target.prompt}\n${settings?.notes || ''}\n`,target.kind),project.projectFramework,scaleSubjects),uniqueImages,'image',promptTarget(target)),prompt:target.prompt,guidanceHash};
      const fresh=current(),freshTarget=runtime.assetOf(fresh,asset.id);
      if(!simple){
        ensure(!fresh.assetMethodSnapshot||fresh.assetMethodSnapshot.hash===project.assetMethodSnapshot?.hash,'资产方法已变化，方案候选保留，请按当前方法重新编写');
        fresh.assetMethodSnapshot??=project.assetMethodSnapshot;
      }
      inheritProjectCreativeReferences(fresh,freshTarget);
      freshTarget.prompt=target.prompt;
      freshTarget.promptPlan=target.promptPlan;
      if(target.promptCompilation)freshTarget.promptCompilation=target.promptCompilation;
      else delete freshTarget.promptCompilation;
      markLegacyShotVideosStale(fresh); return runtime.saveProject(fresh);
    });
    case 'frame.asset.updateReferences': {
      const asset = runtime.assetOf(project, input.assetId);
      frameNormalizeReferenceScopes(project);
      ensure(!runtime.busyScopes?.has(frameAssetWorkScope(project.id,asset.id)), '这张资产正在编写方案，请等待完成后再修改参考');
      ensure(Array.isArray(input.referenceAssetIds) && input.referenceAssetIds.length <= FRAME_PRODUCT_CAPACITY.referenceSelectionItems, `参考资产最多 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 项`);
      const ids = [...new Set(input.referenceAssetIds.map(value => text(value, '参考资产', 100)))];
      for (const id of ids) {ensure(id !== asset.id, '资产不能将自身作为额外参考'); runtime.assetOf(project, id);}
      const previous=state.assetReferences?.[asset.id];
      const rawAssetRevisionIds=input.assetRevisionIds;
      ensure(rawAssetRevisionIds===undefined||rawAssetRevisionIds&&typeof rawAssetRevisionIds==='object'&&!Array.isArray(rawAssetRevisionIds),'参考资产版本格式无效');
      const requestedAssetRevisionIds=(rawAssetRevisionIds||{}) as Record<string,unknown>;
      const assetRevisionIds:Record<string,string>={};
      for(const id of ids){
        const reference=runtime.assetOf(project,id);
        const requested=requestedAssetRevisionIds[id];
        ensure(requested===undefined||typeof requested==='string','参考资产版本格式无效');
        const revisionId=frameAssetDependencyRevision(reference,(requested||previous?.assetRevisionIds?.[id]) as string|undefined)?.id;
        ensure(revisionId&&reference.revisions.some(revision=>revision.id===revisionId),`参考资产「${reference.name}」缺少可用版本`);
        assetRevisionIds[id]=revisionId;
      }
      const rawCreativeReferenceIds=input.creativeReferenceIds;
      ensure(rawCreativeReferenceIds===undefined||Array.isArray(rawCreativeReferenceIds),'上传参考图列表格式无效');
      const creativeReferenceIds=rawCreativeReferenceIds===undefined
        ? previous?.creativeReferenceIds
        : [...new Set(rawCreativeReferenceIds.map(value=>text(value,'上传参考图',100)))];
      if(creativeReferenceIds){
        ensure(creativeReferenceIds.length<=FRAME_PRODUCT_CAPACITY.referenceSelectionItems,`同一资产最多关联 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张上传参考图`);
        const known=new Set((state.creativeReferences||[]).map(item=>item.id));
        for(const id of creativeReferenceIds)ensure(known.has(id),`找不到上传参考图 ${id}`);
      }
      const excludedProjectCreativeReferenceIds=rawCreativeReferenceIds===undefined
        ? previous?.excludedProjectCreativeReferenceIds||[]
        : frameProjectCreativeReferences(project).map(reference=>reference.id).filter(id=>!creativeReferenceIds?.includes(id));
      for(const id of previous?.creativeReferenceIds||[]){
        const reference=state.creativeReferences?.find(item=>item.id===id);
        if(reference?.scope==='asset'&&!reference.ownerAssetId)reference.ownerAssetId=asset.id;
      }
      const nextReferences = {
        assetIds: ids,
        notes: assetInputText(input.notes ?? previous?.notes ?? '', '资产参考要求'),
        creativeReferenceIds:creativeReferenceIds||[],
        excludedProjectCreativeReferenceIds,
        ...(Object.keys(assetRevisionIds).length?{assetRevisionIds}:{}),
      };
      if(JSON.stringify({assetIds:previous?.assetIds||[],notes:previous?.notes||'',creativeReferenceIds:previous?.creativeReferenceIds||[],excludedProjectCreativeReferenceIds:previous?.excludedProjectCreativeReferenceIds||[],...(previous?.assetRevisionIds&&Object.keys(previous.assetRevisionIds).length?{assetRevisionIds:previous.assetRevisionIds}:{})})===JSON.stringify(nextReferences))return project;
      if(rawCreativeReferenceIds!==undefined){
        const selected=new Set(nextReferences.creativeReferenceIds);
        const updatedAt=runtime.timestamp?.()||'';
        for(const id of new Set([...(previous?.creativeReferenceIds||[]),...nextReferences.creativeReferenceIds])){
          const reference=state.creativeReferences?.find(item=>item.id===id);
          if(!reference)continue;
          if(selected.has(id))rememberFrameReferenceAssetUsage(project,reference,[asset.id],updatedAt);
          else forgetFrameReferenceAssetUsage(project,reference,asset.id,updatedAt);
        }
      }
      const projectReferenceIds=new Set([...frameProjectCreativeReferences(project).map(reference=>reference.id),...(state.completedReferenceBasis?.scriptReferences.map(reference=>reference.id)||[])]);
      const changedCreativeIds=[...(previous?.creativeReferenceIds||[]),...nextReferences.creativeReferenceIds].filter(id=>(previous?.creativeReferenceIds||[]).includes(id)!==nextReferences.creativeReferenceIds.includes(id));
      const onlyProjectReferences=JSON.stringify(previous?.assetIds||[])===JSON.stringify(nextReferences.assetIds)
        &&JSON.stringify(previous?.assetRevisionIds||{})===JSON.stringify(nextReferences.assetRevisionIds||{})&&(previous?.notes||'')===nextReferences.notes
        &&changedCreativeIds.every(id=>projectReferenceIds.has(id));
      if(onlyProjectReferences)retainFrameCompletedReferenceBasis(project);
      delete asset.promptCompilation;
      state.assetReferences ||= {};
      if(!onlyProjectReferences&&state.completedReferenceBasis)delete state.completedReferenceBasis.assets[asset.id];
      state.assetReferences[asset.id] = nextReferences;
      if(!onlyProjectReferences)markLegacyShotVideosStale(project); return runtime.saveProject(project);
    }
    default: return UNHANDLED;
  }
}
