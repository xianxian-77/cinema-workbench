import type { AssistantExecution, AssistantRequestState, RequestReceipt } from "../../shared/assistant-execution";
import type {AssistantChatReference} from '../../shared/assistant-conversations';
import type { WechatReply } from "../../shared/production-types";
import type { AssistantToolResult, AssistantWait, createAssistantTools } from "./assistant-tools";
// 纯类型环 T2（审计报告 §5.2.2）：import type 编译期擦除，无运行时边。
import type {PendingAssistantRequest} from './assistant-pending-requests';
import type {AssistantProgressState} from './assistant-progress-guard';
import type { ResultScope } from "./assistant-results";

export type AssistantTools = ReturnType<typeof createAssistantTools>;
export type AuditScope = "all" | "script" | "assets" | "shots" | "video" | "edit";
export type SessionStatus = "ready" | "running" | "waiting" | "review" | "paused" | "interrupted" | "blocked" | "complete" | "idle";

export interface DirtyProject {
  id: string;
  scope: AuditScope;
  targetId?: string;
  taskId?: string;
  revisionId?: string;
  expectedOutput?: boolean;
}

export interface AssistantInput {
  modelScope?: 'video-codex';
  text: string;
  files?: string[];
  currentFiles?: string[];
  senderId: string;
  messageId?: string;
  replyContext?: WechatReply;
  workspaceSessionId?: string;
  workspaceProjectId?: string;
  conversationId?: string;
  workspaceReference?: AssistantChatReference;
  attachmentNotes?: string;
}

export interface HistoryEntry {
  role: "user" | "assistant" | "tool" | "system";
  text: string;
}

export interface ToolCall {
  action: string;
  input: Record<string, unknown>;
  recovery?: {taskIds: string[]; promptTaskId?: string; promptTaskFingerprint?: string};
}

export interface PendingApproval extends ToolCall {
  approvalId?: string;
  fingerprint?: string;
  humanTurn?: number;
  requestRevision?: number;
  version: string;
  message: string;
  /**
   * 这次待确认对象的**人可读确认码**。
   *
   * 手机端只看得见微信消息，看不见 approvalId/fingerprint/version 这些机器标识，
   * 于是用户无法判断「我确认的是哪一张卡、哪一版产物」。
   * 确认码由随机审批标识派生，只用于让人能口头或引用式地区分不同确认卡
   * （例如「确认 4F7A92C1」），它**不参与任何校验**：
   * 审批放行仍然只看 approvalId、fingerprint、version、requestRevision。
   */
  confirmCode?: string;
  files?: string[];
  images?: string[];
  projectId?: string;
  assetId?: string;
  revisionId?: string;
  command?: string;
  exportTaskId?: string;
  requestedAssetNames?: string[];
  skillSnapshot?: {version: string; hash: string};
  frameSignature?: string;
  /**
   * 上一次检查「这张卡是否已过期」的时刻。
   *
   * 过期检测需要重新计算产物版本，成本不低，
   * 所以按时间节流，避免后台轮询把机器打满。
   */
  staleCheckedAt?: number;
  /**
   * 本次审批确认后要写入项目的 Skill 版本。
   *
   * 这里保存的是**用户在确认页上看到的那一版**：展示时记录版本号与内容 hash，
   * 确认后按这一份写入。这样「看到的」与「应用的」在实现上是同一个对象，
   * 而不是重新去读一次当前值（当前值可能已经变了）。
   */
  binding?: {
    projectId: string;
    skillId: string;
    expectedVersion: string;
    expectedHash: string;
  };
  /**
   * 本次审批同时完成人工复核（Skill 尚未复核时）。
   * 复核与应用分两步，用户确认后只先记录复核，应用仍需再次确认。
   */
  reviewOnly?: boolean;
}

