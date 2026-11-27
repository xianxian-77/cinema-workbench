import type {ProductionTask} from '../../../shared/production-types';
import type {FrameState, FrameVideoSegment} from '../../../shared/frame-types';
import {blocksGeneration, needsTaskResolution} from '../../../shared/task-state';
import {segmentTasks, videoBlockReason} from './model';
import {framePreviousVideoReady} from '../../../shared/frame-program';

/** Display only. Scheduling and recovery remain owned by the existing media service. */
export function mediaActivity(task: ProductionTask) {
  if (task.status === 'unknown' || task.submissionState === 'unknown' || task.status === 'cancelled' && needsTaskResolution(task)) return 'attention';
  if (task.queuePaused) return 'paused';
  if (task.status === 'queued' && !task.remoteId && task.submissionState !== 'submitting' && task.submissionState !== 'submitted') return 'queued';
  return 'active';
}

/** A finished remote task is not a usable predecessor until the user adopts it. */
export function videoSequenceStatus(state: FrameState, segment: FrameVideoSegment, tasks: ProductionTask[]) {
  const history = segmentTasks(tasks, segment.id);
  const current = segmentTasks(history, segment.id, state.program?.id);
  const pending = current.find(blocksGeneration);
  if (pending) {
    const activity = mediaActivity(pending);
    return {tone: activity, label: {attention: '待核对', paused: '已暂停', queued: '排队中', active: '处理中'}[activity]};
  }
  const adopted = history.find(task => task.id === segment.adoptedTaskId && task.status === 'completed' && task.filePath);
  if (adopted && (!state.readySegmentIds || state.readySegmentIds.includes(segment.id))) return {tone: 'done', label: '已采用'};
  if (!framePreviousVideoReady(state,segment,tasks)) return {tone: 'waiting', label: '待上段采用'};
  if (videoBlockReason(state, segment, tasks)) return {tone: 'waiting', label: '待准备'};
  if (adopted) return {tone: 'attention', label: '需更新'};
  if (current.some(task => task.status === 'completed' && task.filePath)) return {tone: 'review', label: '待采用'};
  if (current[0]?.status === 'failed') return {tone: 'attention', label: '需处理'};
  return {tone: 'ready', label: '可生成'};
}
