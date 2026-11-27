import type { ProductionProjectSummary, WorkspaceTaskSummary } from '../../shared/production-types';
import { taskIsProcessing, taskNeedsAttention } from '../../shared/task-state';

// UI UX Pro Max: derive presentation from durable state; never infer adoption from completion.
export type WorkspaceTaskFilter = 'attention' | 'processing' | 'completed';
export const taskKindNames = { image: '资产图像', video: '视频片段', export: '成片导出' } as const;
export const workspaceStatusNames = {
  queued: '排队中', running: '制作中', pending: '等待结果', unknown: '待核对',
  failed: '制作失败', completed: '已完成', cancelled: '已取消',
} as const;

export function tasksForWorkspace(tasks: WorkspaceTaskSummary[], projects: ProductionProjectSummary[]) {
  const ids = new Set(projects.map(project => project.id));
  return tasks.filter(task => ids.has(task.projectId)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function filterWorkspaceTasks(tasks: WorkspaceTaskSummary[], filter: WorkspaceTaskFilter) {
  return tasks.filter(task => filter === 'attention' ? taskNeedsAttention(task)
    : filter === 'processing' ? taskIsProcessing(task)
    : task.status === 'completed' && !taskNeedsAttention(task));
}

export function workspaceWeek(anchor: Date) {
  const start = new Date(anchor);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(start);
    day.setDate(start.getDate() + index);
    return day;
  });
}

export function sameWorkspaceDay(date: string | Date, day: Date) {
  const value = new Date(date);
  return value.getFullYear() === day.getFullYear() && value.getMonth() === day.getMonth() && value.getDate() === day.getDate();
}

export {taskTimeRanges, taskRangesForDay, type TaskTimeRange} from '../../shared/workspace-task-usage';

export function workspaceMonth(day: Date) {
  const first = new Date(day.getFullYear(), day.getMonth(), 1);
  const start = workspaceWeek(first)[0];
  const last = new Date(day.getFullYear(), day.getMonth() + 1, 0);
  const length = Math.ceil(((first.getDay() + 6) % 7 + last.getDate()) / 7) * 7;
  return Array.from({length}, (_, index) => { const date = new Date(start); date.setDate(start.getDate() + index); return date; });
}

export function durationLabel(milliseconds: number) {
  if (milliseconds <= 0) return '0 分钟';
  const minutes = Math.floor(milliseconds / 60000);
  if (!minutes) return '不足 1 分钟';
  return minutes >= 60 ? `${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分钟` : ''}` : `${minutes} 分钟`;
}
