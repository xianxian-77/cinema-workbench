import type {WorkspaceTaskSummary} from './production-types';
import {taskIsProcessing} from './task-state';

export type TaskTimeRange = { task: WorkspaceTaskSummary; start: number; end: number };

// UI UX Pro Max chart guidance: plot observed intervals, never manufacture elapsed time.
// queued/unknown time is not processing time; a later retry creates a separate interval.
export function taskTimeRanges(tasks: WorkspaceTaskSummary[], now: number): TaskTimeRange[] {
  const ranges: TaskTimeRange[] = [];
  for (const task of tasks) {
    let start: number | undefined;
    const events = [...(task.events || [])].filter(event => Number.isFinite(Date.parse(event.createdAt)))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const close = (end: number) => {
      if (start !== undefined && Number.isFinite(end) && Math.min(end, now) > start) ranges.push({task, start, end: Math.min(end, now)});
      start = undefined;
    };
    for (const event of events) {
      const at = Date.parse(event.createdAt);
      if (at > now) break;
      if (event.status === 'running' || event.status === 'pending') start ??= at;
      else close(at);
    }
    if (start !== undefined) close(taskIsProcessing(task) && task.status !== 'queued' ? now : Date.parse(task.updatedAt));
  }
  return ranges.sort((a, b) => a.start - b.start);
}

export function taskRangesForDay(ranges: TaskTimeRange[], day: Date): TaskTimeRange[] {
  const start = new Date(day); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  return ranges.filter(range => range.start < end.getTime() && range.end > start.getTime())
    .map(range => ({...range, start: Math.max(range.start, start.getTime()), end: Math.min(range.end, end.getTime())}));
}

