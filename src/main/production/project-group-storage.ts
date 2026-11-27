import {promises as fs} from 'node:fs';
import {writeFileSync, unlinkSync} from 'node:fs';
import path from 'node:path';
import {confined, ensure, safeRelative, sha256} from '../core/files';
import type {ProductionProject, ProductionTask} from '../../shared/production-types';
import type {ProjectBackupInfo, ProjectFileCheck} from '../../shared/storage-types';
import type {Store} from '../core/store';
import {groupProjectIds, ownerProjectId} from './episodes';
import {hasUnresolvedSubmission} from './queue';
import {previsEvidenceField,readPrevisRestoreFiles} from './frame/previs-restore';
import {rebaseFrameRestore,rebasePrevisTaskRestore} from './frame/storage';
import {restoreFrameScriptReferenceId} from '../../shared/frame-references';
import {projectSkillApplicationInstructions} from './skill-context';
import {promptHash} from './prompt-compilation';

export interface GroupBackupPort {
  store: Pick<Store,'get'|'query'|'entries'>;
  getProject: (id:string) => ProductionProject;
  projectRoot: (id:string) => string;
  uid: () => string;
  timestamp: () => string;
  isProjectBusy: (id:string) => boolean;
}

export interface GroupRestorePort {
  store: Pick<Store,'get'|'put'|'transaction'>;
  root: string;
  getProject: (id:string) => ProductionProject;
  uid: () => string;
  timestamp: () => string;
  emit: () => void;
}

export interface GroupManifest {
  schema: 2;
  id: string;
  projectId: string;
  projectIds: string[];
  title: string;
  createdAt: string;
  projectUpdatedAt: string;
  sourceRoot: string;
  channel: 'backup' | 'release';
  versionLabel?: string;
  files: Array<{path: string; bytes: number; sha256: string}>;
  omitted: ProjectFileCheck[];
}
export interface GroupStoragePolicy {
  checkFiles(project: ProductionProject): Promise<ProjectFileCheck[]>;
  digest(filename: string): Promise<string>;
  excludedNames: RegExp;
  secretText: RegExp;
}
type Access = {root: string; guard(): Promise<void>};
type SavedRecord = {kind: string; id: string; value: Record<string, unknown>};
const kinds = ['frame-previs-task', 'frame-prompt-task', 'frame-content-candidate', 'frame-breakdown-history', 'frame-import'];
const pathFields = new Set(['imagePath', 'referenceImagePath', 'videoPath', 'musicPath', 'sourcePath', 'filePath', 'skillSnapshotPath', 'snapshotPath', 'path', 'inputImagePaths', 'tailFramePath', 'blendPath', 'reportPath', 'logPath', 'previewPaths']);
const identifier = (value: string) => ensure(/^[a-zA-Z0-9-]{1,100}$/.test(value), '项目或版本标识无效');
const fileToken = 'studio-project-file:';

function remapFilmIdentifiers(film: string, ids: Map<string, string>): string {
  return film.replace(/(\b(?:id|data-(?:shot|segment|source|source-task|project|episode)-id)\s*=\s*)(["'])([^"']*)\2/g, (match, prefix: string, quote: string, value: string) => ids.has(value) ? `${prefix}${quote}${ids.get(value)}${quote}` : match);
}

function visit(value: unknown, map: (value: string, key: string, fields: string[]) => string, key = '', fields: string[] = []): unknown {
  if (typeof value === 'string') {
    if (key === 'map' && fields.includes('openFilmDocument')) return JSON.stringify(visit(JSON.parse(value), map));
    return map(value, key, fields);
  }
  if (Array.isArray(value)) return value.map(item => visit(item, map, key, fields));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, key === 'openFilmDocument' && 'mapUnavailable' in value && ['film','map'].includes(field) ? item : visit(item, map, field, [...fields, field])]));
  return value;
}

export function scopedGroupProject(project: ProductionProject, ownerId: string): ProductionProject {
  if (project.id === ownerId) return project;
  return {...project, assets: [], assetLibrary: undefined, references: [], referenceFrames: [], analysisCards: [], samplingBatches: [], skillSnapshotPath: undefined, assetMethodSnapshot: undefined, skillBindings: undefined};
}

