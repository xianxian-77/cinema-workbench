import {authoredRuntimeSeconds} from '../../../../resources/frame/script-runtime.mjs';
import type {ProductionProject} from '../../../shared/production-types';
import {projectScaleGuidance} from '../../../shared/project-framework';
import {shotProductionFields} from '../../../shared/shot-production';
import {frameSourceUnits} from '../../../shared/frame-source';
import {frameStoryPlanningReferences} from '../../../shared/frame-asset-state';
import {frameProgramRoute} from '../../../shared/frame-routes';
import {locateSourceUnits,sourceCoordinateSystem,validSourceRanges} from '../../../../resources/frame/source-coordinates.mjs';
import {frameStageBudgets} from './content-validation';

export function framePlanningSourceText(project:ProductionProject):string {
  return project.frame?.breakdownCandidates?.find(candidate=>candidate.id===project.frame?.selectedBreakdownId)?.sourceText??project.script??'';
}

/** Adopted story breakdown; shot budgets/cuts remain adaptable unless explicitly locked. */
export function frameProductionContext(project: ProductionProject,source=framePlanningSourceText(project)) {
  const frame = project.frame;
  const direct=(frame?.programs?frameProgramRoute(project):frame?.productionRoute)!=='previs';
  const panels=new Set(direct?(project.assets||[]).filter(asset=>asset.atmospherePanel&&asset.purpose==='atmosphere'&&asset.sourceEpisodeId===project.id).map(asset=>asset.id):[]);
  const breakdown=frame?.breakdownCandidates?.find(candidate=>candidate.id===frame.selectedBreakdownId);
  const narrative=breakdown?.sourceText===source?breakdown:undefined;
  const settings = narrative?.settings || frame?.scriptSettings;
  const shotsDuration=project.shots.reduce((sum, shot) => sum + shot.duration, 0);
  const creativeDuration=settings?.targetDurationSec??shotsDuration;
  const authoredDuration=authoredRuntimeSeconds(source);
  // Older projects persisted 90 seconds even when the user had never touched the control.
  const inferredDuration=settings?.targetDurationSec && settings.targetDurationSec!==90 ? settings.targetDurationSec : authoredDuration;
  const declaredDuration=settings?.durationSource ? settings.targetDurationSec : inferredDuration;
  const planningDuration=declaredDuration ?? (narrative&&shotsDuration>0 ? shotsDuration : creativeDuration);
  const weights=narrative?.settings?.pacing?.stage_weights;
  const scenes=narrative?.output.scenes;
  const stageBudgets=weights?.reduce((sum,weight)=>sum+weight,0)===100?frameStageBudgets(creativeDuration,weights):undefined;
  const units=frameSourceUnits(source),origins=new Map(locateSourceUnits(source,units).map(origin=>[origin.unit_id,origin]));
  const unitText=new Map(units.map(unit=>[unit.id,unit.text]));
  const shotBinding=(shot:ProductionProject['shots'][number])=>{
    if(!narrative)return undefined;
    const unmapped=(reason:string)=>({status:'unmapped' as const,basis:'adopted_breakdown' as const,candidate_id:narrative.id,reason});
    const matches=narrative.output.shots.filter(item=>item.id===shot.sourceBreakdownShotId);
    if(matches.length!==1)return unmapped('未找到唯一的已采用拆解镜头来源。');
    const ids=matches[0].source_ids;
    const ranges=ids.map(id=>origins.get(id)).flatMap(origin=>origin?.status==='exact'?[{start:origin.start,end:origin.end}]:[]);
    if(ranges.length!==ids.length || !validSourceRanges(source,ranges) || ids.map(id=>unitText.get(id)).join('\n')!==shot.scriptSegment)return unmapped('镜头原文已编辑或拆解引用无法核对，不能沿用原来源坐标。');
    return {status:'exact' as const,basis:'adopted_breakdown' as const,candidate_id:narrative.id,source_ids:[...ids],ranges};
  };
  return {
    source_coordinates:sourceCoordinateSystem(source),
    target_duration_sec: planningDuration,
    ...(settings?.durationSource ? {target_duration_source:settings.durationSource}:{}),
    suggested_shots_duration_sec: shotsDuration,
    exact_shot_duration_sec: shotsDuration,
    ...(settings?.targetDurationSec!==undefined?{creative_target_duration_sec:settings.targetDurationSec}:{}),
    shot_duration_policy: '采用分场的时长用于安排视频片段；没有分场时用原稿事件和节奏参考规划。',
    ...(narrative&&scenes?.length?{
      pacing_budget_sec:stageBudgets,
      pacing_budget_policy:'创作参数中的阶段预算仅作节奏参考；实际采用的场次、阶段、顺序和镜头秒数已保存，不为凑预算增删、改写或重排分场。creative_target_duration_sec 是原创作目标，target_duration_sec 是本次全片目标，suggested_shots_duration_sec 是采用镜头的合计。',
      ...(narrative.stageSheet?{adopted_visual_settings:{world_style:narrative.stageSheet.worldStyle,lighting:narrative.stageSheet.synopsis.lighting,
        locations:narrative.stageSheet.locations,props:narrative.stageSheet.props}}:{}),
      // A zero-weight stage is skipped at zero seconds, so the delivered scenes keep
      // their real stage number instead of shifting down after a skipped stage.
      narrative_scenes:scenes.map(scene=>{
        const original=narrative.output.shots.filter(shot=>shot.scene_id===scene.id);
        const current=project.shots.filter(shot=>original.some(item=>item.id===shot.sourceBreakdownShotId));
        const stages=[...new Set(original.flatMap(shot=>Number.isInteger(shot.stage)?[shot.stage!]:[]))];
        const stage=stages.length===1?stages[0]:undefined;
        const ranges=(scene.source_ids||[]).flatMap(id=>{const origin=origins.get(id);return origin?.status==='exact'?[{start:origin.start,end:origin.end}]:[];});
        return {id:scene.id,stage,stages,label:scene.heading,heading:scene.heading,action:scene.action,
          ...(validSourceRanges(source,ranges)?{source_ranges:ranges}:{}),
          source_ids:scene.source_ids,...(stage&&stageBudgets?{stage_budget_sec:stageBudgets[stage-1]??0}:{}),shot_ids:current.map(shot=>shot.id),
          coverage:current.length===original.length&&original.every(shot=>current.filter(item=>item.sourceBreakdownShotId===shot.id).length===1)?'mapped':'needs_review',
          current_duration_sec:current.reduce((sum,shot)=>sum+shot.duration,0),
        };
      }),
      narrative_scene_policy:`按已采用的 ${scenes.length} 场及原顺序制作，不重复分场。视频规划模型可依事件、对白与动作在场内分段，或把相邻的短场接在同一片段。阶段预算只作参考，不按场重复累加。`,
    }:{}),
    shot_planning_authority: {
      duration: '单段时长由规划模型按叙事切点分配，须符合所用视频模型范围；同一段内可按事件自然用时安排具体镜头。',
      cuts: 'approved_shots 是已采用的剧情拆解来源，不等于最终成片镜头数；允许依本次镜长、节奏和摄影要求将其中动作细拆或组合，保持事件顺序、因果及全部反应。',
      protected: '原稿明确写出的事件时长、动作事实、原对白和用户明确锁定的一镜到底/连续表演不得擅改；建议秒数与旧切分不属于这种锁定。',
      priority: '本次明确要求优先于旧制作建议；无当前总时长要求时沿用target_duration_sec。预算差异先通过重分时长、细分动作与反应解决，不仅因此返回空计划或要求再次确认。',
    },
    continuity_contract: {
      chain: 'approved_shots 按叙事顺序组成一条可读的因果链。每个片段必须承接前一镜的结束状态，完成本段原文变化，并给下一镜留下明确可继承的状态。',
      handoff: '输出片段不能在关键动作中途凭空开始或结束；开场交代必要的人物、空间与道具状态，结尾保留下一段需要的视线、位置、朝向、物件和声音状态。',
      clarity: '孤立人物特写、空镜或气氛镜头只有在推动理解、情绪或因果时使用；不能只写漂亮画面而让观众不知道发生了什么。',
    },
    ...(projectScaleGuidance(project.projectFramework)?{scale_lock:projectScaleGuidance(project.projectFramework)}:{}),
    ...(project.projectFramework?.scaleAnchors?.length?{scale_anchors:project.projectFramework.scaleAnchors}:{}),
    density: settings?.density || 'balanced', stage_weights: settings?.pacing?.stage_weights || [],
    notes: frame?.scriptNotes ?? '', aspect_ratio: project.aspectRatio || '16:9',
    ...(project.shots.some(shot=>shot.locationReferenceNotes)?{location_reference_policy:'location_reference_notes 是待核对的空间参考候选，不是已确认剧情或唯一发生地点。以逐镜原文和画面为准，不因候选并列增加空间跳转。'}:{}),
    ...(project.shots.some(shot=>shot.propReferenceNotes)?{prop_reference_policy:'prop_reference_notes 中沿用的道具仅是连续性候选；未关联的整场道具不得提前出场。按本镜原文和画面核对，不因参考候选增加物件或动作。'}:{}),
    asset_story_review:(project.assets||[]).flatMap(asset=>{
      const tracked=asset as typeof asset&{breakdownDescription?:string;breakdownDescriptionReview?:{candidateId:string;previous:string;current:string}};
      const review=tracked.breakdownDescriptionReview;
      return review?[{asset_id:asset.id,subject:asset.name,current_story_description:review.current,previous_story_description:review.previous,saved_asset_description:asset.description,source_candidate_id:review.candidateId,authority:'story_change_review_not_image_observation',status:'advisory'}]:[];
    }),
    approved_shots: project.shots.map(shot => {const fields=shotProductionFields(project,shot),binding=shotBinding(shot);
      const panelIds=(shot.assetIds||[]).filter(id=>panels.has(id));
      return {id: shot.id, order: shot.order, source_text: shot.scriptSegment,...(binding?{source_binding:binding}:{}),...(panelIds.length?{atmosphere_panel_ids:panelIds}:{}),
      duration_sec: shot.duration, action: shot.action, visual: shot.prompt, dialogue: shot.dialogue, scene: shot.scene, time_of_day: shot.timeOfDay,
      shot_size:fields.shotSize,camera_angle:fields.cameraAngle,sound:fields.sound,camera_movement: shot.cameraMovement, continuity: shot.continuity, asset_ids: frameStoryPlanningReferences(project,[shot.id])?.map(item=>item.assetId)??shot.assetIds, location_reference_notes:shot.locationReferenceNotes, prop_reference_notes:shot.propReferenceNotes, stage: fields.narrativeStage};}),
  };
}
