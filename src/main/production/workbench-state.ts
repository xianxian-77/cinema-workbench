import path from 'node:path';
import type {ProductionBatch, ProductionProject, ProductionProjectActivity, ProductionProjectDetail, ProductionProjectSummary, ProductionStage, ProductionTask, ProductionWorkbenchShell, ProductionWorkbenchState} from '../../shared/production-types';
import {productionStages} from '../../shared/production-types';
import {projectAspectRatio} from '../../shared/project-format';
import type {TrainingJob} from '../../shared/types';
import type {AutomationPolicy} from '../../shared/production-types';
import type {ProductionRuntime} from './contracts';
import type {Store} from '../core/store';
import {automationPolicy, hasDraftCheckpoint, type DraftSignatureProject} from './draft-core';
import {stripPromptNegative} from './asset-method';
import {mergeProjectEvidence, syncProjectEvidence,type EvidenceSyncRuntime} from './evidence';
import {text} from './validation';
import {formatTaskRequiresVersion, projectFormatLocked, type AspectLockMaterial} from './aspect-lock';
import {frameWorkbenchSummaries} from './frame/summary';
import {workspaceStoryboardPathsAsync, workspaceTaskSummariesAsync, workspaceTaskCountsAsync} from './workspace-projection';
import {removeLegacyStoryboardState} from '../../shared/frame-routes';
import {mergeEpisodeProject} from './episodes';

type MetadataRow = {
  id: string; parentProjectId: string | null; title: string; episodeNumber: number | null; episodeTitle: string | null;
  brief: string; aspectRatio: string | null; exportPreset: string | null; automationPolicy: string | null;
  createdAt: string; updatedAt: string; sharedUpdatedAt: string | null; archivedAt: string | null;
  skillId: string | null; skillVersion: string | null; skillHash: string | null; assetMethodHash: string | null; trainingJobId: string | null;
  hasScript: number; shotCount: number; staleShotCount: number; missingVideoCount: number; hasVideo: number;
  adoptedVideoIds: string; draftMode: number; draftCheckpoints: string | null;
};
type SharedAssetRow = {
  ownerId: string; id: string; name: string; prompt: string; parentAssetId: string | null;
  adoptedRevisionId: string | null; draftRevisionId: string | null; revisionIds: string; coverPath: string | null;
};
type TaskRow = Pick<ProductionTask, 'id' | 'projectId' | 'kind' | 'targetId' | 'status' | 'createdAt' | 'submissionState' | 'remoteResolution' | 'remoteId' | 'queuePaused'>;
const parse = <T,>(value: string | null, fallback: T): T => value ? JSON.parse(value) as T : fallback;
const present = (value: string | null) => value || undefined;

export type WorkbenchStatePort=EvidenceSyncRuntime & Pick<ProductionRuntime,'getProject'|'saveProject'|'settings'|'normalizeProject'> & {
  store:Pick<Store,'query'|'queryAsync'|'getAsync'|'registerFunction'|'execute'>;
};

async function syncSelectedTraining(runtime: WorkbenchStatePort, selectedProjectId: string | null) {
  if (!selectedProjectId) return;
  const owner = runtime.store.query<{id: string; trainingJobId: string | null}>(`SELECT owner.id,json_extract(owner.payload,'$.trainingJobId') AS trainingJobId FROM records AS selected JOIN records AS owner ON owner.kind='project' AND owner.id=COALESCE(json_extract(selected.payload,'$.parentProjectId'),selected.id) WHERE selected.kind='project' AND selected.id=? AND json_extract(owner.payload,'$.archivedAt') IS NULL`, [selectedProjectId])[0];
  if (!owner?.trainingJobId) return;
  try {
    const project = runtime.getProject(owner.id);
    const job = await runtime.options.core.call('jobs.get', {id: owner.trainingJobId}) as TrainingJob;
    await syncProjectEvidence(runtime, project, job);
    const fresh = runtime.getProject(owner.id);
    const original = JSON.stringify(fresh);
    mergeProjectEvidence(fresh, project);
    if (JSON.stringify(fresh) !== original) runtime.saveProject(fresh);
  } catch {}
}

