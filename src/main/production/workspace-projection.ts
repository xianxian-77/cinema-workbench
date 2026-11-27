import path from 'node:path';
import type { Store } from '../core/store';
import type { GenerationActivityTask,WorkspaceTaskSummary,WorkspaceTaskCounts,WorkspaceTaskFilter,WorkspaceTaskPage,WorkspaceUsage } from '../../shared/production-types';
import {needsTaskResolution} from '../../shared/task-state';
import type {FrameActivity} from '../../shared/production-commands';
import {ensure} from '../core/files';
import {taskTimeRanges} from '../../shared/workspace-task-usage';

function taskSummary<Result extends WorkspaceTaskSummary | GenerationActivityTask>(json: string): Result {
  const summary = JSON.parse(json) as Record<string, unknown>;
  for (const key of ['targetName', 'remoteId', 'submissionState', 'remoteResolution', 'queuePaused']) {
    if (summary[key] === null) delete summary[key];
  }
  if (summary.queuePaused !== undefined) summary.queuePaused = Boolean(summary.queuePaused);
  return summary as unknown as Result;
}

export function workspaceFrameActivity(store:Pick<Store,'query'>,projectId?:string):FrameActivity[] {
  return store.query<{id:string;kind:string;projectId:string;title:string;project:string}>(`WITH valid AS (
    SELECT id,kind,CASE WHEN json_valid(payload) THEN payload END AS payload FROM records
    WHERE kind IN ('frame-prompt-task','frame-previs-task','project')
  ) SELECT task.id,task.kind,episode.id AS projectId,json_extract(task.payload,'$.phase') AS title,
    json_extract(owner.payload,'$.title') AS project
    FROM valid AS task
    JOIN valid AS episode ON episode.kind='project' AND episode.id=json_extract(task.payload,'$.projectId')
    JOIN valid AS owner ON owner.kind='project' AND owner.id=COALESCE(json_extract(episode.payload,'$.parentProjectId'),episode.id)
    WHERE ((task.kind='frame-prompt-task' AND json_extract(task.payload,'$.status')='running')
      OR (task.kind='frame-previs-task' AND json_extract(task.payload,'$.status') IN ('planning','rendering')))
      AND json_extract(owner.payload,'$.archivedAt') IS NULL AND json_extract(episode.payload,'$.archivedAt') IS NULL
      ${projectId?'AND episode.id=?':''}
    ORDER BY json_extract(task.payload,'$.updatedAt') DESC,task.id`,projectId?[projectId]:[]).map(task=>({
      id:`${task.kind==='frame-prompt-task'?'frame-prompt':'frame-previs'}:${task.id}`,
      title:task.title||(task.kind==='frame-prompt-task'?'生成视频提示词':'生成预演'),
      projectId:task.projectId,project:task.project,
      ...(task.kind==='frame-prompt-task'?{action:'frame.program.generate' as const}:{}),
    }));
}

/** Persistent generation badges need live task status while the full workbench is hidden. */
function workspaceGenerationQuery(){
  return `SELECT json_object(
    'id',task.id,'projectId',episode.id,'projectTitle',owner.title,
    'kind',task.kind,'targetId',task.target_id,
    'targetName',COALESCE(
      (SELECT json_extract(asset.value,'$.name') FROM json_each(owner.assets_json) AS asset WHERE json_extract(asset.value,'$.id')=task.target_id LIMIT 1),
      (SELECT json_extract(shot.value,'$.title') FROM json_each(episode.shots_json) AS shot WHERE json_extract(shot.value,'$.id')=task.target_id LIMIT 1)
    ),
    'status',task.status,'createdAt',task.created_at,'updatedAt',task.updated_at,'remoteId',task.remote_id,
    'submissionState',task.submission_state,'remoteResolution',task.remote_resolution,'queuePaused',task.queue_paused) AS summary
    FROM task_index AS task
    JOIN project_index AS episode ON episode.id=task.project_id
    JOIN project_index AS owner ON owner.id=episode.owner_id
    WHERE task.status IN ('queued','running','pending','unknown','cancelled') AND task.kind IN ('image','video')
      AND episode.archived_at IS NULL AND owner.archived_at IS NULL
    ORDER BY task.sequence DESC`;
}
function parseGenerationTasks(rows:{summary:string}[]):GenerationActivityTask[]{
  return rows.map(row=>taskSummary<GenerationActivityTask>(row.summary))
    .filter(task=>task.queuePaused||['queued','running','pending','unknown'].includes(task.status)||needsTaskResolution(task));
}
export async function workspaceGenerationTasksAsync(store:Pick<Store,'queryAsync'>):Promise<GenerationActivityTask[]>{
  return parseGenerationTasks(await store.queryAsync<{summary:string}>(workspaceGenerationQuery()));
}

