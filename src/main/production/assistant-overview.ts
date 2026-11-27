import type { AssistantOverview } from '../../shared/task-center-types';
import { hasPendingAssistantWork, type Session } from './assistant-types';
import { userIntent } from './assistant-prompt';

function legacyBlockedReason(session: Session): string | undefined {
  if (session.status !== 'blocked' || !session.lastReply?.text.includes('请补充缺失资料或调整未完成的要求')) return undefined;
  for (const entry of [...(session.history || [])].reverse()) {
    if (entry.role !== 'tool') continue;
    try {
      const record = JSON.parse(entry.text) as {action?: string; error?: {message?: string}};
      if (!record.error?.message) continue;
      const label = record.action === 'execution.plan' ? '执行计划参数未通过校验' : '最近操作失败';
      return `${label}：${record.error.message}。原制作要求已保留，可继续处理。`;
    } catch { /* Older tool records may contain plain text. */ }
  }
  return undefined;
}

export function summarizeAssistantSession(session: Session, projectTitle?: string): AssistantOverview & {steps: number; projectTitle: string; currentRequest: string} {
  const result = session.lastReply;
  return {
    id: session.id, projectId: session.projectId, status: session.status, goal: session.goal || '',
    currentRequest: userIntent(session.pendingRequests?.[0]?.input.text || session.input?.text || session.planningRequest?.text || ''), execution: session.execution,
    projectTitle: projectTitle || (session.projectId ? '项目已不存在' : '未选择项目'),
    currentAction: session.status === 'running' ? session.inFlight?.action || session.activity?.action : undefined,
    retryAt: session.modelBackoff?.retryAt, retryReason: session.modelBackoff?.reason as AssistantOverview['retryReason'],
    blockedReason: ['blocked', 'interrupted', 'review'].includes(session.status) ? legacyBlockedReason(session) || result?.text.slice(0, 500) : undefined,
    steps: session.steps, waiting: session.waits || [], hasPendingWork: hasPendingAssistantWork(session),
    approval: session.pending ? {action: session.pending.action, message: session.pending.message, command: session.pending.command} : undefined,
    handoff: session.handoff, lastReply: result?.text, updatedAt: session.updatedAt || '',
    result: result && (result.files?.length || result.assetId) ? {assetId: result.assetId, revisionId: result.revisionId, filesCount: result.files?.length || 0, fileLabels: result.fileLabels} : undefined,
  };
}
