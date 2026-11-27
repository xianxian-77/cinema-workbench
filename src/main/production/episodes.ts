import path from 'node:path';
import {promises as fs} from 'node:fs';
import type {Store} from '../core/store';
import {ensure} from '../core/files';
import type {ProductionAsset, ProductionProject, ProductionTask} from '../../shared/production-types';
import {UNHANDLED} from './contracts';
import {text} from './validation';
import {frameFromDefaults} from './frame/creation';
import {episodeTitleNumber} from '../../shared/episode-label';
import {draftProjection} from './draft-core';
import {legacyTimelineSignature, timelineSignature} from './timeline-validation';

const sharedFields = ['title', 'styleGoal', 'projectFramework', 'aspectRatio', 'canvasSize', 'formatVersionId', 'formatVersions', 'assets', 'assetLibrary', 'references', 'referenceFrames', 'analysisCards', 'samplingBatches', 'trainingJobId', 'skillId', 'skillName', 'skillVersion', 'skillSnapshotPath', 'skillHash', 'skillBindings', 'assetMethodSnapshot'] as const;
type SharedField = typeof sharedFields[number];
type SharedProject = Pick<ProductionProject, SharedField>;
const clone = <T,>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;
const same = (first: unknown, second: unknown) => JSON.stringify(first) === JSON.stringify(second);
const episodeNumber = (value: unknown): number => {
  ensure(typeof value === 'number' && Number.isSafeInteger(value) && value >= 1, '分集编号必须是正安全整数');
  return value;
};
const nextEpisodeNumber = (store: Pick<Store,'query'>, ownerId: string): number => {
  const maximum = store.query<{number: number}>("SELECT MAX(COALESCE(json_extract(payload,'$.episodeNumber'),1)) AS number FROM records WHERE kind='project' AND (id=? OR json_extract(payload,'$.parentProjectId')=?)", [ownerId, ownerId])[0].number;
  ensure(maximum < Number.MAX_SAFE_INTEGER, '分集编号已达到安全整数上限，无法自动新增');
  return episodeNumber(maximum + 1);
};

function episodeOwner(store: Pick<Store,'get'>, project: ProductionProject): ProductionProject {
  if (!project.parentProjectId) return project;
  const owner = store.get<ProductionProject>('project', project.parentProjectId);
  ensure(owner && !owner.parentProjectId && owner.id !== project.id, '分集所属项目无效');
  return owner;
}

export function ownerProjectId(store: Pick<Store,'get'>, id: string): string {
  const project = store.get<ProductionProject>('project', id);
  ensure(project, '找不到项目或分集');
  return episodeOwner(store,project).id;
}

function ownerGroupProjectIds(store: Pick<Store,'query'>, owner: string): string[] {
  return store.query<{id: string}>("SELECT id FROM records WHERE kind='project' AND (id=? OR json_extract(payload,'$.parentProjectId')=?) ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END,COALESCE(json_extract(payload,'$.episodeNumber'),1),id", [owner, owner, owner]).map(row => row.id);
}

export function groupProjectIds(store: Pick<Store,'get'|'query'>, id: string): string[] {
  return ownerGroupProjectIds(store,ownerProjectId(store,id));
}

