import type {Store} from '../core/store';
import type {ProductionTask,ProductionBatch,ProductionProject} from '../../shared/production-types';
import type {Session} from './assistant-types';
import {blocksGeneration} from '../../shared/task-state';

type Reader = Pick<Store,'query'|'get'>;
const field = (name:string) => `CASE WHEN json_valid(payload) THEN json_extract(payload,'$.${name}') END`;
export interface TaskQuery {
  projectIds?: readonly string[];
  ids?: readonly string[];
  kinds?: readonly ProductionTask['kind'][];
  statuses?: readonly ProductionTask['status'][];
  targetIds?: readonly string[];
  frameAutomationRunId?: string;
  limit?: number;
  order?: 'newest'|'oldest';
  blockingOnly?:boolean;
}

export type QueueTaskProjection=Pick<ProductionTask,'id'|'projectId'|'kind'|'status'|'submissionState'|'remoteResolution'|'remoteId'|'queuePaused'|'batchId'> & {hasInputs:number};

const unresolvedCondition=`(COALESCE(${field('remoteResolution')},'')='' AND (${field('status')}='unknown' OR ${field('submissionState')} IN ('unknown','submitting') OR (${field('status')}='cancelled' AND (${field('submissionState')}='submitted' OR length(${field('remoteId')})>0))))`;
const legacyUnresolvedCondition=`(${field('kind')}='video' AND ${field('status')}='cancelled' AND COALESCE(${field('submissionState')},'')='' AND COALESCE(${field('remoteResolution')},'')='')`;

function inCondition(conditions:string[],parameters:(string|number|null)[],field:string,values:readonly string[]|undefined) {
  if(!values)return;
  if(!values.length){conditions.push('0');return;}
  conditions.push(`${field} IN (${values.map(()=>'?').join(',')})`);
  parameters.push(...values);
}

