import type {Store} from '../core/store';
import {createTaskRepository} from './repositories';

/** Backfill only evidenced native FRAME submissions. The reservation itself makes this idempotent. */
export function backfillFrameSubmissions(store:Pick<Store,'get'|'put'|'query'|'transaction'>,at:string,projectId?:string):void {
  store.transaction(()=>{
    for(const {id,value:task} of createTaskRepository(store).unreservedFrameSubmissions(projectId)){
      if(projectId&&task.projectId!==projectId)continue;
      if(task.kind!=='video'||task.targetType!=='segment'||!task.frame?.inputSignature||task.frame.inputSignature.startsWith('imported:')||
          task.budgetReservation||task.submissionState==='confirmed-not-submitted')continue;
      if(!task.remoteId&&task.submissionState!=='submitted'&&!(task.status==='completed'&&task.filePath))continue;
      const ledger=store.get<{count:number}>('submission-ledger',task.projectId)||{count:0};
      task.budgetReservation={submission:ledger.count+1,reservedAt:at};
      store.put('submission-ledger',task.projectId,{count:ledger.count+1});
      store.put('task',id,task);
    }
  });
}
