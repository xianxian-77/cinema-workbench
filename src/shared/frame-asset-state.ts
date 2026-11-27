import type {AssetRevision,ProductionAsset,ProductionProject} from './production-types';
import {frameCreativeReferenceSnapshots} from './frame-references';
import {frameCompletedAssetReferenceProject} from './frame-reference-basis';
import type {FrameAssetEvidence,FrameAssetRequirement} from './frame-asset-library';

export function isScriptAssetEvidence(evidence: Pick<FrameAssetEvidence,'storyId'>): boolean {
  return evidence.storyId.startsWith('script:');
}

export function isFormerBreakdownAssetRequirement(requirement: FrameAssetRequirement): boolean {
  return requirement.kind !== 'character' && requirement.id.startsWith(`${requirement.evidence.storyId}:${requirement.kind}:`);
}

export function frameAssetInEpisode(project: Pick<ProductionProject, 'id'>, asset: ProductionAsset): boolean {
  if (asset.purpose === 'expression' || asset.purpose === 'action') return false;
  return asset.purpose !== 'atmosphere' || asset.sourceEpisodeId === project.id;
}

export function framePlanningCharacter(asset:ProductionAsset):boolean {
  return asset.kind==='character'&&frameRepresentativeAsset(asset)&&asset.library?.role!=='variant'&&!asset.library?.mergedIntoId;
}

export function frameUniqueSourceAssetIds(project:Pick<ProductionProject,'assets'>,ids:string[]):string[] {
  const seen=new Set<string>();
  return ids.filter(id=>{
    const asset=project.assets.find(item=>item.id===id);
    const key=asset?.sourceKey?`source:${asset.sourceKey}`:`id:${id}`;
    if(seen.has(key))return false;
    seen.add(key);
    return true;
  });
}

export function frameSourceAssetChoices(assets:ProductionAsset[],preferredIds:string[]=[]):ProductionAsset[] {
  const preferred=preferredIds.map(id=>assets.find(asset=>asset.id===id)).filter((asset):asset is ProductionAsset=>!!asset);
  const seen=new Set<string>();
  return [...preferred,...assets].filter(asset=>{
    const key=asset.sourceKey?`source:${asset.sourceKey}`:`id:${asset.id}`;
    if(seen.has(key))return false;
    seen.add(key);
    return true;
  });
}

export function frameAssetOptional(asset: ProductionAsset): boolean {
  return asset.purpose === 'atmosphere';
}

export function frameRepresentativeAsset(asset: ProductionAsset): boolean {
  return !['atmosphere','expression','action'].includes(asset.purpose||'') && !asset.parentAssetId;
}

export interface FrameStoryPlanningReference {assetId:string;revisionId?:string;}

function planningShotSource(shot:ProductionProject['shots'][number]) {
  const {stale:_stale,videoPath:_videoPath,adoptedTaskId:_adoptedTaskId,draftTaskId:_draftTaskId,promptVersion:_promptVersion,promptCompilation:_promptCompilation,reviewState:_reviewState,sourceFrameIds:_sourceFrameIds,...source}=shot;
  return Object.fromEntries(Object.entries(source).sort(([left],[right])=>left.localeCompare(right)));
}

function currentPlanningStory(project:ProductionProject) {
  const story=project.frame?.storyVersions?.find(item=>item.id===project.frame?.selectedStoryId);
  if(!story||JSON.stringify(story.shots.map(planningShotSource))!==JSON.stringify(project.shots.map(planningShotSource)))return undefined;
  if(story.breakdownCandidateId&&project.frame?.selectedBreakdownId&&story.breakdownCandidateId!==project.frame.selectedBreakdownId)return undefined;
  return story;
}