const workspaceTaskSource = `WITH classified AS (
  SELECT task.*
  FROM task_index AS task
  JOIN project_index AS episode ON episode.id=task.project_id
  JOIN project_index AS owner ON owner.id=episode.owner_id
  WHERE episode.archived_at IS NULL AND owner.archived_at IS NULL
)`;

function workspaceSummaryQuery(condition:string,events:boolean,suffix:string){
  return `${workspaceTaskSource} SELECT json_object(
    'id',task.id,'projectId',episode.id,'kind',task.kind,
    'targetName',COALESCE((SELECT json_extract(asset.value,'$.name') FROM json_each(owner.assets_json) AS asset WHERE json_extract(asset.value,'$.id')=task.target_id LIMIT 1), (SELECT json_extract(shot.value,'$.title') FROM json_each(episode.shots_json) AS shot WHERE json_extract(shot.value,'$.id')=task.target_id LIMIT 1)),
    'targetId',task.target_id,'status',task.status,
    'createdAt',task.created_at,'updatedAt',task.updated_at,
    'remoteId',task.remote_id,'submissionState',task.submission_state,
    'remoteResolution',task.remote_resolution,'queuePaused',task.queue_paused,
    'events',${events?"json(COALESCE((SELECT json_group_array(json_object('status',json_extract(event.value,'$.status'),'createdAt',json_extract(event.value,'$.createdAt'))) FROM json_each(task.events_json) AS event),'[]'))":"NULL"}) AS summary
    FROM classified AS task
    JOIN project_index AS episode ON episode.id=task.project_id
    JOIN project_index AS owner ON owner.id=episode.owner_id
    WHERE ${condition} ORDER BY task.updated_at DESC,task.id ${suffix}`;
}
function parseWorkspaceSummaries(rows:{summary:string}[],events:boolean){
  return rows.map(row => {
      const summary=taskSummary<WorkspaceTaskSummary>(row.summary);
      if(!events)delete summary.events;
      return summary;
    });
}
async function readWorkspaceSummariesAsync(store:Pick<Store,'queryAsync'>,condition:string,params:Array<string|number>=[],events=false,suffix=''):Promise<WorkspaceTaskSummary[]>{
  return parseWorkspaceSummaries(await store.queryAsync<{summary:string}>(workspaceSummaryQuery(condition,events,suffix),params),events);
}

/** Only ongoing and unresolved tasks are transported during ordinary workspace refreshes. */
export function workspaceTaskSummariesAsync(store:Pick<Store,'queryAsync'>):Promise<WorkspaceTaskSummary[]>{
  return readWorkspaceSummariesAsync(store,"task.status IN ('queued','running','pending','unknown') OR task.unresolved=1");
}

export async function workspaceTaskCountsAsync(store:Pick<Store,'queryAsync'>):Promise<WorkspaceTaskCounts>{
  const counts:WorkspaceTaskCounts={attention:0,processing:0,completed:0};
  for(const row of await store.queryAsync<{category:WorkspaceTaskFilter;count:number}>(`${workspaceTaskSource} SELECT category,COUNT(*) AS count FROM classified WHERE category IS NOT NULL GROUP BY category`))counts[row.category]=row.count;
  return counts;
}

function workspacePage(input:Record<string,unknown>){
  const offset=Number(input.offset??0),limit=Number(input.limit??20);
  ensure(Number.isSafeInteger(offset)&&offset>=0,'任务起始位置无效');
  ensure(Number.isSafeInteger(limit)&&limit>=1&&limit<=100,'每页任务数量须为 1–100');
  return {offset,limit};
}

export async function workspaceTaskPageAsync(store:Pick<Store,'queryAsync'>,input:Record<string,unknown>):Promise<WorkspaceTaskPage>{
  const filter=input.filter as WorkspaceTaskFilter;
  ensure(['attention','processing','completed'].includes(filter),'任务筛选无效');
  const {offset,limit}=workspacePage(input);
  const total=(await workspaceTaskCountsAsync(store))[filter];
  const items=await readWorkspaceSummariesAsync(store,'task.category=?',[filter,limit,offset],false,'LIMIT ? OFFSET ?');
  return {items,total,offset,hasMore:offset+items.length<total};
}