export async function resolveEpisodeAsset({store,root,getProject}:{store:Pick<Store,'query'>;root:string;getProject:(id:string)=>ProductionProject},projectId:string,requested:string):Promise<{filename:string;root:string}> {
  const id=text(projectId,'项目或分集标识',100);
  // Local files need the current episode identity, without loading the whole project history.
  const row=store.query<{id:string;parentId:string|null;ownerId:string|null;ownerParentId:string|null}>(`
    SELECT project.id,project.parent_project_id AS parentId,owner.id AS ownerId,owner.parent_project_id AS ownerParentId
    FROM project_index AS project LEFT JOIN project_index AS owner ON owner.id=project.parent_project_id
    WHERE project.id=?`,[id])[0];
  ensure(row,'找不到项目');
  if(row.parentId)ensure(row.ownerId&&row.ownerId!==row.id&&!row.ownerParentId,'分集所属项目无效');
  const directory=await fs.realpath(path.join(root,row.id));
  const requestedPath=path.isAbsolute(requested)?requested:path.join(directory,requested);
  const filename=await fs.realpath(requestedPath);
  if(filename.startsWith(directory+path.sep))return {filename,root:directory};

  const project=getProject(id);
  const sharedPaths=[...project.assets.flatMap(asset=>asset.revisions.map(revision=>revision.imagePath)),...(project.referenceFrames||[]).flatMap(frame=>frame.imagePath?[frame.imagePath]:[])];
  if(!sharedPaths.includes(requestedPath)){
    const registered=await Promise.all(sharedPaths.map(candidate=>fs.realpath(candidate).catch(()=>'')));
    ensure(registered.includes(filename),'媒体不属于当前项目分集或共享资产');
  }
  const groupRoots=await Promise.all(ownerGroupProjectIds(store,project.parentProjectId||project.id).map(id=>fs.realpath(path.join(root,id)).catch(()=>'')));
  const allowedRoot=groupRoots.find(candidate=>candidate&&filename.startsWith(candidate+path.sep));
  ensure(allowedRoot,'共享资产不在所属项目目录内');
  return {filename,root:allowedRoot};
}

export function mergeEpisodeProject(
  stored: ProductionProject,
  owner: ProductionProject,
  normalize: (project: ProductionProject) => ProductionProject,
  root: string,
): {project: ProductionProject; shared: SharedProject} {
  const normalized = normalize(clone(owner));
  const shared = Object.fromEntries(sharedFields.map(key => [key, clone(normalized[key])])) as SharedProject;
  const canonical = (filename: string) => path.isAbsolute(filename) ? filename : path.resolve(root, owner.id, filename);
  shared.assets = (shared.assets || []).map(asset => ({...asset, revisions: (asset.revisions || []).map(revision => ({...revision, imagePath: canonical(revision.imagePath)}))}));
  shared.referenceFrames = shared.referenceFrames?.map(frame => ({...frame, imagePath: frame.imagePath ? canonical(frame.imagePath) : undefined}));
  const project = normalize({...stored, ...shared, episodeNumber: stored.episodeNumber || 1, episodeTitle: stored.episodeTitle || `第${stored.episodeNumber || 1}集`, archivedAt: owner.archivedAt || stored.archivedAt, updatedAt: [stored.updatedAt, owner.sharedUpdatedAt || owner.updatedAt].sort().at(-1)!});
  return {project, shared};
}

export const sharedProjectRoot = (runtime: {root:string}, project: ProductionProject) => path.join(runtime.root, project.parentProjectId || project.id);

function mergeValue<T>(base: T, proposed: T, current: T, label: string): T {
  if (same(base, proposed)) return clone(current);
  if (same(current, base) || same(current, proposed)) return clone(proposed);
  throw new Error(`${label}已在其他分集更新，请刷新后重新提交，原版本已保留`);
}

function indicesById(values: ReadonlyArray<{id: string}>): Map<string, number[]> {
  const indices = new Map<string, number[]>();
  values.forEach((value, index) => {
    const existing = indices.get(value.id);
    if (existing) existing.push(index);
    else indices.set(value.id, [index]);
  });
  return indices;
}