/** Current story usage is separate from the persistent project asset library. */
export function frameStoryPlanningRequirements(project:ProductionProject,shotIds?:string[]):FrameAssetRequirement[]|undefined {
  if(project.frame?.assetWorkflow==='simple'||!project.assetLibrary||!project.frame?.selectedStoryId)return undefined;
  const story=currentPlanningStory(project);
  if(!story)return [];
  if(!story.breakdown&&!project.assetLibrary.requirements.some(item=>item.evidence.projectId===project.id&&item.evidence.storyId===story.id)&&project.shots.some(shot=>shot.assetIds?.length))return undefined;
  const breakdown=story.breakdown;
  const used={character:new Set<string>(),scene:new Set<string>(),prop:new Set<string>()};
  const shots=shotIds?project.shots.filter(shot=>shotIds.includes(shot.id)):project.shots;
  const sourceIds=new Set(shots.map(shot=>shot.id));
  for(const shot of shots){
    const source=breakdown?.shots.find(item=>item.id===shot.sourceBreakdownShotId);
    if(!source)continue;
    sourceIds.add(source.id);sourceIds.add(source.scene_id);for(const id of source.source_ids)sourceIds.add(id);
    const scene=breakdown?.scenes.find(item=>item.id===source.scene_id);
    for(const id of source.character_ids??scene?.character_ids??[])used.character.add(id);
    for(const id of source.prop_ids??scene?.prop_ids??[])used.prop.add(id);
    const location=source.location_id===undefined?scene?.location_id:source.location_id;
    if(location)used.scene.add(location);
  }
  return project.assetLibrary.requirements.filter(requirement=>{
    if(requirement.kind!=='character')return false;
    if(requirement.evidence.projectId!==project.id||requirement.evidence.storyId!==story.id)return false;
    const entities=breakdown?.[requirement.kind==='character'?'characters':requirement.kind==='scene'?'locations':'props']||[];
    const entity=entities.find(item=>requirement.evidence.sourceIds.includes(item.id));
    return entity?used[requirement.kind].has(entity.id):requirement.evidence.sourceIds.some(id=>sourceIds.has(id));
  });
}

export function frameStoryPlanningReferences(project:ProductionProject,shotIds?:string[]):FrameStoryPlanningReference[]|undefined {
  const requirements=frameStoryPlanningRequirements(project,shotIds);
  if(requirements===undefined)return undefined;
  const result:FrameStoryPlanningReference[]=[];
  for(const requirement of requirements){
    if(['pending','needs-review'].includes(requirement.status))continue;
    const match=project.assetLibrary!.matches.findLast(item=>item.requirementId===requirement.id);
    const subject=project.assets.find(item=>item.id===match?.subjectId);
    if(!match||!subject||!framePlanningCharacter(subject))continue;
    const revisionId=match.variantId?undefined:match.revisionId;
    if(!revisionId&&!frameAssetAdoptedRevision(subject)?.imagePath)continue;
    if(!result.some(item=>item.assetId===subject.id&&item.revisionId===revisionId))result.push({assetId:subject.id,...(revisionId?{revisionId}:{})});
  }
  return result;
}

export function framePlanningReferenceRevision(project:ProductionProject,asset:ProductionAsset):AssetRevision|undefined {
  const selections=frameStoryPlanningReferences(project)?.filter(item=>item.assetId===asset.id)||[];
  const pinned=[...new Set(selections.flatMap(item=>item.revisionId?[item.revisionId]:[]))];
  if(pinned.length>1)return undefined;
  return pinned.length?asset.revisions.find(item=>item.id===pinned[0]):frameAssetAdoptedRevision(asset);
}

export function framePlanningReferenceUsable(project:ProductionProject,asset:ProductionAsset):boolean {
  return framePlanningCharacter(asset)&&!!framePlanningReferenceRevision(project,asset)?.imagePath;
}

/** Default planning pool follows the approved story usage or legacy shot dependencies. */
export function frameDefaultPlanningReferenceIds(project:ProductionProject):string[] {
  if(project.frame?.assetWorkflow==='simple')return project.assets
    .filter(asset=>framePlanningReferenceUsable(project,asset)).map(asset=>asset.id);
  const storyReferences=frameStoryPlanningReferences(project);
  if(storyReferences!==undefined){
    if(!currentPlanningStory(project))return [];
    return [...new Set(storyReferences.map(item=>item.assetId))];
  }
  const shotIds=[...new Set(project.shots.flatMap(shot=>shot.assetIds||[]))];
  if(!shotIds.length)return [];
  const selected=new Set(shotIds),pending=[...shotIds];
  for(let index=0;index<pending.length;index++){
    const asset=project.assets.find(item=>item.id===pending[index]);
    if(!asset)continue;
    for(const id of [...(asset.parentAssetId?[asset.parentAssetId]:[]),...(project.frame?.assetReferences?.[asset.id]?.assetIds||[])]){
      if(!selected.has(id)){selected.add(id);pending.push(id);}
    }
  }
  return project.assets.filter(asset=>selected.has(asset.id)&&framePlanningReferenceUsable(project,asset)).map(asset=>asset.id);
}

