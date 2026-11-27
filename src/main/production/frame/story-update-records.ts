import type {FrameStoryUpdateTask,FrameStoryUpdateListInput,FrameStoryUpdateList,FrameStoryUpdateSummary} from '../../../shared/frame-story-update';
import {ensure} from '../../core/files';
import {frameHash} from './hash';
import {frameStoryValid} from './story-source';

export interface StoryUpdateRecordPort {
  get<T>(kind:string,id:string):T|undefined;
  put<T>(kind:string,id:string,value:T):void;
  query<T>(sql:string,parameters:Array<string|number|null>):T[];
  transaction<T>(operation:()=>T):T;
}

function promotesStageSource(previous:FrameStoryUpdateTask,next:FrameStoryUpdateTask):boolean {
  const before=previous.source,after=next.source;
  return previous.status==='running'&&next.status==='running'&&!!previous.runId&&previous.runId===next.runId
    &&previous.phase==='requirements'&&next.phase==='requirements'&&!previous.requirementsExtracted&&!next.requirementsExtracted
    &&before.id===before.breakdownCandidateId&&!before.shots.length&&!!before.breakdown?.scenes.length
    &&after.breakdownCandidateId===before.breakdownCandidateId&&after.shots.length>0
    &&after.scriptSignature===before.scriptSignature&&after.scriptText===before.scriptText&&frameHash(after.sourceUnits)===frameHash(before.sourceUnits)
    &&frameStoryValid(after,next.projectId);
}

export function createStoryUpdateRecords(records:StoryUpdateRecordPort,changed:()=>void) {
  const kind='frame-story-update';
  const read=(id:string)=>records.get<FrameStoryUpdateTask>(kind,id);
  const find=(projectId:string,requestId:string)=>{
    const row=records.query<{id:string}>("SELECT id FROM records WHERE kind=? AND json_extract(payload,'$.projectId')=? AND json_extract(payload,'$.requestId')=?",[kind,projectId,requestId])[0];
    return row?read(row.id):undefined;
  };
  return {
    read,find,
    list(input:FrameStoryUpdateListInput):FrameStoryUpdateList {
      const offset=input.offset??0,limit=input.limit??20;
      ensure(Number.isSafeInteger(offset)&&offset>=0&&Number.isSafeInteger(limit)&&limit>0&&limit<=100,'改稿任务分页范围无效');
      const where="kind=? AND json_extract(payload,'$.projectId')=?"+(input.storyId?" AND json_extract(payload,'$.source.id')=?":'');
      const parameters:Array<string|number|null>=[kind,input.projectId,...(input.storyId?[input.storyId]:[])];
      const total=records.query<{total:number}>(`SELECT count(*) AS total FROM records WHERE ${where}`,parameters)[0].total;
      const rows=records.query<{summary:string}>(`SELECT json_object('id',id,'revision',json_extract(payload,'$.revision'),'status',json_extract(payload,'$.status'),'phase',json_extract(payload,'$.phase'),'storyId',json_extract(payload,'$.source.id'),'basedOnProgramId',json_extract(payload,'$.basedOnProgram.id'),'candidateProgramId',json_extract(payload,'$.candidateProgramId'),'budget',json_extract(payload,'$.budget'),'historical',json_extract(payload,'$.historical'),'createdAt',json_extract(payload,'$.createdAt'),'updatedAt',json_extract(payload,'$.updatedAt'),'error',json_extract(payload,'$.error')) AS summary FROM records WHERE ${where} ORDER BY json_extract(payload,'$.updatedAt') DESC,id DESC LIMIT ? OFFSET ?`,[...parameters,limit,offset]);
      const items=rows.map(row=>{
        const summary=JSON.parse(row.summary) as FrameStoryUpdateSummary;
        summary.historical=!!summary.historical;
        for(const key of ['basedOnProgramId','candidateProgramId','error'] as const)if(summary[key]===null)delete summary[key];
        return summary;
      });
      return {items,total,offset,limit};
    },
    write(task:FrameStoryUpdateTask,expectedRevision?:number){
      records.transaction(()=>{
        const budget=task.budget;
        ensure(Number.isSafeInteger(budget.maxModelCalls)&&budget.maxModelCalls>0&&Number.isSafeInteger(budget.maxMediaSubmissions)&&budget.maxMediaSubmissions>=0&&Number.isSafeInteger(budget.modelCalls)&&budget.modelCalls>=0&&budget.modelCalls<=budget.maxModelCalls&&Number.isSafeInteger(budget.mediaSubmissions)&&budget.mediaSubmissions>=0&&budget.mediaSubmissions<=budget.maxMediaSubmissions,'任务预算或累计用量无效');
        const previous=read(task.id);
        if(expectedRevision===undefined){
          ensure(!previous&&!find(task.projectId,task.requestId),'该改稿更新请求已存在，请读取原任务');
          ensure(task.revision===1,'新增改稿任务修订无效');
        }else{
          ensure(previous&&previous.projectId===task.projectId&&previous.requestId===task.requestId&&previous.requestSignature===task.requestSignature,'改稿任务归属或请求依据已变化');
          ensure(previous.revision===expectedRevision&&task.revision===expectedRevision+1,'改稿任务发生并发变化，请刷新，已有检查点已保留');
          ensure(task.budget.modelCalls>=previous.budget.modelCalls&&task.budget.mediaSubmissions>=previous.budget.mediaSubmissions,'任务累计预算不能清零');
          ensure(task.budget.maxModelCalls===previous.budget.maxModelCalls&&task.budget.maxMediaSubmissions===previous.budget.maxMediaSubmissions,'任务预算上限不能在恢复时改变，请明确发起新请求');
          ensure(task.styleConcept===previous.styleConcept,'原任务风格快照不能替换，请按新故事发起新请求');
          ensure(frameHash(task.source)===frameHash(previous.source)||promotesStageSource(previous,task),'原任务故事快照不能替换，请按新故事发起新请求');
        }
        records.put(kind,task.id,task);
      });
      changed();
    },
    recoverable(){
      return records.query<{id:string}>("SELECT id FROM records WHERE kind=? AND json_extract(payload,'$.status') IN ('running','pending')",[kind]).map(row=>read(row.id)!);
    },
  };
}