export async function workspaceUsageAsync(store:Pick<Store,'queryAsync'>,input:Record<string,unknown>,now=Date.now()):Promise<WorkspaceUsage>{
  const boundaries=input.boundaries as number[];
  ensure(Array.isArray(boundaries)&&boundaries.length>=2&&boundaries.length<=43,'日历日期范围无效');
  ensure(boundaries.every((value,index)=>Number.isSafeInteger(value)&&Math.abs(value)<=8640000000000000&&(!index||value>boundaries[index-1]&&value-boundaries[index-1]<=26*3600000)),'日历边界无效');
  const dayStart=Number(input.dayStart),dayIndex=boundaries.indexOf(dayStart);
  ensure(dayIndex>=0&&dayIndex<boundaries.length-1,'请选择日历范围内的日期');
  const {offset,limit}=workspacePage(input),start=boundaries[0],end=boundaries.at(-1)!;
  const tasks=await readWorkspaceSummariesAsync(store,`EXISTS(SELECT 1 FROM json_each(task.events_json) event WHERE json_extract(event.value,'$.createdAt')<?)
    AND (task.updated_at>=? OR task.status IN ('running','pending') OR EXISTS(SELECT 1 FROM json_each(task.events_json) event WHERE json_extract(event.value,'$.createdAt')>=? AND json_extract(event.value,'$.createdAt')<?))
    OR task.updated_at>=? AND task.updated_at<?`,[new Date(end).toISOString(),new Date(start).toISOString(),new Date(start).toISOString(),new Date(end).toISOString(),new Date(start).toISOString(),new Date(end).toISOString()],true);
  const ranges=taskTimeRanges(tasks,now);
  const days=boundaries.slice(0,-1).map((day,index)=>{
    const dayEnd=boundaries[index+1];
    return {start:day,end:dayEnd,milliseconds:ranges.reduce((sum,range)=>sum+Math.max(0,Math.min(range.end,dayEnd)-Math.max(range.start,day)),0),
      missing:tasks.filter(task=>task.status!=='queued'&&Date.parse(task.updatedAt)>=day&&Date.parse(task.updatedAt)<dayEnd&&!(task.events||[]).some(event=>['running','pending'].includes(event.status))).length};
  });
  const selected=ranges.filter(range=>range.start<boundaries[dayIndex+1]&&range.end>dayStart).map(range=>({task:{...range.task,events:undefined},start:Math.max(range.start,dayStart),end:Math.min(range.end,boundaries[dayIndex+1])}));
  return {days,ranges:selected.slice(offset,offset+limit),total:selected.length,offset,hasMore:offset+limit<selected.length};
}

/** References explicitly attached to shots, followed by adopted scene / atmosphere assets. */
export async function workspaceStoryboardPathsAsync(store:Pick<Store,'queryAsync'>,root:string):Promise<Map<string,string[]>>{
  type IndexRow = {id:string;ownerId:string;shotsJson:string;assetsJson:string;framesJson:string};
  return buildStoryboardPaths(await store.queryAsync<IndexRow>(`SELECT episode.id,owner.id AS ownerId,episode.shots_json AS shotsJson,owner.assets_json AS assetsJson,owner.reference_frames_json AS framesJson
    FROM project_index AS episode JOIN project_index AS owner ON owner.id=episode.owner_id ORDER BY episode.rowid DESC`),root);
}
function buildStoryboardPaths(rows:Array<{id:string;ownerId:string;shotsJson:string;assetsJson:string;framesJson:string}>,root:string):Map<string,string[]>{
  type Shot={sourceFrameIds?:string[]};
  type Asset={kind?:string;purpose?:string;coverPath?:string};
  type Frame={id?:string;imagePath?:string;status?:string};
  const images = new Map<string, string[]>();
  for(const row of rows){
    const shots=JSON.parse(row.shotsJson) as Shot[];
    const assets=JSON.parse(row.assetsJson) as Asset[];
    const frames=JSON.parse(row.framesJson) as Frame[];
    const frameById=new Map(frames.map(frame=>[frame.id,frame]));
    const paths:string[]=[];
    const add=(value:string|undefined)=>{
      if(!value||paths.length>=3)return;
      const resolved=path.isAbsolute(value)?value:path.resolve(root,row.ownerId,value);
      if(!paths.includes(resolved))paths.push(resolved);
    };
    for(const shot of shots){
      for(const id of shot.sourceFrameIds||[]){
        const frame=frameById.get(id);
        if(frame?.status==='ready')add(frame.imagePath);
      }
    }
    for(const asset of assets){
      if(asset.kind==='scene'||asset.purpose==='atmosphere'||asset.purpose==='environment')add(asset.coverPath);
    }
    images.set(row.id,paths);
  }
  return images;
}
