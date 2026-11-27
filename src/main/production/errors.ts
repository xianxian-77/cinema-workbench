import {CodedError, errorCode} from '../../shared/desktop-blocker-codes';

/**
 * 工作台层使用的结构化错误。
 *
 * 它与共享层的 `CodedError` 形状一致（`code` + `details`），
 * 区别只在于错误名与语义：生产层的错误会被写进助手历史、审批记录与用户回复。
 *
 * 关键点：`code` 必须一路保留到 `assistant-blockers.ts`。
 * 如果在 core → production 的边界上把 code 抹平成 `UNEXPECTED_ERROR`，
 * 手机端就再也分不清「这是桌面专属阻塞」还是「普通内部错误」。
 */
export class WorkbenchError extends CodedError {
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(code, message, details);
    this.name = "WorkbenchError";
  }
}

export function workbenchProblem(code: string, message: string, details: Record<string, unknown> = {}): never {
  throw new WorkbenchError(code, message, details);
}

export function workbenchFailure(error: unknown): Record<string, unknown> {
  if (error instanceof WorkbenchError) {
    return {
      code: error.code,
      message: error.message,
      details: error.details,
    };
  }
  // 核心层抛出的带码错误（例如 NAS 不可用、影片源不可用）也必须保留 code，
  // 否则它会被抹平成 UNEXPECTED_ERROR，助手与手机端就看不出真实原因。
  const code = errorCode(error);
  if (code) {
    return {
      code,
      message: error instanceof Error ? error.message : String(error),
      details: (error as {details?: unknown}).details && typeof (error as {details?: unknown}).details === "object"
        ? (error as {details: Record<string, unknown>}).details
        : {},
    };
  }
  return {
    code: "UNEXPECTED_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}
