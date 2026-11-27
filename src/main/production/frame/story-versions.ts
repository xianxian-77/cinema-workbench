import type {ProductionProject,ProductionShot} from '../../../shared/production-types';
import type {FrameStoryCaptureInput,FrameStoryMapping,FrameStoryMappingInput,FrameStoryVersion,FrameStoryWorkspace} from '../../../shared/frame-story';
import type {FrameVideoProgram} from '../../../shared/frame-types';
import {ensure} from '../../core/files';
import {frameHash} from './hash';
import {frameSourceUnits} from './content-validation';
import {needsFrameStageShots} from './content';
import {frameStageSheetOutput} from './stage-sheet';
import {frameBreakdownAvailable,frameScriptSignature,frameSelectedStageBreakdown} from './state';
import {frameStoryFingerprint,frameStoryValid} from './story-source';
import {compareFrameStories} from './story-differences';
import {inheritFrameStoryAssetMatch} from './story-asset-reuse';
import {frameCreativeReferenceSnapshots,frameProjectCreativeReferences} from '../../../shared/frame-references';
export {frameProgramSourceProject,frameStoryProject,frameStoryValid} from './story-source';

export interface FrameStoryRuntime {
  getProject(id:unknown):ProductionProject;
  saveProject(project:ProductionProject):ProductionProject;
  uid():string;
  timestamp():string;
}

function shotContent(shot:ProductionShot) {
  const {id:_id,order:_order,sourceBreakdownShotId:_sourceBreakdownShotId,stale:_stale,reviewState:_reviewState,...content}=shot;
  return content;
}

function initialMappings(previous:FrameStoryVersion,next:FrameStoryVersion):FrameStoryMapping[] {
  const mappings:FrameStoryMapping[]=[];
  for(const shot of previous.shots){
    const corresponding=next.shots.find(item=>item.id===shot.id);
    if(!corresponding)mappings.push({scope:'shot',previousIds:[shot.id],nextIds:[],relation:'unresolved',source:'host',basis:'旧镜头尚未找到明确跨稿对应'});
    else mappings.push({scope:'shot',previousIds:[shot.id],nextIds:[shot.id],relation:frameHash(shotContent(shot))!==frameHash(shotContent(corresponding))?'modified':shot.order!==corresponding.order?'moved':'unchanged',source:'host',basis:'沿用已有稳定镜头标识并逐字段比较实际内容',confirmedAt:next.createdAt});
  }
  for(const shot of next.shots)if(!previous.shots.some(item=>item.id===shot.id))mappings.push({scope:'shot',previousIds:[],nextIds:[shot.id],relation:'unresolved',source:'host',basis:'新镜头的新增、改写或拆并关系待核对'});
  const previousScenes=previous.breakdown?.scenes||[],nextScenes=next.breakdown?.scenes||[];
  for(const scene of previousScenes)mappings.push({scope:'scene',previousIds:[scene.id],nextIds:[],relation:'unresolved',source:'host',basis:'模型场次编号不能证明跨稿身份，需要剧情依据'});
  for(const scene of nextScenes)mappings.push({scope:'scene',previousIds:[],nextIds:[scene.id],relation:'unresolved',source:'host',basis:'新场次待建立跨稿对应'});
  return mappings;
}

export function captureFrameStory(project:ProductionProject,identity:{id:string;createdAt:string},allowStageOnly=false):FrameStoryVersion {
  ensure(project.frame&&!project.archivedAt,'请打开有效项目');
  ensure(project.shots.length||allowStageOnly&&frameSelectedStageBreakdown(project)&&frameBreakdownAvailable(project),'请先采用一份分场方案并准备制作分镜');
  return buildFrameStory(project,identity);
}