export interface Session {
  id: string;
  senderId: string;
  ownerId?: string;
  epoch: number;
  humanTurn?: number;
  status: SessionStatus;
  handledControlTurn?: number;
  goal: string;
  execution?: AssistantExecution;
  history: HistoryEntry[];
  input?: AssistantInput;
  planningRequest?: Pick<AssistantInput, "modelScope" | "text" | "workspaceReference" | "replyContext" | "attachmentNotes">;
  candidateRequest?: Session['planningRequest'];
  pendingRequests?: PendingAssistantRequest[];
  candidateRequestIds?: string[];
  candidateSupersedeIds?: string[];
  candidateReceipts?: RequestReceipt[];
  requestState?: AssistantRequestState;
  attachments?: string[];
  projectId?: string;
  steps: number;
  progressGuard?: AssistantProgressState;
  failures: Record<string, number>;
  auditedErrors: string[];
  auditFindings: Record<string, string[]>;
  auditRefusals: number;
  dirtyProjects: DirtyProject[];
  dirtySkills: string[];
  dirtyTrials: string[];
  images: string[];
  lastResult?: AssistantToolResult;
  presentation?: {
    projectId?: string;
    text: string;
    files?: string[];
    fileLabels?: string[];
    assetId?: string;
    revisionId?: string;
    scope?: ResultScope;
    assetIds?: string[];
    epoch?: number;
  };
  lastReply?: WechatReply;
  notifyReplies?: boolean;
  waits?: AssistantWait[];
  researchObservation?: {
    jobId: string;
    fingerprint: string;
    terminal: boolean;
  };
  handoff?: {
    message: string;
    stage?: number;
  };
  modelBackoff?: {
    attempts: number;
    retryAt: string;
    source?: "planner" | "tool";
    reason?: string;
  };
  plannerFormatFailed?: boolean;
  plannerGeneration?: number;
  pending?: PendingApproval;
  /**
   * 刚刚被用户的**新修改要求**作废的待确认卡。
   *
   * 旧卡被作废时必须让用户知道，否则他在手机上收到的那张确认卡
   * 会「自己消失」，既没有作废说明，也没有新卡在哪的交代。
   * 这里记下被作废的是哪一张卡，供下一次回复时明确告知。
   */
  invalidatedApproval?: {action: string; confirmCode?: string};
  inFlight?: ToolCall & {
    id: string;
    mutates: boolean;
  };
  activity?: {
    action: string;
    startedAt: string;
    notifiedAt?: string;
  };
  sentProgress?: string[];
  lastToolMessage?: string;
  inspectionAttempts?: Record<string, number>;
  auditRequirements?: Record<string, true>;
  userSteering?: boolean;
  /**
   * 已通过 `tools.describe` 展开的工具名。
   *
   * 模型接口侧只下发当前阶段工具的完整参数结构；
   * 阶段之外的工具先由模型取回参数结构，记在这里，
   * 下一轮它就带着完整参数结构进入原生函数列表。
   */
  expandedTools?: string[];
  uncertain: string[];
  uncertainCalls?: ToolCall[];
  outbox: Array<WechatReply & { documentsRequested?: boolean }>;
  updatedAt: string;
}

export function hasPendingAssistantWork(session: Pick<Session, 'pending' | 'inFlight' | 'waits' | 'uncertain'>): boolean {
  return Boolean(session.pending || session.inFlight || session.waits?.length || session.uncertain?.length);
}

export const workspaceFields = [
  "status",
  "handledControlTurn",
  "goal",
  "execution",
  "planningRequest",
  "candidateRequest",
  "pendingRequests",
  "candidateRequestIds",
  "candidateSupersedeIds",
  "candidateReceipts",
  "requestState",
  "history",
  "attachments",
  "steps",
  "progressGuard",
  "failures",
  "auditedErrors",
  "auditFindings",
  "auditRefusals",
  "dirtyProjects",
  "dirtySkills",
  "dirtyTrials",
  "images",
  "lastResult",
  "presentation",
  "lastReply",
  "waits",
  "researchObservation",
  "handoff",
  "modelBackoff",
  "plannerFormatFailed",
  "plannerGeneration",
  "pending",
  "activity",
  "sentProgress",
  "lastToolMessage",
  "inspectionAttempts",
  "auditRequirements",
  "expandedTools",
  "uncertain",
  "uncertainCalls",
] as const;

export type Workspace = Pick<Session, typeof workspaceFields[number]>;
