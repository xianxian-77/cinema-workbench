import type {FramePromptTask} from '../../shared/frame-types';
import type {ProductionTask} from '../../shared/production-types';
import type {SkillRecord, TrainingJob} from '../../shared/types';
import type {TaskCenterPage} from '../../shared/task-center-types';
import {
  canClearCenterTask,
  collectCenterTasks,
  filterCenterTasks,
  framePrevisCenterTasks,
  framePromptCenterTasks,
  partitionCenterTasks,
  TASKS_PER_PAGE,
  type CenterTask,
  type PrevisCenterSource,
  type TaskCenterProject,
  type TaskFilter,
} from '../../shared/task-center-state';
import type {Session} from './assistant-types';
import type {ProductionRuntime} from './contracts';
import type {Store} from '../core/store';
import {ensure} from '../core/files';
import {handleTaskHistory,type TaskHistoryPort} from './task-history';
import {summarizeAssistantSession} from './assistant-overview';
import {groupProjectIds, ownerProjectId} from './episodes';

type MediaCategory = Exclude<TaskFilter, 'all'>;
type MediaIndexRow = {
  id: string;
  projectId: string;
  kind: ProductionTask['kind'];
  targetType: ProductionTask['targetType'] | null;
  targetId: string;
  status: ProductionTask['status'];
  submissionState: ProductionTask['submissionState'] | null;
  remoteId: string | null;
  remoteResolution: ProductionTask['remoteResolution'] | null;
  createdAt: string;
  updatedAt: string;
  queuePaused: number | null;
  category: MediaCategory;
};
type MediaPageRow = MediaIndexRow & {segmentTitle: string | null};
type ProjectTaskDetailsRow = {id: string; assets: string; shots: string};
type MediaKeyRow = {id: string; updatedAt: string; category: MediaCategory; cleared: number};

/**
 * One shared classification source for totals, keys and pages. Keeping the
 * unresolved and status rules here prevents count/page drift while SQLite
 * limits every detail read to the requested page.
 */
const mediaTaskSource = `WITH episode_scope AS (
  SELECT episode.id AS projectId,
    COALESCE(json_extract(episode.payload,'$.parentProjectId'),episode.id) AS ownerId,
    json_extract(episode.payload,'$.archivedAt') AS episodeArchivedAt,
    json_extract(owner.payload,'$.archivedAt') AS ownerArchivedAt
  FROM records AS episode
  JOIN records AS owner ON owner.kind='project'
    AND owner.id=COALESCE(json_extract(episode.payload,'$.parentProjectId'),episode.id)
  WHERE episode.kind='project' AND json_valid(episode.payload) AND json_valid(owner.payload)
), media AS (
  SELECT task.id,task.rowid AS sequence,episode.projectId,episode.ownerId,
    json_extract(task.payload,'$.kind') AS kind,
    json_extract(task.payload,'$.targetType') AS targetType,
    json_extract(task.payload,'$.targetId') AS targetId,
    json_extract(task.payload,'$.status') AS status,
    json_extract(task.payload,'$.submissionState') AS submissionState,
    json_extract(task.payload,'$.remoteId') AS remoteId,
    json_extract(task.payload,'$.remoteResolution') AS remoteResolution,
    COALESCE(json_extract(task.payload,'$.createdAt'),'') AS createdAt,
    COALESCE(json_extract(task.payload,'$.updatedAt'),'') AS updatedAt,
    COALESCE(json_extract(task.payload,'$.queuePaused'),0) AS queuePaused,
    CASE WHEN COALESCE(length(json_extract(task.payload,'$.remoteResolution')),0)=0 AND (
      json_extract(task.payload,'$.status')='unknown'
      OR json_extract(task.payload,'$.submissionState') IN ('unknown','submitting')
      OR (json_extract(task.payload,'$.status')='cancelled' AND (
        json_extract(task.payload,'$.submissionState')='submitted'
        OR length(COALESCE(json_extract(task.payload,'$.remoteId'),''))>0
      ))
      OR (json_extract(task.payload,'$.kind')='video'
        AND json_extract(task.payload,'$.status')='cancelled'
        AND length(COALESCE(json_extract(task.payload,'$.submissionState'),''))=0)
    ) THEN 1 ELSE 0 END AS unresolved
  FROM records AS task
  JOIN episode_scope AS episode ON episode.projectId=json_extract(task.payload,'$.projectId')
  WHERE task.kind='task' AND json_valid(task.payload)
    AND episode.episodeArchivedAt IS NULL AND episode.ownerArchivedAt IS NULL
), classified AS (
  SELECT *,
    CASE
      WHEN unresolved=1 OR status='failed'
        OR (queuePaused AND status IN ('queued','running','pending')) THEN 'attention'
      WHEN status IN ('completed','cancelled') THEN 'done'
      ELSE 'active'
    END AS category
  FROM media
)`;