export async function workbenchState(input: Record<string, unknown>, runtime: WorkbenchStatePort): Promise<ProductionWorkbenchState> {
  const selectedProjectId = input.selectedProjectId ? text(input.selectedProjectId, '当前分集', 100) : null;
  const shellOnly=input.shellOnly===true;
  if(!shellOnly)await syncSelectedTraining(runtime, selectedProjectId);
  // 项目写回时已维护精简投影；首页只读取索引列，不再反复解析整份项目 JSON。
  const rows = await runtime.store.queryAsync<MetadataRow>(`SELECT id,parent_project_id AS parentProjectId,title,
    episode_number AS episodeNumber,episode_title AS episodeTitle,brief,aspect_ratio AS aspectRatio,export_preset AS exportPreset,
    automation_policy AS automationPolicy,created_at AS createdAt,updated_at AS updatedAt,shared_updated_at AS sharedUpdatedAt,
    archived_at AS archivedAt,skill_id AS skillId,skill_version AS skillVersion,skill_hash AS skillHash,
    asset_method_hash AS assetMethodHash,training_job_id AS trainingJobId,has_script AS hasScript,shot_count AS shotCount,
    stale_shot_count AS staleShotCount,missing_video_count AS missingVideoCount,has_video AS hasVideo,
    adopted_video_ids AS adoptedVideoIds,
    draft_mode AS draftMode,draft_checkpoints AS draftCheckpoints
    FROM project_index AS a
    ORDER BY a.rowid DESC`);
  const indexed = new Map(rows.map(row => [row.id, row]));
  const frameSummaries = frameWorkbenchSummaries(runtime.store, runtime.root);
  const storyboardPaths = await workspaceStoryboardPathsAsync(runtime.store, runtime.root);
  const sharedAssets = new Map<string, SharedAssetRow[]>();
  type IndexedAsset = Omit<SharedAssetRow,'ownerId'|'revisionIds'> & {revisionIds:string[]};
  for (const owner of await runtime.store.queryAsync<{ownerId:string;assetsJson:string}>(`SELECT id AS ownerId,assets_json AS assetsJson FROM project_index WHERE parent_project_id IS NULL`)) {
    const group = sharedAssets.get(owner.ownerId) || [];
    for(const asset of JSON.parse(owner.assetsJson) as IndexedAsset[])group.push({...asset,ownerId:owner.ownerId,revisionIds:JSON.stringify(asset.revisionIds)});
    sharedAssets.set(owner.ownerId, group);
  }
  // 图片类素材口径（资产图片版本 + 已取得实际画面的参考帧）：分集共享字段，只统计根项目。
  const ownerMaterials = new Map<string, AspectLockMaterial>();
  for (const row of await runtime.store.queryAsync<{ownerId: string; assetRevisions: number; referenceFrames: number}>(`SELECT id AS ownerId,
    asset_revision_count AS assetRevisions,ready_reference_frame_count AS referenceFrames
    FROM project_index WHERE parent_project_id IS NULL`)) {
    ownerMaterials.set(row.ownerId, {assetRevisions: row.assetRevisions, referenceFrames: row.referenceFrames});
  }
  const taskIndexRows = await runtime.store.queryAsync<TaskRow>(`SELECT id,project_id AS projectId,kind,target_id AS targetId,status,created_at AS createdAt,
    submission_state AS submissionState,remote_resolution AS remoteResolution,remote_id AS remoteId,queue_paused AS queuePaused
    FROM task_index ORDER BY sequence DESC`);
  const formatTaskProjects = new Set(taskIndexRows.filter(formatTaskRequiresVersion).map(task=>task.projectId));
  const latestTasks = new Map<string, Map<string, TaskRow>>();
  for (const task of taskIndexRows) {
    const projectTasks = latestTasks.get(task.projectId) || new Map<string, TaskRow>();
    const key = `${task.kind}:${task.targetId}`;
    const previous = projectTasks.get(key);
    if (!previous || task.createdAt.localeCompare(previous.createdAt) > 0) projectTasks.set(key, task);
    latestTasks.set(task.projectId, projectTasks);
  }
  // 画幅锁定判定统一走 aspect-lock.ts 的单一入口，handlers/project.ts 使用同一函数。
  const lockedGroups = new Set<string>();
  for (const row of rows) {
    const groupId = row.parentProjectId || row.id;
    const material = ownerMaterials.get(groupId) || {assetRevisions: 0, referenceFrames: 0};
    if (projectFormatLocked({material, hasTasks: formatTaskProjects.has(row.id), hasVideos: Boolean(row.hasVideo)})) lockedGroups.add(groupId);
  }
  const shared = new Map<string, {assets: Array<DraftSignatureProject['assets'][number] & {revisionIds: string[]}>; coverPaths: string[]; formatLocked: boolean; readyAssetCounts: {manual: number; 'draft-auto': number}}>();
  for (const owner of rows.filter(row => !row.parentProjectId)) {
    const assets = (sharedAssets.get(owner.id) || []).map(asset => {
      const revisionIds = parse<string[]>(asset.revisionIds, []);
      return {id: asset.id, prompt: stripPromptNegative(asset.prompt || ''), parentAssetId: present(asset.parentAssetId), adoptedRevisionId: present(asset.adoptedRevisionId), draftRevisionId: present(asset.draftRevisionId), revisions: revisionIds.map(id => ({id})), revisionIds};
    });
    const coverPaths = (sharedAssets.get(owner.id) || []).flatMap(asset => asset.coverPath ? [path.isAbsolute(asset.coverPath) ? asset.coverPath : path.resolve(runtime.root, owner.id, asset.coverPath)] : []).slice(0, 3);
    const adopted = assets.filter(asset => asset.adoptedRevisionId).length;
    const draftReady = assets.filter(asset => asset.adoptedRevisionId || asset.draftRevisionId && asset.revisionIds.includes(asset.draftRevisionId)).length;
    shared.set(owner.id, {assets, coverPaths, formatLocked: lockedGroups.has(owner.id), readyAssetCounts: {manual: adopted, 'draft-auto': draftReady}});
  }
  // 自动草稿的检查点签名需要完整剧本与镜头：按需读取（只对处于草稿模式且存在检查点的分集），
  // 不再让 SQL 为每个分集搬运完整正文。
  const draftProjects = new Map<string, DraftSignatureProject>();
  const draftProjectFor = (row: MetadataRow, policy: AutomationPolicy): DraftSignatureProject | undefined => {
    if (!row.draftMode || !row.draftCheckpoints) return undefined;
    const cached = draftProjects.get(row.id);
    if (cached) return cached;
    const full = runtime.getProject(row.id);
    const project: DraftSignatureProject = {
      script: full.script || '',
      shots: full.shots.map(shot => ({...shot, assetIds: shot.assetIds || [], sourceFrameIds: shot.sourceFrameIds || []})),
      assets: full.assets.map(asset => ({id: asset.id, prompt: stripPromptNegative(asset.prompt), parentAssetId: present(asset.parentAssetId ?? null), adoptedRevisionId: present(asset.adoptedRevisionId ?? null), draftRevisionId: present(asset.draftRevisionId ?? null), revisions: asset.revisions.map(revision => ({id: revision.id}))})),
      automationPolicy: policy,
      skillHash: present(full.skillHash ?? null),
      assetMethodSnapshot: full.assetMethodSnapshot?.hash ? {hash: full.assetMethodSnapshot.hash} : undefined,
      draftCheckpoints: full.draftCheckpoints,
    };
    draftProjects.set(row.id, project);
    return project;
  };
  const projects: ProductionProjectSummary[] = rows.map(row => {
    const frame = frameSummaries.get(row.id);
    const owner = indexed.get(row.parentProjectId || row.id) || row;
    const common = shared.get(owner.id) || {assets: [], coverPaths: [], formatLocked: false, readyAssetCounts: {manual: 0, 'draft-auto': 0}};
    const policy = automationPolicy(parse(row.automationPolicy, undefined));
    const draftProject = frame ? undefined : draftProjectFor(row, policy);
    const draftReady = (stage: ProductionStage) => Boolean(draftProject && hasDraftCheckpoint(draftProject, stage));
    const readyAssetCount = frame?.readyAssetCount ?? common.readyAssetCounts[policy.mode];
    const stageReady = (stage: ProductionStage) => draftReady(stage) || (
      stage === 'script' ? Boolean(row.hasScript)
      : stage === 'assets' ? common.assets.length > 0 && readyAssetCount > 0
      : stage === 'shots' ? row.shotCount > 0
      : stage === 'video' ? row.shotCount > 0 && row.missingVideoCount === 0 && row.staleShotCount === 0
      : Boolean(row.hasVideo)
    );
    const nextStage = frame?.nextStage ?? (!row.hasScript ? 0 : !common.assets.length || readyAssetCount < common.assets.length ? 1 : !row.shotCount || !stageReady('shots') ? 2 : !stageReady('video') || row.staleShotCount > 0 || row.missingVideoCount > 0 && !draftReady('video') ? 3 : 4);
    const adoptedVideos = new Set(frame?.adoptedVideoIds ?? parse<string[]>(row.adoptedVideoIds, []));
    const readyOrOptionalAssets = frame && new Set([...frame.readyAssetIds, ...frame.optionalAssetIds]);
    const hasFailed = [...(latestTasks.get(row.id)?.values() || [])].some(task => {
      if (task.status !== 'failed') return false;
      if (frame && (task.kind === 'video' && !frame.segmentIds.includes(task.targetId) || task.kind === 'image' && !common.assets.some(asset => asset.id === task.targetId))) return false;
      if (task.kind === 'image' && (readyOrOptionalAssets ? readyOrOptionalAssets.has(task.targetId) : common.assets.some(asset => asset.id === task.targetId && asset.adoptedRevisionId))) return false;
      return !(task.kind === 'video' && adoptedVideos.has(task.targetId));
    });
    const blockerCount = (frame?.blockerCount ?? (Number(!row.hasScript) + Number(!common.assets.length && !!row.hasScript) + Number(readyAssetCount < common.assets.length) + Number(!owner.skillId) + Number(row.staleShotCount > 0))) + Number(hasFailed);
    return {id: row.id, skillId: present(owner.skillId), skillVersion: present(owner.skillVersion), trainingJobId: present(owner.trainingJobId), parentProjectId: present(row.parentProjectId), episodeNumber: row.episodeNumber || 1, episodeTitle: row.episodeTitle || `第${row.episodeNumber || 1}集`, title: owner.title, brief: row.brief, aspectRatio: projectAspectRatio({aspectRatio: owner.aspectRatio as ProductionProjectSummary['aspectRatio'], exportPreset: owner.exportPreset as 'portrait' | 'landscape' | 'square' | undefined}), automationPolicy: policy, createdAt: row.createdAt, updatedAt: [row.updatedAt, owner.sharedUpdatedAt || owner.updatedAt].sort().at(-1)!, archivedAt: present(owner.archivedAt || row.archivedAt), shotCount: row.shotCount, assetCount: frame?.assetCount ?? common.assets.length, readyAssetCount, coverPaths: common.coverPaths, storyboardPaths: storyboardPaths.get(row.id) || [], nextStage, blockerCount, formatLocked: common.formatLocked};
  });
  const selectedSummary = shellOnly?undefined:projects.find(project => project.id === selectedProjectId);
  const selectedProject = !shellOnly&&selectedSummary && !selectedSummary.archivedAt ? await readProjectAsync(runtime,selectedSummary.id) : null;
  if (selectedProject) {
    selectedProject.draftReadyStages = productionStages.filter(stage => hasDraftCheckpoint(selectedProject, stage));
    delete selectedProject.versionSnapshots;
  }
  const groupId = selectedSummary?.parentProjectId || selectedSummary?.id;
  const groupIds = shellOnly?[]:projects.filter(project => (project.parentProjectId || project.id) === groupId).map(project => project.id);
  const scopedRecords = async <T,>(kind: 'task' | 'batch'): Promise<T[]> => {
    if (shellOnly||!selectedProject) return [];
    const ids = groupIds.map(() => '?').join(',');
    const ordered=await runtime.store.queryAsync<{id:string}>(kind==='task'
      ? `SELECT id FROM task_index WHERE project_id=? OR (kind='image' AND project_id IN (${ids})) ORDER BY sequence DESC`
      : `SELECT id FROM batch_index WHERE project_id=? OR (kind='image' AND project_id IN (${ids})) ORDER BY sequence DESC`,
      [selectedProject.id,...groupIds]);
    if(!ordered.length)return [];
    const placeholders=ordered.map(()=> '?').join(',');
    const rows=await runtime.store.queryAsync<{id:string;payload:string}>(`SELECT id,payload FROM records WHERE kind=? AND id IN (${placeholders})`,[kind,...ordered.map(row=>row.id)]);
    const values=new Map(rows.map(row=>[row.id,JSON.parse(row.payload) as T]));
    return ordered.flatMap(row=>values.has(row.id)?[values.get(row.id)!]:[]);
  };
  const [tasks,batches,workspaceTasks,workspaceTaskCounts]=await Promise.all([
    scopedRecords<ProductionTask>('task'),scopedRecords<ProductionBatch>('batch'),
    workspaceTaskSummariesAsync(runtime.store),workspaceTaskCountsAsync(runtime.store),
  ]);
  return {projects: projects.filter(project => !project.archivedAt), archivedProjects: projects.filter(project => project.archivedAt), selectedProjectId, selectedProject:selectedProject??null, ...(!shellOnly&&selectedProjectId && !selectedProject ? {selectionError: selectedSummary ? '此项目已在回收站，请恢复后继续制作' : '此项目或分集已不存在'} : {}), pendingProjectCleanup: runtime.store.query<{count: number}>("SELECT COUNT(*) AS count FROM records WHERE kind='project-purge-pending'")[0].count, tasks, workspaceTasks, workspaceTaskCounts, batches, settings: runtime.settings};
}