function clearImportedApprovals(project: ProductionProject) {
  delete project.trainingJobId; delete project.draftCheckpoints; delete project.draftReadyStages;
  delete project.lastExportTaskId; delete project.draftExportTaskId;
  for (const version of [project, ...(project.versionSnapshots || [])]) {
    delete (version as unknown as Record<string,unknown>).confirmedStages;
    delete version.lastExportTaskId;
    if ('summary' in version) delete (version.summary as Record<string,unknown>).confirmedStages;
    if (version.frame) {
      {const legacy=version.frame as unknown as Record<string,unknown>;delete legacy.confirmations;delete legacy.automaticChecks;delete legacy.segmentChecks;delete legacy.breakdownScriptSignature;}
      delete version.frame.automation; delete version.frame.promptTaskId;
      for (const program of version.frame.programs || []) {
        {const review=program.constraintReview as unknown as Record<string,unknown>|undefined;if(review)delete review.humanReviewedStages;}
        for (const segment of program.segments) delete segment.promptCompilation;
      }
    }
    for (const asset of version.assets) {
      asset.revisions = asset.revisions.filter(revision => Boolean(revision.imagePath));
      for (const field of ['adoptedRevisionId', 'referenceRevisionId', 'draftRevisionId'] as const) {
        if (!asset.revisions.some(revision => revision.id === asset[field])) delete asset[field];
      }
      delete asset.promptCompilation;
    }
    for (const shot of version.shots) {
      delete shot.promptCompilation;
      if (shot.videoPath) shot.stale = true;
      else {delete shot.adoptedTaskId; delete shot.draftTaskId;}
    }
    version.timeline = version.timeline.filter(clip => Boolean(clip.videoPath));
    if ('draftTimeline' in version) version.draftTimeline = version.draftTimeline?.filter(clip => Boolean(clip.videoPath));
  }
}

function runtimeProject(projects:ProductionProject[],id:string):ProductionProject {
  const project=projects.find(item=>item.id===id)!;
  const owner=projects.find(item=>item.id===(project.parentProjectId||project.id))!;
  return {...project,assets:owner.assets,assetLibrary:owner.assetLibrary,styleGoal:owner.styleGoal,projectFramework:owner.projectFramework,aspectRatio:owner.aspectRatio,canvasSize:owner.canvasSize,formatVersionId:owner.formatVersionId,formatVersions:owner.formatVersions,skillId:owner.skillId,skillName:owner.skillName,skillVersion:owner.skillVersion,skillHash:owner.skillHash,skillSnapshotPath:owner.skillSnapshotPath,skillBindings:owner.skillBindings,assetMethodSnapshot:owner.assetMethodSnapshot};
}

function capture(runtime: Pick<GroupBackupPort,'store'>, ownerId: string) {
  const ids = groupProjectIds(runtime.store, ownerId);
  const projects = ids.map(id => runtime.store.get<ProductionProject>('project', id)!);
  const parameters = ids.map(() => '?').join(',');
  const tasks = runtime.store.query<{payload: string}>(`SELECT payload FROM records WHERE kind='task' AND json_extract(payload,'$.projectId') IN (${parameters}) ORDER BY id`, ids).map(row => JSON.parse(row.payload) as ProductionTask);
  const records = kinds.flatMap(kind => runtime.store.entries<Record<string, unknown>>(kind).filter(row => ids.includes(String(row.value.projectId))).map(row => ({kind, ...row})));
  return {ids, projects, tasks, records};
}

function requireIdle(runtime: Pick<GroupBackupPort,'isProjectBusy'|'getProject'>, ids: string[], tasks: ProductionTask[], records: SavedRecord[]) {
  for (const id of ids) {
    ensure(!runtime.isProjectBusy(id), '项目或分集正在处理，请稍后备份或发布');
    ensure(runtime.getProject(id).frame?.automation?.status !== 'running', '请先暂停所有分集的自动制作');
  }
  ensure(!tasks.some(task => ['queued', 'running', 'pending', 'unknown'].includes(task.status) || hasUnresolvedSubmission(task)), '分集还有进行中或结果不明的任务，请先核对');
  ensure(!records.some(row => ['running', 'planning', 'rendering'].includes(String(row.value.status))), '分集还有进行中的规划或白模任务');
}

