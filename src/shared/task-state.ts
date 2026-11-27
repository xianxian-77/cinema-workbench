import type { ProductionBatch, ProductionTask } from "./production-types";
type TaskStatusRecord = Pick<ProductionTask, 'kind' | 'status' | 'submissionState' | 'remoteResolution' | 'remoteId' | 'queuePaused'>;

/** Only durable pre-submit evidence permits treating preparation as local. */
export function isLocalMediaPreparation(task: ProductionTask): boolean {
  return (task.kind === 'image' || task.kind === 'video') && !task.remoteId && !task.budgetReservation &&
    ['not-submitted', 'confirmed-not-submitted'].includes(task.submissionState || '');
}

export function hasUnresolvedSubmission(task: TaskStatusRecord): boolean {
  if (task.remoteResolution) return false;
  return task.status === "unknown" || task.submissionState === "unknown" || task.submissionState === "submitting" ||
    (task.status === "cancelled" && (task.submissionState === "submitted" || !!task.remoteId));
}

export function needsTaskResolution(task: TaskStatusRecord): boolean {
  return hasUnresolvedSubmission(task)||task.kind==='video'&&task.status==='cancelled'&&!task.submissionState&&!task.remoteResolution;
}

export function canQueryOriginalMedia(task: TaskStatusRecord & Pick<ProductionTask,'targetType'>): boolean {
  return !!task.remoteId && (['pending','unknown','cancelled'].includes(task.status) ||
    task.kind==='video' && task.targetType==='segment' && task.status==='failed' && task.remoteResolution==='completed');
}

export function blocksGeneration(task: ProductionTask): boolean {
  return ["queued", "running", "pending", "unknown"].includes(task.status) || needsTaskResolution(task);
}

export function retryableTask(task: ProductionTask): boolean {
  return task.targetType !== "segment" && task.kind !== "export" && ["failed", "cancelled"].includes(task.status) && !needsTaskResolution(task);
}

export function taskNeedsAttention(task: TaskStatusRecord): boolean {
  return needsTaskResolution(task) || task.status === 'failed' || Boolean(task.queuePaused && ['queued', 'running', 'pending'].includes(task.status));
}

export function taskIsProcessing(task: TaskStatusRecord): boolean {
  return ['queued', 'running', 'pending'].includes(task.status) && !taskNeedsAttention(task);
}

export function batchProgress(batch: ProductionBatch, tasks: ProductionTask[]) {
  const members = tasks.filter((task) => batch.taskIds.includes(task.id));
  return {
    total: batch.taskIds.length + (batch.rejected?.length || 0),
    accepted: members.length,
    submitted: members.filter((task) => task.submissionState === "submitted" || !!task.remoteId || task.status === "completed").length,
    processing: members.filter((task) => ["running", "pending"].includes(task.status) && taskIsProcessing(task)).length,
    queued: members.filter((task) => task.status === "queued" && taskIsProcessing(task)).length,
    completed: members.filter((task) => task.status === "completed").length,
    failed: members.filter((task) => task.status === "failed" && !needsTaskResolution(task)).length,
    unknown: members.filter((task) => needsTaskResolution(task)).length,
    cancelled: members.filter((task) => task.status === "cancelled" && !needsTaskResolution(task)).length,
    retryable: members.filter(retryableTask).length,
  };
}
