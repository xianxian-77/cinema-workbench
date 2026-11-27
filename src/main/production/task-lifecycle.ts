import type {Store} from '../core/store';
import {ensure} from '../core/files';
import type {ProductionTask,ProductionProject,ProductionAdapters,ImageResult} from '../../shared/production-types';
import {addTaskPause,copyTaskPauses} from '../../shared/task-pause';
import {SubmissionNotStartedError,SubmissionUnknownError} from './adapters';
import {isLocalMediaPreparation,MediaPreparationPausedError} from './media-task-state';
import {taskMatchesShot} from './shot-match';
import {completeFrameVideo} from './frame/video';
import {inspectVideoMedia,videoRequiresAudio} from './media-validation';
import {text} from './validation';

export interface ProductionTaskHost {
  store: Pick<Store,'get'|'put'|'transaction'>;
  ffmpeg: string;
  ffprobe: string;
  active: Map<string,AbortController>;
  uid(): string;
  timestamp(): string;
  getProject(id: unknown): ProductionProject;
  saveProject(project: ProductionProject): ProductionProject;
  assetOf(project: ProductionProject,id: unknown): ProductionProject['assets'][number];
  shotOf(project: ProductionProject,id: unknown): ProductionProject['shots'][number];
  resolveAsset(projectId: string,requested: string): Promise<{filename:string;root:string}>;
  resetStages(project: ProductionProject,from: import('../../shared/production-types').ProductionStage): void;
  isClosed(): boolean;
  emit(): void;
  refresh(): void;
  closeStoreWhenIdle(): void;
  releaseReservation(taskId:string):void;
}

