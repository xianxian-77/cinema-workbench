import type {TestReport} from '../../shared/types';

/**
 * 训练任务里可以直接带进 prompt 的文本预算。
 *
 * 这些上限不是为了少给模型信息，而是为了**把重复注入改成按需读取**：
 * 完整原文仍然落在工作区文件里，模型随时可以读到；
 * prompt 里只保留第一轮真正需要的全文，或后续轮次真正需要的摘要。
 */

/** 完整训练目标在工作区里的固定文件名。 */
export const TRAINING_GOAL_FILE = 'training-goal.md';
export const TRAINING_REPORT_FILE = 'training-report.json';
/** 修订轮次与自动用例里允许直接带进 prompt 的目标摘要长度。 */
export const GOAL_EXCERPT_LIMIT = 1200;
/** 上一轮检查报告回灌进 prompt 的长度上限。 */
export const REPORT_FEEDBACK_LIMIT = 4000;
/** 评估阶段回灌单个用例实际输出的长度上限。 */
export const TRIAL_RESULT_LIMIT = 12000;

/** 取目标文本的前缀摘要；超出部分靠工作区里的全文补齐。 */
export function trainingGoalExcerpt(goal: string, limit = GOAL_EXCERPT_LIMIT): string {
  const text = typeof goal === 'string' ? goal.trim() : '';
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}…（摘要，完整原文见 ${TRAINING_GOAL_FILE}）`;
}

/** 完整训练目标的工作区文档；摘要之外的剧本事实靠它补齐。 */
export function trainingGoalDocument(goal: string): string {
  return [
    '# 训练目标与项目事实',
    '',
    `> 本文件是训练目标的完整原文。prompt 里只带摘要，需要完整剧本事实时读取本文件，不要凭摘要推断。`,
    '',
    goal,
    ''
  ].join('\n');
}

/**
 * 把上一轮检查报告压成可执行的失败清单。
 *
 * 原实现把整份报告 JSON 原样灌进下一轮 prompt：结构检查、每个用例的
 * 期望、结论全文都会重复出现，而模型真正需要的只有「哪几项没过 + 为什么」。
 */
export function compactReportFeedback(report: TestReport | undefined, limit = REPORT_FEEDBACK_LIMIT): string {
  if (!report) return '尚无试跑报告';
  const failed = report.cases.filter(item => !item.passed);
  const lines = [
    `第 ${report.round} 轮独立试跑结果：结构=${report.structure}，行为=${report.behavior}，用例通过 ${report.cases.length - failed.length}/${report.cases.length}。`,
    `完整报告与每项失败依据见 ${TRAINING_REPORT_FILE}，修订前读取；下列摘要不替代完整报告。`,
    ...(failed.length ? [`全部失败项：${failed.map((item,index)=>`${index+1}. ${item.name}`).join('；')}`] : [])
  ];
  if (report.summary) lines.push(`评估总结：${report.summary.slice(0, 800)}`);
  if (failed.length) {
    lines.push(`未通过项（必须逐项修复，不要重写无关内容）：\n${failed.map(item => `- ${item.name}：${trimMiddle(item.detail, 400, 200)}`).join('\n')}`);
  } else lines.push('全部用例通过。');
  const full = lines.join('\n');
  if (full.length <= limit) return full;
  // Keep the complete failure index even when detailed explanations need on-demand reading.
  const index = lines.slice(0, 3).join('\n');
  const notice = `\n详细依据摘要已截断；完整 ${failed.length} 项失败内容见 ${TRAINING_REPORT_FILE}。`;
  return index + '\n' + lines.slice(3).join('\n').slice(0, Math.max(0, limit - index.length - notice.length - 1)) + notice;
}

/** 截断时保留头尾，避免把结论理由（常在末尾）截掉。 */
export function trimMiddle(value: string, head: number, tail: number): string {
  const text = value.trim();
  if (text.length <= head + tail) return text;
  return `${text.slice(0, head)}…（中间省略）…${text.slice(-tail)}`;
}

/** 单个用例实际输出回灌前的截断，附上明确标记，避免被当成完整结果。 */
export function boundedTrialResult(result: string, limit = TRIAL_RESULT_LIMIT): string {
  const text = result.trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n…（实际输出已截断，仅显示前 ${limit} 字符；完整内容在本工作区结果文件中）`;
}