export function groupSnapshotInfo(manifest: GroupManifest, directory: string): ProjectBackupInfo {
  return {id: manifest.id, projectId: manifest.projectId, title: manifest.title, createdAt: manifest.createdAt, path: directory, projectUpdatedAt: manifest.projectUpdatedAt, files: manifest.files.filter(file => file.path.startsWith('files/')).length, bytes: manifest.files.reduce((total, file) => total + file.bytes, 0), omitted: manifest.omitted.length, episodeCount: manifest.projectIds.length, channel: manifest.channel, versionLabel: manifest.versionLabel};
}

export async function saveProjectGroup(runtime: GroupBackupPort, selectedId: string, access: Access, policy: GroupStoragePolicy, channel: 'backup' | 'release', versionLabel?: string): Promise<ProjectBackupInfo> {
  const ownerId = ownerProjectId(runtime.store, selectedId);
  const snapshot = capture(runtime, ownerId);
  requireIdle(runtime, snapshot.ids, snapshot.tasks, snapshot.records);
  ensure(snapshot.ids.length <= 1000, '分集数量超过备份上限');
  const fingerprint = JSON.stringify(snapshot);
  const validate = () => {
    const current = capture(runtime, ownerId);
    requireIdle(runtime, current.ids, current.tasks, current.records);
    ensure(JSON.stringify(current) === fingerprint, '备份或发布期间项目内容、任务或分集列表已变化，请重试');
  };
  const roots = new Map(snapshot.ids.map(id => [id, path.resolve(runtime.projectRoot(id))]));
  const omitted: ProjectFileCheck[] = [];
  const sources = new Map<string, {id: string; relative: string; check: ProjectFileCheck}>();
  for (const id of snapshot.ids) {
    const project=runtime.getProject(id);
    const scopedProject = scopedGroupProject(project, ownerId);
    const checks = await policy.checkFiles(scopedProject);
    for (const check of checks) {
      if (check.state === 'unsafe') throw new Error('存在不安全引用，未创建完整项目版本');
      if (check.state === 'external' && [...roots.values()].some(root => check.path.startsWith(root + path.sep))) continue;
      if (check.state !== 'verified') {omitted.push({...check, label: `${runtime.getProject(id).episodeTitle || id} · ${check.label}`}); continue;}
      const relative = safeRelative(path.relative(roots.get(id)!, check.path).split(path.sep).join('/'));
      if (relative.split('/').some(part => policy.excludedNames.test(part))) {omitted.push({...check, state: 'unsafe', detail: '排除配置或凭据文件'}); continue;}
      sources.set(check.path, {id, relative, check});
    }
  }
  ensure(sources.size <= 20000, '项目组文件超过 20000 项');
  if (channel === 'release') ensure(!omitted.length, '固定版本发布要求依赖完整：请先处理缺失、外部引用或被排除文件；普通备份仍可报告遗漏');
  const encode = (value: unknown, projectId: string): unknown => visit(value, (item, key) => {
    if (!item) return item;
    const absolute = path.isAbsolute(item) ? path.resolve(item) : pathFields.has(key) ? path.resolve(roots.get(key === 'skillSnapshotPath' ? ownerId : projectId)!, item) : undefined;
    if (absolute) {
      for (const [id, root] of roots) if (absolute.startsWith(root + path.sep)) return `${fileToken}${id}/${safeRelative(path.relative(root, absolute).split(path.sep).join('/'))}`;
      if (pathFields.has(key)) return '';
    }
    return item;
  });
  const id = runtime.uid(); identifier(id);
  const bucket = channel === 'release' ? 'releases' : 'backups';
  const parentRelative = `projects/${ownerId}/${bucket}`;
  await access.guard();
  const parent = await confined(access.root, parentRelative, true);
  await fs.mkdir(parent, {recursive: true});
  await confined(access.root, parentRelative);
  const staging = path.join(parent, `.upload-${id}`), final = path.join(parent, id);
  await fs.mkdir(staging);
  const manifest: GroupManifest = {schema: 2, id, projectId: ownerId, projectIds: snapshot.ids, title: snapshot.projects[0].title, createdAt: runtime.timestamp(), projectUpdatedAt: snapshot.projects[0].updatedAt, sourceRoot: '', channel, ...(versionLabel ? {versionLabel} : {}), files: [], omitted};
  let promoted = false, ready = false, complete = false;
  try {
    const tasks = snapshot.tasks.map(task => {
      const saved = encode(task, task.projectId) as ProductionTask;
      delete saved.executionSettings; delete saved.remoteId; delete saved.batchId; delete saved.automation; delete saved.budgetReservation;
      return saved;
    });
    const taskIds = new Map(snapshot.tasks.map(task => [task.id, task.id]));
    const encodedHashes=new Map([...sources.values()].map(source=>[`${fileToken}${source.id}/${source.relative}`,source.check.sha256!]));
    const projects = snapshot.projects.map(project => {
      const original = runtime.getProject(project.id);
      const saved = encode({...original,assets:original.assets||[],shots:original.shots||[],timeline:original.timeline||[],references:original.references||[]}, project.id) as ProductionProject;
      clearImportedApprovals(saved);
      rebaseFrameRestore(original, saved, snapshot.tasks.filter(task => task.projectId === project.id), tasks.filter(task => task.projectId === project.id), taskIds,{fileHashes:encodedHashes});
      for (const version of saved.versionSnapshots || []) {
        const old = original.versionSnapshots?.find(item => item.id === version.id);
        if (!old) continue;
        const source = {...original, ...old, id: original.id}, target = {...saved, ...version, id: saved.id};
        rebaseFrameRestore(source, target, snapshot.tasks.filter(task => task.projectId === project.id), structuredClone(tasks.filter(task => task.projectId === project.id)), taskIds,{fileHashes:encodedHashes});
        version.frame = target.frame;
      }
      saved.references = (saved.references || []).map(reference => reference.kind === 'file' ? {...reference, value: '', confirmed: false} : reference);
      return saved;
    });
    const records = snapshot.records.map(row => ({kind: row.kind, id: row.id, value: encode(row.value, String(row.value.projectId)) as Record<string,unknown>}));
    const evidencePaths=new Map([...sources.values()].map(item=>[`${fileToken}${item.id}/${item.relative}`,item.check.path]));
    for(const row of records)if(row.kind==='frame-previs-task'){
      const old=snapshot.records.find(item=>item.kind===row.kind&&item.id===row.id)!;
      const evidence=await readPrevisRestoreFiles(row.value,old.id,encodedHashes,fileToken+String(row.value.projectId),entry=>evidencePaths.get(entry)!);
      rebasePrevisTaskRestore(runtime.getProject(String(old.value.projectId)),runtimeProject(projects,String(row.value.projectId)),row.value,encodedHashes,old.value,evidence);
    }
    const bytes = Buffer.from(JSON.stringify({projects, tasks, records}));
    ensure(bytes.length < 50 * 1024 * 1024 && !policy.secretText.test(bytes.toString('utf8')), '项目记录过大或疑似包含凭据');
    await fs.writeFile(path.join(staging, 'group.json'), bytes, {flag: 'wx', mode: 0o600});
    manifest.files.push({path: 'group.json', bytes: bytes.length, sha256: sha256(bytes)});
    for (const [filename, source] of sources) {
      await access.guard(); validate();
      const safe = await confined(roots.get(source.id)!, source.relative);
      ensure(await policy.digest(safe) === source.check.sha256, '项目文件正在变化，请重试');
      if (/\.(?:md|txt|json|yaml|yml|toml|html|js|ts|py|sh)$/i.test(filename)) {
        ensure((await fs.stat(safe)).size <= 20 * 1024 * 1024 && !policy.secretText.test(await fs.readFile(safe, 'utf8')), '文本过大或疑似包含凭据');
      }
      const relative = `files/${source.id}/${source.relative}`, target = await confined(staging, relative, true);
      await fs.mkdir(path.dirname(target), {recursive: true}); await fs.copyFile(safe, target);
      ensure(await policy.digest(target) === source.check.sha256, '传输后校验失败');
      if (source.relative === 'edit/openfilm/project-map.json') {
        const map = JSON.parse(await fs.readFile(target, 'utf8'));
        ensure(map.projectId === source.id && Array.isArray(map.clips), '剪辑来源记录与项目不匹配');
        await fs.writeFile(target, JSON.stringify(encode(map, source.id)));
      }
      manifest.files.push({path: relative, bytes: (await fs.stat(target)).size, sha256: await policy.digest(target)});
    }
    for (const [filename, source] of sources) ensure(await policy.digest(await confined(roots.get(source.id)!, source.relative)) === source.check.sha256 && (await fs.stat(filename)).size === source.check.bytes, '发布前源文件已变化');
    await access.guard(); validate();
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2));
    await fs.writeFile(path.join(staging, 'manifest.json'), manifestBytes, {flag: 'wx', mode: 0o600});
    await fs.rename(staging, final); promoted = true;
    await access.guard(); validate();
    writeFileSync(path.join(final, 'READY'), sha256(manifestBytes), {flag: 'wx', mode: 0o600}); ready = true;
    validate(); complete = true;
    return groupSnapshotInfo(manifest, final);
  } finally {
    if (ready && !complete) unlinkSync(path.join(final, 'READY'));
    if (!complete) await access.guard().then(() => fs.rm(promoted ? final : staging, {recursive: true, force: true})).catch(() => undefined);
  }
}

