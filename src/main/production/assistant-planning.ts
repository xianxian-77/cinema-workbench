import { createHash } from 'node:crypto';
import { promises as fs,readFileSync } from 'node:fs';
import path from 'node:path';
import { mentionsAsset } from '../../shared/assistant-targets';
import type { ModelGateway } from '../../shared/model-execution';
import type { ProductionProject } from '../../shared/production-types';
import { ensure } from '../core/files';
import type { SkillRuleResource } from '../core/skill-rules';
import { createAssistantPlannerPool } from './assistant-planner-pool';
import { assistantPlanningInput,buildAssistantPrompt,buildRecoveryPrompt,createWorkspaceGuide,userIntent,type NamedAsset } from './assistant-prompt';
import { AssistantDecisionFormatError,assistantDecisionCorrection,assistantDecisionSchema,batchDecisionOf,decisionOf,sessionId,type AssistantDecision } from './assistant-protocol';
import type { AssistantSessions } from './assistant-sessions';
import { journeyStage,journeyStageLabels,stageScopedToolIndex,type JourneyStage } from './assistant-stage-tools';
import { allowedWithVideoReference,stageToolPayload,type StageToolPayload } from './assistant-tool-payload';
import type { AssistantTools,Session } from './assistant-types';
import { projectSkillBinding } from './skill-context';

export interface AssistantPlannerPorts {
  dataDir: string;
  resourcesDir?: string;
  runConversation: ModelGateway['runConversation'];
  getProject(id: unknown): ProductionProject;
  readStyle(project: ProductionProject): Promise<SkillRuleResource>;
  timestamp(): string;
  sessions: Pick<AssistantSessions, 'current' | 'save' | 'history' | 'projectFor'>;
  replanChangedStyle(session: Session, binding: string): boolean;
}
export type AssistantPlan = {kind: 'stale'} | {kind: 'replan'} | {kind: 'decision'; decision: AssistantDecision; styleBinding: string};

