import type {AssistantExecution, ExecutionRequirement, RequestReceipt} from '../../shared/assistant-execution';
import type {Session, ToolCall} from './assistant-types';
import type {AssistantToolResult} from './assistant-tools';
import {assistantLimits} from '../../shared/assistant-limits';
import {commitPendingRequests, pendingRequestGuardIssue} from './assistant-pending-requests';

export function requestExecution(session: Pick<Session, 'execution' | 'candidateRequest'>): AssistantExecution | undefined {
  if (!session.candidateRequest) return session.execution;
  return {objective: session.candidateRequest.text, revision: (session.execution?.revision || 0) + 1, needsReplan: true, steps: [], operations: session.execution?.operations || []};
}

export function commitRequest(session: Session): void {
  const candidate = session.candidateRequest;
  if (!candidate) return;
  const execution = requestExecution(session)!;
  const previous = session.planningRequest;
  session.requestState = {
    revision: execution.revision,
    requiresChecklist: Boolean(previous && (!session.requestState || previous.text !== candidate.text)),
    receipts: session.candidateReceipts || [],
  };
  session.planningRequest = candidate;
  session.execution = execution;
  commitPendingRequests(session);
  delete session.candidateRequest;
  delete session.candidateReceipts;
  delete session.pending;
  delete session.presentation;
  delete session.progressGuard;
  session.steps = 0;
}

export function recordRequestReceipt(session: Session, call: ToolCall, result: AssistantToolResult, mutation: boolean, id: string): void {
  const state = session.requestState;
  if ((!state && !session.candidateRequest) || call.action.startsWith('execution.')) return;
  const receipt: RequestReceipt = {id, action: call.action, mutation};
  const target = call.input.assetId || call.input.shotId || call.input.id || call.input.projectId;
  if (typeof target === 'string') receipt.targetId = target;
  const job = result.value as {id?: string; skillId?: string; status?: string; sources?: Array<{id?: string; name?: string; kind?: string; status?: string; frames?: unknown[]}>} | undefined;
  if (call.action === 'jobs.get' && job?.id && job.skillId && ['review', 'completed'].includes(job.status || '')) {
    receipt.sources = (job.sources || []).filter(source => source.id && source.name && ['url', 'file'].includes(source.kind || '') && ['ready', 'limited'].includes(source.status || '') && source.frames?.length)
      .map(source => ({id: source.id!, name: source.name!, sampledFrames: source.frames!.length})).slice(0, assistantLimits.requestSourceReceipts);
    if (!receipt.sources.length) delete receipt.sources;
  }
  if (session.candidateRequest) session.candidateReceipts = [...(session.candidateReceipts || []), receipt].slice(-assistantLimits.requestReceipts);
  else if (state) {
    const protectedIds = new Set((state.requirements || []).filter(item => item.status === 'completed').flatMap(item => item.evidenceIds));
    const recent = [...state.receipts, receipt].slice(-assistantLimits.requestReceipts);
    state.receipts = [...new Map([...state.receipts.filter(item => protectedIds.has(item.id)), ...recent].map(item => [item.id, item])).values()];
  }
}

export function requirementIssues(requirements: ExecutionRequirement[], receipts: RequestReceipt[]): string[] {
  const evidence = new Map(receipts.map(receipt => [receipt.id, receipt]));
  const issues: string[] = [];
  for (const requirement of requirements) {
    if (requirement.status !== 'completed') {
      issues.push(`尚未完成：${requirement.title}`);
      continue;
    }
    const matching = requirement.evidenceIds.map(id => evidence.get(id));
    if (!matching.length || matching.some(receipt => !receipt)) {
      issues.push(`缺少本轮实际操作依据：${requirement.title}`);
    } else if (requirement.kind === 'source-analysis' && (!requirement.sourceName?.trim() || !matching.some(receipt => receipt?.sources?.some(source => source.name.trim() === requirement.sourceName!.trim())))) {
      issues.push(`尚无所选影片的实际采样研究结果：${requirement.title}`);
    }
  }
  return issues;
}

export function requestCompletionIssues(session: Pick<Session, 'requestState' | 'pendingRequests' | 'humanTurn' | 'candidateRequestIds'>): string[] {
  const state = session.requestState;
  // 统一走共享的未核对检查，避免同一约束在第四处再写一遍不同文案。
  const pendingIssue = pendingRequestGuardIssue(session, 'completion');
  const pending = pendingIssue ? [pendingIssue] : [];
  if (!state) return pending;
  if (!state.requirements?.length) return [...pending, ...(state.requiresChecklist && state.receipts.some(receipt => receipt.mutation) ? ['本轮修改尚未逐项核对用户要求，请用 execution.plan 记录完整交付项及实际依据。'] : [])];
  return [...pending, ...requirementIssues(state.requirements, state.receipts)];
}
