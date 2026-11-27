import {CodedError} from '../../shared/desktop-blocker-codes';
import {TEXT_MODEL_SETUP_REQUIRED} from '../../shared/text-model-settings';
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { assistantProjectLabel } from '../../shared/assistant-episodes';
import type { ExecutionRequirement } from "../../shared/assistant-execution";
import { assistantLimits } from '../../shared/assistant-limits';
import { assistantParallelLimits,isParallelAssistantAction } from '../../shared/assistant-parallel';
import { assistantActionLabel } from '../../shared/assistant-progress';
import type { ProductionProject,WechatReply } from "../../shared/production-types";
import { skillReviewState } from '../../shared/skill-review';
import type { SkillDetail,TrainingJob } from "../../shared/types";
import { ensure } from "../core/files";
import { createAssistantApprovals, type AssistantApprovalPort } from './assistant-approvals';
import { attachAssistantConversationResult } from './assistant-conversations';
import { createAssistantExecutionLifecycle } from './assistant-execution-lifecycle';
import { ensureExecutionObjective } from "./assistant-objective";
import { summarizeAssistantSession } from './assistant-overview';
import { finishPendingReply,finishVideoConversationTurn,pendingRequestGuardIssue,resolveCurrentControlRequest,selectPendingRequests,type AssistantRequestSelection } from './assistant-pending-requests';
import { createAssistantPlanner } from './assistant-planning';
import { observeAssistantProgress } from './assistant-progress-guard';
import { assistantPlanningInput,compact,userIntent } from "./assistant-prompt";
import {
AssistantDecisionFormatError,
decisionCallOf,
decisionInputOf,
failureMessage,
replyFiles,
resolvedRequestsOf,
signature,
type Decision
} from "./assistant-protocol";
import { commitRequest,requestCompletionIssues,requestExecution,requirementIssues } from './assistant-request';
import { createAssistantRequestLifecycle } from './assistant-request-lifecycle';
import { attachmentContext,projectContents,resultChunks,type ResultScope } from "./assistant-results";
import { createAssistantSessions, type AssistantSessionStorage } from './assistant-sessions';
import { createAssistantToolExecutor } from './assistant-tool-execution';
import { compactToolCatalogue,describeToolName } from "./assistant-tool-payload";
import { createAssistantToolResults } from './assistant-tool-results';
import type { AssistantToolResult } from "./assistant-tools";
import {
type AssistantInput,
type AssistantTools,
type Session,
type ToolCall
} from "./assistant-types";
import { reconcileOrphanedAssistantWaits } from './assistant-wait-recovery';
import { draftExportReady,draftMode } from "./automation";
import type { ProductionOptions, ProductionRuntime } from "./contracts";
import { WorkbenchError,workbenchFailure } from "./errors";
import { modelRateLimit,plannerRetryDelay,rateLimitDelay,type ModelRetryReason } from "./model-backoff";
import { createSessionRepository } from './repositories';
import { projectSkillBinding,projectSkillInstructionResource } from './skill-context';

export { assistantDecisionSchema } from "./assistant-protocol";
export type { AssistantInput } from "./assistant-types";

export type WorkbenchAssistantPort = AssistantApprovalPort & Pick<ProductionRuntime, 'uid' | 'timestamp' | 'isClosed' | 'closeStoreWhenIdle' | 'getWechat'> & {
  store: AssistantSessionStorage['store'] & AssistantApprovalPort['store'];
  options: Pick<ProductionOptions, 'dataDir' | 'resourcesDir' | 'emit'> & {
    core: Pick<ProductionOptions['core'], 'runConversation'> & {
      call(action: 'jobs.get' | 'skills.get', input: {id: string | undefined}): Promise<unknown>;
    };
  };
};