export function createAssistantPlanner(ports: AssistantPlannerPorts, tools: Pick<AssistantTools, 'catalogue'>) {
  const {current, save, history, projectFor} = ports.sessions;
  const {replanChangedStyle} = ports;
  const plannerPool = createAssistantPlannerPool();
  const styleBindingOf = (session: Session) => session.projectId ? projectSkillBinding(ports.getProject(session.projectId)) : '';
  const guidePath = path.join(ports.resourcesDir || path.resolve(process.cwd(), "resources"), "production", "AGENT_GUIDE.md");
  const workbenchManual = readFileSync(guidePath, "utf8");
  const workspaceTools = tools.catalogue.map((tool) => ({
    name: tool.name,
    description: tool.description.slice(0, 180),
    input: tool.inputSchema || tool.input,
    mutates: tool.mutates,
    approval: tool.approval,
    core: tool.core,
  }));
  // 模型接口侧的原生函数列表也按阶段裁剪。
  //
  // 过去每轮都下发全部 107 个工具的完整参数结构（约 48,634 字符），
  // 比整轮提示预算（24,000 字符）还大得多，而同一时刻真正用得上的
  // 只有当前制作阶段那一小撮。
  //
  // 裁掉不等于删掉：阶段之外的工具用 `tools.describe` 取回完整参数结构，
  // 宿主随即把它加入下一轮的原生函数列表，模型可以直接调用。
  // 也就是说任何工具始终可达，只是要多一次显式展开。
  const stagePayloads = new Map<string, StageToolPayload<typeof workspaceTools[number]>>();
  const payloadForStage = (stage: JourneyStage, expanded: string[] = []) => {
    const key = `${stage}:${[...expanded].sort().join(",")}`;
    const cached = stagePayloads.get(key);
    if (cached) return cached;
    const payload = stageToolPayload(workspaceTools, stage, expanded);
    stagePayloads.set(key, payload);
    return payload;
  };
  // 运行手册里的工具索引：
  // 阶段内工具只列名字（完整说明与参数结构已在原生函数里，不重复下发），
  // 阶段外工具连用途一起列（它是模型唯一的可发现入口）。
  const workspaceToolIndex = workspaceTools.map((tool) => ({
    name: tool.name,
    description: tool.description.slice(0, 60),
    mutates: tool.mutates,
    approval: tool.approval,
  }));
  const stageGuides = new Map<string, string>();
  const guideForStage = (stage: JourneyStage, nativeTools?: number) => {
    const cached = stageGuides.get(`${stage}:${nativeTools ?? ""}`);
    if (cached) return cached;
    const scoped = stageScopedToolIndex(workspaceToolIndex, stage);
    const guide = createWorkspaceGuide(workbenchManual, workspaceTools.map((tool) => ({
      name: tool.name,
      description: tool.description.slice(0, 60),
      mutates: tool.mutates,
      approval: tool.approval,
      inStage: scoped.scoped.some((entry) => entry.name === tool.name),
    })), assistantDecisionSchema, {
      stage,
      stageLabel: journeyStageLabels[stage],
      totalTools: scoped.total,
      shownTools: scoped.scoped.length,
      omittedTools: scoped.omitted,
      nativeTools,
    });
    stageGuides.set(`${stage}:${nativeTools ?? ""}`, guide);
    return guide;
  };
  const workspaceGuide = guideForStage('setup');
  const conversationVersion = createHash('sha256').update(JSON.stringify(['execution-v4', workspaceGuide])).digest('hex');
  async function ensureWorkspaceGuide(directory: string, guide: string) {
    await fs.mkdir(directory, {recursive: true});
    const filename = path.join(directory, 'AGENTS.md');
    const current = await fs.readFile(filename, 'utf8').catch(() => undefined);
    if (current !== guide) await fs.writeFile(filename, guide, {mode: 0o600});
  }
  /** 当前会话所处的制作阶段；只依据真实项目与会话状态判定。 */
  const stageOf = (session: Session): JourneyStage => {
    const project = session.projectId ? projectFor(session.projectId) : undefined;
    return journeyStage(session, project);
  };
  async function plan(session: Session, context: unknown, contextStyleBinding: string, controller: AbortController): Promise<AssistantPlan> {
    const senderId = session.senderId, epoch = session.epoch;
    const restartConversation = Boolean(session.plannerFormatFailed || session.modelBackoff && session.modelBackoff.attempts >= 1);
    const request = userIntent(assistantPlanningInput(session)?.text || "");
    const namedAssets: NamedAsset[] = session.projectId
      ? ports.getProject(session.projectId).assets
          .filter((asset) => mentionsAsset(request, asset.name))
          .map((asset) => ({id: asset.id, name: asset.name}))
      : [];
    const conversationDirectory = path.join(ports.dataDir, "production", "assistant", session.id, sessionId(session.projectId || 'unselected'));
    const activeStage = stageOf(session);
    // 本轮下发的原生函数只含当前阶段与已展开的工具。
    // 阶段之外的工具用 tools.describe 取回参数结构后展开。
    const activePayload = payloadForStage(activeStage, session.expandedTools || []);
    const videoReference = assistantPlanningInput(session)?.workspaceReference?.kind === 'video';
    const activeTools = activePayload.tools.filter(tool => videoReference ? allowedWithVideoReference(tool) : tool.name !== 'frame.video.revisePrompt');
    const activeGuide = videoReference
      ? '当前是导演对指定视频版本的对话。按本轮用户意图回答或准备局部提示词候选。可调用的工作台能力见本轮函数列表。其余制作操作由导演单独发起。'
      : guideForStage(activeStage, activeTools.length);
    await ensureWorkspaceGuide(conversationDirectory, activeGuide);
    let decision: AssistantDecision | undefined;
    let decisionStyleBinding = contextStyleBinding;
    for (let formatAttempt = 0; formatAttempt < 3; formatAttempt++) {
      session = current(senderId, epoch)!;
      if (!session || controller.signal.aborted) return {kind: 'stale'};
      session.activity = {action: 'planner-queue', startedAt: ports.timestamp()};
      save(session);
      // Style rules are not a workspace summary: include the entire frozen
      // project Skill after compression in initial, continuing and repair requests.
      const styleProject = session.projectId ? ports.getProject(session.projectId) : undefined;
      const styleBinding = styleProject ? projectSkillBinding(styleProject) : '';
      if (replanChangedStyle(session, contextStyleBinding)) return {kind: 'replan'};
      let styleResource: SkillRuleResource | undefined;
      try {styleResource = styleProject ? await ports.readStyle(styleProject) : undefined;}
      catch (error) {
        const fresh = current(senderId, epoch);
        if (fresh && replanChangedStyle(fresh, styleBinding)) return {kind: 'replan'};
        throw error;
      }
      session = current(senderId, epoch)!;
      if (!session || controller.signal.aborted) return {kind: 'stale'};
      if (replanChangedStyle(session, styleBinding)) return {kind: 'replan'};
      const withProjectStyle = (prompt: string) => !styleProject ? prompt : `${prompt}\n\n【本轮项目风格 Skill】\n项目：${styleProject.id}；Skill：${styleProject.skillId || '未绑定'}；版本：${styleProject.skillVersion || '未记录'}；快照：${styleProject.skillHash || '未记录'}。以本轮提供的规则为准，不沿用其他项目或旧版本。规则用于创作，操作权限与审批仍遵循工作台要求。\n${styleResource?.text || '当前项目未绑定风格 Skill。'}`;
      const repair = formatAttempt > 0;
      const restarting = restartConversation || repair;
      // 会话身份不随阶段变化：阶段只裁剪手册里的工具索引，
      // 不应该让模型在阶段切换时丢掉同一项目的对话连续性。
      const activeConversationVersion = `${conversationVersion}:${session.plannerGeneration || 0}`;
      const continuationPrompt = withProjectStyle(buildAssistantPrompt(session, context, namedAssets, true));
      const activePrompt = withProjectStyle((repair ? `${assistantDecisionCorrection}\n` : '') + (restarting
        ? buildRecoveryPrompt(session, context, namedAssets)
        : buildAssistantPrompt(session, context, namedAssets)));
      const output = await plannerPool.run(async () => {
        const fresh = current(senderId, epoch);
        ensure(fresh && !controller.signal.aborted, '用户要求已变化，未启动旧规划');
        if (styleBindingOf(fresh) !== styleBinding) return undefined;
        fresh.activity = {action: 'planner', startedAt: ports.timestamp()};
        save(fresh);
        return ports.runConversation(
          conversationDirectory,
          activePrompt, assistantDecisionSchema,
          {modelScope:assistantPlanningInput(fresh)?.modelScope,executionContext:{projectId:fresh.projectId,sessionId:fresh.id,stage:"助手规划",identity:activeConversationVersion,...(styleResource?{staticContext:{contentHash:styleResource.contentHash,bytes:styleResource.bytes,documents:styleResource.documents,cacheHit:styleResource.cacheHit}}:{})},signal: controller.signal, images: fresh.images, continuationPrompt, conversationVersion: activeConversationVersion, restartConversation: restarting, workbenchTools: activeTools, workbenchGuide: activeGuide},
        );
      }, controller.signal);
      if (controller.signal.reason?.code === 'ETIMEDOUT') throw controller.signal.reason;
      session = current(senderId, epoch)!;
      if (!session || controller.signal.aborted) return {kind: 'stale'};
      if (replanChangedStyle(session, styleBinding)) return {kind: 'replan'};
      ensure(output, '项目风格已变化，未启动旧规划');
      delete session.activity;
      try {
        // 一轮里返回了多个原生函数调用：这是一批并行只读调用。
        //
        // 批次**只能**来自原生函数调用：模型接口侧把多个 function_call
        // 编码成 `{kind:"tools", calls:[...]}` 交给宿主。模型自己用文字写的
        // 同形内容不是合法决策——单决策的 kind 枚举里没有 `tools`，
        // 会被 `decisionOf` 直接拒绝，因此批次无法被凭空伪造。
        if (output.toolCalls && output.toolCalls.length > 1) {
          decision = batchDecisionOf({kind: "tools", calls: output.toolCalls});
        } else {
          decision = decisionOf(output.text);
        }
        decisionStyleBinding = styleBinding;
        break;
      } catch (error) {
        if (!(error instanceof AssistantDecisionFormatError)) throw error;
        session.plannerFormatFailed = true;
        history(session, "system", `${error.message}。${assistantDecisionCorrection}`);
        save(session);
        if (formatAttempt === 2) throw error;
      }
    }
    if (!decision) throw new AssistantDecisionFormatError("未取得可执行的决策");
    delete session.plannerFormatFailed;
    if (session.modelBackoff?.source !== "tool") delete session.modelBackoff;
    session.steps++;
    save(session);
    return {kind: 'decision', decision, styleBinding: decisionStyleBinding};
  }
  return {plan, workspaceTools};
}
