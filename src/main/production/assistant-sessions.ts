import type { ProductionProject } from '../../shared/production-types';
import { ensure } from '../core/files';
import type { Store } from '../core/store';
import { recordAssistantMessage } from './assistant-conversations';
import { assistantEpisodeIndex } from './assistant-episode-routing';
import { sessionId } from './assistant-protocol';
import { workspaceFields,type AssistantInput,type HistoryEntry,type Session,type Workspace } from './assistant-types';
import { createSessionRepository } from './repositories';

export interface AssistantSessionStorage {
  store: Pick<Store,'execute'|'get'|'put'|'query'|'transaction'>;
  getProject(id: unknown): ProductionProject;
  timestamp(): string;
  emit(): void;
  isClosed(): boolean;
}

export function createAssistantSessions(ports: AssistantSessionStorage) {
  const {store} = ports;
  const kind = 'assistant-session';
  const get = (senderId: string) => store.get<Session>(kind, sessionId(senderId));
  const projectFor = (projectId: unknown): ProductionProject | undefined => {
    if (typeof projectId !== "string" || !projectId) return undefined;
    try { return ports.getProject(projectId); } catch { return undefined; }
  };
  const activeProjects = () => assistantEpisodeIndex(store).filter(project => !project.archivedAt);
  const pinnedSession = (message: AssistantInput) => {
    if (!message.workspaceSessionId) return undefined;
    const session = createSessionRepository(store).byId(message.workspaceSessionId);
    ensure(session && (session.ownerId || session.senderId) === message.senderId, '找不到这个项目的执行会话');
    return session;
  };
  const selectedKey = (ownerId: string) => store.get<{ key: string }>("assistant-selection", sessionId(ownerId))?.key || ownerId;
  const projectKey = (ownerId: string, projectId?: string) => createSessionRepository(store).query({ownerId,...(projectId?{projectIds:[projectId]}:{withoutProject:true}),limit:1})[0]?.senderId || (projectId ? `${ownerId}:project:${projectId}` : ownerId);
  const workspaceId = (session: Pick<Session, "id" | "projectId">) => `${session.id}:${session.projectId || "unselected"}`;
  const snapshot = (session: Session): Workspace => Object.fromEntries(workspaceFields.map((field) => [field, session[field]])) as unknown as Workspace;
  const emptyWorkspace = (): Workspace => ({ status: "idle", goal: "", history: [], steps: 0, failures: {}, auditedErrors: [], auditFindings: {}, auditRefusals: 0, dirtyProjects: [], dirtySkills: [], dirtyTrials: [], images: [], uncertain: [] });
  // save() 只负责持久化：不再改写 session.execution，也不再在保存路径里 bump revision。
  // 目标的一致性由 assistant-objective.ts 的显式写入负责（见 applySessionObjective）。
  const save = (session: Session, touch = true) => {
    if (touch) session.updatedAt = ports.timestamp();
    session.history = session.history.slice(-42);
    store.put(kind, session.id, session);
    store.put("assistant-workspace", workspaceId(session), snapshot(session));
    if (!ports.isClosed()) ports.emit();
    return session;
  };
  const history = (session: Session, role: HistoryEntry["role"], text: string) => {
    const maximum = role === "tool" ? 12000 : role === "assistant" ? 16000 : role === "system" ? 8000 : 50000;
    session.history.push({ role, text: text.slice(0, maximum) });
    if (role === "user" || role === "assistant") {
      try {
        recordAssistantMessage(store, {
          sessionId: session.id, projectId: session.projectId, conversationId: session.input?.conversationId,
          role, text, createdAt: ports.timestamp(), requestId: session.input?.messageId,
        });
      } catch {
        session.history.push({role: "system", text: "本条对话历史暂未同步，制作结果仍以项目与任务状态为准。"});
      }
    }
  };
  function switchWorkspace(session: Session, projectId: string | undefined) {
    if (projectId === session.projectId) return;
    store.put("assistant-workspace", workspaceId(session), snapshot(session));
    for (const field of workspaceFields) delete (session as unknown as Record<string, unknown>)[field];
    session.projectId = projectId;
    Object.assign(session, emptyWorkspace(), store.get<Workspace>("assistant-workspace", workspaceId(session)) || {});
  }
  return {
    get, save, history, projectFor, activeProjects, pinnedSession, selectedKey, projectKey,
    current: (senderId: string, epoch: number): Session | undefined => {
      const session = get(senderId);
      return session?.epoch === epoch && !ports.isClosed() ? session : undefined;
    },
    switchWorkspace, emptyWorkspace,
    select: (ownerId: string, key: string) => store.put('assistant-selection', sessionId(ownerId), {key}),
    selectedProject: (ownerId: string) => store.get<{projectId?: string}>('assistant-selection', sessionId(ownerId))?.projectId,
    loadWorkspace: (id: string, projectId?: string) => store.get<Workspace>('assistant-workspace', id + ':' + (projectId || 'unselected')) || {},
    saveWorkspace: (session: Session) => store.put('assistant-workspace', workspaceId(session), snapshot(session)),
  };
}
export type AssistantSessions = ReturnType<typeof createAssistantSessions>;
