import type { ProductionProject, ProductionTask } from "../../shared/production-types";
import {needsTaskResolution} from '../../shared/task-state';

/**
 * 已有任务或素材时，普通编辑入口须转至显式画幅版本入口。
 *
 * 这条判定过去分散在两处、各写一遍：
 *   - `workbench-state.ts` 的 `formatLocked`（项目列表摘要用，决定是否禁用画幅选择框）
 *   - `handlers/project.ts` 的 `projects.update` 校验（真正改画幅前用）
 * 两边口径很容易漂移（曾经出现「摘要说没锁、后端却拒绝」这类不一致）。
 * 这里抽出单一判定入口，两处共同调用。
 */

/** 项目中「图片类素材」的统一口径。 */
export interface AspectLockMaterial {
  /** 资产图片版本总数（生成或用户上传的项目素材图，与项目画幅直接绑定）。 */
  assetRevisions: number;
  /** 已取得实际图片的参考帧数量（来源影片证据帧）。 */
  referenceFrames: number;
}

/** 画幅被锁定时的统一拒绝原因。 */
export const aspectLockedMessage = "已有生成任务或素材，请通过「画幅版本」创建新版本；旧素材与历史会保留";

export function formatTaskRequiresVersion(task: Pick<ProductionTask,'kind'|'status'|'submissionState'|'remoteResolution'|'remoteId'|'queuePaused'>):boolean {
  return ['queued','running','pending','completed'].includes(task.status)||needsTaskResolution(task);
}

/**
 * 从完整项目（含分集共享字段）计算图片类素材口径。
 *
 * 资产与参考帧都是**分集共享**字段，读取分集项目时由 `episodes.ts` 合并进来，
 * 因此这里对根项目和分集都适用。
 */
export function projectAspectMaterial(
  project: Pick<ProductionProject, "assets" | "referenceFrames">,
): AspectLockMaterial {
  return {
    assetRevisions: (project.assets || []).reduce(
      (total, asset) => total + (asset.revisions?.length || 0),
      0,
    ),
    referenceFrames: (project.referenceFrames || []).filter(
      (frame) => frame.status === "ready" && Boolean(frame.imagePath),
    ).length,
  };
}

/** 是否已存在图片类素材。 */
export function hasAspectLockMaterial(material: AspectLockMaterial): boolean {
  return material.assetRevisions > 0 || material.referenceFrames > 0;
}

/**
 * 是否需要创建画幅版本：组内存在相关任务、已产出视频，或任一图片类素材。
 *
 * 这是唯一的判定入口：项目列表摘要与实际改画幅共用，避免两处口径漂移。
 */
export function projectFormatLocked(state: {
  material: AspectLockMaterial;
  hasTasks: boolean;
  hasVideos: boolean;
}): boolean {
  return state.hasTasks || state.hasVideos || hasAspectLockMaterial(state.material);
}
