import {ensure} from '../core/files';
import type {ProductionProject} from '../../shared/production-types';
import path from 'node:path';
import type {ProductionOptions,ProductionRuntime} from './contracts';
import type {ProductionTask} from '../../shared/production-types';
import type {SkillMetrics} from '../../shared/model-metrics';
import type {Store} from '../core/store';
import {measureModel} from '../core/model-metrics';
import {groupProjectIds} from './episodes';
import {createModelPool} from '../core/model-pool';
import type {ModelExecutionContext} from '../../shared/model-execution';
import {reportModelTiming} from '../core/model-timing';
import {FRAME_ASSET_PLAN_CONCURRENCY} from '../../shared/frame-production';
import {frameAutomationRunId} from './frame/automation-context';
type InstrumentedModelOptions=NonNullable<Parameters<NonNullable<ProductionOptions['core']['runFrame']>>[3]>
 & NonNullable<Parameters<NonNullable<ProductionOptions['core']['runConversation']>>[3]>
 & NonNullable<Parameters<ProductionOptions['core']['runProduction']>[3]>;
export function frameAutomationModelCalls(store:Pick<Store,'query'>,projectId:string,runId?:string):number {
 const owner=runId?" AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.frameAutomationRunId') END=?":'';
 return store.query<{count:number}>("SELECT COUNT(*) AS count FROM records WHERE kind='model-call' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.projectId') END=?"+owner,runId?[projectId,runId]:[projectId])[0].count;
}
export function instrumentProductionCore(core:ProductionOptions['core'],store:Pick<Store,'get'|'put'|'query'>,root:string):ProductionOptions['core']{
 const pool=createModelPool(FRAME_ASSET_PLAN_CONCURRENCY);
 const generalPool=createModelPool(2);
 const reservations=new Map<string,number>();
 const wrapped={...core,call:(action:string,input?:unknown)=>core.call(action,input)};
 for(const name of ['runFrame','runConversation','runProduction'] as const){const run=core[name];if(!run)continue;
  wrapped[name]=(async(directory:string,prompt:string,schema:unknown,options?:InstrumentedModelOptions)=>{
   const relative=path.relative(root,directory);
   const legacyProjectId=!relative.startsWith('..')&&!path.isAbsolute(relative)?relative.split(path.sep)[0]:undefined;
   const context:ModelExecutionContext=options?.executionContext||{projectId:legacyProjectId||undefined,stage:options?.stage||''};
   const projectId=context.projectId;
   const runId=projectId?frameAutomationRunId(projectId):undefined;
   const reservationKey=runId&&projectId?JSON.stringify([projectId,runId]):undefined;
   const queued=Date.now();let acquired=false;
   reportModelTiming(options?.onTiming,{phase:'queue',state:'started',at:new Date(queued).toISOString()});
   const execute=()=>pool.run(async()=>{
    acquired=true;const queueDurationMs=Math.max(0,Date.now()-queued);
    reportModelTiming(options?.onTiming,{phase:'queue',state:'completed',at:new Date().toISOString(),durationMs:queueDurationMs});
    if(projectId&&runId&&reservationKey){
      const automation=store.get<ProductionProject>('project',projectId)?.frame?.automation;
      ensure(automation?.id===runId&&automation.status==='running','自动制作已暂停或更换轮次，未发起文字调用');
      const count=frameAutomationUsedModelCalls(store,projectId,automation);
      ensure(count+(reservations.get(reservationKey)||0)<automation.maxModelCalls,'本轮文字调用预算已用完');
      reservations.set(reservationKey,(reservations.get(reservationKey)||0)+1);
    }
    let reserved=Boolean(reservationKey);
    const releaseReservation=()=>{
      if(!reservationKey||!reserved)return;
      reserved=false;
      const remaining=(reservations.get(reservationKey)||1)-1;
      if(remaining)reservations.set(reservationKey,remaining);else reservations.delete(reservationKey);
    };
    try{
      return await measureModel({directory,prompt,images:options?.images},()=>core[name]!.call(core,directory,prompt,schema,options),metric=>{
        metric.queuedAt=new Date(queued).toISOString();metric.queueDurationMs=queueDurationMs;
        const stage=context.stage||options?.stage;if(stage)metric.stage=stage;
        if(projectId)metric.projectId=projectId;
        if(runId)metric.frameAutomationRunId=runId;
        if(context.sessionId)metric.sessionId=context.sessionId;
        if(context.identity)metric.identity=context.identity;
        if(context.staticContext)metric.staticContext=context.staticContext;
        try{store.put('model-call',metric.id,metric);}
        finally{releaseReservation();}
      });
    }
    finally{releaseReservation();}
   },options?.signal);
   try {return await (context.workload==='asset-plan'?execute():generalPool.run(execute,options?.signal));}
   finally {if(!acquired)reportModelTiming(options?.onTiming,{phase:'queue',state:'failed',at:new Date().toISOString(),durationMs:Math.max(0,Date.now()-queued)});}
  }) as typeof run;
 }return wrapped;
}
export function frameAutomationUsedModelCalls(store:Pick<Store,'query'>,projectId:string,run:NonNullable<NonNullable<ProductionProject['frame']>['automation']>):number {
 return run.budgetScope==='run'?(run.olderModelCalls??0)+frameAutomationModelCalls(store,projectId,run.id):Math.max(0,frameAutomationModelCalls(store,projectId)-run.modelCallBaseline);
}
export function skillMetrics(runtime:Pick<ProductionRuntime,'getProject'> & {store:Pick<Store,'get'|'query'>},projectId:string):SkillMetrics{
 const project=runtime.getProject(projectId),ids=groupProjectIds(runtime.store,project.id);
 const placeholders=ids.map(()=>'?').join(',');
 type CallRow={stage:string;durationMs:number;status:string;inputTokens:number|null;outputTokens:number|null;cachedInputTokens:number|null;hasUsage:number};
 const calls=runtime.store.query<CallRow>(`SELECT json_extract(payload,'$.stage') AS stage,json_extract(payload,'$.durationMs') AS durationMs,json_extract(payload,'$.status') AS status,json_extract(payload,'$.usage.inputTokens') AS inputTokens,json_extract(payload,'$.usage.outputTokens') AS outputTokens,json_extract(payload,'$.usage.cachedInputTokens') AS cachedInputTokens,json_type(payload,'$.usage')='object' AS hasUsage FROM records WHERE kind='model-call' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.projectId') END IN (${placeholders}) ORDER BY rowid DESC`,ids);
 type TaskRow=Pick<ProductionTask,'id'|'filePath'|'status'> & {compilation:string|null;submitted:number;retried:number};
 const tasks=runtime.store.query<TaskRow>(`SELECT id,json_extract(payload,'$.filePath') AS filePath,json_extract(payload,'$.status') AS status,json_extract(payload,'$.skillApplication.compilation') AS compilation,json_type(payload,'$.budgetReservation')='object' AS submitted,length(COALESCE(json_extract(payload,'$.retryOfTaskId'),''))>0 AS retried FROM records WHERE kind='task' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.projectId') END IN (${placeholders}) AND json_extract(payload,'$.kind') IN ('image','video') ORDER BY rowid DESC`,ids);
 const stages=new Map<string,SkillMetrics['stages'][number]>();for(const call of calls){const row=stages.get(call.stage)||{stage:call.stage,calls:0,durationMs:0,failed:0};row.calls++;row.durationMs+=call.durationMs;row.failed+=Number(call.status==='failed');stages.set(call.stage,row);}
 const adopted=new Set(project.assets.flatMap(asset=>asset.revisions.filter(row=>row.id===asset.adoptedRevisionId).map(row=>row.imagePath)));
 const videoIds=new Set([...(project.frame?.programs.find(row=>row.id===project.frame?.selectedProgramId)?.segments.map(row=>row.adoptedTaskId)||[]),...project.shots.map(row=>row.adoptedTaskId)]);
 return {calls:calls.length,durationMs:calls.reduce((n,row)=>n+row.durationMs,0),inputTokens:calls.reduce((n,row)=>n+(row.inputTokens||0),0),outputTokens:calls.reduce((n,row)=>n+(row.outputTokens||0),0),cachedInputTokens:calls.reduce((n,row)=>n+(row.cachedInputTokens||0),0),unknownUsageCalls:calls.filter(row=>!row.hasUsage).length,stages:[...stages.values()],compiled:tasks.filter(row=>row.compilation==='compiled').length,reused:tasks.filter(row=>['authored','cached'].includes(row.compilation||'')).length,submitted:tasks.filter(row=>row.submitted).length,completed:tasks.filter(row=>row.status==='completed').length,adopted:tasks.filter(row=>videoIds.has(row.id)||row.filePath&&adopted.has(row.filePath)).length,retries:tasks.filter(row=>row.retried).length};
}