const hiddenMediaCte = `, hidden_ids AS (
  SELECT substr(value,7) AS id FROM json_each(?) WHERE value LIKE 'media:%'
)`;

function mediaScope(projectId: string, groupIds: string[], episodeId: string) {
  if (!projectId) return {sql: '1=1', params: [] as string[]};
  if (projectId === 'unassigned') return {sql: '0=1', params: [] as string[]};
  if (!episodeId) return {sql: 'task.ownerId=?', params: [groupIds[0] || projectId]};
  const placeholders = groupIds.map(() => '?').join(',');
  return {
    sql: `(task.projectId=? OR (task.kind='image' AND task.ownerId IN (${placeholders})))`,
    params: [episodeId, ...groupIds],
  };
}

function taskPageWindow(input: Record<string, unknown>, total: number) {
  const requestedSize = input.pageSize === undefined ? TASKS_PER_PAGE : Number(input.pageSize);
  ensure(Number.isSafeInteger(requestedSize) && requestedSize >= 1 && requestedSize <= 100, '每页任务数量须为 1–100');
  const pageSize = requestedSize;
  let requestedPage = Number(input.page);
  if (input.offset !== undefined) {
    const offset = Number(input.offset);
    ensure(Number.isSafeInteger(offset) && offset >= 0, '任务起始位置无效');
    requestedPage = Math.floor(offset / pageSize) + 1;
  }
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(pageCount, Number.isFinite(requestedPage) ? Math.trunc(requestedPage) || 1 : 1));
  return {page, pageCount, pageSize, offset: (page - 1) * pageSize};
}

function enrichTaskProjects(store: Pick<Store,'query'>, projects: TaskCenterProject[], targets: Set<string>) {
  if (!targets.size) return;
  const ids = [...targets];
  const rows = store.query<ProjectTaskDetailsRow>(`SELECT episode.id,
    COALESCE((
      SELECT json_group_array(json_object(
        'id',json_extract(asset.value,'$.id'),
        'name',json_extract(asset.value,'$.name'),
        'revisions',json(COALESCE((
          SELECT json_group_array(json_object(
            'id',json_extract(revision.value,'$.id'),
            'number',json_extract(revision.value,'$.number')
          )) FROM json_each(asset.value,'$.revisions') AS revision
        ),'[]'))
      )) FROM json_each(owner.payload,'$.assets') AS asset
    ),'[]') AS assets,
    COALESCE((
      SELECT json_group_array(json_object(
        'id',json_extract(shot.value,'$.id'),
        'order',json_extract(shot.value,'$.order'),
        'title',json_extract(shot.value,'$.title')
      )) FROM json_each(episode.payload,'$.shots') AS shot
    ),'[]') AS shots
    FROM records AS episode
    JOIN records AS owner ON owner.kind='project'
      AND owner.id=COALESCE(json_extract(episode.payload,'$.parentProjectId'),episode.id)
    WHERE episode.kind='project' AND json_valid(episode.payload) AND json_valid(owner.payload)
      AND episode.id IN (${ids.map(() => '?').join(',')})`, ids);
  const details = new Map(rows.map(row => [row.id, row]));
  for (const project of projects) {
    const row = details.get(project.id);
    if (!row) continue;
    project.assets = JSON.parse(row.assets) as TaskCenterProject['assets'];
    project.shots = JSON.parse(row.shots) as TaskCenterProject['shots'];
  }
}

