import type { ProductionProject } from "../../shared/production-types";

/**
 * 制作流程的阶段划分。
 *
 * 工具目录每轮全量下发（历史实测 106 个工具、约 1 万字符），
 * 但模型在同一时刻真正用得上的只有当前阶段那一小撮。
 * 这里按阶段裁剪的是「运行手册里的工具索引」，
 * 模型接口侧按阶段下发原生函数；其他能力可通过 tools.describe 按需展开。
 */
export type {JourneyStage} from '../../shared/production-tool-policy';
import type {JourneyStage} from '../../shared/production-tool-policy';
import {assistantToolDefinitions} from './assistant-tool-definitions';

export const journeyStages: JourneyStage[] = ["setup", "reference", "training", "production", "review"];

export const journeyStageLabels: Record<JourneyStage, string> = {
  setup: "项目建立与剧本准备",
  reference: "寻找与确认参考片段",
  training: "风格训练与人工复核",
  production: "剧本、镜头、资产、分镜、视频与剪辑自适应制作",
  review: "在途确认与产物验收",
};

/**
 * 判断当前处于哪个阶段。
 *
 * 判定只依赖真实项目状态与会话状态，不依赖模型自述，
 * 因此同一个项目每次都会得到同样的阶段划分。
 */
export function journeyStage(
  session: {projectId?: string; pending?: unknown},
  project?: ProductionProject,
): JourneyStage {
  // FRAME is one dependency graph, not six isolated tool menus. Keep every
  // production tool visible even while an approval or an upstream edit is
  // pending so Codex can inspect, revise and repair the affected object.
  if (project?.frame) return "production";
  // 有待确认的产物时，模型当前要做的是核验与确认，不是继续往下生产。
  if (session.pending) return "review";
  if (!project) return "setup";
  // FRAME can use a bound Skill or plain source; film research is optional, not a production prerequisite.
  const confirmed = (project.references || []).some((reference) => reference.confirmed);
  const hasSkill = Boolean(project.skillId || project.skillHash);
  if (project.trainingJobId) return "training";
  if (!project.script?.trim() && !(project.references || []).length) return "setup";
  if (!confirmed && !hasSkill) return "reference";
  if (!hasSkill) return "training";
  return "production";
}

/**
 * 当前阶段可见的工具名集合。
 *
 * 未在阶段清单里的工具不会出现在运行手册的工具索引里，
 * 其他阶段工具可通过 tools.describe 查询并展开。
 */
export function stageToolNames(stage: JourneyStage): string[] {
  return assistantToolDefinitions.filter(tool=>tool.stages.includes(stage)).map(tool=>tool.name);
}

/**
 * 按阶段裁剪工具索引。
 *
 * 索引条目少的时候，模型更容易选中真正相关的那一个；
 * 完整目录仍保留在模型接口的原生函数定义里。
 */
export function stageScopedToolIndex<T extends {name: string}>(
  tools: T[],
  stage: JourneyStage,
): {scoped: T[]; total: number; stage: JourneyStage; omitted: number} {
  const names = new Set(stageToolNames(stage));
  const scoped = tools.filter((tool) => names.has(tool.name));
  return {scoped, total: tools.length, stage, omitted: tools.length - scoped.length};
}
