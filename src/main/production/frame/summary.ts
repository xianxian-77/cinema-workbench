import path from 'node:path';
import type {Store} from '../../core/store';
import type {ProductionTask} from '../../../shared/production-types';
import {projectAspectRatio} from '../../../shared/project-format';
import {withoutProjectScaleLock} from '../../../shared/project-framework';
import {frameAssetInEpisode, frameRequiredAssets, frameAvailableAssets} from '../../../shared/frame-asset-state';
import {stripPromptNegative} from '../asset-method';
import {frameWorkflowProgress, frameBreakdownAvailable, frameSegmentVideo, getFrameProgram, type FrameProject} from './state';
import {frameLegacyPanel} from '../../../shared/frame-workflow';

export interface FrameWorkbenchSummary {
  nextStage: number; blockerCount: number; assetCount: number; readyAssetCount: number;
  segmentCount: number; readyVideoCount: number; segmentIds: string[]; adoptedVideoIds: string[];
  readyAssetIds: string[]; optionalAssetIds: string[];
}
const frameSummaryVersion=3;
/** Projection contains signature inputs only, never project history or task prompts. */
export function summarizeFrameProjection(project: FrameProject, tasks: ProductionTask[], root: string, ownerId: string): FrameWorkbenchSummary {
  project.aspectRatio = projectAspectRatio(project);
  project.assets = project.assets.map(asset => {
    return {
      ...asset,
      prompt:withoutProjectScaleLock(stripPromptNegative(asset.prompt || '')),
      revisions:asset.revisions.map(revision => ({...revision,prompt:stripPromptNegative(revision.prompt||''),imagePath: revision.imagePath && !path.isAbsolute(revision.imagePath) ? path.resolve(root,ownerId,revision.imagePath) : revision.imagePath})),
    };
  });
  project.shots = project.shots.map(shot => ({...shot,assetIds:shot.assetIds || []}));
  const episodeAssets = project.assets.filter(asset => frameAssetInEpisode(project, asset));
  const ready = frameAvailableAssets(project);
  const required = frameRequiredAssets(project);
  const requiredIds=new Set(required.map(asset=>asset.id));
  const usableAssets = frameAvailableAssets(project).length > 0;
  const progress=frameWorkflowProgress(project,tasks);
  const scriptReady = !!project.script.trim() && progress.ready.script;
  const shotsReady = frameBreakdownAvailable(project) && progress.ready.shots;
  const assetsReady = usableAssets && progress.ready.assets;
  const program = getFrameProgram(project);
  const promptsReady = shotsReady && !!program?.segments.length && progress.ready.prompts;
  const videos = (program?.segments || []).filter(segment => !!frameSegmentVideo(project,segment,tasks));
  const videoReady = progress.ready.video;
  // Summary navigation retains the legacy panel indices used by project/episode links.
  // The FRAME page resolves prompt/video from the current program and readiness.
  const nextStage = frameLegacyPanel(!scriptReady?'script':!shotsReady?'shots':!assetsReady?'assets':!promptsReady?'prompts':!videoReady?'video':'edit');
  return {nextStage,blockerCount: Number(!videoReady),assetCount:episodeAssets.length,readyAssetCount:ready.length,segmentCount:program?.segments.length || 0,readyVideoCount:videos.length,segmentIds:program?.segments.map(segment=>segment.id) || [],adoptedVideoIds:videos.map(segment=>segment.id),readyAssetIds:ready.map(asset=>asset.id),optionalAssetIds:episodeAssets.filter(asset=>!requiredIds.has(asset.id)).map(asset=>asset.id)};
}