function readPrevisTitles(store: Pick<Store,'query'>, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  return new Map(store.query<{taskId: string; title: string}>(`SELECT task.id AS taskId,json_extract(segment.value,'$.title') AS title
    FROM records AS task
    JOIN records AS project ON project.kind='project' AND project.id=json_extract(task.payload,'$.projectId')
    JOIN json_each(project.payload,'$.frame.programs') AS program
    JOIN json_each(program.value,'$.segments') AS segment
      ON json_extract(segment.value,'$.id')=json_extract(task.payload,'$.segmentId')
    WHERE task.kind='frame-previs-task' AND task.id IN (${ids.map(() => '?').join(',')})`, ids).map(row => [row.taskId, row.title]));
}

function sortCenterTasks(tasks: CenterTask[]) {
  return tasks.sort((first, second) => second.updatedAt.localeCompare(first.updatedAt) || first.key.localeCompare(second.key));
}

export type TaskCenterPort=TaskHistoryPort & Pick<ProductionRuntime,'getTask'> & {store:Pick<Store,'entries'|'query'>};
export async function listTaskCenter(input: Record<string, unknown>, runtime: TaskCenterPort): Promise<TaskCenterPage> {
  const filter = (input.filter || 'active') as TaskFilter;
  ensure(['active', 'attention', 'done', 'all'].includes(filter), '任务筛选无效');
  const projectId = typeof input.scopeProjectId === 'string' ? input.scopeProjectId : '';
  const rows = runtime.store.query<{id: string; title: string; parentProjectId: string | null; episodeNumber: number | null; episodeTitle: string | null; archivedAt: string | null; trainingJobId: string | null}>(`SELECT id,json_extract(payload,'$.title') AS title,json_extract(payload,'$.parentProjectId') AS parentProjectId,json_extract(payload,'$.episodeNumber') AS episodeNumber,json_extract(payload,'$.episodeTitle') AS episodeTitle,json_extract(payload,'$.archivedAt') AS archivedAt,json_extract(payload,'$.trainingJobId') AS trainingJobId FROM records WHERE kind='project' ORDER BY json_extract(payload,'$.updatedAt') DESC,id`);
  const indexed = new Map(rows.map(row => [row.id, row]));
  const groupedOwners = new Set(rows.flatMap(row => row.parentProjectId ? [row.parentProjectId] : []));
  const projects: TaskCenterProject[] = rows.map(row => {
    const owner = indexed.get(row.parentProjectId || row.id) || row;
    return {
      id: row.id,
      parentProjectId: row.parentProjectId || undefined,
      episodeNumber: row.episodeNumber || 1,
      episodeTitle: row.episodeTitle || `第${row.episodeNumber || 1}集`,
      title: `${owner.title || '未命名项目'}${groupedOwners.has(owner.id) ? ` · ${row.episodeTitle || `第${row.episodeNumber || 1}集`}` : ''}`,
      archivedAt: owner.archivedAt || row.archivedAt || undefined,
      trainingJobId: owner.trainingJobId || undefined,
      assets: [],
      shots: [],
    };
  });
  const selectedEpisode = typeof input.episodeId === 'string' ? input.episodeId : '';
  const scopedProject = projectId && projectId !== 'unassigned' ? runtime.store.get('project', projectId) : undefined;
  const groupIds = scopedProject ? groupProjectIds(runtime.store, projectId) : [];
  const episodeId = selectedEpisode || (scopedProject && ownerProjectId(runtime.store, projectId) !== projectId ? projectId : '');
  ensure(!selectedEpisode || groupIds.includes(selectedEpisode), '分集不属于当前项目');
  const scope = mediaScope(projectId, groupIds, episodeId);
  const inScope = (item: CenterTask) => {
    if (!projectId) return true;
    if (projectId === 'unassigned') return !item.projectIds.length;
    if (!episodeId) return item.projectIds.some(id => groupIds.includes(id));
    return item.projectIds.includes(episodeId) || item.kind === 'media' && item.source.kind === 'image' && groupIds.includes(item.source.projectId);
  };

  const sessionFields = ['id', 'projectId', 'status', 'modelBackoff', 'activity', 'handoff', 'updatedAt'];
  const sessions = runtime.store.query<{payload: string}>(`SELECT json_object(${sessionFields.map(field => `'${field}',json_extract(payload,'$.${field}')`).join(',')},
    'goal',substr(json_extract(payload,'$.goal'),1,2000),
    'input',json_object('text',substr(COALESCE(json_extract(payload,'$.pendingRequests[0].input.text'),json_extract(payload,'$.input.text'),json_extract(payload,'$.planningRequest.text')),1,2000)),
    'inFlight',CASE WHEN json_extract(payload,'$.inFlight') IS NOT NULL THEN json_object('action',json_extract(payload,'$.inFlight.action')) ELSE NULL END,
    'pending',CASE WHEN json_extract(payload,'$.pending') IS NOT NULL THEN json_object('action',json_extract(payload,'$.pending.action'),'message',substr(json_extract(payload,'$.pending.message'),1,2000),'command',json_extract(payload,'$.pending.command')) ELSE NULL END,
    'waits',json(COALESCE((SELECT json_group_array(json_object('kind',json_extract(value,'$.kind'),'id',json_extract(value,'$.id'))) FROM json_each(records.payload,'$.waits')),'[]')),
    'uncertain',CASE WHEN json_array_length(payload,'$.uncertain')>0 THEN json('[true]') ELSE json('[]') END) AS payload FROM records WHERE kind='assistant-session'`).map(row => {
    const session = JSON.parse(row.payload) as Session;
    return summarizeAssistantSession(session, projects.find(project => project.id === session.projectId)?.title);
  });
  const history = await handleTaskHistory('taskHistory.list', {}, runtime) as {hiddenKeys: string[]};
  const hiddenJson = JSON.stringify(history.hiddenKeys.filter(key => key.startsWith('media:')));

  const {jobs, skills} = await runtime.options.core.call('jobs.taskIndex') as {jobs: TrainingJob[]; skills: SkillRecord[]};
  const promptFields = ['id','projectId','status','phase','segmentIndex','inputSignature','notes','createdAt','updatedAt','completedSegments','totalSegments','error','programId','route'];
  const promptTasks = runtime.store.query<{payload:string}>(`SELECT json_object(${promptFields.map(field=>`'${field}',json_extract(payload,'$.${field}')`).join(',')}) AS payload FROM records WHERE kind='frame-prompt-task'`).map(row=>{
    const task=JSON.parse(row.payload) as FramePromptTask;
    if(typeof task.error!=='string')delete task.error;
    if(typeof task.programId!=='string')delete task.programId;
    if(typeof task.totalSegments!=='number'||!Number.isFinite(task.totalSegments))delete task.totalSegments;
    if(!['direct','previs'].includes(String(task.route)))delete task.route;
    return task;
  });
  const previsFields=['id','projectId','programId','segmentId','revision','status','createdAt','updatedAt','adoptedProgramId'];
  const previsTasks=runtime.store.query<{payload:string}>(`SELECT json_object(${previsFields.map(field=>`'${field}',json_extract(payload,'$.${field}')`).join(',')},'phase',substr(json_extract(payload,'$.phase'),1,1000),'error',substr(json_extract(payload,'$.error'),1,2000)) AS payload FROM records WHERE kind='frame-previs-task'`).map(row=>JSON.parse(row.payload) as PrevisCenterSource);
  const uploads:CenterTask[]=runtime.store.entries<import('../../shared/library-assets').LibraryAsset>('library-asset').map(({id:recordId,value:row})=>{
    const {id,projectId,episodeId,assetId,revisionId,projectName,name,version,status,category,error,updatedAt,origin}=row;
    const source={id,projectId,episodeId,assetId,revisionId,projectName,name,version,status,category,error,updatedAt,origin};
    return {key:'library:'+recordId,kind:'library',source,title:name+' · 上传到资料库',projectIds:[episodeId],projectName,
      group:status==='completed'?'done':status==='failed'||status==='waiting'?'attention':'active',
      status:({queued:'排队中',classifying:'正在分类',waiting:'等待同步',failed:'上传失败',completed:'已归档'})[status],
      next:category?projectName+' / '+category:'Codex 分类',updatedAt};
  });
  const auxiliary = sortCenterTasks([
    ...uploads,
    ...collectCenterTasks({projects, tasks: []}, jobs, sessions, skills),
    ...framePromptCenterTasks(promptTasks,projects),
    ...framePrevisCenterTasks(previsTasks,projects),
  ]);
  const {current: auxiliaryCurrent, cleared: auxiliaryCleared} = partitionCenterTasks(auxiliary, history.hiddenKeys);
  const scopedAuxiliary = auxiliaryCurrent.filter(inScope);
  const scopedAuxiliaryCleared = auxiliaryCleared.filter(inScope);

  const mediaCounts: Record<MediaCategory, number> = {active: 0, attention: 0, done: 0};
  for (const row of runtime.store.query<{category: MediaCategory; count: number}>(`${mediaTaskSource}${hiddenMediaCte}
    SELECT task.category,COUNT(*) AS count FROM classified AS task
    WHERE ${scope.sql} AND task.id NOT IN (SELECT id FROM hidden_ids)
    GROUP BY task.category`, [hiddenJson, ...scope.params])) mediaCounts[row.category] = row.count;
  const mediaCountsWithAll = {
    all: mediaCounts.active + mediaCounts.attention + mediaCounts.done,
    active: mediaCounts.active,
    attention: mediaCounts.attention,
    done: mediaCounts.done,
  };
  const auxiliaryCounts = {
    all: scopedAuxiliary.length,
    active: scopedAuxiliary.filter(item => item.group === 'active').length,
    attention: scopedAuxiliary.filter(item => item.group === 'attention').length,
    done: scopedAuxiliary.filter(item => item.group === 'done').length,
  };
  const counts = {
    all: mediaCountsWithAll.all + auxiliaryCounts.all,
    active: mediaCountsWithAll.active + auxiliaryCounts.active,
    attention: mediaCountsWithAll.attention + auxiliaryCounts.attention,
    done: mediaCountsWithAll.done + auxiliaryCounts.done,
  };

  const mediaKeyRows = runtime.store.query<MediaKeyRow>(`${mediaTaskSource}${hiddenMediaCte}
    SELECT task.id,task.updatedAt,task.category,
      CASE WHEN task.id IN (SELECT id FROM hidden_ids) THEN 1 ELSE 0 END AS cleared
    FROM classified AS task
    WHERE ${scope.sql} AND task.category='done'`, [hiddenJson, ...scope.params]);
  const clearableEntries = [
    ...mediaKeyRows.filter(row => !row.cleared).map(row => ({key: `media:${row.id}`, updatedAt: row.updatedAt})),
    ...scopedAuxiliary.filter(canClearCenterTask).map(item => ({key: item.key, updatedAt: item.updatedAt})),
  ].sort((first, second) => second.updatedAt.localeCompare(first.updatedAt) || first.key.localeCompare(second.key));
  const clearedEntries = [
    ...mediaKeyRows.filter(row => row.cleared).map(row => ({key: `media:${row.id}`, updatedAt: row.updatedAt})),
    ...scopedAuxiliaryCleared.filter(canClearCenterTask).map(item => ({key: item.key, updatedAt: item.updatedAt})),
  ].sort((first, second) => second.updatedAt.localeCompare(first.updatedAt) || first.key.localeCompare(second.key));
  const clearableKeys = clearableEntries.map(item => item.key);
  const clearedKeys = clearedEntries.map(item => item.key);

  const total = input.cleared === true ? clearedKeys.length : counts[filter];
  const window = taskPageWindow(input, total);
  const auxiliaryVisible = filterCenterTasks(input.cleared === true ? scopedAuxiliaryCleared : scopedAuxiliary, input.cleared === true ? 'all' : filter, '');
  const historyCondition = input.cleared === true
    ? 'task.id IN (SELECT id FROM hidden_ids)'
    : 'task.id NOT IN (SELECT id FROM hidden_ids)';
  const categoryCondition = input.cleared === true || filter === 'all' ? '' : 'AND task.category=?';
  const pageLimit = window.offset + window.pageSize;
  const mediaPageRows = runtime.store.query<MediaPageRow>(`${mediaTaskSource}${hiddenMediaCte}
    SELECT task.id,task.projectId,task.kind,task.targetType,task.targetId,task.status,
      task.submissionState,task.remoteId,task.remoteResolution,
      task.createdAt,task.updatedAt,task.queuePaused,task.category,
      (SELECT json_extract(segment.value,'$.title')
        FROM json_each(episode.payload,'$.frame.programs') AS program
        JOIN json_each(program.value,'$.segments') AS segment
          ON json_extract(segment.value,'$.id')=task.targetId
        WHERE task.targetType='segment' LIMIT 1) AS segmentTitle
    FROM classified AS task
    JOIN records AS episode ON episode.kind='project' AND episode.id=task.projectId
    WHERE ${scope.sql} AND ${historyCondition} ${categoryCondition}
    ORDER BY task.updatedAt DESC,task.id DESC LIMIT ?`,
  [hiddenJson, ...scope.params, ...(categoryCondition ? [filter] : []), pageLimit]);
  const mediaCandidates = collectCenterTasks({
    projects,
    tasks: mediaPageRows.map(row => ({
      id: row.id,
      projectId: row.projectId,
      kind: row.kind,
      targetType: row.targetType || undefined,
      targetId: row.targetId,
      status: row.status,
      submissionState: row.submissionState || undefined,
      remoteId: row.remoteId || undefined,
      remoteResolution: row.remoteResolution || undefined,
      queuePaused: Boolean(row.queuePaused),
      prompt: '',
      inputRevisionIds: [],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
  }, [], []);
  const merged = sortCenterTasks([...auxiliaryVisible, ...mediaCandidates]).slice(window.offset, window.offset + window.pageSize);
  const selectedMediaIds = merged.filter(item => item.kind === 'media').map(item => item.source.id);
  const pageMediaSourcesById = new Map(selectedMediaIds.map(id => [id, runtime.getTask(id)]).filter((entry): entry is [string, ProductionTask] => Boolean(entry[1])));
  const pageTargets = new Set(merged.flatMap(item => item.projectIds));
  enrichTaskProjects(runtime.store, projects, pageTargets);
  const previsIds = merged.filter(item => item.kind === 'previs').map(item => item.source.id);
  const previsTitles = readPrevisTitles(runtime.store, previsIds);
  const mediaRowsById = new Map(mediaPageRows.map(row => [row.id, row]));
  const items = await Promise.all(merged.map(async item => {
    if (item.kind === 'frame'||item.kind==='library') return item;
    if (item.kind === 'previs') {
      const title = previsTitles.get(item.source.id);
      return title ? {...item, title: `${title} · 白模 ${item.source.revision}`} : item;
    }
    if (item.kind === 'media') {
      const task = pageMediaSourcesById.get(item.source.id);
      if (!task) return item;
      const [updated] = collectCenterTasks({projects, tasks: [task]}, [], []);
      const segmentTitle = mediaRowsById.get(task.id)?.segmentTitle;
      return segmentTitle && updated.kind === 'media' ? {...updated, title: `${segmentTitle} · 视频`} : updated;
    }
    if (item.kind === 'training') return {...item, source: await runtime.options.core.call('jobs.get', {id: item.source.id}) as TrainingJob};
    const session = runtime.store.get<Session>('assistant-session', item.source.id);
    if (!session) return item;
    const source = summarizeAssistantSession(session, projects.find(project => project.id === session.projectId)?.title);
    return {...item, source, next: source.blockedReason && source.blockedReason !== item.source.blockedReason ? source.blockedReason : item.next};
  }));
  for(const item of items){
    const source=item.source as unknown as Record<string,unknown>;
    if(Object.hasOwn(source,'error')&&typeof source.error!=='string')delete source.error;
  }
  return {
    items,
    projects,
    counts,
    total,
    page: window.page,
    pageCount: window.pageCount,
    offset: window.offset,
    clearableKeys,
    clearedKeys,
  };
}