export async function restoreProjectGroup(runtime: GroupRestorePort, manifest: GroupManifest, directory: string, access: Access, policy: GroupStoragePolicy): Promise<ProductionProject> {
  ensure(manifest.projectIds.length > 0 && manifest.projectIds.length <= 1000 && new Set(manifest.projectIds).size === manifest.projectIds.length && manifest.projectIds[0] === manifest.projectId, '项目组清单无效');
  manifest.projectIds.forEach(identifier);
  const files = new Set<string>();
  for (const file of manifest.files) {
    safeRelative(file.path);
    ensure(!files.has(file.path) && (file.path === 'group.json' || file.path.startsWith('files/')), '项目组文件路径无效');
    if (file.path.startsWith('files/')) ensure(manifest.projectIds.includes(file.path.split('/')[1]) && file.path.split('/').length >= 3 && !file.path.split('/').some(part => policy.excludedNames.test(part)), '项目组文件不属于此版本');
    files.add(file.path);
    await access.guard();
    const filename = await confined(directory, file.path);
    ensure((await fs.stat(filename)).size === file.bytes && await policy.digest(filename) === file.sha256, '项目组文件损坏，导入已停止');
  }
  ensure(files.has('group.json'), '缺少项目组记录');
  const groupFile = await confined(directory, 'group.json');
  ensure((await fs.stat(groupFile)).size < 50 * 1024 * 1024, '项目组记录过大');
  const saved = JSON.parse(await fs.readFile(groupFile, 'utf8')) as {projects: ProductionProject[]; tasks: ProductionTask[]; records: SavedRecord[]};
  ensure(Array.isArray(saved.projects) && saved.projects.length === manifest.projectIds.length && saved.projects.every((project, index) => project.id === manifest.projectIds[index] && Array.isArray(project.assets) && Array.isArray(project.shots) && Array.isArray(project.timeline) && typeof project.script === 'string' && (index === 0 ? !project.parentProjectId : project.parentProjectId === manifest.projectId)), '项目组记录或父子关系无效');
  ensure(Array.isArray(saved.tasks) && saved.tasks.length <= 100000 && saved.tasks.every(task => manifest.projectIds.includes(task.projectId) && typeof task.id === 'string' && ['completed', 'failed', 'cancelled'].includes(task.status)), '项目组任务无效');
  ensure(Array.isArray(saved.records) && saved.records.length <= 10000 && saved.records.every(row => kinds.includes(row.kind) && typeof row.id === 'string' && manifest.projectIds.includes(String(row.value?.projectId))), '项目组历史记录无效');
  ensure(new Set(saved.tasks.map(task => task.id)).size === saved.tasks.length, '项目组任务标识重复');
  ensure(new Set(saved.records.map(row => `${row.kind}:${row.id}`)).size === saved.records.length, '项目组历史记录标识重复');
  ensure(saved.records.every(row => row.value.id === undefined || row.value.id === row.id), '项目组历史记录标识不一致');
  const projectIds = new Map(manifest.projectIds.map(id => [id, runtime.uid()]));
  const ids = new Map(projectIds);
  const collect = (value: unknown) => {
    if (Array.isArray(value)) {value.forEach(collect); return;}
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (typeof record.id === 'string' && !ids.has(record.id)) ids.set(record.id, runtime.uid());
    Object.values(record).forEach(collect);
  };
  collect(saved);
  for (const row of saved.records) if (!ids.has(row.id)) ids.set(row.id, runtime.uid());
  const finalRoots = new Map([...projectIds].map(([oldId, id]) => [oldId, path.join(runtime.root,id)]));
  const stage = path.join(runtime.root, `.restore-group-${runtime.uid()}`);
  const promoted: string[] = [];
  let committed = false;
  const decode = (value: unknown,previsTask=false): unknown => visit(value, (item, key, fields) => {
    if (key === 'film' && fields.includes('openFilmDocument')) return remapFilmIdentifiers(item, ids);
    if (item.startsWith(fileToken)) {
      const token = item.slice(fileToken.length), slash = token.indexOf('/'), owner = token.slice(0, slash), relative = safeRelative(token.slice(slash + 1));
      ensure(slash > 0 && finalRoots.has(owner), '文件引用不属于此项目组');
      const directoryReference = key === 'skillSnapshotPath' || key === 'path' && fields.some(field => field === 'assetMethodSnapshot' || field === 'skillBindings');
      if (directoryReference) {
        ensure(owner === manifest.projectId, 'Skill 快照必须属于共享项目');
        if (![...files].some(filename => filename.startsWith(`files/${owner}/${relative}/`))) return '';
        return relative;
      }
      if (!files.has(`files/${owner}/${relative}`)) return '';
      return key === 'snapshotPath' ? relative : path.join(finalRoots.get(owner)!, relative);
    }
    ensure(!item || !pathFields.has(key), '项目组包含未转换的文件引用');
    if((previsTask||fields.includes('previsVisualReview')||fields.includes('previsCameraShots')) && previsEvidenceField(key,fields))return item;
    return restoreFrameScriptReferenceId(item,projectIds,ids) || ids.get(item) || item;
  });
  try {
    await fs.mkdir(stage);
    for (const [oldId] of projectIds) await fs.mkdir(path.join(stage, oldId));
    for (const file of manifest.files.filter(file => file.path.startsWith('files/'))) {
      await access.guard();
      const target = await confined(stage, file.path.slice(6), true);
      await fs.mkdir(path.dirname(target), {recursive: true});
      await fs.copyFile(await confined(directory, file.path), target);
      ensure(await policy.digest(target) === file.sha256, '导入文件校验失败');
    }
    const projects = saved.projects.map(project => {
      const restored = decode(project) as ProductionProject;
      restored.createdAt = restored.updatedAt = runtime.timestamp();
      restored.title = `${saved.projects[0].title}（${manifest.channel === 'release' ? '导入' : '恢复'}）`;
      delete restored.archivedAt; delete restored.trainingJobId; delete restored.draftCheckpoints;
      clearImportedApprovals(restored);
      for (const version of [restored, ...(restored.versionSnapshots || [])]) {
        if (version.frame?.assetReferences) version.frame.assetReferences = Object.fromEntries(Object.entries(version.frame.assetReferences).map(([assetId, reference]) => [ids.get(assetId) || assetId, {
          ...reference,
          ...(reference.assetRevisionIds ? {assetRevisionIds: Object.fromEntries(Object.entries(reference.assetRevisionIds).map(([referencedId, revision]) => [ids.get(referencedId) || referencedId, revision]))} : {}),
        }]));
      }
      restored.storageOrigin = {channel: manifest.channel, versionId: manifest.id, versionLabel: manifest.versionLabel, sourceProjectId: project.id, sourceGroupId: manifest.projectId, importedAt: restored.createdAt};
      return restored;
    });
    const tasks = saved.tasks.map(task => {
      const restored = decode(task) as ProductionTask;
      delete restored.executionSettings; delete restored.remoteId; delete restored.batchId; delete restored.automation; delete restored.budgetReservation;
      restored.queuePaused = true; restored.pauseSources = ['recovery']; restored.submissionState = 'confirmed-not-submitted'; restored.remoteResolution = restored.status === 'completed' ? 'completed' : 'failed';
      if (!restored.filePath && restored.status === 'completed') {restored.status = 'failed'; restored.error = '此版本未包含实际生成文件';}
      return restored;
    });
    const restoredFileHashes=new Map(manifest.files.filter(file=>file.path.startsWith('files/')).map(file=>{
      const [,owner,...relative]=file.path.split('/');
      return [path.join(finalRoots.get(owner)!,...relative),file.sha256];
    }));
    for (const project of projects) {
      const original = saved.projects.find(item => projectIds.get(item.id) === project.id)!;
      const originalTasks = saved.tasks.filter(task => task.projectId === original.id), projectTasks = tasks.filter(task => task.projectId === project.id);
      rebaseFrameRestore(runtimeProject(saved.projects,original.id),runtimeProject(projects,project.id),originalTasks,projectTasks,ids,{objectIds:ids,fileHashes:restoredFileHashes});
      for (const version of project.versionSnapshots || []) {
        const old = original.versionSnapshots?.find(item => ids.get(item.id) === version.id);
        if (!old) continue;
        const source = {...original, ...old, id: original.id}, target = {...project, ...version, id: project.id};
        rebaseFrameRestore(source, target, originalTasks, structuredClone(projectTasks), ids, {objectIds:ids,fileHashes:restoredFileHashes});
        version.frame = target.frame;
      }
    }
    for (const [oldId] of projectIds) {
      const mapFilename = path.join(stage, oldId, 'edit/openfilm/project-map.json');
      try {
        const map = JSON.parse(await fs.readFile(mapFilename, 'utf8'));
        ensure(map.projectId === oldId && Array.isArray(map.clips), '剪辑来源记录与项目组不匹配');
        for (const clip of map.clips) {
          if (typeof clip.sourcePath !== 'string' || clip.sourcePath.startsWith(fileToken)) continue;
          const task = saved.tasks.find(task => task.projectId === oldId && task.id === clip.sourceTaskId);
          const shot = saved.projects.find(project => project.id === oldId)?.shots.find(shot => shot.id === (clip.sourceId || clip.shotId));
          const sourcePath = task?.filePath || shot?.videoPath;
          ensure(sourcePath?.startsWith(fileToken), '旧剪辑来源缺少可迁移的文件记录，请从完整备份核对后导入');
          clip.sourcePath = sourcePath;
        }
        await fs.writeFile(mapFilename, JSON.stringify(decode(map)));
        const filmFilename = path.join(stage, oldId, 'edit/openfilm/film.html');
        await fs.writeFile(filmFilename, remapFilmIdentifiers(await fs.readFile(filmFilename, 'utf8'), ids));
      } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;}
    }
    const records = saved.records.map(row => {
      const value = decode(row.value,row.kind==='frame-previs-task') as Record<string, unknown>;
      if (['running', 'planning', 'rendering', 'queued', 'pending'].includes(String(value.status))) value.status = 'interrupted';
      return {kind: row.kind, id: ids.get(row.id)!, value};
    });
    const stagedRuntime={projectRoot:(id:string)=>path.join(stage,[...projectIds].find(([,mapped])=>mapped===id)?.[0]||id)};
    for(const row of records)if(row.kind==='frame-previs-task'){
      const old=saved.records.find(item=>item.kind===row.kind&&ids.get(item.id)===row.id)!;
      const project=projects.find(item=>item.id===row.value.projectId)!;
      const source=runtimeProject(saved.projects,String(old.value.projectId));
      const target=runtimeProject(projects,project.id);
      const projectRoot=finalRoots.get(String(old.value.projectId))!;
      const evidence=await readPrevisRestoreFiles(row.value,old.id,restoredFileHashes,projectRoot,entry=>{
        const owner=[...finalRoots].find(([,root])=>entry.startsWith(root+path.sep))!;
        return path.join(stage,owner[0],path.relative(owner[1],entry));
      });
      if(rebasePrevisTaskRestore(source,target,row.value,restoredFileHashes,old.value,evidence)){
        const rules=await projectSkillApplicationInstructions(stagedRuntime,target,'video');
        row.value.rules=rules;row.value.ruleHash=promptHash(rules);
      }
    }
    for (const [oldId, newId] of projectIds) {
      await access.guard();
      const final = path.join(runtime.root,newId);
      await fs.rename(path.join(stage, oldId), final); promoted.push(final);
    }
    await access.guard();
    runtime.store.transaction(() => {
      for (const project of projects) {ensure(!runtime.store.get('project', project.id), '新项目标识冲突'); runtime.store.put('project', project.id, project);}
      for (const task of tasks) {ensure(!runtime.store.get('task', task.id), '任务标识冲突'); runtime.store.put('task', task.id, task);}
      for (const row of records) {ensure(!runtime.store.get(row.kind, row.id), '历史记录标识冲突'); runtime.store.put(row.kind, row.id, row.value);}
    });
    committed = true; runtime.emit();
    return runtime.getProject(projectIds.get(manifest.projectId)!);
  } finally {
    await fs.rm(stage, {recursive: true, force: true});
    if (!committed) for (const directory of promoted) await fs.rm(directory, {recursive: true, force: true});
  }
}
