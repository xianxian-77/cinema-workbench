export const AUTOMATION_SUBMISSION_LIMIT = 1_000_000;
export const AUTOMATION_RETRY_LIMIT = 100;

export interface FrameAutomationBudget {
  maxSubmissions: number;
  maxModelCalls: number;
  maxRetries: number;
  projectMaxSubmissions: number;
}

export interface FrameAutomationBudgetUpdate extends FrameAutomationBudget {
  runId: string;
}

export function validateFrameAutomationBudget(current: FrameAutomationBudget, requested: FrameAutomationBudget): void {
  const fields = ['maxSubmissions', 'maxModelCalls', 'maxRetries', 'projectMaxSubmissions'] as const;
  const labels = {maxSubmissions: '本轮提交', maxModelCalls: '本轮文字调用', maxRetries: '每项重试与修复', projectMaxSubmissions: '项目累计提交'};
  for (const field of fields) {
    const minimum = field === 'maxRetries' ? 0 : 1;
    const maximum = field === 'maxRetries' ? AUTOMATION_RETRY_LIMIT : AUTOMATION_SUBMISSION_LIMIT;
    if (!Number.isSafeInteger(requested[field]) || requested[field] < minimum || requested[field] > maximum) throw new Error(`${labels[field]}总额度须为 ${minimum}–${maximum} 的整数`);
    if (requested[field] < current[field]) throw new Error(`${labels[field]}总额度不能降低；已用次数保留`);
  }
  if (!fields.some(field => requested[field] > current[field])) throw new Error('请至少追加一项额度；无需追加时直接继续原任务');
}