function mergeAssets(base: ProductionAsset[], proposed: ProductionAsset[], current: ProductionAsset[]): ProductionAsset[] {
  const result = clone(current);
  const baseIndices = indicesById(base), resultIndices = indicesById(result);
  const proposedIds = new Set(proposed.map(asset => asset.id));
  for (const asset of proposed) {
    const beforeIndex = baseIndices.get(asset.id)?.[0];
    const before = beforeIndex === undefined ? undefined : base[beforeIndex];
    const index = resultIndices.get(asset.id)?.[0] ?? -1;
    if (same(before, asset)) continue;
    if (!before) {
      ensure(index < 0 || same(result[index], asset), '资产已在其他分集创建，请刷新后核对');
      if (index < 0) {resultIndices.set(asset.id, [result.length]); result.push(clone(asset));}
      continue;
    }
    ensure(index >= 0, '资产已移除，请刷新后重新核对');
    const latest = result[index];
    const merged = {...latest};
    for (const key of new Set([...Object.keys(before), ...Object.keys(asset)])) {
      if (key === 'revisions') continue;
      const field = key as keyof ProductionAsset;
      (merged as unknown as Record<string, unknown>)[field] = mergeValue(before[field], asset[field], latest[field], `资产「${asset.name}」`);
    }
    const revisions = clone(latest.revisions);
    const beforeRevisionIndices = indicesById(before.revisions), revisionIndices = indicesById(revisions);
    const proposedRevisionIds = new Set(asset.revisions.map(revision => revision.id));
    let maximumNumber: number | undefined;
    for (const revision of asset.revisions) {
      const oldIndex = beforeRevisionIndices.get(revision.id)?.[0];
      const old = oldIndex === undefined ? undefined : before.revisions[oldIndex];
      const at = revisionIndices.get(revision.id)?.[0] ?? -1;
      if (same(old, revision)) continue;
      if (!old && at < 0) {
        maximumNumber ??= revisions.reduce((maximum, item) => Math.max(maximum, item.number), 0);
        revisionIndices.set(revision.id, [revisions.length]);
        revisions.push({...clone(revision), number: ++maximumNumber});
      } else if (at >= 0) {
        const mergedRevision = mergeValue(old, revision, revisions[at], '资产版本')!;
        if (mergedRevision.number !== revisions[at].number) maximumNumber = undefined;
        revisions[at] = mergedRevision;
      }
      else throw new Error('资产版本已变化，请刷新后重新核对');
    }
    const removedRevisions = new Set<number>();
    for (const old of before.revisions) if (!proposedRevisionIds.has(old.id)) {
      const at = revisionIndices.get(old.id)?.shift();
      if (at !== undefined) {ensure(same(revisions[at], old), '资产版本已更新，不能移除'); removedRevisions.add(at);}
    }
    merged.revisions = revisions.filter((_revision, index) => !removedRevisions.has(index));
    // A removed revision must not leave a dangling pointer behind. Keep the
    // adopted/reference/draft fields aligned with the versions that remain.
    for (const field of ['adoptedRevisionId', 'referenceRevisionId', 'draftRevisionId'] as const) {
      if (merged[field] && !merged.revisions.some(revision => revision.id === merged[field])) delete merged[field];
    }
    result[index] = merged;
  }
  const removedAssets = new Set<number>();
  for (const old of base) if (!proposedIds.has(old.id)) {
    const at = resultIndices.get(old.id)?.shift();
    if (at !== undefined) {ensure(same(result[at], old), '资产已更新，不能移除'); removedAssets.add(at);}
  }
  return result.filter((_asset, index) => !removedAssets.has(index));
}

