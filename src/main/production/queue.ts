import {createTaskRepository,type QueueTaskProjection} from './repositories';
import type {Store} from '../core/store';
import type {FrameTaskLifecycle} from './frame/task-lifecycle';

import {pauseTaskState,resumeTaskState,cancelTaskState} from './task-transitions';
import {pauseOwningFrameRun} from './frame/task-lifecycle';
import { ensure } from "../core/files";
import type { ProductionBatch, ProductionTask, TaskPauseSource } from "../../shared/production-types";
import {isLocalMediaPreparation,MediaPreparationPausedError} from './media-task-state';
import {FRAME_IMAGE_TASK_CONCURRENCY,PRODUCTION_VIDEO_TASK_CONCURRENCY,PROJECT_VIDEO_TASK_CONCURRENCY} from '../../shared/frame-production';
import {taskPauseSources} from '../../shared/task-pause';
import {hasUnresolvedSubmission,blocksGeneration,needsTaskResolution} from '../../shared/task-state';

export type TaskExecutor=(task:ProductionTask,signal:AbortSignal)=>Promise<void>;
export interface QueueRuntime extends FrameTaskLifecycle {
  store:Pick<Store,'get'|'put'|'list'|'query'>;
  options:{emit():void};
  active:Map<string,AbortController>;
  queryControllers:ReadonlyMap<string,AbortController>;
  uid():string;
  isClosed():boolean;
  getTask(id:unknown):ProductionTask;
  saveTask(task:ProductionTask):ProductionTask;
  recordTaskEvent(id:string,type:string,message:string):ProductionTask;
  launchTask(task:ProductionTask,work:(signal:AbortSignal)=>Promise<void>):Promise<void>;
}

// 镜头输入匹配已下沉到叶子模块 shot-match.ts（避免 queue ↔ automation 运行时循环依赖）。
export { shotInputSignature, taskMatchesShot } from "./shot-match";

export {hasUnresolvedSubmission};
export const blocksNewSubmission=blocksGeneration;

type QueueTask=QueueTaskProjection;

export class ProductionQueue {
  private pumping = false;
  private stopped = false;
  private scheduled = false;
  private preparingBatches = new Set<string>();

  constructor(private runtime: QueueRuntime,private execute:TaskExecutor) {}

  private batches() {
    return createTaskRepository(this.runtime.store).activeBatches();
  }

  private saveBatch(batch: ProductionBatch) {
    batch.updatedAt = this.runtime.timestamp();
    this.runtime.store.put("batch", batch.id, batch);
    if (!this.runtime.isClosed()) this.runtime.options.emit();
    return batch;
  }

  getBatch(id: unknown) {
    const batch = this.runtime.store.get<ProductionBatch>("batch", String(id));
    ensure(batch, "找不到批量任务");
    return batch;
  }

  createBatch(projectId: string, kind: ProductionBatch["kind"], concurrency: number, preparing=false) {
    const now = this.runtime.timestamp();
    const id = this.runtime.uid();
    if(preparing)this.preparingBatches.add(id);
    return this.saveBatch({
      id, projectId, kind, taskIds: [], status: "queued",
      concurrency, createdAt: now, updatedAt: now,
    });
  }

  finishBatchPreparation(batchId:string,taskIds:string[],rejected:ProductionBatch['rejected']) {
    this.preparingBatches.delete(batchId);
    return this.addToBatch(batchId,taskIds,rejected,true);
  }

  addToBatch(batchId: string, taskIds: string[], rejected: ProductionBatch["rejected"] = [],ordered=false) {
    const batch = this.getBatch(batchId);
    batch.taskIds = [...new Set(ordered?[...taskIds,...batch.taskIds]:[...batch.taskIds, ...taskIds])];
    batch.rejected = rejected;
    if (!["paused", "cancelled"].includes(batch.status)) batch.status = batch.taskIds.length ? "queued" : "completed";
    this.saveBatch(batch);
    this.refresh();
    return batch;
  }