function buildFrameStory(project:ProductionProject,identity:{id:string;createdAt:string},stageOnly=false):FrameStoryVersion {
  ensure(project.frame,'请打开有效项目');
  const breakdown=project.frame.breakdownCandidates?.find(item=>item.id===project.frame?.selectedBreakdownId);
  const storyScript=breakdown?.sourceText??project.script;
  const completedBasis=project.frame.completedReferenceBasis;
  const scriptReferenceBasis=completedBasis?.version===1&&completedBasis.projectId===project.id?completedBasis.scriptReferences
    :frameCreativeReferenceSnapshots(project,frameProjectCreativeReferences(project).map(reference=>reference.id));
  const story:FrameStoryVersion={version:1,...identity,projectId:project.id,breakdownCandidateId:project.frame.selectedBreakdownId,
    scriptText:storyScript,scriptSignature:breakdown?.scriptSignature??frameScriptSignature({...project,script:storyScript}),sourceUnits:breakdown?.sourceUnits??frameSourceUnits(storyScript),shots:stageOnly?[]:structuredClone(project.shots),
    ...(breakdown?{breakdown:stageOnly&&breakdown.stageSheet?frameStageSheetOutput(breakdown.title,breakdown.stageSheet):structuredClone(breakdown.output)}:{}),creative:structuredClone({styleGoal:project.styleGoal,aspectRatio:project.aspectRatio,
      projectFramework:project.projectFramework,skillId:project.skillId,skillName:project.skillName,skillVersion:project.skillVersion,skillHash:project.skillHash,
      skillSnapshotPath:project.skillSnapshotPath,skillBindings:project.skillBindings,formatVersionId:project.formatVersionId,canvasSize:project.canvasSize,
      creativeReferences:project.frame.creativeReferences,scriptReferenceBasis,creativeSettings:project.frame.creativeSettings,scriptSettings:project.frame.scriptSettings,scriptNotes:project.frame.scriptNotes}),
    fingerprint:'',mappingRevision:1,mappings:[]};
  story.fingerprint=frameStoryFingerprint(story);
  return story;
}

export function frameStageStoryPreview(project:ProductionProject):FrameStoryVersion|undefined {
  const stage=frameSelectedStageBreakdown(project);
  if(!stage||!frameBreakdownAvailable(project)||!needsFrameStageShots(project))return;
  return buildFrameStory(project,{id:stage.id,createdAt:stage.createdAt},true);
}

export function ensureFrameStory(runtime:Pick<FrameStoryRuntime,'uid'|'timestamp'>,project:ProductionProject):FrameStoryVersion {
  const proposed=captureFrameStory(project,{id:runtime.uid(),createdAt:runtime.timestamp()});
  const selected=project.frame!.storyVersions?.find(story=>story.id===project.frame!.selectedStoryId&&frameStoryValid(story,project.id)&&story.breakdownCandidateId===project.frame!.selectedBreakdownId&&frameHash(story.shots)===frameHash(project.shots));
  if(selected){collectFrameStoryRequirements(runtime,project,selected);return selected;}
  const narrativeContent=(story:FrameStoryVersion)=>frameHash([story.projectId,story.breakdownCandidateId,story.scriptText,story.shots]);
  const existing=project.frame!.storyVersions?.find(story=>frameStoryValid(story,project.id)&&(story.fingerprint===proposed.fingerprint||narrativeContent(story)===narrativeContent(proposed)));
  if(existing){project.frame!.selectedStoryId=existing.id;collectFrameStoryRequirements(runtime,project,existing);return existing;}
  const previous=project.frame!.storyVersions?.find(story=>story.id===project.frame!.selectedStoryId);
  if(previous){proposed.basedOnStoryId=previous.id;proposed.mappings=initialMappings(previous,proposed);}
  (project.frame!.storyVersions||=[]).push(proposed);project.frame!.selectedStoryId=proposed.id;
  collectFrameStoryRequirements(runtime,project,proposed);
  return proposed;
}