export function createTaskRepository(store:Reader) {
  function query(input:TaskQuery={}):ProductionTask[]{
    const conditions=["kind='task'",'json_valid(payload)'],parameters:(string|number|null)[]=[];
    inCondition(conditions,parameters,field('projectId'),input.projectIds);
    inCondition(conditions,parameters,'id',input.ids);
    inCondition(conditions,parameters,field('kind'),input.kinds);
    inCondition(conditions,parameters,field('status'),input.statuses);
    inCondition(conditions,parameters,field('targetId'),input.targetIds);
    if(input.blockingOnly)conditions.push(`(${field('status')} IN ('queued','running','pending','unknown') OR ${unresolvedCondition} OR ${legacyUnresolvedCondition})`);
    if(input.frameAutomationRunId){conditions.push(`${field('frameAutomationRunId')}=?`);parameters.push(input.frameAutomationRunId);}
    const limit=input.limit===undefined?'':' LIMIT ?';
    if(input.limit!==undefined)parameters.push(Math.max(0,Math.min(10000,Math.trunc(input.limit))));
    const order=input.order==='newest'?`${field('updatedAt')} DESC,rowid DESC`:input.order==='oldest'?'rowid ASC':'rowid DESC';
    return store.query<{payload:string}>(`SELECT payload FROM records WHERE ${conditions.join(' AND ')} ORDER BY ${order}${limit}`,parameters).map(row=>JSON.parse(row.payload) as ProductionTask);
  }
  return {
    query,
    pendingRemoteIds:():string[]=>store.query<{id:string}>(`SELECT id FROM records WHERE kind='task' AND json_valid(payload)
      AND ${field('status')}='pending' AND ${field('kind')} IN ('image','video')
      AND COALESCE(${field('queuePaused')},0)=0 AND length(${field('remoteId')})>0 ORDER BY rowid ASC`).map(row=>row.id),
    queueProjection:():QueueTaskProjection[]=>{
      if(store.query<{id:string}>('SELECT id FROM malformed_task_index LIMIT 1').length)throw new Error('malformed JSON task record');
      return store.query<QueueTaskProjection>(`SELECT id,
      project_id AS projectId,kind,status,submission_state AS submissionState,
      remote_resolution AS remoteResolution,remote_id AS remoteId,queue_paused AS queuePaused,batch_id AS batchId,
      has_inputs AS hasInputs
      FROM task_index WHERE status IN ('queued','running','pending','unknown') OR unresolved=1
        OR id IN (
          SELECT member.value FROM batch_index AS batch,json_each(batch.task_ids_json) AS member
          WHERE COALESCE(batch.status,'queued') NOT IN ('completed','paused','cancelled')
            OR EXISTS(
              SELECT 1 FROM json_each(batch.task_ids_json) AS candidate
              JOIN task_index AS member_task ON member_task.id=candidate.value
              WHERE member_task.status NOT IN ('completed','failed','cancelled') OR member_task.unresolved=1
            )
        )
      ORDER BY sequence ASC`);
    },
    activeBatches:():ProductionBatch[]=>store.query<{id:string;projectId:string;kind:ProductionBatch['kind'];status:ProductionBatch['status'];concurrency:number;taskIds:string;createdAt:string;updatedAt:string}>(
      `SELECT id,project_id AS projectId,kind,status,concurrency,task_ids_json AS taskIds,created_at AS createdAt,updated_at AS updatedAt
       FROM batch_index AS batch WHERE COALESCE(status,'queued') NOT IN ('completed','cancelled','paused')
         OR EXISTS(
           SELECT 1 FROM json_each(batch.task_ids_json) AS member
           JOIN task_index AS task ON task.id=member.value
           WHERE task.status NOT IN ('completed','failed','cancelled') OR task.unresolved=1
         )
       ORDER BY sequence ASC`,
    ).map(row=>({...row,taskIds:JSON.parse(row.taskIds) as string[]})),
    frameRunSubmissions:(projectId:string,runId:string):number=>store.query<{count:number}>(`SELECT count(*) AS count FROM records WHERE kind='task' AND json_valid(payload)
      AND ${field('projectId')}=? AND ${field('frameAutomationRunId')}=? AND ${field('budgetReservation')} IS NOT NULL`,[projectId,runId])[0].count,
    reservedRetryCount:(projectId:string,rootTaskId:string,excludingId:string):number=>store.query<{count:number}>(`SELECT count(*) AS count FROM records WHERE kind='task' AND json_valid(payload)
      AND ${field('projectId')}=? AND id<>? AND COALESCE(NULLIF(${field('automation.rootTaskId')},''),${field('id')})=?
      AND length(${field('retryOfTaskId')})>0 AND ${field('budgetReservation')} IS NOT NULL`,[projectId,excludingId,rootTaskId])[0].count,
    unreservedFrameSubmissions:(projectId?:string):Array<{id:string;value:ProductionTask}>=>{
      const conditions=["kind='task'",'json_valid(payload)',`${field('kind')}='video'`,`${field('targetType')}='segment'`,
        `length(${field('frame.inputSignature')})>0`,`substr(${field('frame.inputSignature')},1,9)<>'imported:'`,`substr(${field('frame.inputSignature')},1,15)<>'imported-video:'`,
        `${field('budgetReservation')} IS NULL`,`COALESCE(${field('submissionState')},'')<>'confirmed-not-submitted'`,
        `(length(${field('remoteId')})>0 OR ${field('submissionState')}='submitted' OR (${field('status')}='completed' AND length(${field('filePath')})>0))`];
      const parameters:string[]=[];
      if(projectId){conditions.push(`${field('projectId')}=?`);parameters.push(projectId);}
      return store.query<{id:string;payload:string}>(`SELECT id,payload FROM records WHERE ${conditions.join(' AND ')} ORDER BY rowid ASC`,parameters).map(row=>({id:row.id,value:JSON.parse(row.payload) as ProductionTask}));
    },
    project:(id:string)=>query({projectIds:[id]}),
    adopted:(project:ProductionProject)=>query({ids:[...new Set(project.frame?.programs.find(program=>program.id===project.frame?.selectedProgramId)?.segments.flatMap(segment=>segment.adoptedTaskId?[segment.adoptedTaskId]:segment.continuityTaskId?[segment.continuityTaskId]:[])||[])]}),
    blocking:(projectIds:readonly string[],kind?:ProductionTask['kind'],targetId?:string)=>query({projectIds,kinds:kind?[kind]:undefined,targetIds:targetId?[targetId]:undefined,blockingOnly:true}).filter(blocksGeneration),
    batches:(projectIds:readonly string[]):ProductionBatch[]=>{
      const conditions=["kind='batch'",'json_valid(payload)'],parameters:(string|number|null)[]=[];
      inCondition(conditions,parameters,field('projectId'),projectIds);
      return store.query<{payload:string}>(`SELECT payload FROM records WHERE ${conditions.join(' AND ')} ORDER BY rowid DESC`,parameters).map(row=>JSON.parse(row.payload) as ProductionBatch);
    },
  };
}

export function createSessionRepository(store:Reader){
  function query(input:{projectIds?:readonly string[];ownerId?:string;id?:string;limit?:number;withoutProject?:boolean}={}):Session[]{
    const conditions=["kind='assistant-session'",'json_valid(payload)'],parameters:(string|number|null)[]=[];
    inCondition(conditions,parameters,field('projectId'),input.projectIds);
    if(input.withoutProject)conditions.push(`${field('projectId')} IS NULL`);
    if(input.ownerId){conditions.push(`COALESCE(${field('ownerId')},${field('senderId')})=?`);parameters.push(input.ownerId);}
    if(input.id){conditions.push(`${field('id')}=?`);parameters.push(input.id);}
    const limit=input.limit===undefined?'':' LIMIT ?';
    if(input.limit!==undefined)parameters.push(Math.max(0,Math.min(10000,Math.trunc(input.limit))));
    return store.query<{payload:string}>(`SELECT payload FROM records WHERE ${conditions.join(' AND ')} ORDER BY rowid DESC${limit}`,parameters).map(row=>JSON.parse(row.payload) as Session);
  }
  return {query,byId:(id:string)=>query({id,limit:1})[0],project:(id:string)=>query({projectIds:[id]})};
}
