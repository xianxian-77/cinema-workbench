import { ensure } from '../core/files';
import { assistantPlanningInput,compact } from './assistant-prompt';
import { failureMessage,mutationScope,signature } from './assistant-protocol';
import { requestExecution } from './assistant-request';
import type { AssistantSessions } from './assistant-sessions';
import type { AssistantToolResult } from './assistant-tools';
import type { AssistantTools,Session,ToolCall } from './assistant-types';
import { workbenchFailure } from './errors';
import { modelRateLimit } from './model-backoff';

export interface AssistantToolExecutionPorts {
  sessions: Pick<AssistantSessions, 'get' | 'save' | 'history' | 'loadWorkspace' | 'saveWorkspace' | 'emptyWorkspace'>;
  tools: Pick<AssistantTools, 'isMutation' | 'execute'>;
  current(senderId: string, epoch: number): Session | undefined;
  signal?(senderId: string): AbortSignal | undefined;
  uid(): string;
  timestamp(): string;
  withRecovery(call: ToolCall): ToolCall;
  exportDocument(session: Pick<Session, 'id'>, projectId: string): Promise<string>;
  rememberResult(session: Session, call: ToolCall, result: AssistantToolResult): Promise<void>;
  rememberPresentation(session: Session, call: ToolCall, result: AssistantToolResult): Promise<void>;
  markDirty(session: Session, action: string, input: Record<string, unknown>, result: AssistantToolResult): void;
}

export function createAssistantToolExecutor(ports: AssistantToolExecutionPorts) {
  const {sessions, tools, current, rememberResult, rememberPresentation, markDirty} = ports;
  const {get, save, history, emptyWorkspace} = sessions;
  async function invoke(session: Session, call: ToolCall, approved = false, preserveProject = false): Promise<AssistantToolResult> {
    const epoch = session.epoch;
    ensure(!session.uncertain.includes(signature(call)), "上次相同操作的提交结果仍未核实，不能重复提交；请先查询原任务或检查实际项目");
    ensure(!tools.isMutation(call.action) || !(session.uncertainCalls || []).some(original => mutationScope(original) === mutationScope(call)), "此项目对象的原操作结果尚未核实，不能更换参数重新提交。请查询原任务；媒体提交结果可在任务队列人工核对后继续，研究任务请查看并继续原任务");
    call = ports.withRecovery(call);
    const flightId = ports.uid();
    session.inFlight = { ...call, id: flightId, mutates: tools.isMutation(call.action) };
    session.activity = {action: call.action, startedAt: ports.timestamp()};
    session.steps++;
    save(session);
    try {
      const effectiveInput = assistantPlanningInput(session);
      const result = await tools.execute(call.action, call.input, {
        signal: ports.signal?.(session.senderId),
        conversationId: session.input?.conversationId, messageId: session.input?.messageId,
        senderId: session.senderId, projectId: session.projectId, text: effectiveInput?.text,
        files: session.input?.files, replyContext: effectiveInput?.replyContext, workspaceReference: effectiveInput?.workspaceReference,
        targetScope: requestExecution(session)?.targetScope, approved,
        fixedProjectId: session.input?.conversationId ? session.input.workspaceProjectId : effectiveInput?.replyContext?.projectId,
      });
      if (call.action === "projects.get" && call.input.document === true && result.projectId) {
        result.files = [await ports.exportDocument(session, result.projectId), ...(result.files || [])];
      }
      const fresh = get(session.senderId)!;
      if (fresh.inFlight?.id === flightId) {
        delete fresh.inFlight;
        delete fresh.activity;
        if (fresh.epoch === epoch) {
          if (fresh.modelBackoff?.source === "tool") delete fresh.modelBackoff;
          const projectId = fresh.projectId;
          await rememberResult(fresh, call, result);
          if (preserveProject) fresh.projectId = projectId;
        }
        else {
          const projectId = result.projectId || (typeof call.input.projectId === "string" ? call.input.projectId : session.projectId);
          const target = projectId === fresh.projectId ? fresh : {
            ...fresh, ...emptyWorkspace(), ...sessions.loadWorkspace(fresh.id, projectId), projectId,
          };
          history(target, "tool", compact({ action: call.action, result: result.value, priorGoal: true, detail: "此结果来自用户更新要求之前提交的操作，已保留实际结果；不要重复提交。" }));
          target.waits = [...(target.waits || []), ...(result.waitFor || [])].filter((item, index, all) => all.findIndex((other) => other.id === item.id && other.kind === item.kind) === index);
          markDirty(target, call.action, call.input, result);
          if (target.execution) {
            target.execution.operations.push({action: call.action, at: ports.timestamp()});
            target.execution.operations = target.execution.operations.slice(-40);
          }
          if (target !== fresh) sessions.saveWorkspace(target);
        }
        save(fresh);
      }
      const settled = current(session.senderId, epoch);
      if (settled) {
        try { await rememberPresentation(settled, call, result); }
        catch (error) {
          const fresh = current(session.senderId, epoch);
          if (fresh) { history(fresh, "system", `实际操作已完成，但结果附件未能保存：${failureMessage(error)}。可再次查看结果。`); save(fresh); }
        }
      }
      return result;
    } catch (error) {
      const fresh = get(session.senderId)!;
      if (fresh.inFlight?.id === flightId) {
        delete fresh.inFlight;
        delete fresh.activity;
        const key = signature(call);
        const temporary = modelRateLimit(error);
        const uncertain = tools.isMutation(call.action) && temporary?.kind === "temporary" && temporary.reason !== "rate-limit";
        if (uncertain) {
          fresh.uncertain = [...new Set([...fresh.uncertain, key])];
          fresh.uncertainCalls = [...(fresh.uncertainCalls || []).filter(original => signature(original) !== key), call];
          if (fresh.epoch === epoch) fresh.status = "interrupted";
        }
        if (!temporary) fresh.failures[key] = (fresh.failures[key] || 0) + 1;
        history(fresh, "tool", compact({ action: call.action, input: call.input, error: workbenchFailure(error), executedSuccessfully: uncertain ? "unknown" : false }));
        if (uncertain) history(fresh, "system", `${call.action} 传输中断，可能已提交或部分完成。必须先查询实际项目和原任务，禁止直接重复此操作或换参数重新提交。`);
        if (fresh.epoch === epoch && fresh.failures[key] >= 3) fresh.status = "blocked";
        save(fresh);
      }
      throw error;
    }
  }
  return {invoke};
}
