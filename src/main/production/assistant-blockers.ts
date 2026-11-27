/**
 * 手机路径上的桌面专属阻塞。
 *
 * 审计发现三个环节在微信里完全无法完成：
 * 1. NAS 挂载必须由访达完成（`core/library.ts` 的 mountedDirectory）。
 * 2. 影片源启用必须在桌面的影片检索源管理里完成（`movie-catalog.ts` 的 selectedMovieSources）。
 * 3. 影视模板的视觉验证必须配置工作台生图服务（`core/index.ts` 的 skills.try）。
 *
 * 这三件事在手机上不可能做，也就不该发明工具假装能做。
 *
 * 正确做法是：命中阻塞时用中文说清楚「缺什么、去桌面做什么」，
 * 而不是抛一个笼统错误让用户猜。
 *
 * ## 识别方式
 *
 * **主路径是按稳定错误码识别**，不是按中文文案：
 * 核心层在抛出时带上 `src/shared/desktop-blocker-codes.ts` 里的错误码，
 * 影片检索与影视模板视觉验证这两条不抛异常的路径则在返回值里带 `blockerCode`。
 * 任何人改写一句中文文案都不会再让手机端退回到笼统错误。
 */

import {DESKTOP_BLOCKER_CODES, errorCode, isDesktopBlockerCode} from "../../shared/desktop-blocker-codes";

/** 一个桌面专属阻塞。 */
export interface DesktopBlocker {
  /** 阻塞标识。 */
  id: string;
  /** 缺的是什么。 */
  missing: string;
  /** 用户必须在桌面做什么。 */
  desktopAction: string;
  /** 手机上仍然可以做什么（可选）。 */
  alternative?: string;
}

const nasBlocker = (detail?: string): DesktopBlocker => ({
  id: "nas-not-mounted",
  missing: "团队库（NAS）当前不可用：共享文件夹必须由访达挂载，手机无法代替访达连接。",
  desktopAction: "请在 Mac 上用访达重新连接 NAS 共享文件夹，并在工作台设置中重新选择该文件夹并测试读写；挂载好后这里就能继续备份与发布。",
  alternative: detail,
});

const movieSourceBlocker = (detail?: string): DesktopBlocker => ({
  id: "movie-source-disabled",
  missing: "没有已启用的影片源，检索不到任何真实影片。",
  desktopAction: "请在桌面工作台的「影片检索 → 源管理」中至少启用一个影片源；如果提示需要登录，也请在桌面完成登录。",
  alternative: detail,
});

const imageServiceBlocker = (detail?: string): DesktopBlocker => ({
  id: "image-service-not-ready",
  missing: "影视工作台的图片服务尚未配置，影视模板的训练视觉验证与试用无法完成。",
  desktopAction: "请在桌面工作台的设置中配置生图服务（地址、模型与密钥）；配置完成后本项目会自动继续。",
  alternative: detail,
});

/** 稳定错误码 → 桌面专属阻塞。 */
const blockersByCode: Record<string, (detail?: string) => DesktopBlocker> = {
  [DESKTOP_BLOCKER_CODES.nasLibrary]: nasBlocker,
  [DESKTOP_BLOCKER_CODES.movieSource]: movieSourceBlocker,
  [DESKTOP_BLOCKER_CODES.imageService]: imageServiceBlocker,
};

/**
 * 兼容旧路径的**窄**文案兜底。
 *
 * 这里只保留历史阻塞的原始文案关键词，用于两种情况：
 * 1. 旧版本写进缓存的失败结果（还没有错误码）；
 * 2. 第三方／透传路径抛出的、没有自己错误码的文案。
 *
 * 一旦所有核心调用点都带上错误码，这段兜底就可以删除；
 * 在此之前保留它是为了不让已发布版本的行为回退。
 */
const nasPatterns = /NAS 未挂载|共享文件夹不能是符号链接|请先在设置中选择 NAS 文件夹|团队库路径不存在|无法读取团队库|团队库标识不匹配|共享文件夹路径发生重定向|团队库路径不是文件夹|团队库目录发生重定向|NAS 连接发生变化/i;
const movieSourcePatterns = /没有已启用的影片源|影片服务需要登录|影片服务连接超时或不可访问|本地影片服务尚未安装|影片服务没有返回数据|影片服务返回格式无效|影片检索服务尚不可用|影片服务请求失败/i;
const imageServicePatterns = /影视工作台图片服务尚未准备好|工作台图片服务尚未准备好|图片服务尚未准备好|请先配置图片服务|影视工作台图片生成未完成/i;

