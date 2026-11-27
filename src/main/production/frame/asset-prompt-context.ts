import type {ProductionAsset,ProductionProject} from '../../../shared/production-types';
import {projectAssetScaleGuidance,projectScaleAnchorForAsset,withoutProjectScaleLock} from '../../../shared/project-framework';
import {frameAssetConfirmedMatch} from './asset-library';
import {frameStoryValid} from './story-source';

export interface FrameAssetPromptReference {
  id:string;
  name:string;
  kind:string;
  purpose:string;
  image?:number;
  designMode?:'adapt'|'preserve';
}

export interface FrameAssetBaseAuthority {
  kind:'revision'|'reference';
  id:string;
  revisionId?:string;
  revisionNumber?:number;
  policy:'selected_base_visible_structure_is_authoritative';
}

export function frameScenePromptEvidence(project:ProductionProject,asset:ProductionAsset) {
  if(asset.kind!=='scene')return undefined;
  const frame=project.frame,library=project.assetLibrary;
  const story=frame?.storyVersions?.find(item=>item.id===frame.selectedStoryId);
  if(!frameStoryValid(story,project.id)||story.scriptText!==project.script||story.breakdownCandidateId!==frame?.selectedBreakdownId||!story.breakdown)return undefined;
  const breakdown=story.breakdown;
  const equivalentStories=new Set(frame?.storyVersions?.filter(item=>item.id===story.id||
    story.breakdownCandidateId&&item.breakdownCandidateId===story.breakdownCandidateId&&item.scriptText===story.scriptText&&frameStoryValid(item,project.id)).map(item=>item.id));
  const knownLocations=new Set(breakdown.locations.map(location=>location.id));
  const assignedLocations=new Map<string,boolean>();
  const evidence=asset.library?.evidence;
  if(evidence?.projectId===project.id&&equivalentStories.has(evidence.storyId)){
    for(const id of evidence.sourceIds)if(knownLocations.has(id))assignedLocations.set(id,true);
  }
  if(library){
    for(const requirement of library.requirements){
      if(requirement.kind!=='scene'||requirement.evidence.projectId!==project.id||!equivalentStories.has(requirement.evidence.storyId))continue;
      const match=frameAssetConfirmedMatch(library,requirement.id);
      if(!match)continue;
      const matchesAsset=(match.variantId||match.subjectId)===asset.id;
      for(const id of requirement.evidence.sourceIds){
        if(!knownLocations.has(id))continue;
        if(requirement.evidence.storyId===story.id)assignedLocations.set(id,matchesAsset);
        else if(matchesAsset&&!assignedLocations.has(id))assignedLocations.set(id,true);
      }
    }
  }
  const scenes=new Map(breakdown.scenes.map(scene=>[scene.id,scene]));
  const shots=new Map(breakdown.shots.map(shot=>[shot.id,shot]));
  const units=new Map(story.sourceUnits.map(unit=>[unit.id,unit.text]));
  const matchedLocations=new Set([...assignedLocations].filter(([,matches])=>matches).map(([id])=>id));
  const usedLocations=new Set(matchedLocations);
  const related=project.shots.flatMap(shot=>{
    const source=shots.get(shot.sourceBreakdownShotId||'');
    if(!source)return [];
    const scene=scenes.get(source.scene_id);
    const locationId=source.location_id===undefined?scene?.location_id:source.location_id;
    if(!shot.assetIds.includes(asset.id)&&(!locationId||!matchedLocations.has(locationId)))return [];
    if(locationId)usedLocations.add(locationId);
    return [{shot_id:shot.id,breakdown_shot_id:source.id,scene_id:source.scene_id,scene_heading:scene?.heading,
      location_id:locationId,source_ids:source.source_ids,time_of_day:shot.timeOfDay,stage:shot.narrativeStage??source.stage,
      start_state:source.start_state,end_state:source.end_state,
      camera:{size:shot.shotSize,angle:shot.cameraAngle,movement:shot.cameraMovement}}];
  });
  if(!usedLocations.size&&!related.length)return undefined;
  return {story_id:story.id,breakdown_id:story.breakdownCandidateId,
    locations:breakdown.locations.filter(location=>usedLocations.has(location.id)).map(location=>({
      id:location.id,name:location.name,description:location.description,parent_location_id:location.parent_location_id,
      source:location.source_ids.flatMap(id=>units.has(id)?[{id,text:units.get(id)}]:[]),
    })),shots:related};
}