function collectFrameStoryRequirements(runtime:Pick<FrameStoryRuntime,'uid'|'timestamp'>,project:ProductionProject,story:FrameStoryVersion):void {
  if(project.frame?.assetWorkflow==='simple'||!project.assetLibrary||!story.breakdown)return;
  const kind='character' as const;
  for(const entity of story.breakdown.characters){
    const id=`${story.id}:${kind}:${entity.id}`;
    if(project.assetLibrary.requirements.some(requirement=>requirement.id===id))continue;
    const unit=story.sourceUnits.find(item=>entity.source_ids.includes(item.id)&&story.scriptText.includes(item.text));
    const names=[entity.name,...(entity.aliases||[])];
    const candidates=project.assets.filter(asset=>asset.kind===kind&&!asset.parentAssetId&&!asset.library?.mergedIntoId&&names.some(name=>asset.name===name||asset.aliases?.includes(name))).map(asset=>asset.id);
    const existing=project.assetLibrary.requirements.find(requirement=>requirement.kind===kind&&requirement.name===entity.name&&requirement.evidence.projectId===project.id&&requirement.evidence.quote===(unit?.text||entity.description));
    if(existing){existing.evidence.storyId=story.id;inheritFrameStoryAssetMatch(project,story,entity,existing,{id:runtime.uid(),createdAt:runtime.timestamp()});continue;}
    const requirement={id,kind,name:entity.name,traits:{},status:'pending' as const,candidateSubjectIds:candidates,
      evidence:{projectId:project.id,storyId:story.id,sourceIds:[entity.id,...entity.source_ids],quote:unit?.text||entity.description,rationale:unit?'来自已采用分场的资产需求；名称仅提供候选，主体与状态仍需剧情匹配和核对':'来自已采用分场的资产描述；没有原文段落引用，未推断原文位置。主体与状态仍需匹配和核对。'}};
    project.assetLibrary.requirements.push(requirement);
    inheritFrameStoryAssetMatch(project,story,entity,requirement,{id:runtime.uid(),createdAt:runtime.timestamp()});
  }
}

export function freezeFrameProgramStory(runtime:Pick<FrameStoryRuntime,'uid'|'timestamp'>,project:ProductionProject,program:FrameVideoProgram):void {
  if(program.storySnapshot)return;
  if(!project.shots.length||!frameBreakdownAvailable(project))return;
  if(!project.frame?.storyVersions?.length)return;
  program.storySnapshot=structuredClone(ensureFrameStory(runtime,project));
}

export function retainFrameProgramStory(project:ProductionProject,program:FrameVideoProgram):void {
  const story=program.storySnapshot;if(!frameStoryValid(story,project.id)||!project.frame)return;
  const same=project.frame.storyVersions?.find(item=>item.fingerprint===story.fingerprint&&frameStoryValid(item,project.id));
  if(same)program.storySnapshot=structuredClone(same);
  else (project.frame.storyVersions||=[]).push(structuredClone(story));
  if(story.scriptText===project.script&&frameHash(story.shots)===frameHash(project.shots))project.frame.selectedStoryId=program.storySnapshot!.id;
}

export function readFrameStories(runtime:Pick<FrameStoryRuntime,'getProject'>,input:{projectId:string}):FrameStoryWorkspace {
  const project=runtime.getProject(input.projectId);
  ensure(project.frame&&!project.archivedAt,'请打开有效项目');
  const stories=project.frame.storyVersions||[];
  const comparisons=stories.flatMap(story=>{
    const previous=stories.find(item=>item.id===story.basedOnStoryId);
    return frameStoryValid(story,project.id)&&frameStoryValid(previous,project.id)?[compareFrameStories(previous,story)]:[];
  });
  const preview=frameStageStoryPreview(project);
  return {stories:preview?[...stories,preview]:stories,comparisons,selectedStoryId:preview?.id??project.frame.selectedStoryId,currentScriptSignature:frameScriptSignature(project),currentStatus:!frameBreakdownAvailable(project)?'awaiting-breakdown':'complete'};
}

