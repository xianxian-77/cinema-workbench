import path from 'node:path';
import { assistantProjectLabel } from '../../shared/assistant-episodes';
import { detectAssistantStop } from '../../shared/assistant-intent';
import type { WechatReply } from '../../shared/production-types';
import { ensure } from '../core/files';
import { routeAssistantEpisode } from './assistant-episode-routing';
import { applySessionObjective } from './assistant-objective';
import { enqueuePendingRequest,pendingRequestCapacityIssue } from './assistant-pending-requests';
import { userIntent } from './assistant-prompt';
import { sessionId } from './assistant-protocol';
import type { AssistantSessions } from './assistant-sessions';
import type { AssistantInput,Session } from './assistant-types';

export interface AssistantRequestPorts {
  sessions: AssistantSessions;
  controller(senderId: string): AbortController | undefined;
  refreshPlannerConversation(session: Session): void;
  coolingUntil(session: Session): number;
  now(): number;
  timestamp(): string;
  uid(): string;
  isClosed(): boolean;
  pause(senderId: string, queue?: boolean): WechatReply;
  reply(session: Session, message: string): WechatReply;
}

export function createAssistantRequestLifecycle(ports: AssistantRequestPorts) {
  const {sessions, refreshPlannerConversation, coolingUntil, now, pause, reply} = ports;
  const {get, save, history, projectFor, activeProjects, pinnedSession, selectedKey, projectKey, switchWorkspace} = sessions;
  function accept(message: AssistantInput, notify = false): WechatReply | undefined {
    ensure(!ports.isClosed(), "工作台已关闭");
    ensure(typeof message.senderId === "string" && message.senderId.length > 0 && message.senderId.length <= 500, "微信会话标识无效");
    ensure(typeof message.text === "string" && message.text.length <= 100000, "消息内容无效或过长");
    const ownerId = message.senderId;
    const pinned = pinnedSession(message);
    const projects = activeProjects();
    let session = get(selectedKey(ownerId));
    const routing = routeAssistantEpisode({projects, text: userIntent(message.text), fixedProjectId: pinned?.projectId || message.workspaceProjectId, replyProjectId: message.replyContext?.projectId, selectedProjectId: session?.projectId || sessions.selectedProject(ownerId)});
    if (routing.error) return {text: routing.error};
    const requestedProjectCandidate = routing.projectId;
    if (requestedProjectCandidate) {
      const targetProject = projectFor(requestedProjectCandidate);
      if (!targetProject) return {text: "这条消息关联的项目已不存在，未执行新的操作。请明确指定现有项目后再继续。", projectId: requestedProjectCandidate};
      if (targetProject.archivedAt) return {text: `项目：${targetProject.title}\n项目已在回收站，未执行新的操作。请先在工作台恢复项目，再继续原目标。`, projectId: targetProject.id};
    }
    const requestedProject = requestedProjectCandidate;
    const key = pinned?.senderId || (requestedProject ? projectKey(ownerId, requestedProject) : selectedKey(ownerId));
    session = get(key);
    sessions.select(ownerId, key);
    message = { ...message, senderId: key };
    if (!session) {
      session = {
        id: sessionId(message.senderId), senderId: message.senderId, ownerId, epoch: 0, status: "idle",
        goal: "", history: [], steps: 0, failures: {}, auditedErrors: [], auditFindings: {}, auditRefusals: 0,
        dirtyProjects: [], dirtySkills: [], dirtyTrials: [], images: [], uncertain: [], outbox: [], updatedAt: ports.timestamp(),
      };
    }
    if (message.messageId && session.input?.messageId === message.messageId) return session.lastReply || { text: "已收到这条消息，正在继续处理。", projectId: session.projectId };
    const capacityIssue = session.goal ? pendingRequestCapacityIssue(session) : undefined;
    if (capacityIssue) return {text: capacityIssue, projectId: session.projectId};
    session.notifyReplies = notify;
    session.outbox = session.outbox.filter((item) => !item.deliveryId?.startsWith("progress-"));
    const selectedId = requestedProject;
    const selectedProject = projectFor(selectedId);
    const projectId = selectedProject && !selectedProject.archivedAt ? selectedProject.id : undefined;
    switchWorkspace(session, projectId);
    if (routing.selectionOnly && selectedProject) return reply(session, `已选择「${assistantProjectLabel(selectedProject)}」。可以继续发送制作要求，或直接问当前进度。`);
    const active = ports.controller(message.senderId);
    if (active) refreshPlannerConversation(session);
    active?.abort();
    session.humanTurn = (session.humanTurn || 0) + 1;
    session.epoch++;
    session.images = [];
    delete session.candidateReceipts;
    delete session.activity;
    delete session.inspectionAttempts;
    session.attachments = [...new Set([...(message.files || []), ...(session.attachments || [])])].slice(0, 8);
    session.input = {...message, files: session.attachments, ...(message.conversationId ? {currentFiles: message.files || []} : {})};
    delete session.handoff;
    session.userSteering = true;
    history(session, "user", message.text);
    // 确定性的暂停路径。
    //
    // 只有在「模型这一轮没法接手」时才由宿主直接停：
    //  - 正在中途（上面的 active?.abort() 已经打断了上一轮），模型可能来不及执行.control；
    //  - 模型正在退避等待（限流、网络中断），这轮根本不会调用模型。
    // 这两种情况下等待模型是错的，而猜错的代价高（继续跑用户已经叫停的制作）。
    //
    // 其余情况（模型可用的空闲轮次）仍然交给模型判断：
    // 用户可能说的是「先停一下，我要重新确认剧本」这类带后续要求的话，
    // 宿主不能把它截断成一次暂停。
    const modelUnavailable = Boolean(session.modelBackoff) || coolingUntil(session) > now();
    if (detectAssistantStop(userIntent(routing.commandText || message.text)) && (active || modelUnavailable)) {
      // 暂停确认只回一条，不进待发队列，避免同一条消息在微信里发两遍。
      const stopped = pause(message.senderId, false);
      // pause() 用的是存储里的会话对象，不是这里这份；
      // 因此既不能用本地这份旧会话覆盖已写入的「已暂停」状态。
      return stopped;
    }
    if (message.files?.length) history(session, 'system', `用户已上传附件：${message.files.map(file => path.basename(file)).join('、')}。文件已保存到当前项目会话，可通过附件引用读取；上传不代表已导入或拆解。`);
    const intent = userIntent(message.text);
    if (message.text.trim() || message.files?.length) {
      const {text, workspaceReference, replyContext, attachmentNotes, modelScope} = message;
      if (!session.goal) {
        session.planningRequest = {text, workspaceReference, replyContext, attachmentNotes, modelScope};
        const execution = applySessionObjective(session, {objective: intent});
        session.requestState = {revision: execution!.revision, requiresChecklist: false, receipts: []};
        session.steps = 0;
        session.failures = {};
        session.auditedErrors = [];
        session.auditFindings = {};
        session.auditRefusals = 0;
      } else enqueuePendingRequest(session, {text, workspaceReference, replyContext, attachmentNotes, modelScope}, ports.uid(), session.humanTurn || 0);
    } else delete session.candidateRequest;
    session.status = "ready";
    save(session);
    return undefined;
  }

  return {accept};
}