/** SQLite discards all text/schema inputs before returning these compact rows to the list. */
export function frameWorkbenchSummaries(store: Pick<Store,'execute'|'query'|'registerFunction'>, root: string): Map<string, FrameWorkbenchSummary> {
  const cached=new Map<string,FrameWorkbenchSummary>();
  const cachedRows=store.query<{id:string;summary:string}>(`SELECT id,frame_workbench_json AS summary FROM project_index
    WHERE frame_version=1 AND frame_workbench_json IS NOT NULL`);
  for(const row of cachedRows){
    try{const entry=JSON.parse(row.summary);if(entry.version===frameSummaryVersion)cached.set(row.id,entry.summary as FrameWorkbenchSummary);}catch{}
  }
  const missing=store.query<{id:string}>(`SELECT id FROM project_index WHERE frame_version=1 AND frame_workbench_json IS NULL`).map(row=>row.id).concat(cachedRows.filter(row=>!cached.has(row.id)).map(row=>row.id));
  if(!missing.length)return cached;
  store.registerFunction('frame_workbench_summary_v1', (encoded, encodedTasks, encodedRoot, ownerId) => {
    const project = JSON.parse(String(encoded)) as FrameProject;
    return JSON.stringify(summarizeFrameProjection(project,JSON.parse(String(encodedTasks)) as ProductionTask[],String(encodedRoot),String(ownerId)));
  });
  const rows = store.query<{id: string; summary: string}>(`WITH selected AS (
    SELECT episode.id, episode.payload AS episode, owner.id AS ownerId, owner.payload AS owner,
      (SELECT value FROM json_each(episode.payload,'$.frame.programs') WHERE json_extract(value,'$.id')=json_extract(episode.payload,'$.frame.selectedProgramId') LIMIT 1) AS program
    FROM records AS episode JOIN records AS owner ON owner.kind='project' AND owner.id=COALESCE(json_extract(episode.payload,'$.parentProjectId'),episode.id)
    WHERE episode.kind='project' AND json_extract(episode.payload,'$.frame.version')=1
      AND episode.id IN (SELECT value FROM json_each(?))
  ) SELECT id, frame_workbench_summary_v1(json_object(
    'id',id,'script',COALESCE(json_extract(episode,'$.script'),''),
    'styleGoal',json_extract(owner,'$.styleGoal'),'skillHash',json_extract(owner,'$.skillHash'),'projectFramework',json_extract(owner,'$.projectFramework'),
    'aspectRatio',json_extract(owner,'$.aspectRatio'),'exportPreset',json_extract(owner,'$.exportPreset'),'canvasSize',json_extract(owner,'$.canvasSize'),'formatVersionId',json_extract(owner,'$.formatVersionId'),
    'shots',json(COALESCE((SELECT json_group_array(json_object('id',json_extract(value,'$.id'),'order',json_extract(value,'$.order'),'title',json_extract(value,'$.title'),'scriptSegment',json_extract(value,'$.scriptSegment'),'prompt',json_extract(value,'$.prompt'),'duration',json_extract(value,'$.duration'),'assetIds',json_extract(value,'$.assetIds'),'dialogue',json_extract(value,'$.dialogue'),'action',json_extract(value,'$.action'),'scene',json_extract(value,'$.scene'),'timeOfDay',json_extract(value,'$.timeOfDay'),'cameraMovement',json_extract(value,'$.cameraMovement'),'shotSize',json_extract(value,'$.shotSize'),'cameraAngle',json_extract(value,'$.cameraAngle'),'sound',json_extract(value,'$.sound'),'narrativeStage',json_extract(value,'$.narrativeStage'),'sourceBreakdownShotId',json_extract(value,'$.sourceBreakdownShotId'),'continuity',json_extract(value,'$.continuity'),'locationReferenceNotes',json_extract(value,'$.locationReferenceNotes'),'propReferenceNotes',json_extract(value,'$.propReferenceNotes'))) FROM json_each(episode,'$.shots')),'[]')),
    'assets',json(COALESCE((SELECT json_group_array(json_object('id',json_extract(asset.value,'$.id'),'name',json_extract(asset.value,'$.name'),'kind',json_extract(asset.value,'$.kind'),'sourceKey',json_extract(asset.value,'$.sourceKey'),'breakdownDescription',json_extract(asset.value,'$.breakdownDescription'),'breakdownDescriptionReview',json_extract(asset.value,'$.breakdownDescriptionReview'),'description',json_extract(asset.value,'$.description'),'prompt',json_extract(asset.value,'$.prompt'),'purpose',json_extract(asset.value,'$.purpose'),'sourceEpisodeId',json_extract(asset.value,'$.sourceEpisodeId'),'parentAssetId',json_extract(asset.value,'$.parentAssetId'),'adoptedRevisionId',json_extract(asset.value,'$.adoptedRevisionId'),'referenceRevisionId',json_extract(asset.value,'$.referenceRevisionId'),
      'revisions',json(COALESCE((SELECT json_group_array(json(revision.value)) FROM json_each(asset.value,'$.revisions') AS revision WHERE json_extract(revision.value,'$.id') IN (json_extract(asset.value,'$.adoptedRevisionId'),json_extract(asset.value,'$.referenceRevisionId')) OR EXISTS (SELECT 1 FROM json_each(episode,'$.frame.assetReferences') AS settings, json_each(settings.value,'$.assetRevisionIds') AS pinned WHERE pinned.key=json_extract(asset.value,'$.id') AND pinned.value=json_extract(revision.value,'$.id')) OR EXISTS (SELECT 1 FROM json_each(program,'$.segments') AS segment, json_each(segment.value,'$.referenceBindings') AS binding WHERE json_extract(binding.value,'$.assetId')=json_extract(asset.value,'$.id') AND json_extract(binding.value,'$.revisionId')=json_extract(revision.value,'$.id')) OR EXISTS (SELECT 1 FROM json_each(program,'$.planningReferenceBindings') AS binding WHERE json_extract(binding.value,'$.assetId')=json_extract(asset.value,'$.id') AND json_extract(binding.value,'$.revisionId')=json_extract(revision.value,'$.id'))),'[]')))) FROM json_each(owner,'$.assets') AS asset),'[]')),
    'frame',json_object('version',1,'creativeReferences',json_extract(episode,'$.frame.creativeReferences'),'productionRoute',json_extract(episode,'$.frame.productionRoute'),'selectedBreakdownId',json_extract(episode,'$.frame.selectedBreakdownId'),'breakdownCandidates',json(COALESCE((SELECT json_group_array(json_object('id',json_extract(value,'$.id'),'sourceText',json_extract(value,'$.sourceText'),'sourceUnits',json_extract(value,'$.sourceUnits'),'output',json_extract(value,'$.output'),'scriptSignature',json_extract(value,'$.scriptSignature'),'stageSheet',json_extract(value,'$.stageSheet'))) FROM json_each(episode,'$.frame.breakdownCandidates') WHERE json_extract(value,'$.id')=json_extract(episode,'$.frame.selectedBreakdownId')),'[]')),'assetReferences',json_extract(episode,'$.frame.assetReferences'),'selectedProgramId',json_extract(episode,'$.frame.selectedProgramId'),
      'programs',json(CASE WHEN program IS NULL THEN '[]' ELSE json_array(json(program)) END))
    ),
    (SELECT json_group_array(json_object('id',task.id,'projectId',json_extract(task.payload,'$.projectId'),'targetType',json_extract(task.payload,'$.targetType'),'targetId',json_extract(task.payload,'$.targetId'),'status',json_extract(task.payload,'$.status'),'filePath',json_extract(task.payload,'$.filePath'),'mediaValidation',json_object('hash',json_extract(task.payload,'$.mediaValidation.hash')),'frame',json_extract(task.payload,'$.frame'))) FROM records AS task WHERE task.kind='task' AND CASE WHEN json_valid(task.payload) THEN json_extract(task.payload,'$.projectId') END=(selected.id || '') AND json_extract(task.payload,'$.kind')='video'),?,ownerId) AS summary FROM selected`,[JSON.stringify(missing),root]);
  for(const row of rows){
    const summary=JSON.parse(row.summary) as FrameWorkbenchSummary;
    cached.set(row.id,summary);
    store.execute('UPDATE project_index SET frame_workbench_json=? WHERE id=?',[JSON.stringify({version:frameSummaryVersion,summary}),row.id]);
  }
  return cached;
}