/** Home/navigation shell only. Full project bodies are loaded through workbench.project. */
export async function workbenchShellState(input:Record<string,unknown>,runtime:WorkbenchStatePort):Promise<ProductionWorkbenchShell>{
  const state=await workbenchState({...input,shellOnly:true},runtime);
  const {selectedProject:_selectedProject,tasks:_tasks,batches:_batches,...shell}=state;
  return shell;
}

/** Current project detail without rebuilding every project summary. */
export async function workbenchProjectDetail(input:Record<string,unknown>,runtime:WorkbenchStatePort):Promise<ProductionProjectDetail>{
  const projectId=text(input.projectId,'当前分集',100);
  const stored=await runtime.store.getAsync<ProductionProject>('project',projectId);
  if(!stored)return {selectedProject:null,selectionError:'此项目或分集已不存在',tasks:[],batches:[]};
  const owner=await runtime.store.getAsync<ProductionProject>('project',stored.parentProjectId||stored.id)||stored;
  if(owner.archivedAt||stored.archivedAt)return {selectedProject:null,selectionError:'此项目已在回收站，请恢复后继续制作',tasks:[],batches:[]};
  await syncSelectedTraining(runtime,projectId);
  const selectedProject=await readProjectAsync(runtime,projectId);
  if(!selectedProject)return {selectedProject:null,selectionError:'此项目或分集已不存在',tasks:[],batches:[]};
  selectedProject.draftReadyStages=productionStages.filter(stage=>hasDraftCheckpoint(selectedProject,stage));
  delete selectedProject.versionSnapshots;
  return {selectedProject,...await projectActivityAsync(runtime,selectedProject)};
}