export function createEpisodeRepository(options: {store: Pick<Store,'get'|'put'|'query'|'transaction'>; root: string; normalize: (project: ProductionProject) => ProductionProject; timestamp: () => string; emit: () => void}) {
  const baselines = new WeakMap<ProductionProject, SharedProject>();
  const sharedOf = (owner: ProductionProject): SharedProject => {
    const normalized = options.normalize(clone(owner));
    const shared = Object.fromEntries(sharedFields.map(key => [key, clone(normalized[key])])) as SharedProject;
    const canonical = (filename: string) => path.isAbsolute(filename) ? filename : path.resolve(options.root, owner.id, filename);
    shared.assets = (shared.assets || []).map(asset => ({...asset, revisions: (asset.revisions || []).map(revision => ({...revision, imagePath: canonical(revision.imagePath)}))}));
    shared.referenceFrames = shared.referenceFrames?.map(frame => ({...frame, imagePath: frame.imagePath ? canonical(frame.imagePath) : undefined}));
    return shared;
  };
  const get = (value: unknown): ProductionProject => {
    const id = text(value, '项目或分集标识', 100);
    const stored = options.store.get<ProductionProject>('project', id);
    ensure(stored, '找不到项目');
    const owner = episodeOwner(options.store,stored);
    const {project,shared}=mergeEpisodeProject(stored,owner,options.normalize,options.root);
    baselines.set(project, clone(shared));
    return project;
  };
  const upgradeLegacyExports = (stored: ProductionProject, owner: ProductionProject) => {
    if (!stored.frame || stored.openFilm || !(stored.lastExportTaskId || stored.draftExportTaskId)) return;
    const {project}=mergeEpisodeProject(stored,owner,options.normalize,options.root);
    const projections = [[project.lastExportTaskId,project], [project.draftExportTaskId,draftProjection(options,project)]] as const;
    for (const [id,projection] of projections) {
      if (!id) continue;
      const task=options.store.get<ProductionTask>('task',id);
      if (!task || task.projectId!==project.id || task.kind!=='export' || task.status!=='completed' || !task.filePath || !task.exportSignature || task.exportSignature.length!==64) continue;
      if (task.exportSignature===legacyTimelineSignature(projection)) {
        options.store.put('task',id,{...task,exportSignature:timelineSignature(projection)});
      }
    }
  };
  const save = (project: ProductionProject): ProductionProject => {
    const existing = options.store.get<ProductionProject>('project', project.id);
    if (!existing) {
      ensure(!project.parentProjectId, '请通过新建分集创建记录');
      project.episodeNumber ||= 1;
      project.episodeTitle ||= '第1集';
      project.updatedAt = project.sharedUpdatedAt = options.timestamp();
      options.store.put('project', project.id, project);
      baselines.set(project, sharedOf(project));
      options.emit();
      return project;
    }
    const owner = episodeOwner(options.store,existing),ownerId=owner.id;
    const current = sharedOf(owner);
    const baseline = baselines.get(project);
    ensure(baseline, '项目保存缺少读取版本，请重新读取后提交，已有内容未修改');
    const next = {} as SharedProject;
    for (const key of sharedFields) {
      (next as unknown as Record<string, unknown>)[key] = key === 'assets' ? mergeAssets(baseline.assets || [], project.assets || [], current.assets || []) : mergeValue(baseline[key], project[key], current[key], '项目共享资料');
    }
    const changedAssets = new Set([...current.assets, ...next.assets].filter(asset => {
      const before = current.assets.find(item => item.id === asset.id);
      const after = next.assets.find(item => item.id === asset.id);
      return !same(before && [before.prompt, before.description, before.kind, before.purpose, before.parentAssetId, before.sourceFrameIds, before.adoptedRevisionId, before.draftRevisionId], after && [after.prompt, after.description, after.kind, after.purpose, after.parentAssetId, after.sourceFrameIds, after.adoptedRevisionId, after.draftRevisionId]);
    }).map(asset => asset.id));
    const formatChanged = !same([current.aspectRatio,current.canvasSize,current.formatVersionId], [next.aspectRatio,next.canvasSize,next.formatVersionId]);
    const styleBasisChanged = formatChanged || !same([current.styleGoal, current.projectFramework], [next.styleGoal, next.projectFramework]);
    const skillChanged = current.skillHash !== next.skillHash;
    const styleChanged = styleBasisChanged || skillChanged;
    const sharedChanged = !same(current, next);
    const at = options.timestamp();
    options.store.transaction(() => {
      // The old hash can only be verified against the state before applying the edit.
      upgradeLegacyExports(existing,owner);
      if (sharedChanged) for (const id of ownerGroupProjectIds(options.store,ownerId)) {
        if (id===existing.id) continue;
        const stored=id===ownerId?owner:options.store.get<ProductionProject>('project',id);
        if (stored) upgradeLegacyExports(stored,owner);
      }
      const own = {...clone(project), episodeNumber: existing.episodeNumber || 1, episodeTitle: existing.episodeTitle || `第${existing.episodeNumber || 1}集`, updatedAt: at, archivedAt: owner.archivedAt || existing.archivedAt};
      if (existing.parentProjectId) {
        for (const key of sharedFields) delete (own as unknown as Record<string, unknown>)[key];
        own.parentProjectId = existing.parentProjectId;
        delete own.sharedUpdatedAt;
      } else {
        Object.assign(own, next);
        own.sharedUpdatedAt = owner.sharedUpdatedAt;
      }
      const sharedOwner = project.id === ownerId ? own : sharedChanged ? {...owner, ...next} : owner;
      const updates = new Map<string,ProductionProject>([[project.id,own]]);
      if (sharedChanged) {
        sharedOwner.sharedUpdatedAt = at;
        updates.set(ownerId,sharedOwner);
      }
      if (changedAssets.size || styleChanged) for (const id of ownerGroupProjectIds(options.store, ownerId)) {
        const affected = updates.get(id) || options.store.get<ProductionProject>('project', id)!;
        const relevant = styleChanged || affected.shots?.some(shot => shot.assetIds.some(assetId => changedAssets.has(assetId)));
        if (!relevant) continue;
        if (formatChanged) {
          affected.exportPreset = next.aspectRatio === '9:16' ? 'portrait' : next.aspectRatio === '1:1' ? 'square' : 'landscape';
          delete affected.draftExportTaskId;
          delete affected.draftCheckpoints;
          delete affected.draftReadyStages;
        }
        affected.shots?.filter(shot => styleChanged || shot.assetIds.some(assetId => changedAssets.has(assetId))).forEach(shot => {shot.stale = Boolean(shot.videoPath || shot.draftTaskId);});
        affected.updatedAt = at;
        updates.set(id,affected);
      }
      for (const [id, updated] of updates) options.store.put('project',id,updated);
    });
    const saved = get(project.id);
    Object.assign(project, saved);
    baselines.set(project, clone(next));
    options.emit();
    return project;
  };
  return {get, save};
}

