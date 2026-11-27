/**
 * 带稳定错误码的错误，以及桌面专属阻塞的错误码词汇表。
 *
 * 背景：桌面专属阻塞（NAS 未挂载、没有可用影片源、影视工作台生图服务未配置）
 * 过去只能靠**正则匹配中文报错文案**来识别。任何人改写一句文案，手机端就会
 * 悄悄退回到一句笼统的错误，用户只能自己猜缺什么。
 *
 * 这里给出与文案无关的稳定错误码。核心层（`src/main/core/*`、`src/main/movie-catalog.ts`）
 * 在抛出时带上这个码，生产层（`src/main/production/*`）按码识别，
 * 文案只作为给用户看的说明，不再承担识别职责。
 *
 * 放在 `src/shared/` 是为了让核心层与生产层都能引用，
 * 而核心层不允许反向依赖 `src/main/production/`（会造成模块环）。
 */

/** 一个带稳定错误码的错误。 */
export class CodedError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "CodedError";
    this.code = code;
    this.details = details;
  }
}

/** 抛出一个带稳定错误码的错误。 */
export function codedProblem(code: string, message: string, details: Record<string, unknown> = {}): never {
  throw new CodedError(code, message, details);
}

/** 断言条件成立，否则抛出带码错误。 */
export function ensureCoded(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new CodedError(code, message);
}

/**
 * 读取任意错误上的稳定错误码（没有则 undefined）。
 *
 * 只认两类来源：共享层的 `CodedError`（含其子类），
 * 以及已经是我们自己发出的桌面专属阻塞码。
 * 刻意**不**直接把任意对象上的 `code` 当成业务错误码——
 * Node 的文件系统错误本身就带 `code`（ENOENT、EACCES 等），
 * 那样会把系统 errno 混进工作台错误码里。
 */
export function errorCode(error: unknown): string | undefined {
  if (error instanceof CodedError) return error.code;
  const code = (error as {code?: unknown} | null | undefined)?.code;
  if (typeof code === "string" && DESKTOP_BLOCKER_CODE_LIST.includes(code)) return code;
  return undefined;
}

/**
 * 三类桌面专属阻塞的错误码。
 *
 * - `nasLibrary`：NAS／团队库当前不可用（未挂载、符号链接、路径不是文件夹、
 *   发生重定向、标识不匹配、连接变化、路径缺失或不可读）。
 * - `movieSource`：没有可用的影片源（没有启用任何源、服务需要登录、
 *   服务不可访问或超时、本地服务未安装、服务没有返回数据或格式无效、请求失败）。
 * - `imageService`：影视工作台的生图服务未配置（图片服务未准备好、
 *   请先配置图片服务、视觉验证未完成）。
 */
export const DESKTOP_BLOCKER_CODES = {
  nasLibrary: "DESKTOP_NAS_LIBRARY_UNAVAILABLE",
  movieSource: "DESKTOP_MOVIE_SOURCE_UNAVAILABLE",
  imageService: "DESKTOP_IMAGE_SERVICE_NOT_CONFIGURED",
} as const;

export type DesktopBlockerCode = typeof DESKTOP_BLOCKER_CODES[keyof typeof DESKTOP_BLOCKER_CODES];

/** 全部已知的桌面专属阻塞错误码。 */
export const DESKTOP_BLOCKER_CODE_LIST: readonly string[] = Object.values(DESKTOP_BLOCKER_CODES);

/** 判断一个错误码是否属于已知的桌面专属阻塞。 */
export function isDesktopBlockerCode(code: string | undefined): boolean {
  return Boolean(code && DESKTOP_BLOCKER_CODE_LIST.includes(code));
}