export function frameAssetPromptContext(
  project:ProductionProject,
  asset:ProductionAsset,
  scriptId:string,
  references:FrameAssetPromptReference[],
  notes?:string,
  baseAuthority?:FrameAssetBaseAuthority,
  noAuthoritativeImage=false,
) {
  const sceneEvidence=frameScenePromptEvidence(project,asset);
  const sceneShots=new Set(sceneEvidence?.shots.map(shot=>shot.shot_id));
  const seen=new Set<string>();
  const excerpts=project.shots
    .filter(shot=>shot.assetIds.includes(asset.id)||sceneShots.has(shot.id))
    .sort((first,second)=>first.order-second.order)
    .flatMap(shot=>{
      const key=JSON.stringify([shot.scene||'',shot.scriptSegment,shot.action||shot.prompt,shot.continuity||'',shot.dialogue||'']);
      if(!sceneShots.has(shot.id)&&seen.has(key))return [];
      seen.add(key);
      return [{
        shot_id:shot.id,
        order:shot.order,
        scene:shot.scene||'',
        source_text:shot.scriptSegment,
        action:shot.action||shot.prompt,
        continuity:shot.continuity||'',
        dialogue:shot.dialogue||'',
      }];
    });
  const anchor=projectScaleAnchorForAsset(project.projectFramework,asset);
  const primaryFramePolicy=asset.kind==='scene'
    ? '整张已采用场景卡是下游空间参考。'
    : asset.kind==='character'
      ? '整张已采用角色卡是下游身份参考。卡内每一格必须使用同一角色、完整可见结构和真实比例；下游只采用身份、结构与材质，不复制分格、文字、比例尺或排版。'
      : '整张已采用道具卡是下游道具参考。卡内每一格必须使用同一物件、完整结构和真实比例；下游只采用外形、结构、材质与比例，不复制分格、文字或排版。';
  return {
    schema_version:'1.0',
    stage:'asset',
    mode:'identity',
    source_script_id:scriptId,
    asset:{
      id:asset.id,
      name:asset.name,
      kind:asset.kind,
      purpose:asset.purpose||asset.kind,
      ...(asset.kind==='scene'?{layout:'single' as const}:{}),
      description:baseAuthority?'旧文字说明，保留剧情信息；其中可见结构必须服从 identity_authority 指向的选中基图。':asset.description,
      ...(asset.breakdownDescription?{story_description:asset.breakdownDescription}:{}),
      ...(asset.breakdownDescriptionReview?{description_change:asset.breakdownDescriptionReview}:{}),
      ...(baseAuthority?{
        identity_text_policy:'旧提示词不会传入本次编写。旧资产说明只提供剧情或基图未显示的信息；与选中基图可见结构冲突时，不把冲突结构补回画面，并在 notes 记录待核对冲突。',
      }:noAuthoritativeImage?{}:{current_prompt:withoutProjectScaleLock(asset.prompt)}),
      aliases:asset.aliases||[],
    },
    ...(baseAuthority?{identity_authority:baseAuthority}:{}),
    source:{
      scope:excerpts.length?'relevant_shots':'asset_description_only',
      project_title:project.title,
      project_brief:project.brief,
      source_script:project.script,
      excerpts,
      ...(sceneEvidence?{scene_breakdown:sceneEvidence}:{}),
    },
    visual:{
      style_goal:project.styleGoal,
      aspect_ratio:project.aspectRatio||'16:9',
      scale_lock:projectAssetScaleGuidance(project.projectFramework,[asset.name,...(asset.aliases||[])]),
      scale_anchor:anchor||null,
      primary_frame_policy:[primaryFramePolicy,baseAuthority?'本次显式选中的基图是身份与可见结构的首要依据。旧描述、旧提示词、更高版本号或物种常识都不能重新加入基图中不存在的肢体、器官、服装或配饰。若剧情动作依赖这些冲突结构，保留剧情事实并在 notes 标记冲突，不自行补造。':''].filter(Boolean).join(' '),
    },
    references,
    notes:String(notes??project.frame?.assetReferences?.[asset.id]?.notes??''),
  };
}
