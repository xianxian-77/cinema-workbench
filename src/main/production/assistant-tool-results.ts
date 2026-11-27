import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {ensure} from '../core/files';
import {assistantChatAttachmentLimits} from '../../shared/assistant-conversations';
import type {AssistantExecution, ExecutionRequirement} from '../../shared/assistant-execution';
import type {ProductionProject, ProductionTask} from '../../shared/production-types';
import type {TrainingJob} from '../../shared/types';
import {applySessionObjective} from './assistant-objective';
import {compact} from './assistant-prompt';
import {recordRequestReceipt} from './assistant-request';
import {signature} from './assistant-protocol';
import {observeAssistantProgress} from './assistant-progress-guard';
import type {AssistantSessions} from './assistant-sessions';
import type {AssistantTools, AuditScope, DirtyProject, Session, ToolCall} from './assistant-types';
import type {AssistantToolResult} from './assistant-tools';

export interface AssistantToolResultPorts {
  dataDir: string;
  uid(): string;
  timestamp(): string;
  sessions: Pick<AssistantSessions, 'history' | 'switchWorkspace'>;
  tools: Pick<AssistantTools, 'isMutation'>;
  getProject(id: unknown): ProductionProject;
  getTask(id: unknown): ProductionTask;
  promptTask(id: string): {projectId: string; status: string} | undefined;
  researchFingerprint(job: TrainingJob): string;
}

