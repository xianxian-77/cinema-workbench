import type {ProductionAsset,ProductionProject} from './production-types';
import {frameAssetAdoptedRevision,frameAssetInEpisode,frameRepresentativeAsset,frameStoryPlanningReferences} from './frame-asset-state';

function matchedCurrentStoryAssets(project:ProductionProject,assets:Map<string,ProductionAsset>) {
  const storyId=project.frame?.selectedStoryId,library=project.assetLibrary;
  if(!storyId||!library)return [];
  const matches=new Map(library.matches.map(match=>[match.requirementId,match]));
  return library.requirements.flatMap(requirement=>{
    if(requirement.kind!=='character'||requirement.evidence.projectId!==project.id||requirement.evidence.storyId!==storyId||['pending','needs-review'].includes(requirement.status))return [];
    const match=matches.get(requirement.id),asset=match&&assets.get(match.subjectId);
    return asset?[{asset,sourceIds:requirement.evidence.sourceIds}]:[];
  });
}

const labels=(subject:{name:string;aliases?:string[]})=>[subject.name,...(subject.aliases||[])]
  .map(value=>value.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase()).filter(Boolean);

/** Select references for this atmosphere draft without creating story-to-asset links. */
export function frameAtmosphereReferenceAssetIds(project:ProductionProject):Set<string> {
  const assets=new Map(project.assets.filter(asset=>asset.kind==='character'&&frameRepresentativeAsset(asset)&&asset.library?.role!=='variant'&&!asset.library?.mergedIntoId&&frameAssetInEpisode(project,asset)).map(asset=>[asset.id,asset]));
  const simple=project.frame?.assetWorkflow==='simple';
  const matches=simple?[]:matchedCurrentStoryAssets(project,assets);
  const chosen=simple?[...assets.values()].filter(asset=>{
    const revision=frameAssetAdoptedRevision(asset);
    return revision?.imagePath&&(asset.selectedImageSource?.revisionId===revision.id||!project.shots.length);
  }).map(asset=>asset.id):[];
  const selected=new Set([...project.shots.flatMap(shot=>shot.assetIds||[]),...chosen,...matches.map(match=>match.asset.id),...(simple?[]:frameStoryPlanningReferences(project)||[]).map(reference=>reference.assetId)].filter(id=>assets.has(id)));
  const frame=project.frame,story=frame?.storyVersions?.find(item=>item.id===frame.selectedStoryId);
  const breakdown=frame?.breakdownCandidates?.find(item=>item.id===frame.selectedBreakdownId)?.output
    ?? (!simple&&story&&story.breakdownCandidateId===frame?.selectedBreakdownId?story.breakdown:undefined);
  if(!breakdown)return selected;

  const scenes=new Map(breakdown.scenes.map(scene=>[scene.id,scene]));
  const used=new Set(breakdown.shots.length
    ? breakdown.shots.flatMap(shot=>shot.character_ids??scenes.get(shot.scene_id)?.character_ids??[])
    : breakdown.scenes.flatMap(scene=>scene.character_ids));
  const linkedCharacters=new Set(matches.flatMap(match=>match.sourceIds));
  const byLabel=new Map<string,Set<ProductionAsset>>();
  for(const asset of assets.values())for(const label of labels(asset)){
    if(!byLabel.has(label))byLabel.set(label,new Set());
    byLabel.get(label)!.add(asset);
  }
  for(const character of breakdown.characters){
    if(!used.has(character.id)||linkedCharacters.has(character.id))continue;
    const candidates=new Set(labels(character).flatMap(label=>[...(byLabel.get(label)||[])]));
    if([...candidates].some(asset=>selected.has(asset.id)))continue;
    if(candidates.size===1){
      const [asset]=candidates;
      if(frameAssetAdoptedRevision(asset)?.imagePath)selected.add(asset.id);
    }
  }
  return selected;
}