export interface EpisodeActionPort {
  store: Pick<Store,'get'|'put'|'query'|'transaction'>;
  root: string;
  getProject: (id:string) => ProductionProject;
  uid: () => string;
  timestamp: () => string;
  emit: () => void;
}

export async function handleEpisodeAction(action: string, input: Record<string, unknown>, runtime: EpisodeActionPort): Promise<unknown | typeof UNHANDLED> {
  if (!action.startsWith('episodes.')) return UNHANDLED;
  const id = text(input.projectId || input.id, '项目或分集标识', 100);
  if (action === 'episodes.assetUsage') {
    const owner = runtime.store.query<{id: string; archivedAt: string | null}>(`SELECT owner.id,json_extract(owner.payload,'$.archivedAt') AS archivedAt FROM records AS selected JOIN records AS owner ON owner.kind='project' AND owner.id=COALESCE(json_extract(selected.payload,'$.parentProjectId'),selected.id) WHERE selected.kind='project' AND selected.id=?`, [id])[0];
    ensure(owner, '找不到项目或分集');
    ensure(!owner.archivedAt, '项目已在回收站，请先恢复');
    const assetId = text(input.assetId, '资产标识', 100);
    ensure(runtime.store.query<{id: string}>(`SELECT owner.id FROM records AS owner,json_each(owner.payload,'$.assets') AS asset WHERE owner.kind='project' AND owner.id=? AND json_extract(asset.value,'$.id')=?`, [owner.id, assetId]).length, '找不到资产');
    return runtime.store.query<{projectId: string; episodeNumber: number; episodeTitle: string | null; shotId: string; order: number; title: string}>(`SELECT episode.id AS projectId,COALESCE(json_extract(episode.payload,'$.episodeNumber'),1) AS episodeNumber,json_extract(episode.payload,'$.episodeTitle') AS episodeTitle,json_extract(shot.value,'$.id') AS shotId,json_extract(shot.value,'$.order') AS "order",json_extract(shot.value,'$.title') AS title FROM records AS episode,json_each(episode.payload,'$.shots') AS shot WHERE episode.kind='project' AND (episode.id=? OR json_extract(episode.payload,'$.parentProjectId')=?) AND EXISTS(SELECT 1 FROM json_each(shot.value,'$.assetIds') AS asset WHERE asset.value=?) ORDER BY episodeNumber,"order",shotId`, [owner.id, owner.id, assetId]).map(usage => ({...usage, episodeTitle: usage.episodeTitle || `第${usage.episodeNumber}集`}));
  }
  const ownerId = ownerProjectId(runtime.store, id);
  const owner = runtime.getProject(ownerId);
  if (action === 'episodes.list') {
    const episodes = runtime.store.query<{id: string; number: number; title: string | null; updatedAt: string; shotCount: number}>("SELECT id,COALESCE(json_extract(payload,'$.episodeNumber'),1) AS number,json_extract(payload,'$.episodeTitle') AS title,json_extract(payload,'$.updatedAt') AS updatedAt,COALESCE(json_array_length(payload,'$.shots'),0) AS shotCount FROM records WHERE kind='project' AND (id=? OR json_extract(payload,'$.parentProjectId')=?) ORDER BY number,id", [ownerId, ownerId]).map(episode => ({...episode, title: episode.title || `第${episode.number}集`}));
    return {projectId: ownerId, episodes};
  }
  ensure(!owner.archivedAt, '项目已在回收站，请先恢复');
  if (action === 'episodes.create') {
    nextEpisodeNumber(runtime.store, ownerId);
    const episodeId = runtime.uid();
    const at = runtime.timestamp();
    await fs.mkdir(path.join(runtime.root, episodeId), {recursive: true});
    runtime.store.transaction(() => {
      const currentOwner = runtime.getProject(ownerId);
      ensure(!currentOwner.archivedAt, '项目已移入回收站，未创建分集');
      const number = nextEpisodeNumber(runtime.store, ownerId);
      const episode: ProductionProject = {id: episodeId, parentProjectId: ownerId, episodeNumber: number, episodeTitle: input.title ? text(input.title, '分集名称', 120) : `第${number}集`, title: currentOwner.title, brief: '', styleGoal: '', frame: currentOwner.frame ? frameFromDefaults(currentOwner.frame.creationDefaults) : undefined, script: '', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: 0.2, exportPreset: currentOwner.exportPreset, automationPolicy: clone(currentOwner.automationPolicy), createdAt: at, updatedAt: at};
      runtime.store.put('project', episodeId, episode);
    });
    runtime.emit();
    return runtime.getProject(episodeId);
  }
  if (action === 'episodes.update') {
    ensure(input.number !== undefined || input.title !== undefined, '请填写分集编号或集名');
    const requestedNumber = input.number === undefined ? undefined : episodeNumber(input.number);
    const requestedTitle = input.title === undefined ? undefined : typeof input.title === 'string' && !input.title.trim() ? '' : text(input.title, '分集名称', 120);
    runtime.store.transaction(() => {
      const current = runtime.store.get<ProductionProject>('project', id);
      ensure(current, '找不到项目或分集');
      ensure(!current.archivedAt && !runtime.getProject(ownerId).archivedAt, '项目已在回收站，请先恢复项目');
      const previousNumber = current.episodeNumber ?? 1;
      const number = requestedNumber ?? previousNumber;
      const duplicate = runtime.store.query<{id: string}>("SELECT id FROM records WHERE kind='project' AND id<>? AND (id=? OR json_extract(payload,'$.parentProjectId')=?) AND COALESCE(json_extract(payload,'$.episodeNumber'),1)=? LIMIT 1", [id, ownerId, ownerId, number]);
      ensure(!duplicate.length, `第${number}集已存在，请使用其他编号`);
      const defaultTitle = `第${number}集`;
      const title = requestedTitle === undefined ? (!current.episodeTitle?.trim() || episodeTitleNumber(current.episodeTitle) === previousNumber ? defaultTitle : current.episodeTitle) : requestedTitle || defaultTitle;
      runtime.store.put('project', id, {...current, episodeNumber: number, episodeTitle: title, updatedAt: runtime.timestamp()});
    });
    runtime.emit();
    return runtime.getProject(id);
  }
  return UNHANDLED;
}
