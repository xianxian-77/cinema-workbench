import {ensure} from '../core/files';
import {assistantLimits} from '../../shared/assistant-limits';
// 纯类型环 T2（审计报告 §5.2.2）：import type 编译期擦除，无运行时边。
import type {Session} from './assistant-types';

type RequestInput = NonNullable<Session['planningRequest']>;

export interface PendingAssistantRequest {
  id: string;
  humanTurn: number;
  input: RequestInput;
}

export interface AssistantRequestSelection {
  ids: string[];
  supersedes?: string[];
}

export function pendingRequestCapacityIssue(session: Pick<Session, 'pendingRequests'>): string | undefined {
  return (session.pendingRequests?.length || 0) >= assistantLimits.pendingRequests ? '还有多条用户要求尚未核对，已完整保留。请先处理或明确替代这些要求，再发送新的制作指令。' : undefined;
}

/**
 * 尚未核对的真实用户消息的统一检查。
 *
 * 历史上同一约束（"多条用户消息未核对时不能直接改/不能直接确认"）在四个位置
 * 各写了一遍 ensure，文字还不一样，模型收到的是四种笼统说法，既不知道该
 * 选哪些消息，也不知道下一步该调用什么，于是连发几条消息后流程就卡死。
 *
 * 这里收敛成一个共享检查：任何一处要拦，都用同一个函数算，并给出同一条
 * 可执行说明——列出可选的消息标识，明确要求用 execution.plan 的 requests
 * 选定或替代，再继续。
 */
export type PendingRequestGuardKind = 'plan' | 'mutation' | 'approval' | 'completion';

export interface PendingRequestGuard {
  /** 尚未核对的真实用户消息，按到达顺序。 */
  outstanding: PendingAssistantRequest[];
  /** 可选的消息标识，供 execution.plan 的 requests.ids 使用。 */
  ids: string[];
  /** 可执行的下一步说明；undefined 表示没有需要处理的未核对消息。 */
  issue?: string;
}

const preview = (value: unknown, limit = 40): string => {
  const text = typeof value === 'string' ? value : '';
  return text.replace(/\s+/g, ' ').trim().slice(0, limit) || '（空消息）';
};

export interface PendingRequestGuardOptions {
  /**
   * 本次调用是否已经显式选择了要执行的用户消息。
   *
   * execution.plan 带 requests 就是模型正在解决这件事，
   * 此时不能再用同一条条件把它挡住，否则连发消息后就成了死胡同。
   */
  selectionProvided?: boolean;
}

export function pendingRequestGuard(
  session: Pick<Session, 'pendingRequests' | 'humanTurn' | 'candidateRequestIds' | 'candidateSupersedeIds'>,
  kind: PendingRequestGuardKind,
  options: PendingRequestGuardOptions = {},
): PendingRequestGuard {
  const requests = [...(session.pendingRequests || [])];
  const ids = requests.map(request => request.id);
  if (!requests.length) return {outstanding: [], ids, issue: undefined};
  // 已经被 execution.plan 选中或明确替代的真实消息不算"未核对"，
  // 否则模型一旦选定消息就仍会被同一条件挡住，形成死胡同。
  const accounted = new Set([...(session.candidateRequestIds || []), ...(session.candidateSupersedeIds || [])]);
  const identity = `可选标识：${ids.join('、')}`;
  const select = `请先用 execution.plan 的 requests.ids 选定本轮要执行的要求（${identity}），必要时用 supersedes 标明被替代的旧要求`;
  switch (kind) {
    case 'plan': {
      const outstanding = requests.filter(request => !accounted.has(request.id));
      // 已经显式选择了消息，说明模型正在处理这件事，不再重复拦截。
      if (options.selectionProvided) return {outstanding, ids, issue: undefined};
      if (requests.length <= 1 || !outstanding.length) return {outstanding, ids, issue: undefined};
      return {
        outstanding,
        ids: outstanding.map(request => request.id),
        issue: `有多条用户要求尚未核对：${select}，不能忽略任何一条。当前未核对消息（${outstanding.map(request => `${request.id}：${preview(request.input?.text)}`).join('；')}）。`,
      };
    }
    case 'mutation': {
      const outstanding = requests.filter(request => !accounted.has(request.id));
      if (!outstanding.length) return {outstanding, ids, issue: undefined};
      return {
        outstanding,
        ids: outstanding.map(request => request.id),
        issue: `还有 ${outstanding.length} 条更早的用户要求尚未核对：${select}，再执行修改。当前未核对消息（${outstanding.map(request => `${request.id}：${preview(request.input?.text)}`).join('；')}）。`,
      };
    }
    case 'approval': {
      const earlier = requests.filter(request => request.humanTurn !== session.humanTurn && !accounted.has(request.id));
      if (!earlier.length) return {outstanding: requests, ids, issue: undefined};
      return {
        outstanding: earlier,
        ids: earlier.map(request => request.id),
        issue: `还有 ${earlier.length} 条更早的用户要求尚未核对，不能沿用旧审批执行：${select}，确认计划后再次确认当前产物。更早消息（${earlier.map(request => `${request.id}：${preview(request.input?.text)}`).join('；')}）。`,
      };
    }
    case 'completion':
      return {
        outstanding: requests,
        ids,
        issue: `仍有 ${requests.length} 条真实用户消息未核对：请明确选择、合并、替代要求，或在答复时结清已回答的问题（${identity}）。`,
      };
  }
}