export function frameAssetReferenceRevision(asset:ProductionAsset):AssetRevision|undefined {
  return asset.revisions.find(revision=>revision.id===asset.referenceRevisionId)||asset.revisions.find(revision=>revision.id===asset.adoptedRevisionId);
}

export function frameAssetAdoptedRevision(asset:ProductionAsset):AssetRevision|undefined {
  return asset.revisions.find(revision=>revision.id===asset.adoptedRevisionId);
}

export function frameAssetDependencyRevision(asset:ProductionAsset,pinnedRevisionId?:string):AssetRevision|undefined {
  if(pinnedRevisionId)return asset.revisions.find(revision=>revision.id===pinnedRevisionId);
  return frameAssetAdoptedRevision(asset);
}

export function frameAssetInputOrder<T>(base:T|undefined,uploads:T[],dependencies:T[],explicitBase:boolean):T[] {
  return [...(base!==undefined&&explicitBase?[base]:[]),...uploads,...(base!==undefined&&!explicitBase?[base]:[]),...dependencies];
}

/** Current-shot dependencies used for missing-image planning, not a mandatory completion checklist. */
export function frameRequiredAssets(project:ProductionProject):ProductionAsset[] {
  const eligible=project.assets.filter(asset=>frameAssetInEpisode(project,asset)&&!frameAssetOptional(asset));
  if(!project.shots.length)return eligible;
  const extracted=(asset:ProductionAsset)=>/^frame:(?:character|scene|prop):/.test(asset.sourceKey || '') || /^breakdown:[^:]+:craft:/.test(asset.sourceKey || '');
  const ids=new Set([...project.shots.flatMap(shot=>shot.assetIds || []),...eligible.filter(asset=>!extracted(asset)).map(asset=>asset.id)]);
  // A shot may reference a derived board; its identity image remains a dependency.
  // Explicit asset-to-asset references also retain the user's chosen dependencies.
  const pending=[...ids];
  for(let index=0;index<pending.length;index++){
    const asset=project.assets.find(item=>item.id===pending[index]);if(!asset)continue;
    for(const id of [...(asset.parentAssetId?[asset.parentAssetId]:[]),...(asset.library?.basis||[]).map(reference=>reference.assetId),...(project.frame?.assetReferences?.[asset.id]?.assetIds || [])])if(!ids.has(id)){ids.add(id);pending.push(id);}
  }
  return eligible.filter(asset=>ids.has(asset.id));
}

export function frameAssetReferenceChoices(project:ProductionProject,asset:ProductionAsset):Array<{assetId:string;revisionId?:string;pinnedRevisionId?:string;imageHash?:string}>{
  const settings=project.frame?.assetReferences?.[asset.id];
  const ids=[...(asset.parentAssetId?[asset.parentAssetId]:[]),...(asset.library?.basis||[]).map(item=>item.assetId),...(settings?.assetIds||[])];
  return [...new Set(ids)].map(id=>{
    const reference=project.assets.find(item=>item.id===id);
    const basis=asset.library?.basis?.find(item=>item.assetId===id);
    const pinned=basis?.revisionId||(id===asset.parentAssetId?undefined:settings?.assetRevisionIds?.[id]);
    const preferred=reference?frameAssetDependencyRevision(reference)?.id:undefined;
    const revisionId=pinned||preferred;
    return {assetId:id,revisionId:reference?.revisions.some(revision=>revision.id===revisionId)?revisionId:undefined,...(pinned?{pinnedRevisionId:pinned}:{}),...(basis?.imageHash?{imageHash:basis.imageHash}:{})};
  });
}

