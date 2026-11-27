/**
 * 未保存修改的统一确认入口。
 * 渲染进程里多个面板都要在切换镜头、切换筛选前确认放弃修改，
 * 这里集中一处，保证文案一致且可以在无 DOM 环境下测试。
 */

/**
 * 各面板登记未保存状态时使用的键前缀。
 * 必须与 useDirty 的实际键名保持一致，否则范围判断会失效。
 */
export const dirtyScope = {
  script: "剧本",
  asset: "素材-",
  shot: "镜头-",
  edit: "剪辑",
  reference: "对标片段-",
  referenceFrame: "参考帧分析-",
  referenceNew: "新增对标资料",
  project: "新建项目",
  projectEdit: "编辑项目",
} as const;

export type DirtyScope = (typeof dirtyScope)[keyof typeof dirtyScope];

/**
 * 判断某个登记键是否属于指定范围。
 * 不传范围时视为匹配全部（用于"页面上是否有任何未保存修改"）。
 */
export function matchesDirtyScope(key: string, scope?: string): boolean {
  if (!scope) return true;
  return key.startsWith(scope);
}

/**
 * 判断给定登记键集合中是否存在属于指定范围的未保存修改。
 * 纯函数，便于在没有 DOM 的环境里测试。
 */
export function hasUnsavedInScope(
  keys: Iterable<string>,
  scope?: string,
): boolean {
  for (const key of keys) if (matchesDirtyScope(key, scope)) return true;
  return false;
}

/**
 * 判断给定登记键集合中是否存在属于指定范围之一的未保存修改。
 */
export function hasUnsavedInScopes(
  keys: Iterable<string>,
  scopes: readonly string[],
): boolean {
  for (const key of keys)
    if (scopes.some((scope) => matchesDirtyScope(key, scope))) return true;
  return false;
}

export function confirmSelectionChange(options: {
  hasUnsaved: boolean;
  message: string;
  confirm?: (message: string) => boolean;
}): boolean {
  if (!options.hasUnsaved) return true;
  const ask =
    options.confirm ??
    ((message: string) =>
      typeof window === "undefined" ? true : window.confirm(message));
  return ask(options.message);
}

/** 切换镜头 / 资产的统一提示文案。 */
export const shotSwitchMessage = "当前镜头有未保存修改，放弃修改并切换镜头？";
export const assetSwitchMessage = "当前资产有未保存修改，放弃修改并切换？";

/**
 * 筛选后仍保留当前选择；当前选择被筛掉时回落到第一项。
 * 纯函数，便于在没有 DOM 的环境里测试。
 */
export function resolveSelectionTarget<T extends { id: string }>(
  items: T[],
  currentId?: string,
): T | undefined {
  if (!items.length) return undefined;
  return items.find((item) => item.id === currentId) || items[0];
}

/**
 * 切换筛选或选择前统一走这里：目标不变时直接通过，
 * 目标改变且存在未保存修改时先确认，被拒绝时不改变任何状态。
 */
export function confirmSelectionTarget<T extends { id: string }>(options: {
  items: T[];
  currentId?: string;
  hasUnsaved: boolean;
  message: string;
  confirm?: (message: string) => boolean;
}): { confirmed: boolean; target?: T } {
  const target = resolveSelectionTarget(options.items, options.currentId);
  if (!target || target.id === options.currentId)
    return { confirmed: true, target };
  if (
    !confirmSelectionChange({
      hasUnsaved: options.hasUnsaved,
      message: options.message,
      confirm: options.confirm,
    })
  )
    return { confirmed: false, target: undefined };
  return { confirmed: true, target };
}

/**
 * 筛选变化后是否应继续保留当前选择。
 *
 * 当当前选中项被新筛选条件排除、但仍有未保存修改时，
 * 保留选择（并在列表中置顶显示"编辑中"），
 * 避免输入搜索词的每一个字符都弹出放弃修改确认，
 * 也避免未保存内容被静默丢弃。
 */
export function shouldKeepSelectionOnFilter(options: {
  stillVisible: boolean;
  hasUnsaved: boolean;
}): boolean {
  if (options.stillVisible) return true;
  return options.hasUnsaved;
}

/**
 * 当前被编辑的条目被筛选排除时，是否需要把它保留在列表首位。
 *
 * 只有"条目自身仍有未保存修改"时才保留；
 * 其他范围（例如剧本页）的未保存修改与这个条目无关，
 * 不应该让它一直占据列表首位。
 */
export function shouldPreserveEditingEntry(options: {
  hasEntry: boolean;
  stillVisible: boolean;
  entryDirty: boolean;
}): boolean {
  if (!options.hasEntry) return false;
  if (options.stillVisible) return false;
  return options.entryDirty;
}
