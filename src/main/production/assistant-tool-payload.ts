import { stageToolNames, type JourneyStage } from "./assistant-stage-tools";
import {nonParallelAssistantActions} from '../../shared/assistant-parallel';

/**
 * 模型接口侧的原生函数载荷。
 *
 * 历史上每轮都把 107 个工具的**完整参数结构**全部下发（实测约 48,634 字符），
 * 远大于整轮提示预算（24,000 字符）。但同一时刻模型真正用得上的
 * 只有当前制作阶段那一小撮工具，其余工具的参数结构是纯浪费。
 *
 * 这里按阶段裁剪**模型接口侧**的原生函数列表，裁掉的工具不删除能力：
 * 模型可以调用 `tools.describe` 取回任意工具的完整参数结构，
 * 宿主把该工具加入下一轮的原生函数列表，模型随即可以直接调用。
 *
 * 因此「阶段之外」的工具始终**可达**，只是要多一次显式展开。
 */

/** 工作台工具契约：与模型接口的原生函数定义一一对应。 */
export interface WorkbenchToolContract {
  name: string;
  description: string;
  input: unknown;
  mutates?: boolean;
  approval?: boolean;
  core?: boolean;
}

/** 取回工具目录或某个工具完整参数结构的工具名。 */
export const describeToolName = "tools.describe";

export function allowedWithVideoReference(tool: {name: string; mutates?: boolean; approval?: boolean}) {
  return !tool.mutates && !tool.approval && !nonParallelAssistantActions.has(tool.name);
}

/**
 * `tools.describe` 的参数结构。
 *
 * `name` 可选：不填时返回全部工具的紧凑目录（名称 + 短说明），
 * 填了则返回该工具的完整参数结构。
 */
export const describeToolContract: WorkbenchToolContract = {
  name: describeToolName,
  description: "取回工作台工具目录或某个工具的完整参数结构。本轮未下发的工具（其他制作阶段的工具）用 name 指定即可取回完整参数结构，下一轮即可直接调用；不填 name 则返回全部工具的名称与用途。",
  input: {
    type: "object",
    properties: {
      name: {type: "string", description: "要取回完整参数结构的工作台工具名，例如 shots.update；省略则返回完整工具目录。"},
    },
    additionalProperties: false,
  },
};

export interface StageToolPayload<T extends WorkbenchToolContract> {
  /** 本轮下发给模型的原生函数列表（阶段内 + 已展开 + tools.describe）。 */
  tools: T[];
  /** 本轮以完整参数结构下发的工具名。 */
  included: string[];
  /** 本轮未下发的工具名（仍然可达，用 tools.describe 展开）。 */
  omitted: string[];
}

/**
 * 按阶段裁剪模型接口侧的原生函数列表。
 *
 * - 阶段内工具：完整参数结构（模型可以直接正确调用）。
 * - 已展开工具（`tools.describe` 请求过的）：完整参数结构。
 * - 其余工具：不进本轮载荷，但**没有消失**，可用 `tools.describe` 取回。
 * - `tools.describe` 始终在场，是「阶段之外工具可达」的唯一入口。
 */
export function stageToolPayload<T extends WorkbenchToolContract>(
  catalogue: T[],
  stage: JourneyStage,
  expanded: string[] = [],
): StageToolPayload<T> {
  const names = new Set([...stageToolNames(stage), ...expanded]);
  const included = catalogue.filter((tool) => names.has(tool.name));
  const omitted = catalogue.filter((tool) => !names.has(tool.name));
  return {
    tools: [...included, describeToolContract as unknown as T],
    included: included.map((tool) => tool.name),
    omitted: omitted.map((tool) => tool.name),
  };
}

/** 工具目录的紧凑视图：名称 + 短说明，用于按需展开时一次性给出全部可选项。 */
export function compactToolCatalogue<T extends WorkbenchToolContract>(catalogue: T[]): Array<{name: string; description: string}> {
  return catalogue.map((tool) => ({name: tool.name, description: tool.description.slice(0, 60)}));
}

/** 载荷统计：用于测量「这一轮到底给模型下发了多少东西」。 */
export function toolPayloadStats<T extends WorkbenchToolContract>(tools: T[]): {count: number; schemaCharacters: number; descriptionCharacters: number} {
  return {
    count: tools.length,
    schemaCharacters: tools.reduce((sum, tool) => sum + JSON.stringify(tool.input).length, 0),
    descriptionCharacters: tools.reduce((sum, tool) => sum + tool.description.length, 0),
  };
}
