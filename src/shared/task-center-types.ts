import type { AssistantExecution } from './assistant-execution';
// 纯类型环 T3（审计报告 §5.2.2）：import type 编译期擦除，无运行时边。
import type { CenterTask, TaskCenterProject, TaskFilter } from './task-center-state';

export interface AssistantOverview {
  id: string;
  retryAt?: string;
  retryReason?: 'rate-limit' | 'network' | 'server' | 'payload';
  projectId?: string;
  projectTitle?: string;
  status: string;
  goal: string;
  currentRequest?: string;
  execution?: AssistantExecution;
  currentAction?: string;
  hasPendingWork?: boolean;
  blockedReason?: string;
  waiting: Array<{ kind?: string; id?: string }>;
  approval?: { action: string; message: string; command?: string };
  handoff?: { message: string; stage?: number };
  lastReply?: string;
  result?: { assetId?: string; revisionId?: string; target?: import('./assistant-conversations').AssistantOutputTarget; filesCount: number; fileLabels?: string[] };
  updatedAt: string;
}

export interface TaskCenterPage {
  items: CenterTask[];
  projects: TaskCenterProject[];
  counts: Record<TaskFilter, number>;
  total: number;
  page: number;
  pageCount: number;
  offset: number;
  clearableKeys: string[];
  clearedKeys: string[];
}