/**
 * 按稳定错误码找桌面专属阻塞。
 *
 * 主路径：有码就看码，文案只作为「原始信息」附在说明后面。
 */
export function desktopBlockerFor(code: string | undefined, message?: string): DesktopBlocker | undefined {
  if (!code) return undefined;
  const build = blockersByCode[code];
  if (!build) return undefined;
  return build(message);
}

/**
 * 把一句话错误映射成桌面专属阻塞。
 *
 * 这是**兼容兜底**路径：只按已知阻塞文案识别。
 * 主路径请用 `desktopBlockerFor`，这样文案被改写也不会失效。
 */
export function desktopBlockerOf(message: string | undefined): DesktopBlocker | undefined {
  if (!message) return undefined;
  if (nasPatterns.test(message)) return nasBlocker(message);
  if (movieSourcePatterns.test(message)) return movieSourceBlocker(message);
  if (imageServicePatterns.test(message)) return imageServiceBlocker(message);
  return undefined;
}

/**
 * 从任意错误里找桌面专属阻塞。
 *
 * 先看错误码（主路径），错误码不认识时再退回文案识别（兼容兜底）。
 */
export function desktopBlockerOfError(error: unknown): DesktopBlocker | undefined {
  const code = errorCode(error);
  const message = error instanceof Error ? error.message : String(error);
  const byCode = desktopBlockerFor(code, message);
  if (byCode) return byCode;
  return desktopBlockerOf(message);
}

/** 在任意工具结果里递归找出所有字符串片段。 */
function stringsOf(value: unknown, seen = new Set<unknown>(), out: string[] = []): string[] {
  if (typeof value === "string") {out.push(value); return out;}
  if (!value || typeof value !== "object") return out;
  if (seen.has(value)) return out;
  seen.add(value);
  for (const entry of Object.values(value as Record<string, unknown>)) stringsOf(entry, seen, out);
  return out;
}

/**
 * 在任意工具结果里递归找出所有 `blockerCode` 字段及其所在对象的说明文案。
 *
 * 不抛异常的两条阻塞路径（影片检索返回 detail、影视模板视觉验证写进 result.md）
 * 把错误码放在返回值里，因此必须按字段名读，不能靠正则扫文案。
 */
function codedBlockersOf(value: unknown, seen = new Set<unknown>(), out: Array<{code: string; detail?: string}> = []): Array<{code: string; detail?: string}> {
  if (!value || typeof value !== "object") return out;
  if (seen.has(value)) return out;
  seen.add(value);
  const row = value as Record<string, unknown>;
  if (typeof row.blockerCode === "string" && row.blockerCode) {
    const detail = typeof row.detail === "string" ? row.detail : typeof row.text === "string" ? row.text : undefined;
    out.push({code: row.blockerCode, detail});
  }
  for (const entry of Object.values(row)) codedBlockersOf(entry, seen, out);
  return out;
}

/**
 * 在工具返回值里找出桌面专属阻塞。
 *
 * 影片检索与影视模板视觉验证会把失败写在返回值里而不是抛异常，
 * 只检查异常会让这两类阻塞继续以模糊文案出现在手机上。
 *
 * 这些返回值带 `blockerCode` 字段，因此这里先按码识别（主路径），
 * 再退回文案扫描（兼容兜底）。
 */
export function desktopBlockerIn(value: unknown): DesktopBlocker | undefined {
  for (const coded of codedBlockersOf(value)) {
    if (!isDesktopBlockerCode(coded.code)) continue;
    const blocker = desktopBlockerFor(coded.code, coded.detail);
    if (blocker) return blocker;
  }
  for (const text of stringsOf(value)) {
    const blocker = desktopBlockerOf(text);
    if (blocker) return blocker;
  }
  return undefined;
}

/**
 * 生成给用户看的中文说明。
 *
 * 手机上读这段话就应该知道：缺什么、去桌面做什么、现在还能做什么。
 */
export function blockerMessage(blocker: DesktopBlocker): string {
  return `${blocker.missing}\n${blocker.desktopAction}${blocker.alternative && blocker.alternative !== blocker.missing ? `\n（原始信息：${blocker.alternative}）` : ""}`;
}