/** 需要拦截时的说明文本；没有需要拦截的消息时返回 undefined。 */
export function pendingRequestGuardIssue(
  session: Pick<Session, 'pendingRequests' | 'humanTurn' | 'candidateRequestIds' | 'candidateSupersedeIds'>,
  kind: PendingRequestGuardKind,
  options: PendingRequestGuardOptions = {},
): string | undefined {
  return pendingRequestGuard(session, kind, options).issue;
}

export function enqueuePendingRequest(session: Session, input: RequestInput, id: string, humanTurn: number): void {
  ensure(!pendingRequestCapacityIssue(session), pendingRequestCapacityIssue(session) || '未处理要求已满');
  ensure(!(session.pendingRequests || []).some(request => request.id === id), '用户要求标识重复');
  session.pendingRequests = [...(session.pendingRequests || []), {id, humanTurn, input}];
  session.candidateRequest = input;
  session.candidateRequestIds = [id];
  delete session.candidateSupersedeIds;
  delete session.candidateReceipts;
}

export function selectPendingRequests(session: Session, selection: AssistantRequestSelection): boolean {
  const requests = session.pendingRequests || [];
  const selectedIds = [...new Set(selection.ids)];
  const supersededIds = [...new Set(selection.supersedes || [])];
  ensure(selectedIds.length > 0 && selectedIds.every(id => requests.some(request => request.id === id)), '请从当前待处理用户消息中选择有效要求标识');
  ensure(supersededIds.every(id => requests.some(request => request.id === id) && !selectedIds.includes(id)), '被替代要求必须属于当前待处理消息，且不能同时被选中执行');
  const selected = requests.filter(request => selectedIds.includes(request.id));
  const previousText = session.candidateRequest?.text;
  const previousIds = session.candidateRequestIds || [];
  if (!previousIds.length || previousIds.some(id => !selectedIds.includes(id))) delete session.candidateReceipts;
  const latest = selected.at(-1)!.input;
  session.candidateRequest = selected.length === 1 ? latest : {
    ...latest,
    text: selected.map(request => request.input.text).join('\n\n'),
    attachmentNotes: selected.map(request => request.input.attachmentNotes).filter(Boolean).join('\n\n') || undefined,
  };
  session.candidateRequestIds = selected.map(request => request.id);
  session.candidateSupersedeIds = supersededIds;
  return previousText !== session.candidateRequest.text;
}

export function restorePendingRequest(session: Session): void {
  const first = session.pendingRequests?.[0];
  if (!first) return;
  session.candidateRequest = first.input;
  session.candidateRequestIds = [first.id];
}

export function resolvePendingRequests(session: Session, ids: string[]): void {
  const requests = session.pendingRequests || [];
  ensure(ids.every(id => requests.some(request => request.id === id)), '只能结清当前真实存在的用户消息');
  session.pendingRequests = requests.filter(request => !ids.includes(request.id));
}

export function finishPendingReply(session: Session, resolvedIds: string[] = []): void {
  resolvePendingRequests(session, resolvedIds);
  delete session.candidateRequest;
  delete session.candidateRequestIds;
  delete session.candidateSupersedeIds;
  delete session.candidateReceipts;
  restorePendingRequest(session);
}

export function resolveCurrentControlRequest(session: Session): void {
  const requests = session.pendingRequests || [];
  const currentTurn = session.humanTurn ?? Math.max(-1, ...requests.map(request => request.humanTurn));
  finishPendingReply(session, requests.filter(request => request.humanTurn === currentTurn).map(request => request.id));
}

/** A video preview answers this human turn while leaving earlier production requests and approvals in place. */
export function finishVideoConversationTurn(session: Session): void {
  resolveCurrentControlRequest(session);
  session.status = session.pending ? 'review' : session.waits?.length ? 'waiting' : 'idle';
}

export function commitPendingRequests(session: Session): void {
  const ids = [...(session.candidateRequestIds || []), ...(session.candidateSupersedeIds || [])];
  if (ids.length) resolvePendingRequests(session, ids);
  delete session.candidateRequestIds;
  delete session.candidateSupersedeIds;
}