async function readProjectAsync(runtime:WorkbenchStatePort,id:string):Promise<ProductionProject|undefined>{
  const stored=await runtime.store.getAsync<ProductionProject>('project',id);
  if(!stored)return undefined;
  const owner=stored.parentProjectId?await runtime.store.getAsync<ProductionProject>('project',stored.parentProjectId):stored;
  if(!owner)return undefined;
  const {project}=mergeEpisodeProject(stored,owner,runtime.normalizeProject,runtime.root);
  removeLegacyStoryboardState(project);
  return project;
}

async function projectActivityAsync(runtime:Pick<WorkbenchStatePort,'store'>,selectedProject:Pick<ProductionProject,'id'|'parentProjectId'>):Promise<ProductionProjectActivity> {
  const groupId=selectedProject.parentProjectId||selectedProject.id;
  const scoped=async <T,>(kind:'task'|'batch'):Promise<T[]>=>{
    const index=kind==='task'?'task_index':'batch_index';
    const rows=await runtime.store.queryAsync<{payload:string}>(`SELECT record.payload FROM ${index} AS activity
      JOIN records AS record ON record.kind=? AND record.id=activity.id
      WHERE activity.project_id=? OR (activity.kind='image' AND activity.project_id IN (
        SELECT id FROM project_index WHERE id=? OR owner_id=?
      )) ORDER BY activity.sequence DESC`,[kind,selectedProject.id,groupId,groupId]);
    return rows.map(row=>JSON.parse(row.payload) as T);
  };
  const [tasks,batches]=await Promise.all([scoped<ProductionTask>('task'),scoped<ProductionBatch>('batch')]);
  return {tasks,batches};
}

/** Lightweight task polling for active stage work; project bodies stay cached in the renderer. */
export async function workbenchProjectActivity(input:Record<string,unknown>,runtime:Pick<WorkbenchStatePort,'store'>):Promise<ProductionProjectActivity>{
  const projectId=text(input.projectId,'当前分集',100);
  const stored=runtime.store.query<{id:string;parentProjectId:string|null;episodeArchivedAt:string|null;ownerArchivedAt:string|null}>(`SELECT episode.id,json_extract(episode.payload,'$.parentProjectId') AS parentProjectId,
    json_extract(episode.payload,'$.archivedAt') AS episodeArchivedAt,json_extract(owner.payload,'$.archivedAt') AS ownerArchivedAt
    FROM records AS episode
    JOIN records AS owner ON owner.kind='project' AND owner.id=COALESCE(json_extract(episode.payload,'$.parentProjectId'),episode.id)
    WHERE episode.kind='project' AND episode.id=?`,[projectId])[0];
  if(!stored)return {tasks:[],batches:[]};
  if(stored.episodeArchivedAt||stored.ownerArchivedAt)return {tasks:[],batches:[]};
  return projectActivityAsync(runtime,{id:stored.id,parentProjectId:stored.parentProjectId||undefined});
}
