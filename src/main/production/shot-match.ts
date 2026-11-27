import type { ProductionShot, ProductionTask } from "../../shared/production-types";
import { projectAspectRatio } from "../../shared/project-format";
// 纯类型环 T1（审计报告 §5.2.2）：import type 编译期擦除，无运行时边。
import type { ProductionRuntime } from "./contracts";
import { assetCandidate } from "./draft-core";

/**
 * 镜头输入匹配的叶子模块。
 *
 * 只依赖共享类型与 draft-core（同样是叶子），不 import 任何调用方，
 * 因此 queue.ts 与 automation.ts 可以共同依赖它而不会形成运行时循环依赖。
 */

export function shotInputSignature(shot: ProductionShot): string {
  return JSON.stringify([shot.prompt, shot.duration, shot.assetIds, shot.scriptSegment, shot.scene || "", shot.timeOfDay || "", shot.dialogue || "", shot.action || "", shot.cameraMovement || "", shot.continuity || "", shot.sourceFrameIds || []]);
}

export function taskMatchesShot(runtime: Pick<ProductionRuntime,'getProject'|'shotOf'|'assetOf'>, task: ProductionTask): boolean {
  const project = runtime.getProject(task.projectId);
  const shot = runtime.shotOf(project, task.targetId);
  const current = shot.assetIds.map((id) => assetCandidate(runtime.assetOf(project, id), project)?.id || "");
  return current.join("|") === task.inputRevisionIds.join("|") &&
    shot.prompt === task.sourcePrompt && shot.duration === task.sourceDuration &&
    (!task.sourceShotSignature || task.sourceShotSignature === shotInputSignature(shot)) &&
    (!task.sourceAspectRatio || task.sourceAspectRatio === projectAspectRatio(project)) &&
    (!project.formatVersionId || task.sourceFormatVersionId === project.formatVersionId) &&
    project.skillSnapshotPath === task.skillSnapshotPath &&
    project.assetMethodSnapshot?.hash === task.assetMethodHash;
}
