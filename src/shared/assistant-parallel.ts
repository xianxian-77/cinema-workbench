/**
 * 通道 A（微信轻量决策通道）的并行只读调用边界。
 *
 * 这里集中定义「哪些工具允许出现在同一个并行批里」，
 * 让模型接口侧（`src/main/core/model.ts`）与宿主侧
 * （`src/main/production/assistant.ts`）用同一把尺子判断，
 * 不会出现「模型认为可以并行、宿主认为不可以」的错位。
 *
 * 判定依据来自工具契约本身（`src/main/production/assistant-tool-definitions.ts`）：
 *
 * - `mutates`：会修改项目、会话或任务状态；
 * - `approval`：需要人工确认才能执行；
 * - `core`：走核心层接口（训练与 Skill 库），语义与工作台工具不同。
 *
 * 这三类一律走单决策串行路径。
 */

/** 一轮里最多执行多少个并行只读调用。 */
export const assistantParallelLimits = {
  /** 宿主实际执行的批大小上限。 */
  batch: 6,
  /** 协议层允许的最大项数：超过它说明模型输出异常，直接拒绝这一轮。 */
  hardBatch: 24,
} as const;

/**
 * 一次决策里的一个工具调用。
 *
 * `input` 与单决策一样是「JSON 对象编码成的字符串」，
 * 这样每一项都能复用同一套参数校验与失败处理。
 */
export interface ParallelToolCall {
  action: string;
  input: string;
}

/**
 * 会话级与副作用级操作。
 *
 * 它们不改变项目数据，但会改变**会话本身**或**本机环境**的状态，
 * 与只读调用一起执行会让「这一轮到底发生了什么」无法解释，
 * 因此一律走单决策串行路径。
 *
 * - `execution.control` / `approval.respond`：改会话状态（暂停恢复、审批绑定）；
 * - `execution.plan` / `execution.objective`：写计划与长期目标；
 * - `tools.describe`：改写会话的已展开工具清单，并要求下一轮重新决策；
 * - `projects.select`：切换会话当前项目（会话状态）；
 * - `edits.open`：会打开本机 OpenFilm 编辑器（有可见副作用）。
 */
export const nonParallelAssistantActions = new Set([
  "execution.control",
  "approval.respond",
  "execution.plan",
  "execution.objective",
  "tools.describe",
  "projects.select",
  "edits.open",
]);

/** 工具的并行相关标记。 */
export interface ParallelToolMeta {
  mutates?: boolean;
  approval?: boolean;
  core?: boolean;
}

/**
 * 这个工具能不能与其它只读工具放进同一个并行批。
 *
 * 只读判定完全依赖工具契约，不依赖模型的自述，
 * 也不依赖调用参数：参数相关的判断（如 `projects.create` 的动态审批）
 * 由宿主侧用 `requiresApproval` 在校验之后再确认一次。
 */
export function isParallelAssistantAction(action: string, meta: ParallelToolMeta = {}): boolean {
  if (nonParallelAssistantActions.has(action)) return false;
  if (meta.mutates || meta.approval || meta.core) return false;
  return true;
}