  refresh() {
    if (this.stopped || this.runtime.isClosed() || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.pump();
    });
  }

  private syncBatches(tasks: Map<string, QueueTask>, batches: ProductionBatch[]) {
    for (const batch of batches) {
      if (["paused", "cancelled"].includes(batch.status)) continue;
      const members = [...new Set(batch.taskIds)].flatMap(id => {
        const task = tasks.get(id);
        return task ? [task] : [];
      });
      const done = !this.preparingBatches.has(batch.id) && members.length === batch.taskIds.length && members.every((task) =>
        ["completed", "failed", "cancelled"].includes(task.status) && !needsTaskResolution(task));
      const status = done ? "completed" : members.some((task) =>
        ["running", "pending", "unknown"].includes(task.status)) ? "running" : "queued";
      if (batch.status !== status) {
        batch.status = status;
        this.saveBatch(batch);
      }
    }
  }

  private pump() {
    if (this.stopped || this.pumping || this.runtime.isClosed()) return;
    this.pumping = true;
    try {
      const tasks = createTaskRepository(this.runtime.store).queueProjection();
      const batches = this.batches();
      this.syncBatches(new Map(tasks.map(task => [task.id, task])), batches);
      const batchesById = new Map(batches.map(batch => [batch.id, batch]));
      const activeByKind = new Map<string, number>();
      const activeVideosByProject = new Map<string, number>();
      const activeByBatch = new Map<string, number>();
      const countActive = (task: QueueTask) => {
        activeByKind.set(task.kind, (activeByKind.get(task.kind) || 0) + 1);
        if (task.kind === 'video') activeVideosByProject.set(task.projectId, (activeVideosByProject.get(task.projectId) || 0) + 1);
        if (task.batchId) activeByBatch.set(task.batchId, (activeByBatch.get(task.batchId) || 0) + 1);
      };
      for (const task of tasks) if (task.kind !== 'export' &&
        (["running", "pending", "unknown"].includes(task.status) || hasUnresolvedSubmission(task))) countActive(task);
      for (const candidate of tasks) {
        if (candidate.kind === "export" || candidate.status !== "queued" || candidate.queuePaused || !candidate.hasInputs || this.runtime.active.has(candidate.id)) continue;
        if (candidate.submissionState && !["not-submitted", "confirmed-not-submitted"].includes(candidate.submissionState)) continue;
        const sameKind = activeByKind.get(candidate.kind) || 0;
        if (candidate.kind === "image" && sameKind >= FRAME_IMAGE_TASK_CONCURRENCY) continue;
        if (candidate.kind === "video" && sameKind >= PRODUCTION_VIDEO_TASK_CONCURRENCY) continue;
        const batch = candidate.batchId ? batchesById.get(candidate.batchId) : undefined;
        if (candidate.batchId && (!batch || ["paused", "cancelled"].includes(batch.status))) continue;
        const projectLimit=batch?PRODUCTION_VIDEO_TASK_CONCURRENCY:PROJECT_VIDEO_TASK_CONCURRENCY;
        if (candidate.kind === "video" && (activeVideosByProject.get(candidate.projectId) || 0) >= projectLimit) continue;
        if (batch && (activeByBatch.get(batch.id) || 0) >= batch.concurrency) continue;
        const task = this.runtime.getTask(candidate.id);
        if (task.status !== 'queued' || task.queuePaused || !Array.isArray(task.inputImagePaths) ||
          task.submissionState && !['not-submitted', 'confirmed-not-submitted'].includes(task.submissionState)) continue;
        if(task.frameAutomationRunId){
          const run=this.runtime.getProject(task.projectId).frame?.automation;
          if(run?.id!==task.frameAutomationRunId||run.status!=='running')continue;
        }
        countActive(candidate);
        void this.runtime.launchTask(task, (signal) => this.execute(task,signal))
          .finally(() => this.refresh());
      }
    } finally {
      this.pumping = false;
    }
  }

  pauseTask(id: unknown, source: TaskPauseSource = 'user') {
    const task = this.runtime.getTask(id);
    if (pauseTaskState(task,source)) {
      this.runtime.saveTask(task);
      const local = isLocalMediaPreparation(task);
      if (local) this.runtime.active.get(task.id)?.abort(new MediaPreparationPausedError());
      this.runtime.recordTaskEvent(task.id, "paused", local
        ? "已暂停本地生成准备；继续时会重新应用当前项目 Skill，尚未提交生成。"
        : task.status === "queued" ? "已暂停排队，恢复后才会提交。" : "已暂停后续查询；正在提交的请求会保留其结果，远端生成不会因此停止。");
    }
    pauseOwningFrameRun(this.runtime,task,source);
    return this.runtime.getTask(task.id);
  }

  resumeTask(id: unknown, source: TaskPauseSource = 'user') {
    const task = this.runtime.getTask(id);
    resumeTaskState(task,source);
    this.runtime.saveTask(task);
    this.runtime.recordTaskEvent(task.id, task.queuePaused?'pause-retained':"resumed", task.queuePaused?'已解除本入口的暂停；任务仍由其他暂停来源约束。':isLocalMediaPreparation(task)
      ? "已恢复本地生成准备，沿用原创作要求与素材，并重新应用当前项目 Skill。"
      : "已恢复原任务查询，不会重复提交生成。");
    this.refresh();
    return this.runtime.getTask(task.id);
  }

  cancelTask(id: unknown) {
    const task = this.runtime.getTask(id);
    if (["completed", "cancelled"].includes(task.status)) return task;
    this.runtime.active.get(task.id)?.abort();
    this.runtime.queryControllers.get(task.id)?.abort();
    cancelTaskState(task);
    this.runtime.saveTask(task);
    this.refresh();
    return this.runtime.getTask(task.id);
  }

  pauseBatch(id: unknown) {
    const batch = this.getBatch(id);
    ensure(!["completed", "cancelled"].includes(batch.status), "这批任务已结束");
    batch.status = "paused";
    this.saveBatch(batch);
    for (const taskId of batch.taskIds) {
      const task = this.runtime.getTask(taskId);
      if (["queued", "running", "pending"].includes(task.status)) this.pauseTask(taskId,`batch:${batch.id}`);
    }
    return this.getBatch(batch.id);
  }

  resumeBatch(id: unknown) {
    const batch = this.getBatch(id);
    ensure(batch.status === "paused", "这批任务没有暂停");
    batch.status = "queued";
    this.saveBatch(batch);
    for (const taskId of batch.taskIds) {
      const task = this.runtime.getTask(taskId);
      if (taskPauseSources(task).includes(`batch:${batch.id}`) && ["queued", "running", "pending"].includes(task.status)) this.resumeTask(taskId,`batch:${batch.id}`);
    }
    this.refresh();
    return this.getBatch(batch.id);
  }

  cancelBatch(id: unknown) {
    const batch = this.getBatch(id);
    batch.status = "cancelled";
    this.saveBatch(batch);
    for (const taskId of batch.taskIds) {
      const task = this.runtime.getTask(taskId);
      if (["queued", "running", "pending", "unknown"].includes(task.status)) this.cancelTask(taskId);
    }
    return this.getBatch(batch.id);
  }

  close() { this.stopped = true; }
}