export function saveFrameStory(runtime:FrameStoryRuntime,input:FrameStoryCaptureInput):FrameStoryWorkspace {
  const project=runtime.getProject(input.projectId);
  ensure(input.expectedScriptSignature===frameScriptSignature(project),'剧本来源已变化，请刷新后保存故事版本');
  ensureFrameStory(runtime,project);runtime.saveProject(project);
  return readFrameStories(runtime,input);
}

function validateMappings(previous:FrameStoryVersion,next:FrameStoryVersion,mappings:FrameStoryMapping[],now:string):FrameStoryMapping[] {
  ensure(Array.isArray(mappings),'请提供场次和镜头对应');
  const seenPrevious=new Set<string>(),seenNext=new Set<string>();
  const validated=mappings.map(mapping=>{
    ensure(mapping.scope==='scene'||mapping.scope==='shot','对应范围无效');
    const sourceIds=mapping.scope==='shot'?previous.shots.map(shot=>shot.id):(previous.breakdown?.scenes||[]).map(scene=>scene.id);
    const nextIds=mapping.scope==='shot'?next.shots.map(shot=>shot.id):(next.breakdown?.scenes||[]).map(scene=>scene.id);
    ensure(Array.isArray(mapping.previousIds)&&Array.isArray(mapping.nextIds)&&mapping.previousIds.length+mapping.nextIds.length>0,'对应关系不能为空');
    for(const id of mapping.previousIds){ensure(sourceIds.includes(id)&&!seenPrevious.has(mapping.scope+':'+id),'旧故事标识不存在或重复对应');seenPrevious.add(mapping.scope+':'+id);}
    for(const id of mapping.nextIds){ensure(nextIds.includes(id)&&!seenNext.has(mapping.scope+':'+id),'新故事标识不存在或重复对应');seenNext.add(mapping.scope+':'+id);}
    ensure(typeof mapping.basis==='string'&&!!mapping.basis.trim(),'请提供对应的剧情依据');
    const before=mapping.previousIds.length,after=mapping.nextIds.length;
    ensure(mapping.relation==='unresolved'||mapping.relation==='added'&&before===0&&after===1||mapping.relation==='removed'&&before===1&&after===0||mapping.relation==='split'&&before===1&&after>1||mapping.relation==='merged'&&before>1&&after===1||['unchanged','modified','moved'].includes(mapping.relation)&&before===1&&after===1,'对应关系数量与变更类型不一致');
    return {...structuredClone(mapping),source:'human',...(mapping.relation==='unresolved'?{confirmedAt:undefined}:{confirmedAt:now})};
  }) as FrameStoryMapping[];
  for(const scope of ['scene','shot'] as const){
    const before=scope==='shot'?previous.shots:previous.breakdown?.scenes||[],after=scope==='shot'?next.shots:next.breakdown?.scenes||[];
    for(const item of before)if(!seenPrevious.has(scope+':'+item.id))validated.push({scope,previousIds:[item.id],nextIds:[],relation:'unresolved',source:'host',basis:'旧故事未覆盖的对应关系仍待核对'});
    for(const item of after)if(!seenNext.has(scope+':'+item.id))validated.push({scope,previousIds:[],nextIds:[item.id],relation:'unresolved',source:'host',basis:'新故事未覆盖的对应关系仍待核对'});
  }
  return validated;
}

export function saveFrameStoryMappings(runtime:FrameStoryRuntime,input:FrameStoryMappingInput):FrameStoryWorkspace {
  const project=runtime.getProject(input.projectId),story=project.frame?.storyVersions?.find(item=>item.id===input.storyId);
  ensure(frameStoryValid(story,project.id),'找不到完整故事版本');
  ensure(story.mappingRevision===input.expectedMappingRevision,'故事对应已变化，请刷新后保存，原草稿保留');
  const previous=project.frame!.storyVersions!.find(item=>item.id===story.basedOnStoryId);
  ensure(frameStoryValid(previous,project.id),'此故事没有可核对的上一版本');
  story.mappings=validateMappings(previous,story,input.mappings,runtime.timestamp());story.mappingRevision++;
  runtime.saveProject(project);return readFrameStories(runtime,input);
}