export function createAssistantToolResults(ports: AssistantToolResultPorts) {
  const {history, switchWorkspace} = ports.sessions;
  const {tools, researchFingerprint} = ports;
  function markDirty(session: Session, action: string, input: Record<string, unknown>, result: AssistantToolResult) {
    if (!tools.isMutation(action)) return;
    delete session.inspectionAttempts;
    delete session.auditRequirements;
    const projectId = result.projectId || (typeof input.projectId === "string" ? input.projectId : undefined);
    const scope: AuditScope | undefined = action === 'frame.script.breakdown.select' ? 'shots'
      : ['frame.script.save','frame.script.import'].includes(action) ? 'script'
      : action.startsWith('frame.asset.') ? 'assets'
      : action.startsWith('frame.video.') ? 'video'
      : action.startsWith("scripts.") ? "script"
      : action.startsWith("assets.") || action === "tasks.batch" && input.kind === "image" ? "assets"
      : action.startsWith("shots.") ? "shots"
      : action.startsWith("videos.") || action === "tasks.batch" && input.kind === "video" ? "video"
      : action.startsWith("timelines.") || action.startsWith("edits.") ? "edit" : action === "storage.restore" ? "all" : undefined;
    const row = result.value as { id?: string; kind?: string; taskIds?: string[]; revisionId?: string } | undefined;
    const addDirty = (item: DirtyProject) => {
      const previous = session.dirtyProjects.findIndex((entry) => entry.id === item.id && entry.scope === item.scope && entry.targetId === item.targetId);
      if (previous >= 0) session.dirtyProjects[previous] = item;
      else session.dirtyProjects.push(item);
    };
    if (projectId && scope) addDirty({
      id: projectId, scope,
      targetId: typeof input.assetId === "string" ? input.assetId : typeof input.shotId === "string" ? input.shotId : typeof input.segmentId === "string" ? input.segmentId : undefined,
      taskId: ["videos.generate", "frame.video.generate"].includes(action) && row?.id ? row.id : undefined,
      expectedOutput: ["scripts.save", "scripts.generate", "assets.generate", "assets.upload", "videos.generate", "timelines.export", "edits.export"].includes(action),
    });
    if (action === "tasks.batch" && row?.taskIds && projectId) {
      session.dirtyProjects = session.dirtyProjects.filter((item) => item.id !== projectId || item.scope !== scope || item.targetId);
      for (const taskId of row.taskIds) {
        const task = ports.getTask(taskId);
        addDirty({ id: projectId, scope: task.kind === "image" ? "assets" : "video", targetId: task.targetId, taskId: task.kind === "video" ? task.id : undefined, expectedOutput: true });
      }
    }
    if (projectId && action === "scripts.generate") {
      for (const generatedScope of ["assets", "shots"] as const) {
        addDirty({ id: projectId, scope: generatedScope, expectedOutput: generatedScope === "shots" });
      }
    }
    const value = result.value as { id?: string; quality?: unknown; skillId?: string; status?: string; trialId?: string } | undefined;
    if (action.startsWith("skills.") && value?.quality && value.id && !session.dirtySkills.includes(value.id)) session.dirtySkills.push(value.id);
    if (action === "skills.try" && value?.trialId && !session.dirtyTrials.includes(value.trialId)) session.dirtyTrials.push(value.trialId);
    session.auditedErrors = Object.values(session.auditFindings).flat();
  }
  function inspectionKey(call: ToolCall): string {
    const input = call.input;
    const project = input.projectId ? ports.getProject(input.projectId) : undefined;
    return JSON.stringify([call.action, input.projectId || input.id, input.scope || 'all', input.targetId, input.taskId, input.revisionId, input.expectedOutput === true, project?.updatedAt]);
  }
  function recordInspection(session: Session, call: ToolCall, result: AssistantToolResult) {
    if (!['products.inspect', 'skills.inspect', 'trials.inspect'].includes(call.action)) return;
    const audit = result.value as {kind?: string; issues?: Array<{severity?: string; message?: string}>};
    if (!audit || !['project-audit', 'skill-audit', 'trial-audit'].includes(audit.kind || '')) return;
    session.inspectionAttempts ||= {};
    const key = inspectionKey(call);
    session.inspectionAttempts[key] = (session.inspectionAttempts[key] || 0) + 1;
    const errors = (audit.issues || []).filter(item => item.severity === 'error').map(item => item.message || '自检发现错误');
    if (call.action === 'products.inspect') {
      const requirementKey = inspectionKey({...call, input: {...call.input, expectedOutput: false}});
      if (call.input.expectedOutput === true) (session.auditRequirements ||= {})[requirementKey] = true;
      if (call.input.expectedOutput !== true && session.auditRequirements?.[requirementKey]) {
        history(session, 'system', '当前版本此前按应有产物进行严格检查；本次较弱检查不能清除已记录的缺失产物错误。请修复产物或沿用expectedOutput:true重新检查。');
        return;
      }
      const scope = String(call.input.scope || 'all');
      const covered = session.dirtyProjects.filter(item => item.id === call.input.projectId && (scope === 'all' || scope === item.scope) &&
        item.targetId === call.input.targetId && (!item.taskId || item.taskId === call.input.taskId) && (!item.revisionId || item.revisionId === call.input.revisionId) &&
        (!item.expectedOutput || call.input.expectedOutput === true));
      session.dirtyProjects = session.dirtyProjects.filter(item => !covered.includes(item));
      for (const item of covered) session.auditFindings[`${item.id}:${item.scope}:${item.targetId || 'all'}`] = errors;
      session.auditFindings[`${call.input.projectId}:${scope}:${call.input.targetId || 'all'}`] = errors;
    } else if (call.action === 'skills.inspect') {
      session.dirtySkills = session.dirtySkills.filter(id => id !== call.input.id);
      session.auditFindings[`skill:${call.input.id}`] = errors;
    } else {
      session.dirtyTrials = session.dirtyTrials.filter(id => id !== call.input.id);
      session.auditFindings[`trial:${call.input.id}`] = errors;
    }
    session.auditedErrors = Object.values(session.auditFindings).flat();
    history(session, 'system', result.images?.length
      ? '本范围结构检查已记录，已附真实图片或视频采样帧供内容判断。请评价当前图片；同一版本同一范围无需重复调用检查。发现问题先修订再检查；采样不代表完整视频逐帧质检。'
      : '本范围文字与结构检查已记录；未提供真实图片，不能声称完成视觉核验。尚未生成的图片是后续制作事项，不应反复检查空图片；继续尚未完成的范围或返回实际结果。');
  }
  async function compactConversationImages(session: Session, files: string[], strict = false): Promise<string[]> {
    if (strict) ensure(files.length <= assistantChatAttachmentLimits.images, '一条消息最多读取 4 张参考图片，请移除多余图片后重发');
    const directory = path.join(ports.dataDir, 'production', 'assistant', session.id, 'context-images');
    await fs.mkdir(directory, {recursive: true});
    const images: string[] = [];
    let size = 0;
    for (const filename of files.slice(0, assistantChatAttachmentLimits.images)) {
      try {
        const output = await sharp(filename, {limitInputPixels: 50_000_000}).rotate()
          .resize({width: 512, height: 512, fit: 'inside', withoutEnlargement: true})
          .flatten({background: '#ffffff'}).jpeg({quality: 72, chromaSubsampling: '4:2:0'}).toBuffer();
        if (size + output.length > 600_000) {
          if (strict) throw new Error('本次参考图压缩后仍超过读取限额，请减少图片后重发');
          break;
        }
        const compact = path.join(directory, `${ports.uid()}.jpg`);
        await fs.writeFile(compact, output, {mode: 0o600});
        images.push(compact);
        size += output.length;
      } catch (error) {
        if (strict) throw new Error(`参考图片读取未完成：${path.basename(filename)}。${error instanceof Error ? error.message : String(error)}。请重新添加图片后重发；不能视为已看完全部图片。`);
        // Unreadable samples stay out of the model request.
      }
    }
    return images;
  }
  async function rememberResult(session: Session, call: ToolCall, result: AssistantToolResult) {
    if (call.action === 'jobs.get' && session.projectId && call.input.id === ports.getProject(session.projectId).trainingJobId) {
      const job = result.value as TrainingJob;
      if (job && ['failed', 'review', 'completed', 'stopped'].includes(job.status)) session.researchObservation = {jobId: String(call.input.id), fingerprint: researchFingerprint(job), terminal: true};
    }
    if (["tasks.confirm", "tasks.get", "tasks.query"].includes(call.action) && session.uncertainCalls?.length) {
      const task = ports.getTask(call.input.id);
      const resolved = session.uncertainCalls.filter(original => task && original.input.projectId === task.projectId &&
        ((call.action === 'tasks.confirm' && original.action === "assets.generate" && task.kind === "image" && original.input.assetId === task.targetId) ||
          (call.action === 'tasks.confirm' && original.action === "videos.generate" && task.kind === "video" && original.input.shotId === task.targetId) ||
          (original.action === "frame.video.generate" && task.kind === "video" && task.targetType === 'segment' && original.input.segmentId === task.frame?.segmentId && original.recovery && !original.recovery.taskIds.includes(task.id) &&
            (task.status === 'completed' || task.status === 'failed' && ['not-submitted', 'failed'].includes(task.remoteResolution || '') || task.status === 'pending' && Boolean(task.remoteId))) ||
          (call.action === 'tasks.confirm' && ["timelines.export", "edits.export"].includes(original.action) && task.kind === "export") ||
          (call.action === 'tasks.confirm' && original.action.startsWith("tasks.") && original.input.id === task.id)));
      session.uncertain = session.uncertain.filter(key => !resolved.some(original => signature(original) === key));
      session.uncertainCalls = session.uncertainCalls.filter(original => !resolved.includes(original));
      if (resolved.some(original => original.action === 'frame.video.generate') && task.status === 'pending') result.waitFor = [...(result.waitFor || []), {kind: 'task', id: task.id}];
    }
    if (call.action === 'frame.state' && session.uncertainCalls?.length) {
      const project = session.projectId ? ports.getProject(session.projectId) : undefined;
      const taskId = project?.frame?.promptTaskId;
      const task = taskId ? ports.promptTask(taskId) : undefined;
      const fingerprint = task ? createHash('sha256').update(JSON.stringify(task)).digest('hex') : undefined;
      const resolved = session.uncertainCalls.filter(original => ['frame.program.generate', 'frame.program.resume'].includes(original.action) && original.input.projectId === project?.id && original.recovery && task && task.projectId === project?.id &&
        (taskId !== original.recovery.promptTaskId || original.action === 'frame.program.resume' && Boolean(original.recovery.promptTaskFingerprint && original.recovery.promptTaskFingerprint !== fingerprint)));
      session.uncertain = session.uncertain.filter(key => !resolved.some(original => signature(original) === key));
      session.uncertainCalls = session.uncertainCalls.filter(original => !resolved.includes(original));
      if (resolved.length && task?.status === 'running' && taskId) result.waitFor = [...(result.waitFor || []), {kind: 'prompt', id: taskId}];
    }
    if (result.projectId && ["projects.create", "projects.select"].includes(call.action) && session.projectId !== result.projectId) {
      const goal = session.goal;
      const execution = session.execution;
      const planningRequest = session.planningRequest;
      const requestState = session.requestState;
      const recentInput = session.input?.text;
      const incomingFiles = session.attachments;
      switchWorkspace(session, result.projectId);
      if (call.action === 'projects.create') session.attachments = [...new Set([...(incomingFiles || []), ...(session.attachments || [])])].slice(0, 8);
      if (session.input) session.input.files = session.attachments || [];
      if (!session.goal) session.goal = call.action === 'projects.create' ? goal : recentInput || goal;
      if (!session.execution && call.action === 'projects.create') session.execution = execution;
      if (call.action === 'projects.create') {
        session.planningRequest ||= planningRequest;
        session.requestState ||= requestState;
      }
      if (recentInput) history(session, "user", recentInput);
    }
    session.lastResult = result;
    if (call.action === 'execution.objective') {
      const objective = (result.value as {objective: string}).objective.trim();
      // 长期目标与执行目标在此统一写入；本轮已核对的执行目标保持不变，
      // 只有尚未提交要求时才让 revision 自增。
      const execution = applySessionObjective(session, {
        objective,
        keepExecutionObjective: Boolean(session.requestState),
        bumpRevision: !session.requestState,
      });
      if (session.requestState) session.requestState.revision = execution!.revision;
      session.steps = 0;
      session.failures = {};
      session.auditedErrors = [];
      session.auditFindings = {};
      session.auditRefusals = 0;
    } else if (call.action === 'execution.plan') {
      const plan = result.value as {steps: AssistantExecution['steps']; requirements?: ExecutionRequirement[]; targetScope?: AssistantExecution['targetScope']};
      ensure(session.execution && call.input.revision === session.execution.revision, '执行目标已变化，请根据最新要求更新计划');
      session.execution.steps = plan.steps;
      session.execution.targetScope = plan.targetScope;
      session.execution.needsReplan = false;
      if (plan.requirements && session.requestState) session.requestState.requirements = plan.requirements;
    } else if (session.execution) {
      session.execution.operations.push({action: call.action, at: ports.timestamp(), targetId: String(call.input.assetId || call.input.shotId || call.input.id || '') || undefined});
      session.execution.operations = session.execution.operations.slice(-40);
    }
    recordRequestReceipt(session, call, result, tools.isMutation(call.action), ports.uid());
    const progress = observeAssistantProgress(session.progressGuard, {kind: 'tool', action: call.action, input: call.input, result: result.value, mutation: tools.isMutation(call.action), waiting: Boolean(result.waitFor?.length)});
    session.progressGuard = progress.state;
    if (progress.decision !== 'continue') history(session, 'system', progress.reason || '当前执行没有取得新结果，请改变方案或报告具体阻塞。');
    if (progress.decision === 'stop') session.status = 'blocked';
    if (result.images) session.images = await compactConversationImages(session, result.images);
    history(session, "tool", compact({ action: call.action, input: call.input, result: result.value }));
    markDirty(session, call.action, call.input, result);
    recordInspection(session, call, result);
    if (result.waitFor?.length) {
      session.waits = [...(session.waits || []), ...result.waitFor].filter((item, index, all) => all.findIndex((other) => other.id === item.id && other.kind === item.kind) === index);
    }
  }
  return {markDirty, inspectionKey, compactConversationImages, rememberResult};
}
