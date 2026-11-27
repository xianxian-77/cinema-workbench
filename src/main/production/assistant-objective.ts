import type { Session } from "./assistant-types";

/**
 * 会话目标的唯一写入口。
 *
 * 历史上 `session.goal`、`session.execution.objective` 与 `execution.plan`
 * 三处各自表达「现在要做什么」，其中 `save()` 还会在每次持久化时
 * 自动把 goal 写回 execution 并把 revision 加一。
 *
 * 后果是：任何模块都无法安全地「只写不修」，
 * 一个目标改动会同时改写三处，revision 也在保存路径里被动变化。
 *
 * 现在目标只有两个明确角色：
 * - `session.goal`：长期目标（用户最终要的东西）；
 * - `session.execution.objective`：当前执行目标（这一轮要完成的）。
 *
 * 两者只在少数几个明确节点上被修改，且都通过这里统一写，
 * revision 的自增也只发生在这里，不再藏在保存路径里。
 */
export interface SessionObjectiveUpdate {
  /** 新的目标文本。 */
  objective: string;
  /**
   * 是否让 revision 自增。
   * 新建执行目标、或用户明确改写长期目标时为 true；
   * 只是补齐缺失的执行目标时为 false。
   */
  bumpRevision?: boolean;
  /**
   * 已提交本轮要求时保留现有执行目标文本，只更新长期目标。
   * 这保持了既有语义：用户改口说的是长期目标，本轮已核对的执行目标不变。
   */
  keepExecutionObjective?: boolean;
}

/** 统一的写入函数：唯一会修改 goal / execution.objective / revision 的地方。 */
export function applySessionObjective(session: Session, update: SessionObjectiveUpdate): Session["execution"] {
  const objective = update.objective.trim();
  const previous = session.execution;
  if (!objective && previous) return previous;
  const keepsExecution = update.keepExecutionObjective === true && Boolean(previous?.objective);
  session.goal = objective;
  // 本轮要求已提交时：长期目标改写，但执行目标与 revision 都不动。
  // 否则：执行目标与长期目标同步，revision 自增。
  const bump = update.bumpRevision === false || keepsExecution ? 0 : 1;
  session.execution = {
    objective: keepsExecution ? previous!.objective : objective,
    revision: (previous?.revision || 0) + bump,
    needsReplan: true,
    steps: [],
    operations: previous?.operations || [],
  };
  return session.execution;
}

/**
 * 补齐缺失的执行目标（老会话或切换项目后的恢复态）。
 *
 * 以前这段逻辑藏在 `save()` 里：只要 goal 与 execution.objective 不一致，
 * 保存时就会自动改写 execution 并把 revision 加一，
 * 于是「保存」这个动作本身带上了语义副作用。
 * 现在补齐只发生在这里，且不会改动已有 revision。
 */
export function ensureExecutionObjective(session: Session): boolean {
  if (!session.goal || session.execution) return false;
  session.execution = {
    objective: session.goal,
    revision: 1,
    needsReplan: true,
    steps: [],
    operations: [],
  };
  return true;
}