export function frameAssetSelectionSignature(project:ProductionProject,asset:ProductionAsset):string{
  const refs=project.frame?.assetReferences?.[asset.id];
  return JSON.stringify([asset.parentAssetId,frameAssetReferenceChoices(project,asset),refs?.notes||'',frameCreativeReferenceSnapshots(project,refs?.creativeReferenceIds||[])]);
}
export function frameAssetReferenceCurrent(project:ProductionProject,asset:ProductionAsset,revision=asset.revisions.find(item=>item.id===asset.adoptedRevisionId)):boolean {
  if(revision?.id===asset.adoptedRevisionId)project=frameCompletedAssetReferenceProject(project,asset);
  if(!revision)return false;
  if(asset.selectedImageSource?.revisionId===revision.id&&asset.selectedImageSource.signature===frameAssetSelectionSignature(project,asset))return true;
  if(revision.sourceCreativeReferenceSnapshots!==undefined){
    const ids=revision.sourceCreativeReferencePoolIds??revision.sourceCreativeReferenceIds??[];
    if(JSON.stringify(revision.sourceCreativeReferenceSnapshots)!==JSON.stringify(frameCreativeReferenceSnapshots(project,ids)))return false;
  }
  if(revision.sourceAssetReferenceIds!==undefined){
    const selected=project.frame?.assetReferences?.[asset.id];
    const expectedAssets=frameAssetReferenceChoices(project,asset).map(item=>item.assetId);
    if(JSON.stringify(revision.sourceAssetReferenceIds)!==JSON.stringify([...new Set(expectedAssets)]))return false;
    const creativePool=revision.sourceCreativeReferencePoolIds??revision.sourceCreativeReferenceIds??[];
    if(JSON.stringify(creativePool)!==JSON.stringify(selected?.creativeReferenceIds||[]))return false;
    if(revision.sourceCreativeReferenceIds?.some(id=>!creativePool.includes(id)))return false;
    if(revision.sourceReferenceNotes!==undefined&&revision.sourceReferenceNotes!==(selected?.notes||''))return false;
    return frameAssetReferenceChoices(project,asset).every(selection=>!!selection.revisionId&&!!revision.sourceRevisionIds?.includes(selection.revisionId));
  }
  if(revision.sourceRevisionIds===undefined)return true;
  const selections=frameAssetReferenceChoices(project,asset);
  if(selections.some(selection=>!selection.revisionId||!revision.sourceRevisionIds?.includes(selection.revisionId)))return false;
  if(!asset.parentAssetId)return true;
  const parent=project.assets.find(item=>item.id===asset.parentAssetId);
  const pinned=selections.find(selection=>selection.assetId===parent?.id)?.revisionId;
  return !!pinned&&revision.sourceRevisionIds.includes(pinned);
}
export function frameAssetReferenceUsable(project:ProductionProject,asset:ProductionAsset):boolean {
  const revision=frameAssetReferenceRevision(asset);
  return !!revision?.imagePath&&frameAssetReferenceCurrent(project,asset,revision);
}
export function frameAssetAdoptedUsable(project:ProductionProject,asset:ProductionAsset):boolean {
  return frameAssetTreeCurrent(project,asset);
}
/** Validate the exact official/adopted image selected for downstream use. */
export function frameAssetTreeCurrent(project:ProductionProject,asset:ProductionAsset,seen=new Set<string>()):boolean {
  const revision=frameAssetAdoptedRevision(asset);
  if(seen.has(asset.id)||!revision?.imagePath||!frameAssetReferenceCurrent(project,asset,revision))return false;
  const nextSeen=new Set([...seen,asset.id]);
  return frameAssetReferenceChoices(project,asset).every(selection=>{
    const dependency=project.assets.find(item=>item.id===selection.assetId);
    if(!dependency||!selection.revisionId)return false;
    const pinned=selection.pinnedRevisionId;
    if(pinned)return !!dependency.revisions.find(item=>item.id===pinned)?.imagePath;
    return frameAssetTreeCurrent(project,dependency,nextSeen);
  });
}
/** Partial reference sets can continue; unavailable images are not implicitly selected. */
export function frameAvailableAssets(project:ProductionProject):ProductionAsset[] {
  return project.assets.filter(asset=>frameAssetInEpisode(project,asset)&&frameAssetTreeCurrent(project,asset));
}
export function frameAssetIssues(project:ProductionProject) {
  return frameRequiredAssets(project).flatMap<{asset:ProductionAsset;reason:'missing'|'stale'}>(asset=>{
    const revision=frameAssetAdoptedRevision(asset);
    if(!revision?.imagePath)return [{asset,reason:'missing' as const}];
    return frameAssetTreeCurrent(project,asset)?[]:[{asset,reason:'stale' as const}];
  });
}