export function createProductionTasks(host: ProductionTaskHost) {
  const {store,ffmpeg,ffprobe,active,uid,timestamp,getProject,saveProject,assetOf,shotOf,resolveAsset,resetStages,isClosed,emit,refresh,closeStoreWhenIdle,releaseReservation}=host;
  const saveTask = (task: ProductionTask) => {
    const previous = store.get<ProductionTask>("task", task.id);
    if (!previous) ensure(!getProject(task.projectId).archivedAt, "项目已在回收站，不能创建新任务，请先恢复项目");
    task.events = previous?.events || task.events || [];
    let eventAdded = false;
    if (!previous || previous.status !== task.status) {
      const messages: Record<ProductionTask["status"], string> = {
        queued: "已加入本地队列，尚未向生成服务提交。",
        running: "开始处理已保存的任务输入。",
        pending: "服务已接受任务，正在等待原任务结果。",
        unknown: "提交结果不明，请查询或人工核对；不会自动重复提交。",
        failed: task.error || "任务未完成，请检查错误后重试。",
        completed: "已取得实际生成文件，任务完成。",
        cancelled: task.error || "已停止本地任务。",
      };
      task.events.push({ id: uid(), type: task.status, status: task.status, message: messages[task.status], createdAt: timestamp() });
      eventAdded = true;
    } else if (task.error && task.error !== previous.error) {
      task.events.push({ id: uid(), type: "detail", status: task.status, message: task.error, createdAt: timestamp() });
      eventAdded = true;
    }
    if (previous && !eventAdded) {
      const currentFields={...task,updatedAt:"",events:[]};
      const savedFields={...previous,updatedAt:"",events:[]};
      if (JSON.stringify(currentFields) === JSON.stringify(savedFields)) {
        task.updatedAt = previous.updatedAt;
        return task;
      }
    }
    task.updatedAt = timestamp();
    store.put("task", task.id, task);
    if (!isClosed()) emit();
    refresh();
    return task;
  };
  const recordTaskEvent = (id: string, type: string, message: string) => {
    const task = getTask(id);
    const event = { id: uid(), type, status: task.status, message, createdAt: timestamp() };
    task.events = [...(task.events || []), event];
    task.updatedAt = timestamp();
    store.put("task", task.id, task);
    if (!isClosed()) emit();
    return task;
  };
  const getTask = (id: unknown) => {
    const task = store.get<ProductionTask>("task", text(id, "任务标识", 100));
    ensure(task, "找不到任务");
    return task;
  };
  const newTask = (
    project: ProductionProject,
    kind: ProductionTask["kind"],
    targetId: string,
    prompt: string,
    inputRevisionIds: string[],
    options?: {deferSave:boolean},
  ): ProductionTask => {
    const task:ProductionTask={
      id: uid(),
      projectId: project.id,
      kind,
      targetId,
      status: "queued",
      prompt,
      inputRevisionIds,
      submissionState: "not-submitted",
      createdAt: timestamp(),
      updatedAt: timestamp(),
    };
    return options?.deferSave?task:saveTask(task);
  };
  async function completeVideo(
    task: ProductionTask,
    result: Awaited<ReturnType<ProductionAdapters["videoQuery"]>>,
  ) {
    if (task.targetType === "segment") return (await completeFrameVideo({options:{ffmpeg,ffprobe},getProject,getTask,saveTask,resolveAsset}, task, result))!;
    if (task.status === "cancelled") return task;
    task.remoteId = result.remoteId || task.remoteId;
    task.status = result.status === "completed" && !result.filePath ? "pending" : result.status;
    task.submissionState = "submitted";
    task.remoteResolution = task.status === "failed" ? "failed" : task.status === "completed" ? "completed" : undefined;
    task.error = result.status === "completed" && !result.filePath ? "服务报告完成但尚未取得视频文件，请继续查询原任务。" : result.error;
    if (result.filePath) {
      try {
        const located = await resolveAsset(task.projectId, result.filePath);
        if (result.status === 'completed') {
          const project = getProject(task.projectId);
          const shot = shotOf(project, task.targetId);
          task.mediaValidation = await inspectVideoMedia({
            ffmpeg, ffprobe, filename: located.filename,
            expectedDuration: task.sourceDuration ?? shot.duration,
            aspectRatio: task.sourceAspectRatio || project.aspectRatio,
            requireAudio: videoRequiresAudio(project, [shot.id]),
          });
        }
      } catch (error) {
        const fresh = getTask(task.id);
        fresh.remoteId = result.remoteId || fresh.remoteId;
        fresh.filePath = result.filePath;
        fresh.status = fresh.status === 'cancelled' ? 'cancelled' : 'failed';
        fresh.submissionState = 'submitted';
        fresh.remoteResolution = result.status === 'completed' ? 'completed' : undefined;
        fresh.error = `生成结果未通过媒体验收：${error instanceof Error ? error.message : String(error)}`;
        delete fresh.mediaValidation;
        return saveTask(fresh);
      }
      const latest = getTask(task.id);
      if (latest.status === "cancelled") {
        latest.remoteId = result.remoteId || latest.remoteId;
        latest.filePath = result.filePath;
        latest.submissionState = "submitted";
        latest.remoteResolution = result.status === "completed" ? "completed" : result.status === "failed" ? "failed" : undefined;
        return saveTask(latest);
      }
      if (isClosed()) return latest;
      copyTaskPauses(task,latest);
      task.filePath = result.filePath;
      const project = getProject(task.projectId);
      const shot = shotOf(project, task.targetId);
      const same = taskMatchesShot({getProject,shotOf,assetOf}, task);
      if (task.automation?.draft) shot.draftTaskId = task.id;
      else { shot.videoPath = result.filePath; shot.adoptedTaskId = task.id; }
      shot.stale = !same;
      resetStages(project, "video");
      saveProject(project);
    }
    return saveTask(task);
  }
  async function launchTask(
    task: ProductionTask,
    work: (signal: AbortSignal) => Promise<void>,
  ) {
    const controller = new AbortController();
    active.set(task.id, controller);
    task.status = "running";
    saveTask(task);
    try {
      await work(controller.signal);
    } catch (error) {
      if(error instanceof SubmissionNotStartedError)releaseReservation(task.id);
      const fresh = getTask(task.id);
      if (fresh.status !== "cancelled") {
        if (isLocalMediaPreparation(fresh) && (isClosed() || fresh.queuePaused || error instanceof MediaPreparationPausedError || controller.signal.reason instanceof MediaPreparationPausedError)) {
          fresh.status = 'queued';
          if(isClosed())addTaskPause(fresh,fresh.frameAutomationRunId?`frame:${fresh.frameAutomationRunId}`:'recovery');
          fresh.submissionState = 'not-submitted';
          fresh.error = fresh.queuePaused ? '生成准备已暂停，尚未提交；继续时会重新应用当前项目 Skill。' : undefined;
        } else {
          fresh.status = error instanceof SubmissionUnknownError ||
            (controller.signal.aborted && fresh.submissionState === "submitting") ? "unknown" : "failed";
          fresh.error = error instanceof Error ? error.message : String(error);
          const unknownRemoteId=(error as {remoteId?:unknown}).remoteId;
          if(fresh.status==='unknown'&&typeof unknownRemoteId==='string'&&unknownRemoteId)fresh.remoteId=unknownRemoteId;
          fresh.submissionState = fresh.status === "unknown" ? "unknown" : "not-submitted";
          if (fresh.status === "failed" && fresh.remoteId) fresh.remoteResolution = "failed";
        }
        saveTask(fresh);
      }
    } finally {
      active.delete(task.id);
      refresh();
      closeStoreWhenIdle();
    }
  }
  async function completeImage(task: ProductionTask, result: ImageResult): Promise<ProductionTask> {
    // A response received during shutdown is still durable submission evidence.
    // Active/query workers keep this store open until their completion settles.
    let fresh = getTask(task.id);
    fresh.remoteId = result.remoteId || fresh.remoteId;
    fresh.submissionState = "submitted";
    fresh.progress = result.progress;
    fresh.error = result.error;
    if (result.status === "failed") fresh.remoteResolution = "failed";
    saveTask(fresh);
    let filename: string | undefined;
    if (result.status === "completed" && result.filePath) {
      try {filename = (await resolveAsset(task.projectId, result.filePath)).filename;}
      catch (error) {
        fresh = getTask(task.id);
        if (fresh.status !== "cancelled") fresh.status = fresh.remoteId ? "pending" : "unknown";
        fresh.submissionState = fresh.remoteId ? "submitted" : "unknown";
        fresh.error = `服务已返回图片，但文件尚未核实；请核对原结果，不要重新提交：${error instanceof Error ? error.message : String(error)}`;
        return saveTask(fresh);
      }
    }
    return store.transaction(() => {
      fresh = getTask(task.id);
      if (filename) {
        fresh.filePath = filename;
        fresh.remoteResolution = "completed";
        if (fresh.status !== "cancelled") {
          const project = getProject(task.projectId);
          const asset = project.assets.find(item => item.id === task.targetId);
          if (asset && !asset.revisions.some(revision => revision.imagePath === filename)) {
            // The first input of an edit is its base; carry forward its dependency history.
            const base=fresh.imagePromptMode==='revision-edit'?asset.revisions.find(v=>v.id===fresh.inputRevisionIds[0]):undefined;
            asset.revisions.push({id: uid(), number: asset.revisions.length + 1, imagePath: filename,
              prompt: fresh.prompt, changeRequest: fresh.changeRequest || "", createdAt: timestamp(), ...(project.frame ? {
                sourceRevisionIds: base ? [...new Set([...fresh.inputRevisionIds,...(base.sourceRevisionIds||[])])] : fresh.inputRevisionIds.slice(),
                sourceAssetReferenceIds: base ? base.sourceAssetReferenceIds?.slice() : fresh.inputAssetReferenceIds?.slice(),
                sourceCreativeReferenceIds: base ? base.sourceCreativeReferenceIds?.slice() : fresh.inputCreativeReferenceIds?.slice(),
                sourceCreativeReferencePoolIds: base ? base.sourceCreativeReferencePoolIds?.slice() : fresh.inputCreativeReferencePoolIds?.slice(),
                sourceCreativeReferenceSnapshots:base ? base.sourceCreativeReferenceSnapshots?.map(reference=>({...reference})) : fresh.inputCreativeReferenceSnapshots?.map(reference=>({...reference})),
                sourceReferenceNotes: base ? base.sourceReferenceNotes : fresh.inputReferenceNotes
              } : {})});
            saveProject(project);
          }
        }
      }
      if (fresh.status !== "cancelled") fresh.status = result.status === "completed" && !filename ? "pending" : result.status;
      return saveTask(fresh);
    });
  }

  return {saveTask,getTask,recordTaskEvent,newTask,completeImage,completeVideo,launchTask};
}
