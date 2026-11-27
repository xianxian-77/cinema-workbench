import type {ProductionTask,TaskPauseSource} from '../../shared/production-types';
import {addTaskPause,removeTaskPauses} from '../../shared/task-pause';
import {isLocalMediaPreparation} from '../../shared/task-state';
import {ensure} from '../core/files';

/** Local tracking and remote resolution remain independent state dimensions. */
export function pauseTaskState(task:ProductionTask,source:TaskPauseSource):boolean {
  ensure(['queued','running','pending'].includes(task.status),'只有等待或处理中的任务可以暂停');
  return addTaskPause(task,source);
}

export function resumeTaskState(task:ProductionTask,source:TaskPauseSource):void {
  ensure(task.queuePaused,'这个任务没有暂停');
  ensure(!['completed','failed','cancelled'].includes(task.status),'任务已结束，请查看结果或重试');
  ensure(removeTaskPauses(task,source==='user'?['user','recovery']:[source]),'任务仍由所属批次或自动制作暂停，请从对应入口继续');
}

export function cancelTaskState(task:ProductionTask):void {
  const localOnly=isLocalMediaPreparation(task);
  const unsettled=!localOnly&&(task.status==='running'||task.status==='pending'||task.status==='unknown'||!!task.remoteId);
  task.status='cancelled';task.queuePaused=false;task.pauseSources=[];
  if(unsettled&&!task.remoteResolution)task.submissionState=task.remoteId?'submitted':'unknown';
  else if(!unsettled){task.submissionState='not-submitted';task.remoteResolution='not-submitted';}
  task.error=unsettled?'已停止本地跟踪；远端请求可能仍执行。请查询原任务或人工核对后再重试，避免重复计费。':'已取消尚未提交的任务。';
}
