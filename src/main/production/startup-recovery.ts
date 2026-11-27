import type {Store} from '../core/store';
import type {ProductionTask} from '../../shared/production-types';
import {migrateLegacyFrameProjects} from './frame/legacy-migration';
import {migrateManualSubmissionLimits} from './submission-policy-migration';
import {backfillFrameSubmissions} from './frame-submission-migration';
import {recoverAssistantConversationSubmissions} from './assistant-conversations';
import {recoverFramePromptTasks} from './frame/prompts';
import {recoverFramePrevisTasks} from './frame/previs';
import {createTaskRepository} from './repositories';
import {isLocalMediaPreparation} from './media-task-state';
import {addTaskPause} from '../../shared/task-pause';

export function recoverProductionRecords(store: Pick<Store,'delete'|'entries'|'execute'|'get'|'list'|'put'|'query'|'transaction'>, at: string): void {
  for (const record of store.list<Record<string,unknown>>('frame-prepared-video'))
    if (typeof record.id === 'string') store.delete('frame-prepared-video', record.id);
  for (const task of store.list<ProductionTask>('task')) {
    if (!task.frame || !('prepared' in task.frame)) continue;
    delete (task.frame as unknown as Record<string,unknown>).prepared;
    store.put('task', task.id, task);
  }
  migrateLegacyFrameProjects(store,at);
  migrateManualSubmissionLimits(store,at);
  backfillFrameSubmissions(store,at);
  recoverAssistantConversationSubmissions(store,at);
  recoverFramePromptTasks(store);
  recoverFramePrevisTasks(store);
}

export interface ProductionRecoveryHost {
  store: Pick<Store, 'get'|'query'>;
  saveTask(task: ProductionTask): ProductionTask;
  recordTaskEvent(id: string, type: string, message: string): ProductionTask;
}

export function recoverProductionTasks(host: ProductionRecoveryHost): void {
  const {store, saveTask, recordTaskEvent} = host;
  for (const task of createTaskRepository(store).query({statuses:["running","queued"]})) {
    if (["running", "queued"].includes(task.status)) {
      const legacyQueued = task.status === 'queued' && !task.submissionState && !task.remoteId && !task.budgetReservation && (task.kind === 'image' || task.kind === 'video');
      if ((isLocalMediaPreparation(task) || legacyQueued) && Array.isArray(task.inputImagePaths)) {
        task.status = 'queued';
        addTaskPause(task,task.frameAutomationRunId?`frame:${task.frameAutomationRunId}`:'recovery');
        task.submissionState = "not-submitted";
        task.error = '上次在本地准备阶段中断，尚未提交生成；请核对后继续，继续时会重新应用当前项目 Skill。';
        saveTask(task);
        recordTaskEvent(task.id, "recovered", task.error);
        continue;
      }
      task.status =
        task.kind === "video" || task.submissionState === "submitting"
          ? task.remoteId
            ? "pending"
            : "unknown"
          : "failed";
      task.error =
        task.kind === "export" ? "上次本地导出因应用关闭而中断，剪辑工程已保留，请重新导出。"
        : "上次执行中断；已保留记录。已有任务编号时继续查询原任务，提交状态不明时请先核对服务端记录。";
      task.submissionState = task.status === "pending" ? "submitted" : task.status === "unknown" ? "unknown" : "not-submitted";
      saveTask(task);
      recordTaskEvent(task.id, "recovered", task.error);
    }
  }
}