export function createWorkbenchAssistant(runtime: WorkbenchAssistantPort, tools: AssistantTools) {
  const { store } = runtime;
  const kind = "assistant-session";

  const activityNotices = new Map<string, {startedAt: string; sentAt: number}>();

  const lifecycle = createAssistantExecutionLifecycle({
    get: senderId => get(senderId), current: (senderId, epoch) => current(senderId, epoch),
    save: session => save(session), reply: (session, message) => reply(session, message),
    run: senderId => run(senderId), bridge: () => runtime.getWechat(), settled: () => runtime.closeStoreWhenIdle(),
  });
  const {drain, flush} = lifecycle;
  let waitsReconciled = false;
  const modelCooldown = () => store.get<{ retryAt: string; reason?: ModelRetryReason }>("assistant-rate-limit", "model");
  const coolingUntil = (session: Session) => Math.max(Date.parse(session.modelBackoff?.retryAt || "") || 0, Date.parse(modelCooldown()?.retryAt || "") || 0);
  const now = () => Date.parse(runtime.timestamp());
  const sessions = createAssistantSessions({store, getProject: id => runtime.getProject(id), timestamp: () => runtime.timestamp(), emit: () => runtime.options.emit(), isClosed: () => lifecycle.isClosed() || runtime.isClosed()});
  const {get, current, save, history, projectFor, selectedKey, projectKey} = sessions;
  const styleBindingOf = (session: Session) => session.projectId ? projectSkillBinding(runtime.getProject(session.projectId)) : '';
  function replanChangedStyle(session: Session, binding: string): boolean {
    if (styleBindingOf(session) === binding) return false;
    delete session.activity;
    history(session, 'system', '本轮等待期间项目风格或 Skill 绑定已变化，旧规划未执行。重新读取当前项目、分集与完整规则后继续；未绑定时不沿用旧规则。');
    save(session);
    return true;
  }
  function refreshPlannerConversation(session: Session) {
    session.plannerGeneration = (session.plannerGeneration || 0) + 1;
    session.plannerFormatFailed = true;
  }
  for (const session of store.list<Session>(kind)) {
    const cleanGoal = session.goal.split('\n补充要求：').map(userIntent).join('\n补充要求：');
    if (cleanGoal !== session.goal) {session.goal = cleanGoal; save(session);}
    if (!session.attachments && session.input?.files?.length) {
      session.attachments = session.input.files;
      save(session);
    }
    session.auditFindings ||= {};
    session.dirtyTrials ||= [];
    session.uncertain ||= [];
    session.sentProgress ||= [];
    if (session.pending?.requestedAssetNames?.length && session.projectId && typeof session.pending.input.assetId === "string") {
      const target = projectFor(session.projectId)?.assets.find((asset) => asset.id === session.pending!.input.assetId);
      if (target && !session.pending.requestedAssetNames.includes(target.name)) {
        const requested = session.pending.requestedAssetNames.join("、");
        history(session, "system", `已作废目标不一致的待确认：用户点名 ${requested}，待确认对象却是 ${target.name}。`);
        session.lastReply = {text: `已取消上一项目标不一致的确认：你点名的是“${requested}”，准备修改的是“${target.name}”。这次没有执行。`, projectId: session.projectId};
        session.status = "idle";
        delete session.pending;
        save(session);
      }
    }
    if (session.goal && !session.execution) { ensureExecutionObjective(session); save(session, false); }
    if (session.inFlight) {
      if (session.inFlight.mutates) {
        session.uncertain.push(signature(session.inFlight));
        session.uncertainCalls = [...(session.uncertainCalls || []), { action: session.inFlight.action, input: session.inFlight.input, recovery: session.inFlight.recovery }];
        session.status = "interrupted";
        history(session, "system", `上次 ${session.inFlight.action} 执行期间应用退出，结果尚未核实。禁止自动重复提交同一操作；先查看实际项目和任务。`);
      } else session.status = "ready";
      delete session.inFlight;
      save(session);
    } else if (session.status === "running") {
      refreshPlannerConversation(session);
      session.status = "ready";
      save(session);
    } else if (session.status === "waiting" && session.modelBackoff && (session.pending || session.uncertain.length)) {
      session.status = session.pending ? "review" : "interrupted";
      delete session.modelBackoff;
      save(session);
    } else if (session.status === "blocked" && !session.uncertain.length && session.lastReply?.text.startsWith("本轮执行已保存，暂时无法继续：") && modelRateLimit(session.lastReply.text)?.kind === "temporary") {
      if (session.pending) { session.status = "review"; save(session); continue; }
      const reason = modelRateLimit(session.lastReply.text)?.reason || "rate-limit";
      const retryAt = new Date(now() + rateLimitDelay(1, 0)).toISOString();
      session.modelBackoff = { attempts: 1, retryAt, reason, source: "planner" };
      session.status = "waiting";
      session.lastReply = { ...session.lastReply, text: `${reason === "rate-limit" ? "模型服务限流" : "模型连接暂时中断"}，进度已保存，正在等待自动恢复；无需重复发送继续。` };
      store.put("assistant-rate-limit", "model", { retryAt, reason });
      history(session, "system", "此前模型临时异常已转为自动等待；保留现有操作记录，恢复后先核对当前状态，不重复已完成操作。");
      save(session);
    }
    if (session.status === "waiting" && session.modelBackoff?.source === "planner" && ["network", "server", "payload"].includes(session.modelBackoff.reason || "")) {
      if (session.modelBackoff.reason === "payload") session.images = [];
      const delay = session.modelBackoff.reason === "payload" ? 1000 : plannerRetryDelay();
      const retryAt = new Date(now() + delay).toISOString();
      session.modelBackoff = {...session.modelBackoff, attempts: Math.min(session.modelBackoff.attempts, 4), retryAt};
      store.put("assistant-rate-limit", "model", {retryAt, reason: session.modelBackoff.reason});
      save(session);
    }
  }

  function reply(session: Session, message: string, extra: Partial<WechatReply> = {}): WechatReply {
    const project = projectFor(session.projectId);
    if (project) {
      const header = `项目：${assistantProjectLabel(project)}`;
      if (!message.startsWith(header)) message = `${header}\n${message.replace(/^项目：[^\n]*\n?/, '')}`;
      if (extra.textChunks) extra = {...extra, textChunks: resultChunks(message, assistantProjectLabel(project))};
    }
    const result: WechatReply = { text: message, projectId: session.projectId, ...extra, deliveryId: extra.deliveryId || `assistant-${runtime.uid()}` };
    const documentsRequested = Boolean(result.files?.some((filename) => /\.txt$/i.test(filename)));
    result.files = replyFiles(result.files, documentsRequested);
    if (!result.textChunks && message.length > 1800) result.textChunks = resultChunks(message, projectFor(session.projectId)?.title || '当前任务');
    session.lastReply = result;
    history(session, "assistant", message);
    if (session.input?.conversationId && session.projectId) {
      try {attachAssistantConversationResult(store, session.input.conversationId, result, session.input.messageId, runtime.getProject(session.projectId), runtime.projectRoot(session.projectId));} catch {}
    }
    if (session.notifyReplies && session.status !== "ready") session.outbox.push({...result, documentsRequested});
    save(session);
    return result;
  }
  function summarize(session: Session) {
    const project = projectFor(session.projectId);
    return summarizeAssistantSession(session, project ? assistantProjectLabel(project) : undefined);
  }
  function deferModel(session: Session, error: unknown, source: "planner" | "tool" = "planner"): WechatReply | undefined {
    const limit = modelRateLimit(error);
    if (!limit) return undefined;
    delete session.activity;
    if (limit.kind === "quota") {
      session.status = "blocked";
      delete session.modelBackoff;
      return reply(session, "模型服务报告可用额度不足，自动等待无法解除。当前产物和进度已保存；请检查当前模型服务账号或更换可用服务后继续。");
    }
    const attempts = (session.modelBackoff?.attempts || 0) + 1;
    const reason = limit.reason || "rate-limit";
    const label = failureMessage(error).includes('模型规划等待超时') ? '模型规划等待超时' : reason === "rate-limit" ? "模型服务暂时限流" : reason === "server" ? "模型服务暂时不可用" : "模型连接暂时中断";
    if (attempts > 5) {
      session.status = "blocked";
      delete session.modelBackoff;
      return reply(session, `${label}，已自动等待重试 5 次，当前产物和进度已保存。请检查${reason === "rate-limit" ? "模型服务的并发或速率限制" : "网络或模型服务连接"}，恢复后可继续；不会重做已完成操作。`);
    }
    if (reason === "payload") session.images = [];
    const plannerFailure = source === "planner" && ["network", "server", "payload"].includes(reason);
    const delay = reason === "payload" ? Math.max(1000, limit.delayMs) : plannerFailure ? plannerRetryDelay(limit.delayMs) : rateLimitDelay(attempts, limit.delayMs);
    const retryAt = new Date(plannerFailure ? now() + delay : Math.max(coolingUntil(session), now() + delay)).toISOString();
    session.modelBackoff = { attempts, retryAt, source, reason };
    store.put("assistant-rate-limit", "model", { retryAt, reason });
    session.status = "waiting";
    history(session, "system", `${label}，第 ${attempts} 次等待，${retryAt} 后自动恢复。已完成的工具操作保留，不得重复提交。`);
    const notice = `${label}，进度已保存；约 ${Math.ceil((Date.parse(retryAt) - now()) / 1000)} 秒后自动继续，不需要重复发送消息。你仍可查看结果或暂停。`;
    if (attempts > 1) {
      save(session);
      return session.lastReply || { text: notice, projectId: session.projectId };
    }
    return reply(session, notice);
  }
  /**
   * 暂停当前会话。
   *
   * `queue` 为 false 时只回一条确认，不进待发队列：
   * 确定性暂停路径已经在同一条用户消息上给过回复，
   * 再排进队列会让同一条消息在微信里发两遍。
   */
  function pause(senderId: string, queue = true): WechatReply {
    const active = lifecycle.controller(senderId);
    active?.abort();
    const session = get(senderId);
    if (!session) return { text: "当前没有自动执行中的目标。" };
    if (active) refreshPlannerConversation(session);
    session.epoch++;
    session.images = [];
    delete session.candidateReceipts;
    delete session.activity;
    delete session.inspectionAttempts;
    session.status = "paused";
    let projectTitle = "当前目标";
    if (session.projectId) {
      try { projectTitle = runtime.getProject(session.projectId).title; } catch { projectTitle = "已移除项目"; }
    }
    const notifyReplies = session.notifyReplies;
    session.notifyReplies = queue && notifyReplies;
    const result = reply(session, `项目：${projectTitle}\n已暂停后续操作，已提交的任务和当前制作进度会保留。想接着做时直接说一声就行。`);
    // reply() 已经把会话写进存储，这里必须再写一次，
    // 否则被临时关掉的通知开关会留在存储里，后续回报不再进待发队列。
    session.notifyReplies = notifyReplies;
    save(session);
    return result;
  }
  function observeActivity(session: Session) {
    const activity = session.activity;
    if (!activity || !lifecycle.isRunning(session.senderId)) return;
    const elapsed = now() - Date.parse(activity.startedAt);
    const plannerTimeout = session.modelBackoff && session.modelBackoff.attempts >= 1 ? 90000 : 300000;
    if (['planner', 'planner-queue'].includes(activity.action) && elapsed >= plannerTimeout) {
      const controller = lifecycle.controller(session.senderId);
      if (controller && !controller.signal.aborted) controller.abort(Object.assign(new Error('模型规划等待超时，尚未提交新操作'), {code: 'ETIMEDOUT'}));
      return;
    }
    if (!session.notifyReplies || elapsed < 30000 || activity.notifiedAt && now() - Date.parse(activity.notifiedAt) < 180000) return;
    const previousNotice = activityNotices.get(session.senderId);
    if (previousNotice?.startedAt === activity.startedAt && now() - previousNotice.sentAt < 180000) return;
    const requestKey = session.input?.messageId || session.input?.text || session.goal;
    const progressSlot = Math.floor(elapsed / 180000);
    const deliveryId = `progress-${createHash('sha256').update(`${session.id}:${session.epoch}:${requestKey}:${progressSlot}`).digest('hex')}`;
    if (session.sentProgress?.includes(deliveryId)) return;
    activity.notifiedAt = runtime.timestamp();
    session.sentProgress = [...(session.sentProgress || []), deliveryId].slice(-20);
    activityNotices.set(session.senderId, {startedAt: activity.startedAt, sentAt: now()});
    save(session);
    const project = projectFor(session.projectId);
    const request = userIntent(session.input?.text || session.goal).replace(/\s+/g, ' ').slice(0, 240);
    reply(session, `${project ? `项目：${project.title}\n` : ''}${assistantActionLabel(activity.action)}，已等待 ${Math.floor(elapsed / 1000)} 秒。${request ? `\n当前要求：${request}` : ''}\n完成后会直接回报，无需重复提交。`, {deliveryId});
    void flush(session.senderId);
  }

  async function attachmentDetails(project: ProductionProject | undefined, files: string[]) {
    const labels: string[] = [];
    const contexts: NonNullable<WechatReply["fileContexts"]> = [];
    for (const filename of files) {
      const media = await attachmentContext(runtime, project, filename);
      labels.push(media.label);
      contexts.push(media.context);
    }
    return {labels, contexts};
  }

  async function deliverResults(session: Session, message: string, includeApproval = false, attachmentPolicy: "auto" | "none" = "auto"): Promise<WechatReply> {
    const epoch = session.epoch;
    const project = projectFor(session.projectId);
    const storedPresentation = session.presentation;
    const presentation = storedPresentation && storedPresentation.projectId === session.projectId && storedPresentation.epoch === session.epoch ? storedPresentation : undefined;
    const details = presentation?.text || (project ? projectContents(runtime, project, "progress") : undefined);
    const files = presentation?.files;
    const pending = session.pending;
    const guidance = pending ? `\n\n请查看当前产物后直接说明是否同意，以及是否继续制作；需要调整也可以直接告诉我。`
      : project ? "\n\n想再看一次结果直接说一声；有修改直接说。想停下来的话说一声就停。" : "";
    const approvalFiles = includeApproval || !presentation ? replyFiles(pending?.files, false) || [] : [];
    const attachments = attachmentPolicy === "none" ? [] : [...new Set([...approvalFiles, ...(files || [])])];
    const selectedFiles = attachments.slice(0, 8);
    const metadata = await attachmentDetails(project, selectedFiles);
    const fresh = current(session.senderId, epoch);
    if (!fresh) return get(session.senderId)?.lastReply || {text: "已更新目标。"};
    const manifest = selectedFiles.length ? `附件（按发送顺序）：\n${metadata.labels.map((label, index) => `${index + 1}. ${label}`).join("\n")}${metadata.contexts.some(context => context.assetId) ? "\n可引用对应图片说明修改要求或指定采用版本。" : ""}` : undefined;
    const body = [message, message.includes("本次内容：") ? undefined : details, manifest].filter(Boolean).join("\n\n") + guidance;
    return reply(session, body, {
      textChunks: resultChunks(body, project?.title || "工作台"),
      files: selectedFiles,
      fileLabels: metadata.labels,
      fileContexts: metadata.contexts,
      assetId: pending?.assetId || presentation?.assetId,
      revisionId: pending?.revisionId || presentation?.revisionId,
    });
  }

  async function exportDocument(session: Pick<Session, 'id'>, project: ProductionProject): Promise<string> {
    const directory = path.join(runtime.options.dataDir, 'production', 'assistant', session.id, 'results');
    await fs.mkdir(directory, {recursive: true});
    const filename = path.join(directory, `制作结果-${runtime.uid()}.txt`);
    await fs.writeFile(filename, projectContents(runtime, project, 'all'), 'utf8');
    return filename;
  }

  async function rememberPresentation(session: Session, call: ToolCall, result: AssistantToolResult) {
    if (call.action.endsWith(".inspect") || !result.projectId) return;
    const epoch = session.epoch;
    const project = runtime.getProject(result.projectId);
    const projectStage = call.action.startsWith("frame.script.breakdown") ? "shots"
      : call.action.startsWith("frame.script.") ? "script"
      : /^(?:frame\.program\.|frame\.previs\.|frame\.route\.|frame\.segment\.)/.test(call.action) ? "prompts"
      : call.action.startsWith("frame.video.") ? "video"
      : call.action.startsWith("frame.asset.") ? "assets"
      : call.action.startsWith("assets.") || call.action === "tasks.batch" && call.input.kind === "image" ? "assets"
      : call.action.startsWith("shots.") ? "shots"
        : call.action.startsWith("videos.") || call.action === "tasks.batch" && call.input.kind === "video" ? "video"
          : call.action.startsWith("timelines.") || call.action.startsWith("edits.") ? "edit"
            : call.action.startsWith("scripts.") ? "all" : undefined;
    const isProjectText = Boolean(projectStage) || ["automation.checkpoint", "projects.get", "shots.list"].includes(call.action);
    if (!isProjectText && !result.files?.length) return;
    const files = replyFiles(result.files, call.action === "projects.get" && call.input.document === true);
    const fresh = current(session.senderId, epoch);
    if (!fresh || fresh.projectId !== project.id) return;
    const scope = call.action === "projects.get" && typeof call.input.scope === "string" ? call.input.scope as ResultScope
      : call.action === "automation.checkpoint" && typeof call.input.stage === "string" ? call.input.stage as ResultScope
        : projectStage || "all";
    const assetIds = call.action === "projects.get" && Array.isArray(call.input.assetIds)
      ? (call.input.assetIds as string[])
      : undefined;
    fresh.presentation = {
      projectId: project.id,
      text: projectContents(runtime, project, scope, assetIds),
      files,
      fileLabels: files?.map((filename) => {
        const asset = project.assets.find((item) => item.revisions.some((revision) => revision.imagePath === filename || path.basename(revision.imagePath) === path.basename(filename)));
        const revision = asset?.revisions.find((item) => item.imagePath === filename || path.basename(item.imagePath) === path.basename(filename));
        return asset && revision ? `${asset.name} 第 ${revision.number} 版` : "项目附件";
      }),
      assetId: result.assetId,
      revisionId: result.revisionId,
      scope,
      assetIds,
      epoch,
    };
    save(fresh);
  }

  async function linkedResearch(project: ProductionProject, observedJob?: TrainingJob) {
    let job = observedJob || await runtime.options.core.call('jobs.get', {id: project.trainingJobId}) as TrainingJob;
    const skill = job.skillId ? await runtime.options.core.call('skills.get', {id: job.skillId}).then(value => (value as SkillDetail).skill).catch(() => undefined) : undefined;
    if (skill?.sourceJobId && skill.sourceJobId !== job.id && ['review', 'completed'].includes(job.status)) {
      const latest = await runtime.options.core.call('jobs.get', {id: skill.sourceJobId}).catch(() => undefined) as TrainingJob | undefined;
      if (latest?.skillId === skill.id) job = latest;
    }
    return {job, skill};
  }
  async function researchProgress(project: ProductionProject, observedJob?: TrainingJob): Promise<string> {
    if (!project.trainingJobId) return '';
    try {
      const {job, skill} = await linkedResearch(project, observedJob);
      const frames = (job.sources || []).filter(source => source.status !== 'failed').reduce((total, source) => total + source.frames.length, 0);
      const review = skillReviewState(job, skill);
      const report = review.report;
      const stale = Boolean(skill && report && !review.current);
      const checked = skill ? review.passed : report?.structure === 'passed' && report.behavior === 'passed' && report.cases.every(item => item.passed);
      const terminal = ['review', 'completed'].includes(job.status);
      const status = terminal && stale ? 'Skill 已更新，待验证当前版本' : terminal && review.approved ? '已完成人工复核' : terminal && checked ? '自动检查通过，待人工复核' : terminal ? '自动流程结束，仍有检查项未通过' : job.status === 'failed' ? '研究失败' : job.status === 'stopped' ? '研究已暂停' : job.retry && job.status === 'queued' ? '等待模型服务自动恢复' : '研究进行中';
      const lines = [`风格研究：${status}。已采样 ${frames} 帧，采样数量不等于已分析数量。`];
      if (skill?.version) lines.push(`当前 Skill：${skill.title} · v${skill.version.replace(/^v/, '')}。`);
      if (job.stage && (!terminal || job.status === 'review' && !stale)) lines.push(`当前阶段：${job.stage}。`);
      const sampled = (job.sources || []).filter(source => source.status !== 'failed' && source.frames.length).slice(0, 8).map(source => {
        const seconds = source.frames.map(frame => frame.seconds).filter(Number.isFinite);
        return `${source.name || source.id || '参考来源'}：${source.frames.length} 帧${seconds.length ? `，采样时间点 ${Number(Math.min(...seconds).toFixed(2))}–${Number(Math.max(...seconds).toFixed(2))} 秒` : ''}${source.status === 'limited' ? '，来源覆盖有限' : ''}`;
      });
      if (sampled.length) lines.push(`真实采样范围：${sampled.join('；')}。视觉分析仅以当前 Skill 的证据卡与核验记录为准，不代表全片已学完。`);
      if (report) {
        lines.push(`${stale ? '历史验证（不代表当前版本）' : '最新验证'}：第 ${report.round} 轮，${report.cases.filter(item => item.passed).length}/${report.cases.length} 项通过。`);
        const failed = report.cases.filter(item => !item.passed);
        if (failed.length) lines.push(`待修订：${failed.map(item => `${item.name}：${item.detail}`).join('；')}`);
      }
      if (terminal && stale) lines.push('下一步：请重新验证当前版本（保留现有内容重新试跑）。你回一句让我重新验证当前版本，我就会在微信里发起验证；也可以在工作台的风格资产复核页点击“验证当前版本”。');
      else if (terminal && review.approved) lines.push('下一步：请确认把当前风格应用到本项目。你回一句让我把它用上，我就会先把要应用的版本与内容给你看，你确认后就把这一版写入项目。');
      else if (terminal) lines.push(checked ? '下一步：请复核当前版本。我会把当前内容、参考图和报告发给你看，你看完直接告诉我是否通过复核、要不要同时应用到本项目。' : '下一步：查看最新失败项，修订 Skill 后重新检查。');
      else if (job.status === 'failed') lines.push(`本次失败：${job.error || job.stage}。请在任务中心继续原研究，已完成资料会保留。`);
      else if (job.status === 'stopped') lines.push('下一步：在任务中心继续原研究，已完成资料会保留。');
      else if (job.retry && job.status === 'queued') lines.push(`下一步：工作台将在 ${new Date(job.retry.retryAt).toLocaleTimeString('zh-CN', {hour12: false})} 后自动重试，无需重复发送确认。`);
      else lines.push('下一步：等待当前研究完成；你随时可以说一声想看看进度，我读一次最新状态给你。');
      return lines.join('\n');
    } catch {return '风格研究状态暂时无法读取，尚未执行确认。请在工作台任务中心查看最新状态。';}
  }

  function researchFingerprint(job: TrainingJob): string {
    return createHash('sha256').update(JSON.stringify([job.id, job.status, job.stage, job.round, job.updatedAt, job.error, job.reports?.at(-1)])).digest('hex');
  }
  async function observeResearch(session: Session, handledByWait = false): Promise<void> {
    if (!session.projectId) return;
    let project: ProductionProject;
    let job: TrainingJob;
    try {
      project = runtime.getProject(session.projectId);
      if (project.archivedAt || !project.trainingJobId) return;
      job = (await linkedResearch(project)).job;
    } catch {return;}
    const terminal = ['failed', 'review', 'completed', 'stopped'].includes(job.status);
    const fingerprint = terminal ? researchFingerprint(job) : `active:${project.trainingJobId}`;
    const body = terminal ? await researchProgress(project, job) : '';
    const fresh = current(session.senderId, session.epoch);
    if (!fresh || fresh.projectId !== project.id || lifecycle.isClosed() || runtime.isClosed()) return;
    const previous = fresh.researchObservation;
    if (previous?.jobId === project.trainingJobId && previous.fingerprint === fingerprint) return;
    fresh.researchObservation = {jobId: project.trainingJobId!, fingerprint, terminal};
    const historicalFailure = job.status === 'failed' && (!previous || previous.jobId !== project.trainingJobId) && !(Date.parse(job.updatedAt) > Date.parse(fresh.updatedAt));
    if (!terminal || handledByWait || historicalFailure || job.status === 'stopped') {save(fresh); return;}
    if (lifecycle.isRunning(fresh.senderId) || fresh.status === 'ready' || fresh.status === 'running' || fresh.waits?.some(wait => wait.kind === 'job' && [project.trainingJobId, job.id].includes(wait.id))) {
      fresh.researchObservation = previous;
      return;
    }
    fresh.notifyReplies = true;
    const text = `项目：${project.title}\n${fresh.status === 'paused' ? '自动执行仍保持暂停，本条仅同步研究结果。\n' : ''}${body}`;
    const deliveryId = `research-${createHash('sha256').update(`${fresh.id}:${project.id}:${project.trainingJobId}:${fingerprint}`).digest('hex')}`;
    reply(fresh, text, {deliveryId, textChunks: resultChunks(text, project.title)});
    void flush(fresh.senderId);
  }

  const planner = createAssistantPlanner({dataDir: runtime.options.dataDir, resourcesDir: runtime.options.resourcesDir,
    runConversation: (...args) => runtime.options.core.runConversation!(...args), getProject: id => runtime.getProject(id),
    readStyle: project => projectSkillInstructionResource(runtime, project), timestamp: runtime.timestamp,
    sessions: {...sessions, current}, replanChangedStyle}, tools);
  const {workspaceTools} = planner;

  const {accept} = createAssistantRequestLifecycle({sessions, controller: senderId => lifecycle.controller(senderId), refreshPlannerConversation, coolingUntil, now, timestamp: runtime.timestamp, uid: runtime.uid, isClosed: () => lifecycle.isClosed() || runtime.isClosed(), pause, reply});

  const {markDirty, inspectionKey, compactConversationImages, rememberResult} = createAssistantToolResults({
    dataDir: runtime.options.dataDir, uid: () => runtime.uid(), timestamp: () => runtime.timestamp(), sessions, tools,
    getProject: id => runtime.getProject(id), getTask: id => runtime.getTask(id),
    promptTask: id => store.get('frame-prompt-task', id), researchFingerprint,
  });
  const {invoke} = createAssistantToolExecutor({
    sessions, tools, current, uid: runtime.uid, timestamp: runtime.timestamp,
    signal: senderId => lifecycle.controller(senderId)?.signal,
    withRecovery: call => {
      if (!['frame.video.generate', 'frame.program.generate', 'frame.program.resume'].includes(call.action) || typeof call.input.projectId !== 'string') return call;
      const promptTaskId = runtime.getProject(call.input.projectId).frame?.promptTaskId;
      const promptTask = promptTaskId ? store.get('frame-prompt-task', promptTaskId) : undefined;
      return {...call, recovery: {
        taskIds: store.list<import('../../shared/production-types').ProductionTask>('task').filter(task => task.projectId === call.input.projectId && task.targetId === call.input.segmentId).map(task => task.id),
        promptTaskId,
        promptTaskFingerprint: promptTask ? createHash('sha256').update(JSON.stringify(promptTask)).digest('hex') : undefined,
      }};
    },
    exportDocument: (session, projectId) => exportDocument(session, runtime.getProject(projectId)),
    rememberResult, rememberPresentation, markDirty,
  });
  /**
   * `tools.describe`：取回工具目录或某个工具的完整参数结构。
   *
   * 模型接口侧只下发当前阶段与已展开工具的完整参数结构，
   * 阶段之外的工具必须能按需取回，否则就是「能力被悄悄删掉」。
   * 这里返回完整参数结构，并把该工具记入会话的已展开清单，
   * 下一轮它就会带着完整参数结构进入原生函数列表。
   */
  async function expandToolCatalog(session: Session, input: Record<string, unknown>): Promise<{result: unknown}> {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name) {
      // 不指定工具名：给出完整目录（名称 + 短说明），让模型自己挑。
      return {result: {catalogue: compactToolCatalogue(workspaceTools), expanded: session.expandedTools || []}};
    }
    const contract = workspaceTools.find((tool) => tool.name === name);
    if (!contract) {
      const known = compactToolCatalogue(workspaceTools).map((tool) => tool.name);
      throw new Error(`没有这个工作台工具：${name}。可用工具：${known.join("、")}`);
    }
    // 展开清单只记录工具名，参数结构每轮由阶段载荷重新组装。
    const expanded = [...new Set([...(session.expandedTools || []), name])];
    // 关键：写回**持久化后的最新会话**。传入的 session 是调用前的快照，
    // 直接改它再保存会丢掉别处的并发写入；这里改的是 store 里的当前记录。
    const fresh = current(session.senderId, session.epoch) || session;
    fresh.expandedTools = expanded;
    session.expandedTools = expanded;
    save(fresh);
    return {result: {name: contract.name, description: contract.description, parameters: contract.input, expanded}};
  }
  function recordRefusal(session: Session, reason: string, detail?: string): boolean {
    const progress = observeAssistantProgress(session.progressGuard, {kind: 'refusal', reason});
    session.progressGuard = progress.state;
    if (progress.decision === 'warn') history(session, 'system', progress.reason || '尚未取得新结果，请修正方案或说明阻塞。');
    if (progress.decision === 'stop') {
      session.status = 'blocked';
      const issues = detail ? [detail] : [...requestCompletionIssues(session), ...session.auditedErrors];
      reply(session, `多次核对仍未取得可交付的新结果，已保留进度并停止空转。${issues.length ? `\n具体原因：${issues.join('；').slice(0, 2000)}` : '\n执行器反复规划或核对，尚未推进实际交付。'}\n本轮要求已保留；可查看已有结果，修正问题后继续未完成项。`);
      return true;
    }
    save(session);
    return false;
  }
  async function auditBeforeCompletion(session: Session): Promise<boolean> {
    const project = session.dirtyProjects[0];
    const skillId = session.dirtySkills[0];
    const trialId = session.dirtyTrials[0];
    if (!project && !skillId && !trialId) return false;
    const call = project
      ? { action: "products.inspect", input: {
        projectId: project.id, scope: project.scope,
        ...(project.targetId ? { targetId: project.targetId } : {}),
        ...(project.taskId ? { taskId: project.taskId } : {}),
        ...(project.revisionId ? { revisionId: project.revisionId } : {}),
        ...(project.expectedOutput ? { expectedOutput: true } : {}),
      } }
      : skillId ? { action: "skills.inspect", input: { id: skillId } }
        : { action: "trials.inspect", input: { id: trialId } };
    const epoch = session.epoch;
    await invoke(session, call, false, true);
    const fresh = current(session.senderId, epoch);
    if (!fresh) return true;
    save(fresh);
    return true;
  }
  async function prepareDraftCompletion(session: Session): Promise<boolean> {
    if (!session.projectId) return false;
    const project = projectFor(session.projectId);
    if (!project) {
      session.status = "blocked";
      history(session, "system", "当前会话关联的项目已不存在，自动制作已停止。");
      save(session);
      return true;
    }
    if (!draftMode(project)) return false;
    const ready = await draftExportReady(runtime, project);
    const fresh = current(session.senderId, session.epoch);
    if (!fresh) return true;
    if (ready) return false;
    history(fresh, "system", "当前项目选择了自动制作到待验收，尚未取得全部当前草稿检查点与导出文件，不能提前宣布完成或停在阶段人审。请继续实际草稿流程；如已有真实阻塞则用reply清楚报告原因。");
    save(fresh);
    return true;
  }
  /**
   * 执行一个工具决策。
   *
   * 单决策路径与批量里的每一项都走这里，因此参数校验、审批闸门、
   * 失败计数这些既有逻辑只有一份实现，不会因为加了并行而出现第二套。
   *
   * 返回值：
   * - `next-item`：这一项处理完了，继续执行下一项（或下一轮）；
   * - `reply`：需要立刻回复用户（例如弹确认卡、进入等待）；
   * - `failed`：这一项校验或执行失败，失败原因回报给模型。
   */
  async function executeDecision(
    senderId: string,
    epoch: number,
    decision: Decision,
    steering: {set(value: boolean): void},
    decisionStyleBinding: string,
  ): Promise<{kind: 'next-item' | 'reply' | 'failed' | 'replan'; reply?: WechatReply; error?: string}> {
    let session = get(senderId)!;
    try {
      const rawInput = decisionInputOf(decision);
      // `tools.describe` 是宿主提供的工具目录查询入口。
      // 它不改变项目状态，只把目标工具的完整参数结构取回给模型，
      // 并让宿主在下一轮把该工具加入原生函数列表。
      if (decision.action === describeToolName) {
        const expanded = await expandToolCatalog(session, rawInput);
        session = current(senderId, epoch)!;
        if (!session) return {kind: 'reply', reply: get(senderId)!.lastReply || {text: "已更新目标。" }};
        history(session, "tool", compact({action: describeToolName, result: expanded.result}));
        const progress = observeAssistantProgress(session.progressGuard, {kind: 'tool', action: describeToolName, input: rawInput, result: expanded.result, mutation: false});
        session.progressGuard = progress.state;
        if (progress.decision !== 'continue') history(session, 'system', progress.reason || '工具说明已经读取，请执行实际操作或说明阻塞。');
        if (progress.decision === 'stop') {
          session.status = 'blocked';
          return {kind: 'reply', reply: reply(session, '反复查询工具说明仍未推进实际制作，已停止空转并保留原目标与进度。可说明需要调整的内容后继续。')};
        }
        save(session);
        return {kind: 'next-item'};
      }
      const effectiveInput = assistantPlanningInput(session);
      const input = await tools.validate(decision.action, rawInput, {
        senderId, projectId: session.projectId, text: effectiveInput?.text,
        files: session.input?.files, replyContext: effectiveInput?.replyContext,
        workspaceReference: effectiveInput?.workspaceReference,
        targetScope: requestExecution(session)?.targetScope,
        fixedProjectId: session.input?.conversationId ? session.input.workspaceProjectId : effectiveInput?.replyContext?.projectId,
      });
      session = current(senderId, epoch)!;
      if (!session) return {kind: 'reply', reply: get(senderId)!.lastReply || { text: "已更新目标。" }};
      if (replanChangedStyle(session, decisionStyleBinding)) return {kind: 'replan'};
      const call = { action: decision.action, input };
      session.lastToolMessage = decision.message.trim() || undefined;
      save(session);
      if (call.action === 'execution.control') {
        resolveCurrentControlRequest(session);
        if (call.input.mode === 'pause') return {kind: 'reply', reply: pause(senderId)};
        ensure(session.goal, '当前没有保存的制作目标，请先发送制作要求');
        session.handledControlTurn = session.humanTurn;
        if (session.pending && !session.candidateRequest && !session.pendingRequests?.length) {
          session.status = 'review';
          return {kind: 'reply', reply: reply(session, session.pending.message, {files: replyFiles(session.pending.files, false), assetId: session.pending.assetId, revisionId: session.pending.revisionId})};
        }
        if (recordRefusal(session, 'resume-without-tool-progress')) return {kind: 'reply', reply: session.lastReply!};
        session.steps = 0;
        delete session.handoff;
        session.userSteering = false;
        steering.set(false);
        history(session, 'system', '用户要求恢复已保存目标，现有产物和真实操作记录保留；继续核对未完成交付项。');
        save(session);
        return {kind: 'next-item'};
      }
      if (call.action === 'approval.respond') {
        const response = await approvals.respond(session, call.input);
        if (response) return {kind: 'reply', reply: response};
        return {kind: 'next-item'};
      }
      if (call.action === 'execution.plan') {
        if (call.input.requests && selectPendingRequests(session, call.input.requests as unknown as AssistantRequestSelection)) {
          history(session, 'system', '已按所选消息合并完整用户原文；请先读取当前完整要求，再逐项记录计划与交付清单。');
          if (recordRefusal(session, 'request-selection-replan')) return {kind: 'reply', reply: session.lastReply!};
          save(session);
          return {kind: 'next-item'};
        }
        const planGuard = pendingRequestGuardIssue(session, 'plan', {selectionProvided: Boolean(call.input.requests)});
        ensure(!planGuard, planGuard || '');
        const execution = requestExecution(session);
        ensure(execution && call.input.revision === execution.revision, '执行目标已变化，请先读取当前目标revision再调整计划');
        const requirements = call.input.requirements as ExecutionRequirement[] | undefined;
        const needsChecklist = session.candidateRequest ? Boolean(session.planningRequest && (!session.requestState || session.planningRequest.text !== session.candidateRequest.text)) : session.requestState?.requiresChecklist;
        ensure(!needsChecklist || Boolean(requirements?.length), '本轮修改了原目标，请把用户的所有最新要求逐项写入 requirements；不得只保留旧制作计划');
        if (requirements) {
          const previous = session.candidateRequest ? [] : session.requestState?.requirements || [];
          ensure(previous.every(item => requirements.some(next => next.title === item.title && next.kind === item.kind && next.sourceName === item.sourceName)), '本轮未完成交付项不能从核对清单中删除；请完成或如实说明缺失输入');
          const issues = requirementIssues(requirements.filter(item => item.status === 'completed'), session.candidateRequest ? session.candidateReceipts || [] : session.requestState?.receipts || []);
          ensure(!issues.length, issues.join('；'));
        }
        ensure(execution.needsReplan || JSON.stringify(call.input.steps) !== JSON.stringify(execution.steps) || JSON.stringify(requirements) !== JSON.stringify(session.requestState?.requirements) || JSON.stringify(call.input.targetScope) !== JSON.stringify(execution.targetScope), '当前计划已记录，请执行实际操作或返回结果，不要重复保存相同计划');
      }
      if (tools.requiresApproval(call.action, call.input)) {
        const productionHandoff = ['frame.script.breakdown.select', 'frame.previs.adopt', 'frame.video.generate', 'frame.video.adopt', 'assets.adopt', 'assets.adoptAll', 'videos.adopt', 'automation.accept', 'library.publish'].includes(call.action);
        ensure(!productionHandoff || !session.candidateRequest || !session.planningRequest || session.candidateRequest.text === session.planningRequest.text, '本轮最新要求尚未建立执行计划，不能沿用旧目标请求采用或审核；先用 execution.plan 核对当前交付项');
        if (session.candidateRequest) {
          commitRequest(session);
          save(session);
        }
        const handoff = ['frame.script.breakdown.select', 'frame.previs.adopt', 'frame.video.generate', 'frame.video.adopt', 'assets.adopt', 'assets.adoptAll', 'videos.adopt', 'automation.accept', 'skills.review', 'library.publish'].includes(call.action);
        const issues = handoff ? requestCompletionIssues(session) : [];
        ensure(!issues.length, `本轮修改要求尚未完成，不能转入旧制作确认：${issues.join('；')}`);
      }
      if (['products.inspect', 'skills.inspect', 'trials.inspect'].includes(call.action) && (session.inspectionAttempts?.[inspectionKey(call)] || 0) >= 2) {
        const repeatKey = `repeat-inspect:${inspectionKey(call)}`;
        session.failures[repeatKey] = (session.failures[repeatKey] || 0) + 1;
        history(session, 'system', '同一版本同一范围已经实际检查两次，本次没有重新执行检查。请使用已返回的结果评价内容，发现问题先修改；否则完成其他待检查范围或执行下一项制作操作，不要重复同一检查。');
        if (session.failures[repeatKey] >= 3) {
          session.status = 'blocked';
          return {kind: 'reply', reply: reply(session, `执行器发现重复检查且没有新产物，已保留结果并停止空转。${session.projectId ? `\n${projectContents(runtime, runtime.getProject(session.projectId), 'progress')}` : ''}\n${session.auditedErrors.length ? `待解决：${session.auditedErrors.join('；')}` : '现有检查未发现结构错误；尚未生成的图片或视频仍需制作。'}\n可以直接告诉我接下来要制作或修改的内容，已有确认和产物不会重做。`)};
        }
        save(session);
        return {kind: 'next-item'};
      }
      if (session.projectId && draftMode(runtime.getProject(session.projectId)) && ["assets.adopt", "videos.adopt"].includes(call.action)) {
        if (recordRefusal(session, 'draft-policy-rejected')) return {kind: 'reply', reply: session.lastReply!};
        history(session, "system", "当前自动草稿不进行阶段人审或正式采用。请使用automation.checkpoint保存自检后的草稿候选，完成导出后集中验收。");
        save(session);
        return {kind: 'next-item'};
      }
      ensure((session.failures[signature(call)] || 0) < 3, "此操作已连续失败三次，请先调整方案");
      if (tools.requiresApproval(call.action, call.input)) {
        if (await auditBeforeCompletion(session)) return {kind: 'next-item'};
        session = current(senderId, epoch)!;
        if (!session) return {kind: 'reply', reply: get(senderId)!.lastReply || { text: "已更新目标。" }};
        if (replanChangedStyle(session, decisionStyleBinding)) return {kind: 'replan'};
        const pending = await approvals.prompt(session, call, decision.message);
        session = current(senderId, epoch)!;
        if (!session) return {kind: 'reply', reply: get(senderId)!.lastReply || { text: "已更新目标。" }};
        if (replanChangedStyle(session, decisionStyleBinding)) return {kind: 'replan'};
        session.pending = pending;
        session.status = "review";
        // 如果这一轮作废了旧卡，要明确告诉用户：
        // 他在手机上收到过的那张卡已经不再有效，以及新卡是哪一张。
        const invalidated = session.invalidatedApproval;
        delete session.invalidatedApproval;
        const prefix = invalidated
          ? `【已作废】${invalidated.action}（确认码 ${invalidated.confirmCode || "—"}）已因你提出的新要求作废，那次确认没有执行。\n下面是需要你重新确认的当前版本：\n`
          : "";
        return {kind: 'reply', reply: reply(session, `${prefix}${session.pending.message}`, {
          files: session.pending.files, assetId: session.pending.assetId, revisionId: session.pending.revisionId,
        })};
      }
      const mutationGuard = pendingRequestGuardIssue(session, 'mutation');
      ensure(!tools.isMutation(call.action) || !session.candidateRequest || call.action === 'execution.plan' || !mutationGuard, mutationGuard || '');
      if (session.candidateRequest && (tools.isMutation(call.action) || call.action === 'execution.plan' || call.action === 'execution.objective')) {
        // 旧的待确认卡会在这里被作废（commitRequest 会删掉 session.pending）。
        // 过去这件事**只写进内部历史**，用户完全看不到：
        // 他在手机上明明收到过一张确认卡，后来那张卡就没了，
        // 既没有作废说明，也没有「新卡在哪」的交代。
        //
        // 这里把作废与替换明确告诉用户：哪张卡作废了、为什么、
        // 新的确认对象是什么。这只是**说明**，不改变任何校验。
        const invalidated = session.pending;
        commitRequest(session);
        if (invalidated) {
          history(session, 'system', `原待确认卡 ${invalidated.action}（确认码 ${invalidated.confirmCode || "—"}）因用户提出新的修改要求而作废；没有执行任何确认。`);
          session.invalidatedApproval = {action: invalidated.action, confirmCode: invalidated.confirmCode};
        }
        history(session, 'system', '已按用户最新操作要求建立本轮执行目标，旧待确认已失效；保留真实产物，先完成本轮交付项再考虑长期目标。');
        save(session);
      }
      const result = await invoke(session, call, tools.requiresApproval(call.action, call.input));
      session = current(senderId, epoch)!;
      if (!session) return {kind: 'reply', reply: get(senderId)!.lastReply || { text: "已更新目标，当前操作结果已保存。" }};
      if (result.videoRevision) {
        finishVideoConversationTurn(session);
        return {kind: 'reply', reply: reply(session, result.videoRevision.summary, {videoRevision: result.videoRevision})};
      }
      if (session.status === 'blocked') return {kind: 'reply', reply: reply(session, '连续查看没有取得新结果，已保留进度并停止重复操作。请查看已有结果，或补充需要调整的具体要求。')};
      if (result.waitFor?.length) {
        session.status = "waiting";
        return {kind: 'reply', reply: reply(session, decision.message.trim() || "任务已提交，正在等待后台结果；完成后会继续检查。", session.lastResult?.files ? {files: session.lastResult.files} : {})};
      }
      return {kind: 'next-item'};
    } catch (error) {
      session = current(senderId, epoch)!;
      if (!session) return {kind: 'reply', reply: get(senderId)!.lastReply || { text: "已更新目标。" }};
      if (session.status === "interrupted" && session.uncertain.length) {
        delete session.modelBackoff;
        try {
          const context = await tools.context(session.projectId);
          const fresh = current(senderId, epoch);
          if (!fresh) return {kind: 'reply', reply: get(senderId)!.lastReply || { text: "已更新目标。" }};
          session = fresh;
          history(session, "tool", compact({ action: "recovery.context", result: context, detail: "只读核对，不代表已证明操作未提交。" }));
          save(session);
        } catch { /* Keep the uncertain mutation protected when observation also fails. */ }
        session = current(senderId, epoch)!;
        if (!session) return {kind: 'reply', reply: get(senderId)!.lastReply || { text: "已更新目标。" }};
        return {kind: 'reply', reply: reply(session, "操作期间连接中断，提交结果尚未核实，进度已保留。我已尝试读取当前状态；请查询原任务或查看结果，确认前不会自动重复提交。")};
      }
      const deferred = deferModel(session, error, "tool");
      if (deferred) return {kind: 'reply', reply: deferred};
      history(session, "tool", compact({ action: decision.action, error: workbenchFailure(error), executedSuccessfully: false }));
      const contract = workspaceTools.find(tool => tool.name === decision.action);
      if (contract) history(session, 'system', `操作未通过参数或执行校验：${failureMessage(error)}。不能猜测字段，也不能用改写计划代替实际交付。请根据以下完整参数结构一次修正；必填字段、枚举值和嵌套结构均以此为准：${JSON.stringify(contract)}`);
      if (recordRefusal(session, 'tool-decision-rejected', `执行器操作未通过校验或执行失败（${assistantActionLabel(decision.action)}）：${failureMessage(error)}`)) return {kind: 'reply', reply: session.lastReply!};
      const validationKey = `decision:${createHash("sha256").update(`${decision.action}:${decision.input}`).digest("hex")}`;
      session.failures[validationKey] = (session.failures[validationKey] || 0) + 1;
      if (session.failures[validationKey] >= 3) session.status = "blocked";
      if (session.status === "blocked") return {kind: 'reply', reply: reply(session, `操作未完成：${failureMessage(error)}。已暂停重复尝试。`)};
      save(session);
      return {kind: 'failed', error: failureMessage(error)};
    }
  }
  async function run(senderId: string): Promise<WechatReply> {
    let session = get(senderId)!;
    const epoch = session.epoch;
    let steeringThisRun = session.userSteering;
    const sessionProject = projectFor(session.projectId);
    if (session.projectId && !sessionProject) {
      session.status = "blocked";
      return reply(session, "当前会话关联的项目已不存在，未执行新的操作。请在工作台选择现有项目，或从微信明确指定项目后再继续。");
    }
    if (sessionProject?.archivedAt) {
      session.status = "paused";
      return reply(session, "这个项目已移入回收站，自动制作已暂停。恢复项目后可以继续。 ");
    }
    approvals.prepare(session);
    await approvals.reconcile(session, false);
    session = get(senderId)!;
    if (!current(senderId, epoch)) return session.lastReply || { text: "已收到新的要求，正在更新执行目标。" };
    if (session.status === "complete") return session.lastReply || { text: "项目已完成，可查看成片或发送修改要求。" };
    if (!runtime.options.core.runConversation) {
      session.status = "blocked";
      return reply(session, "当前版本的内置对话执行器尚未就绪，未执行任何项目操作。请启动更新后的工作台。");
    }
    const controller = new AbortController();
    lifecycle.attach(senderId, controller);
    session.status = "running";
    save(session);
    try {
      const incomingImages = (session.input?.conversationId ? session.input.currentFiles || session.input.files || [] : session.input?.files || []).filter(filename => /\.(png|jpe?g|webp)$/i.test(filename));
      if (incomingImages.length && (!session.images.length || session.input?.conversationId)) {
        const images = await compactConversationImages(session, incomingImages, Boolean(session.input?.conversationId));
        const fresh = current(senderId, epoch);
        if (!fresh) return get(senderId)?.lastReply || {text: '已收到新的要求，正在更新执行目标。'};
        session = fresh;
        session.images = images;
        save(session);
      }
      planningRounds: for (let round = 0; round < 10; round++) {
        session = current(senderId, epoch)!;
        if (!session || controller.signal.aborted) return get(senderId)!.lastReply || { text: "已收到新的要求，正在更新执行目标。" };
        if (session.status === 'blocked') return reply(session, '连续操作没有取得新结果，已保留进度并停止重复执行。可以直接说明需要调整的内容。');
        if (session.waits?.length && !steeringThisRun && !session.userSteering) {
          const observation = await tools.waitStatus(session.waits);
          session = current(senderId, epoch)!;
          if (!session) return get(senderId)!.lastReply || { text: "已更新目标。" };
          if (observation.pending) {
            session.status = "waiting";
            save(session);
            return session.lastReply || reply(session, session.lastToolMessage || "任务已提交，正在处理；完成后我会继续检查并推进。", session.lastResult?.files ? { files: session.lastResult.files } : {});
          }
          if (session.projectId && session.waits?.some(wait => wait.kind === 'job')) await observeResearch(session, true);
          session = current(senderId, epoch)!;
          if (!session) return get(senderId)!.lastReply || {text: '已更新目标。'};
          history(session, "tool", compact({ action: "background.results", result: observation.value }));
          if (observation.failed) {
            delete session.waits;
            const rows = Array.isArray(observation.value) ? observation.value as Array<{ status?: string }> : [];
            if (!rows.length || rows.some((item) => item.status === "unknown" || item.status === "cancelled" || item.status === "stopped" || item.status === "interrupted")) {
              session.status = "blocked";
              return reply(session, `后台任务需要处理：${observation.failed}。已保留原任务，不会重复提交。可以直接告诉我如何调整，或让我查询具体原因。`);
            }
            history(session, "system", `后台任务明确失败：${observation.failed}。先查询真实失败原因，尝试修正可处理的输入或提示词，再对确认失败项有限重试。不得假定 unknown 为失败或重复提交结果不明的任务。`);
            save(session);
          }
          for (const wait of (session.waits || []).filter((item) => item.kind === "job")) {
            const job = await runtime.options.core.call("jobs.get", { id: wait.id }) as { skillId?: string };
            session = current(senderId, epoch)!;
            if (!session) return get(senderId)!.lastReply || { text: "已更新目标。" };
            if (job.skillId && !session.dirtySkills.includes(job.skillId)) session.dirtySkills.push(job.skillId);
          }
          delete session.waits;
          save(session);
        }
        const contextStyleBinding = styleBindingOf(session);
        const context = await tools.context(session.projectId);
        session = current(senderId, epoch)!;
        if (!session) return get(senderId)!.lastReply || { text: "已更新目标。" };
        if (replanChangedStyle(session, contextStyleBinding)) continue planningRounds;
        session.userSteering = false;
        session.activity = {action: 'planner-queue', startedAt: runtime.timestamp()};
        save(session);
        if (controller.signal.aborted) return get(senderId)!.lastReply || { text: "已暂停。" };
        if (coolingUntil(session) > now()) {
          session.modelBackoff = { attempts: session.modelBackoff?.attempts || 0, retryAt: new Date(coolingUntil(session)).toISOString(), source: session.modelBackoff?.source, reason: session.modelBackoff?.reason || modelCooldown()?.reason };
          session.status = "waiting";
          return reply(session, "模型服务正在冷却等待，进度已保存，到时自动继续；查看结果和暂停仍可使用。");
        }
        const planned = await planner.plan(session, context, contextStyleBinding, controller);
        if (planned.kind === 'replan') continue planningRounds;
        if (planned.kind === 'stale') return get(senderId)!.lastReply || {text: '已收到新的要求，正在更新执行目标。'};
        session = current(senderId, epoch)!;
        if (!session) return get(senderId)!.lastReply || {text: '已更新目标。'};
        const {decision, styleBinding: decisionStyleBinding} = planned;
        if (assistantPlanningInput(session)?.workspaceReference?.kind === 'video' && (decision.kind === 'complete' || decision.kind === 'reply')) {
          finishVideoConversationTurn(session);
          return reply(session, decision.message || '你想了解这版视频的哪一处？');
        }
        if (decision.kind === "complete") {
          if (session.candidateRequest) {
            const resolvedIds = resolvedRequestsOf(decision);
            if (session.candidateRequestIds?.some(id => !resolvedIds.includes(id))) {
              history(session, 'system', '本轮制作要求仍未完成，不能将此前的快速查看答复当作本轮交付。先处理当前候选要求，或明确说明实际阻塞原因。');
              if (recordRefusal(session, 'unresolved-candidate-completion', '当前候选制作要求尚未结清，执行器却尝试结束本轮')) return session.lastReply!;
              continue;
            }
            finishPendingReply(session, resolvedIds);
            session.status = session.pending ? 'review' : session.waits?.length ? 'waiting' : 'idle';
            return reply(session, decision.message || '本次查看已完成，原制作要求与待确认版本保留。');
          }
          const requestIssues = requestCompletionIssues(session);
          if (requestIssues.length) {
            if (recordRefusal(session, 'incomplete-request')) return session.lastReply!;
            if (session.requestState) session.requestState.refusals = (session.requestState.refusals || 0) + 1;
            history(session, 'system', `本轮要求尚未核对完成，不能宣布完成或返回旧目标。${requestIssues.join('；')}。有资料缺失时直接说明缺少哪一部影片或哪一项来源，不得用改写规则代替实际研究。`);
            if ((session.requestState?.refusals || 0) >= assistantLimits.requestCheckRefusals) {
              session.status = 'blocked';
              return reply(session, `本轮尚未完成，已停止重复核对并保留产物：${requestIssues.join('；')}。请补齐所缺来源或明确调整要求后继续。`);
            }
            save(session);
            continue;
          }
          if (session.waits?.length) {
            session.status = 'waiting';
            return reply(session, '已提交的任务仍在处理中，结果就绪后会继续核对。');
          }
          if (await auditBeforeCompletion(session)) continue;
          session = current(senderId, epoch)!;
          if (!session) return get(senderId)!.lastReply || { text: "已更新目标。" };
          if (session.auditedErrors.length) {
            if (recordRefusal(session, 'unresolved-audit')) return session.lastReply!;
            session.auditRefusals++;
            history(session, "system", "自检错误仍未解决，不能宣布目标完成。请修复错误；无法修复则清楚说明原因并请求用户决定。");
            if (session.auditRefusals >= 3) {
              session.status = "blocked";
              return reply(session, `自检仍有问题，已保留产物：${session.auditedErrors.join("；").slice(0, 2000)}`);
            }
            save(session);
            continue;
          }
          if (await prepareDraftCompletion(session)) {
            session = current(senderId, epoch)!;
            if (!session) return get(senderId)!.lastReply || {text: '已更新目标。'};
            if (recordRefusal(session, 'draft-not-ready')) return session.lastReply!;
            continue;
          }
          session = current(senderId, epoch)!;
          if (!session) return get(senderId)!.lastReply || { text: "已更新目标。" };
          session.status = "complete";
          if (session.projectId) {
            const project = runtime.getProject(session.projectId);
            if (draftMode(project) && project.draftExportTaskId) {
              const pending = await approvals.prompt(session, { action: "automation.accept", input: { projectId: project.id } }, "草稿已完成自检，请查看成片与素材后集中验收当前版本。");
              const fresh = current(senderId, epoch);
              if (!fresh) return get(senderId)!.lastReply || { text: "已更新目标。" };
              fresh.pending = pending; fresh.status = "review";
              return deliverResults(fresh, pending.message);
            }
          }
          return deliverResults(session, decision.message || "已完成本次目标并检查现有产物。", true, decision.attachments);
        }
        if (decision.kind === "tools") {
          // 一批工具调用（模型在一轮里返回了多个原生函数调用）。
          //
          // 安全边界由宿主自己判，不由模型自觉：
          // 1. 批里混入需要审批的工具（mutates / approval / core，
          //    或参数决定的动态审批）→ 整批降级为串行，逐项过原有闸门；
          // 2. 批里混入会话级操作（execution.control / approval.respond /
          //    execution.plan / tools.describe 等）→ 同样降级为串行；
          // 3. 全部是纯只读工具 → 整批执行，顺序与模型给出的顺序一致。
          //
          // 「并行」发生在**模型接口层**：一次响应里返回多个 function_call，
          // 于是 N 个只读查询从 N 轮 HTTP 变成 1 轮。宿主侧仍然逐项串行执行，
          // 因为工具层共享会话状态（inFlight、receipts、presentation、失败计数），
          // 审批闸门本身也必须串行；顺序稳定是硬要求。
          const batch = decision.calls.slice(0, assistantParallelLimits.batch);
          const metaOf = (action: string) => {
            const contract = workspaceTools.find(tool => tool.name === action);
            return contract ? {mutates: contract.mutates, approval: contract.approval, core: contract.core} : {};
          };
          // 这一批能不能真的并行，只看工具契约，不看模型的自述。
          //
          // 混入写操作、需要人工确认的操作或会话级操作时，整批降级为逐项串行：
          // 每一项仍然走完整的单决策路径（校验 → 审批闸门 → 执行），
          // 所以写操作与确认卡不可能被绕过，只是不再与只读查询混在一轮里。
          const serialOnly = batch.some(call => !isParallelAssistantAction(call.action, metaOf(call.action)));
          if (decision.calls.length > batch.length) {
            history(session, "system", `本轮返回了 ${decision.calls.length} 个调用，超过单批上限 ${assistantParallelLimits.batch}，只执行前 ${batch.length} 个，其余留到下一轮。`);
          }
          if (serialOnly) {
            history(session, "system", "本轮的一批调用里包含写操作或需要确认的操作，已整批改为逐项串行执行：写操作与确认必须单独过闸门，不能与只读查询并行。");
          }
          save(session);
          const outcomes: Array<{action: string; ok: boolean; error?: string}> = [];
          for (const item of batch) {
            const single = decisionCallOf(item);
            const outcome = await executeDecision(senderId, epoch, single, {set: value => {steeringThisRun = value; }}, decisionStyleBinding);
            if (outcome.kind === 'replan') continue planningRounds;
            if (outcome.kind === 'reply') {
              // 需要立刻回复用户（弹确认卡、进入等待、命中阻断）：本批到此为止。
              if (outcome.reply) return outcome.reply;
              break;
            }
            outcomes.push({action: single.action, ok: outcome.kind !== 'failed', error: outcome.error});
            if (outcome.kind !== 'failed') continue;
            // 失败隔离：这一项没通过校验或执行失败，跳过它继续执行其余的。
            // 会话已被阻断或中断时停下：这时继续执行没有意义。
            session = current(senderId, epoch)!;
            if (!session) return get(senderId)!.lastReply || {text: "已更新目标。"};
            if (session.status === 'blocked' || session.status === 'interrupted') break;
          }
          const failed = outcomes.filter(item => !item.ok);
          if (failed.length) {
            // 坏的那几项没有执行，其余的照常执行完了。
            // 把失败原因回报给模型，让它下一轮修正，而不是把整批丢掉。
            session = current(senderId, epoch)!;
            if (!session) return get(senderId)!.lastReply || {text: "已更新目标。"};
            history(session, "system", `本批 ${outcomes.length} 项调用中 ${failed.length} 项未通过校验或执行失败：${failed.map(item => `${item.action}（${item.error || '未知原因'}）`).join('；')}。其余项已执行完成。请根据失败项的完整参数结构一次修正。`);
            save(session);
          }
          continue;
        }
        if (decision.kind !== "tool") {
          const answeringCandidate = Boolean(session.candidateRequest);
          finishPendingReply(session, resolvedRequestsOf(decision));
          session.status = session.pending ? "review" : session.waits?.length ? "waiting" : "idle";
          const storedPresentation = session.presentation;
          return storedPresentation && storedPresentation.projectId === session.projectId && storedPresentation.epoch === session.epoch
            ? deliverResults(session, decision.message || "请补充希望完成的目标。", !answeringCandidate, decision.attachments)
            : reply(session, decision.message || "请补充希望完成的目标。");
        }
        const outcome = await executeDecision(senderId, epoch, decision, {set: value => {steeringThisRun = value; }}, decisionStyleBinding);
        if (outcome.kind === 'replan') continue planningRounds;
        if (outcome.kind === 'reply' && outcome.reply) return outcome.reply;
      }
      session = current(senderId, epoch)!;
      if (!session) return get(senderId)!.lastReply || { text: "已更新目标。" };
      session.status = "ready";
      return reply(session, "已保存当前进度，我会继续完成剩余步骤。");
    } catch (error) {
      const fresh = current(senderId, epoch);
      if (!fresh) return get(senderId)!.lastReply || { text: "已收到新的要求，正在更新执行目标。" };
      if (controller.signal.aborted) refreshPlannerConversation(fresh);
      if (error instanceof WorkbenchError && error.code === 'PLANNER_CAPACITY_STALLED') {
        fresh.status = 'blocked';
        delete fresh.activity;
        delete fresh.modelBackoff;
        return reply(fresh, `${error.message}。原目标、操作记录和产物已保留；待进程退出后可继续，或重启工作台恢复。`);
      }
      const failure = controller.signal.reason?.code === 'ETIMEDOUT' ? controller.signal.reason : error;
      const deferred = deferModel(fresh, failure);
      if (deferred) return deferred;
      fresh.status = "blocked";
      delete fresh.activity;
      if (error instanceof CodedError && error.code === TEXT_MODEL_SETUP_REQUIRED) return reply(fresh, error.message);
      if (error instanceof AssistantDecisionFormatError) {
        return reply(fresh, "模型连续返回了无法识别的操作指令，已暂停本轮尝试。异常指令未执行，原目标、已完成操作和产物均已保留。想重试直接说一声；若再次出现，请在设置中检查文字模型的结构化输出兼容性。");
      }
      return reply(fresh, `本轮执行已保存，暂时无法继续：${failureMessage(error)}。想接着做直接说一声，会从现有状态接着处理。`);
    } finally {
      lifecycle.release(senderId, controller);
    }
  }
  const approvals = createAssistantApprovals({runtime, tools, get, current, save, history, reply, flush, invoke});
  for (const session of store.list<Session>(kind)) approvals.prepare(session, true);

  function status(senderId: string): ReturnType<typeof summarize> | undefined;
  function status(): Array<ReturnType<typeof summarize>>;
  function status(senderId?: string) {
    return senderId ? (get(selectedKey(senderId)) ? summarize(get(selectedKey(senderId))!) : undefined)
      : store.list<Session>(kind).map(summarize);
  }
  return {
    async handle(message: AssistantInput): Promise<WechatReply> {
      const immediate = accept(message, false);
      return immediate || drain(selectedKey(message.senderId), false);
    },
    async receive(message: AssistantInput): Promise<WechatReply> {
      const previous = get(selectedKey(message.senderId));
      const previousStatus = previous?.status;
      const immediate = accept(message, true);
      if (immediate) return immediate;
      const key = selectedKey(message.senderId);
      const session = get(key)!;
      void drain(key, true).catch(() => undefined);
      const prefix = session.projectId ? `项目：${assistantProjectLabel(runtime.getProject(session.projectId))}\n` : '';
      const sameProject = previous?.projectId === session.projectId;
      const receipt = session.pending ? '收到，正在核对当前确认对象；以执行后的结果为准。'
        : sameProject && session.modelBackoff ? '收到，要求已保存。模型服务恢复后会按最新要求继续；可随时查看进度或暂停。'
          : sameProject && ['ready', 'running'].includes(previousStatus || '') ? '收到，补充要求已合并。正在处理当前步骤，随后按最新要求继续。'
            : sameProject && session.waits?.length ? '收到，原后台任务会保留，正在处理你的新要求；结果就绪后会直接回报。'
              : '收到，开始按当前要求处理；完成、遇到阻塞或需要你判断时，会直接回报结果和下一步。';
      return { text: prefix + receipt, projectId: session.projectId };
    },
    async tick() {
      if (lifecycle.isClosed() || runtime.isClosed()) return;
      if (!waitsReconciled) {
        waitsReconciled = true;
        await reconcileOrphanedAssistantWaits(store, runtime);
      }
      for (const session of store.list<Session>(kind)) {
        void flush(session.senderId);
        if (lifecycle.isRunning(session.senderId)) {observeActivity(session); continue;}
        if (await approvals.reconcile(session, true)) continue;
        const project = session.projectId ? (() => {try {return runtime.getProject(session.projectId);} catch {return undefined;}})() : undefined;
        const researchWait = Boolean(project?.trainingJobId && session.waits?.some(wait => wait.kind === 'job' && wait.id === project.trainingJobId));
        await observeResearch(session, researchWait);
        const observedSession = get(session.senderId);
        if (!observedSession || observedSession.epoch !== session.epoch || lifecycle.isRunning(session.senderId)) continue;
        Object.assign(session, observedSession);
        if (session.status === "waiting" && session.modelBackoff) {
          if (session.pending || session.uncertain.length) {
            session.status = session.pending ? "review" : "interrupted";
            delete session.modelBackoff;
            save(session);
            continue;
          }
          if (coolingUntil(session) <= now()) {
            session.status = "ready";
            session.notifyReplies = true;
            save(session);
            void drain(session.senderId, true).catch(() => undefined);
          }
          continue;
        }
        if (session.status === "ready") {
          if (session.waits?.length && !session.input) {
            session.status = "waiting";
            save(session);
            continue;
          }
          session.notifyReplies = true;
          save(session);
          void drain(session.senderId, true).catch(() => undefined);
        }
        else if (session.status === "waiting" && session.waits?.length) {
          const observed = await tools.waitStatus(session.waits).catch((error) => ({ pending: false, failed: failureMessage(error), value: null }));
          if (!observed.pending) {
            const fresh = get(session.senderId);
            if (fresh?.epoch === session.epoch && fresh.status === "waiting") {
              fresh.status = "ready";
              fresh.notifyReplies = true;
              save(fresh);
              void drain(session.senderId, true).catch(() => undefined);
            }
          }
        }
      }
    },
    status,
    pause,
    async steer(id: string, projectId: unknown, text: string): Promise<WechatReply> {
      const session = createSessionRepository(store).byId(id);
      ensure(session && (projectId === undefined || session.projectId === projectId), '找不到这个项目的执行会话');
      ensure(text.trim() && text.length <= 100000, '请填写调整要求，最多100000字');
      return this.handle({senderId: session.ownerId || session.senderId, text, workspaceSessionId: id});
    },
    control(sessionId: string, projectId: unknown, resume: boolean) {
      const session = createSessionRepository(store).byId(sessionId);
      ensure(session && (projectId === undefined || session.projectId === projectId), "找不到这个项目的执行会话");
      if (!resume) return pause(session.senderId);
      ensure(session.goal, "当前没有保存的制作目标，请先发送制作要求");
      delete session.handoff;
      session.input = {senderId: session.senderId, text: '继续自动制作，优先完成尚未处理的用户要求，再推进原目标。'};
      session.epoch++; session.status = "ready"; session.steps = 0;
      session.failures = {};
      delete session.progressGuard;
      save(session);
      void drain(session.senderId, true).catch(() => undefined);
      return summarize(session);
    },
    startProject(projectId: string, ownerId: string) {
      const key = projectKey(ownerId, projectId);
      const project = runtime.getProject(projectId);
      ensure(draftMode(project), "请先开启自动草稿制作");
      const message = { senderId: ownerId, text: `${project.title}：按自动草稿策略完成制作、逐项检查并修正问题，输出待验收成片。`, replyContext: { text: "", projectId } };
      accept(message, true);
      void drain(key, true).catch(() => undefined);
      return summarize(get(key)!);
    },
    async resume(senderId: string) {
      const session = get(senderId);
      ensure(session, "找不到已保存的执行目标");
      delete session.handoff;
      session.input = {senderId: session.senderId, text: '继续自动制作，优先完成尚未处理的用户要求，再推进原目标。'};
      session.epoch++;
      session.status = "ready";
      session.steps = 0;
      session.failures = {};
      delete session.progressGuard;
      save(session);
      void drain(senderId, true).catch(() => undefined);
      return summarize(session);
    },
    isBusy: lifecycle.isBusy,
    close: lifecycle.close,
  };
}
