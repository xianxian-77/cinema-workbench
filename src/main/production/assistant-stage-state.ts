import {frameWorkflow} from "../../shared/frame-workflow";
import {frameWorkflowProgress} from "./frame/state";
import type { ProductionProject, ProductionTask } from "../../shared/production-types";
import { journeyStage, journeyStageLabels, type JourneyStage } from "./assistant-stage-tools";

/**
 * 「当前允许做什么」的机器可读状态。
 *
 * 过去参考链路（候选 → 可播放来源 → 人工确认 → 训练 → 同步 → 帧核验 → 四维分析 → 人工复核）
 * 的顺序只写在 AGENT_GUIDE 散文和工具描述里，后端只有两处真正拦截。
 * 模型因此经常在「参考还没确认」时直接训练，或在「帧还没核验」时直接复核。
 *
 * 这里把顺序从散文变成可读取的事实：每一步已有可用内容、
 * 尚缺的具体输入、以及「现在该调用哪个工具」。阶段确认不构成门禁。
 */
export interface StageStepState {
  /** 步骤标识。 */
  id: string;
  /** 步骤名称（中文，面向用户与模型）。 */
  label: string;
  /** 当前是否已完成。 */
  done: boolean;
  /** 完成这一步需要的具体条件（中文）。 */
  requires: string;
  /** 这一步对应的工具。 */
  tool: string;
}

export interface StageState {
  /** 当前阶段。 */
  stage: JourneyStage;
  /** 当前阶段的中文名称。 */
  stageLabel: string;
  /** 本阶段按顺序排列的步骤状态。 */
  steps: StageStepState[];
  /** 尚未满足的前置条件（中文，可直接展示给用户）。 */
  blockedBy: string[];
  /** 现在可以推进的下一步（中文）。 */
  nextActions: string[];
  /** 当前阶段可用工具名。 */
  allowedTools: string[];
  /** 当前阶段暂不可用的工具名。 */
  deferredTools: string[];
}

const referenceChain = [
  {id: "candidate", label: "检索到候选影片", tool: "movies.search", requires: "在已启用的影片源中检索到候选"},
  {id: "playable", label: "读取到可播放来源", tool: "movies.detail", requires: "读取候选影片详情并取得真实剧集地址"},
  {id: "registered", label: "登记为项目参考", tool: "references.add", requires: "把所选影片与片段范围登记为项目参考"},
  {id: "confirmed", label: "人工确认参考片段", tool: "references.confirm", requires: "用户在手机上明确确认所选影片与片段范围"},
  {id: "trained", label: "训练风格 Skill", tool: "training.start", requires: "项目中已有至少一项经人工确认的参考片段"},
  {id: "synced", label: "同步真实采样帧", tool: "evidence.sync", requires: "项目已关联风格研究任务并取得实际采样帧"},
  {id: "verified", label: "人工核验参考帧确定性", tool: "evidence.review", requires: "对参考帧逐帧标注确定性"},
  {id: "analyzed", label: "填写四维分析", tool: "analysis.save", requires: "为参考帧补全光影、构图、氛围、表演四维"},
  {id: "reviewed", label: "人工复核四维分析", tool: "analysis.review", requires: "在画面已核验、四维已补全后完成人工复核"},
];

const framesReady = (project: ProductionProject) => (project.referenceFrames || []).some((frame) => frame.status === "ready" && frame.imagePath);
const frameVerified = (project: ProductionProject) => (project.referenceFrames || []).some((frame) => frame.status === "ready" && frame.certainty !== "unverified");
const cardComplete = (project: ProductionProject) => (project.analysisCards || []).some((card) =>
  Boolean(card.lighting?.trim() && card.composition?.trim() && card.atmosphere?.trim() && card.performance?.trim()));
const cardReviewed = (project: ProductionProject) => (project.analysisCards || []).some((card) => card.reviewed === true);

/**
 * 依据真实项目状态计算当前阶段与「现在允许做什么」。
 *
 * 全部判定都来自项目记录本身，不依赖模型自述，
 * 因此同一个项目每次都会得到同一份状态。
 */
export function stageState(
  project: ProductionProject | undefined,
  allowedTools: string[] = [],
  stageTasks: ProductionTask[] = [],
  verifiedExport?:boolean,
): StageState {
  if (project?.frame) {
    const progress=frameWorkflowProgress(project,stageTasks,verifiedExport);
    const steps = frameWorkflow.map(({id,assistantLabel,action}) => ({id,label:assistantLabel,done:progress.ready[id],requires:"当前步骤已有可用内容",tool:action}));
    const next = steps.find(step => !step.done);
    const stage = journeyStage({},project);
    return {stage,stageLabel:journeyStageLabels[stage],steps,allowedTools,deferredTools:[],
      blockedBy:next?[`${next.label}尚缺可用内容；先用 frame.state 核对当前产物与候选`]:[],
      nextActions:next?[`用 frame.state 核对${next.label}的当前产物与缺口，再调用 ${next.tool}`]:[]};
  }
  const confirmed = (project?.references || []).some((reference) => reference.confirmed);
  const registered = (project?.references || []).length > 0;
  const trained = Boolean(project?.trainingJobId);
  const synced = framesReady(project || ({} as ProductionProject));
  const verified = frameVerified(project || ({} as ProductionProject));
  const analyzed = cardComplete(project || ({} as ProductionProject));
  const reviewed = cardReviewed(project || ({} as ProductionProject));

  const done: Record<string, boolean> = {
    candidate: registered || trained,
    playable: registered || trained,
    registered,
    confirmed,
    trained,
    synced,
    verified,
    analyzed,
    reviewed,
  };
  const steps: StageStepState[] = referenceChain.map((step) => ({...step, done: Boolean(done[step.id])}));
  const blockedBy = steps.filter((step) => !step.done).map((step) => `${step.label}：${step.requires}`);
  const nextActions = steps.filter((step) => !step.done).slice(0, 2).map((step) => `先完成「${step.label}」：${step.requires}（用 ${step.tool}）`);
  const stage = journeyStage({}, project);
  return {
    stage,
    stageLabel: journeyStageLabels[stage],
    steps,
    blockedBy,
    nextActions,
    allowedTools,
    deferredTools: [],
  };
}
