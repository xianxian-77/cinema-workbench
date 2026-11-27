import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { ensure } from "../core/files";
import type { AssetRevision, ProductionAsset, ProductionProject, ProductionStage, ProductionTask } from "../../shared/production-types";
import type { ProductionRuntime } from "./contracts";
import type {Store} from '../core/store';
import { inspectProject } from "./assistant-audit";
import { matchesTimelineSignature, validateTimeline } from "./timeline-validation";
import { mediaContentHash } from "./media-validation";
import { probeMedia } from "./media-probe";
import { taskMatchesShot } from "./shot-match";
import {projectSkillApplicationInstructions, projectSkillBinding} from "./skill-context";
import {stripPromptNegative, withOriginalityBoundary} from "./asset-method";
import {frameCreativeReferenceSnapshots} from '../../shared/frame-references';
import { currentOpenFilmSignature, readOpenFilm } from "./openfilm";
import { workbenchProblem } from "./errors";
import type {OpenFilmPort} from './editing-ports';
import {
  assetCandidate,
  automationPolicy,
  draftMode,
  draftProjection,
  draftSignature,
  effectiveGate,
  hasDraftCheckpoint,
  policyHash,
} from "./draft-core";

/**
 * 自动草稿编排层。
 *
 * 纯逻辑（策略、签名、检查点、闸门、投影、提交额度）已经下沉到叶子模块 `draft-core.ts`；
 * 镜头匹配在叶子模块 `shot-match.ts`。
 * 这里只负责编排「检查 → 检查点 → 验收」流程，依赖方向保持单向：
 *   automation.ts → draft-core.ts / shot-match.ts / assistant-audit.ts / openfilm.ts / timeline-validation.ts
 * 反向没有任何模块 import automation.ts 的函数值（除 types 之外），因此不存在运行时循环依赖。
 */

// 兼容旧导入路径：既有调用方与测试仍从 './automation' 取得这些纯函数。
export {
  assetCandidate,
  automationPolicy,
  defaultAutomationPolicy,
  draftMode,
  draftProjection,
  draftSignature,
  effectiveGate,
  freezeAutomation,
  hasDraftCheckpoint,
  policyHash,
  reserveSubmission,
  type DraftAsset,
  type DraftSignatureProject,
} from "./draft-core";

export async function projectExportReady(runtime: OpenFilmPort & Pick<ProductionRuntime,'getTask'>, project: ProductionProject, taskId: string | undefined): Promise<boolean> {
  try {
    const task = taskId ? runtime.getTask(taskId) : undefined;
    if (!task || task.projectId !== project.id || task.kind !== "export" || task.status !== "completed" || !task.filePath || !project.frame&&project.shots.some((shot) => shot.stale)) return false;
    const film = project.openFilm ? await readOpenFilm(runtime, project) : undefined;
    if (film && (!film.exists || film.issues.some((issue) => issue.severity === "error"))) return false;
    if (film ? task.exportSignature !== currentOpenFilmSignature(film) : !matchesTimelineSignature(draftProjection(runtime, project), task.exportSignature)) return false;
    const located = await runtime.resolveAsset(project.id, task.filePath);
    const stat = await fs.stat(located.filename);
    if (!stat.isFile() || stat.size === 0) return false;
    const signal = AbortSignal.timeout(30000);
    const hash = task.mediaValidation?.hash;
    if (hash) {
      if (await mediaContentHash(located.filename, signal) !== hash) return false;
    } else {
      const metadata = await probeMedia(runtime.options.ffprobe, located.filename, signal);
      if (!metadata.streams?.some(stream => stream.codec_type === "video" && Number(stream.width) > 0 && Number(stream.height) > 0)) return false;
    }
    const after = await fs.stat(located.filename);
    return after.dev === stat.dev && after.ino === stat.ino && after.size === stat.size
      && after.mtimeMs === stat.mtimeMs && after.ctimeMs === stat.ctimeMs;
  } catch { return false; }
}

export type DraftExportReadPort = OpenFilmPort & Pick<ProductionRuntime, 'getTask' | 'assetOf' | 'shotOf'>;
export type DraftWritePort = DraftExportReadPort & Pick<ProductionRuntime,'saveProject'|'timestamp'> & {
  store:Pick<Store,'put'|'transaction'>;
};

export async function draftExportReady(runtime: DraftExportReadPort, project: ProductionProject): Promise<boolean> {
  if (!draftMode(project) || !["script", "assets", "shots", "video"].every((stage) => hasDraftCheckpoint(project, stage as ProductionStage))) return false;
  try {
    if (!draftVideosReady(runtime, project)) return false;
    return await projectExportReady(runtime, project, project.draftExportTaskId);
  } catch { return false; }
}

function draftVideoReviewSignature(project:ProductionProject,task:ProductionTask):string {
  return createHash('sha256').update(JSON.stringify([draftSignature(project,'shots'),policyHash(automationPolicy(project.automationPolicy)),task.id,task.filePath,task.inputRevisionIds,task.sourcePrompt,task.sourceShotSignature,task.sourceDuration,task.sourceAspectRatio,task.sourceRequiresAudio,task.skillSnapshotPath,task.assetMethodHash])).digest('hex');
}

function draftVideosReady(runtime: DraftExportReadPort, project: ProductionProject): boolean {
  return project.shots.length > 0 && project.shots.every((shot) => {
    if (!shot.draftTaskId || shot.stale) return false;
    const task = runtime.getTask(shot.draftTaskId);
    const review = runtime.store.get<{signature:string}>("assistant-draft-video-check", `${project.id}:${shot.id}`);
    return Boolean(task && task.projectId === project.id && task.targetId === shot.id && task.kind === "video" && task.status === "completed" && task.filePath && taskMatchesShot(runtime, task) && review?.signature === draftVideoReviewSignature(project,task));
  });
}

export function draftAuditSignature(runtime: Pick<ProductionRuntime, 'assetOf' | 'getTask'>, project: ProductionProject, stage: ProductionStage, input: Record<string, unknown>) {
  const revision = stage === "assets" && input.targetId ? runtime.assetOf(project, input.targetId).revisions.find((item) => item.id === input.revisionId) : undefined;
  const task = stage === "video" && input.taskId ? runtime.getTask(input.taskId) : undefined;
  return createHash("sha256").update(JSON.stringify([draftSignature(project, stage), policyHash(automationPolicy(project.automationPolicy)), revision, task && [task.id, task.filePath, task.inputRevisionIds, task.sourcePrompt, task.sourceShotSignature, task.sourceDuration, task.sourceAspectRatio, task.skillSnapshotPath, task.assetMethodHash]])).digest("hex");
}

/** The adapter prompt may be rewritten by Skill application; compare its recorded inputs instead. */
async function assertDraftAssetSource(runtime: Pick<DraftWritePort,'projectRoot'|'resolveAsset'|'store'>, project: ProductionProject, asset: ProductionAsset, revision: AssetRevision) {
  const tasks = runtime.store.list<ProductionTask>('task').filter(task => task.kind === 'image' && task.projectId === project.id && task.targetId === asset.id && task.filePath === revision.imagePath);
  const task = tasks.find(item => item.status === 'completed');
  if (!task) {
    // Preserve explicit local uploads and pre-task unbound records; bound generated images require provenance.
    ensure(!tasks.length && !project.skillSnapshotPath && stripPromptNegative(revision.prompt) === stripPromptNegative(asset.prompt), '资产候选缺少当前生成来源，请重新生成');
    return;
  }
  const source = task.sourcePrompt ?? task.skillApplication?.basePrompt;
  ensure(stripPromptNegative(task.prompt) === stripPromptNegative(revision.prompt) && (source === stripPromptNegative(asset.prompt) || !task.sourcePrompt && source === withOriginalityBoundary(stripPromptNegative(asset.prompt), asset.kind)), '资产候选的原始要求已变化，请重新生成');
  ensure(task.automation?.draft && task.automation.policyHash === policyHash(automationPolicy(project.automationPolicy)) && task.assetMethodHash === project.assetMethodSnapshot?.hash, '资产候选的制作策略或方法已变化，请重新生成');
  const application = task.skillApplication;
  ensure(application && application.projectId === project.id && application.binding === projectSkillBinding(project), '资产候选的项目风格已变化，请重新生成');
  if (project.skillSnapshotPath) {
    ensure(application.status === 'applied' && application.skillId === project.skillId && application.skillVersion === project.skillVersion && application.skillHash === project.skillHash && task.skillSnapshotPath === project.skillSnapshotPath, '资产候选使用的 Skill 版本已变化，请重新生成');
    const rules = await projectSkillApplicationInstructions(runtime, project, asset.kind);
    ensure(application.rulesHash === createHash('sha256').update(rules).digest('hex'), '资产候选使用的 Skill 规则已变化，请重新生成');
  } else ensure(application.status === 'unbound', '资产候选使用了旧 Skill，请重新生成');
  ensure(JSON.stringify(task.sourceFrameIds || []) === JSON.stringify(asset.sourceFrameIds || []), '资产候选的参考证据已变化，请重新生成');
  const inputs = task.inputRevisionIds.map(id => {
    const owner = project.assets.find(item => item.revisions.some(value => value.id === id));
    const version = owner?.revisions.find(value => value.id === id);
    ensure(owner && version, '资产候选的参考版本已移除，请重新生成');
    if (owner.id !== asset.id){
      const pinned=project.frame?.assetReferences?.[asset.id]?.assetRevisionIds?.[owner.id];
      ensure((pinned||assetCandidate(owner, project)?.id) === id, '资产候选的参考版本已变化，请重新生成');
    }
    return {owner, version};
  });
  const expectedReferences = new Set([...(asset.parentAssetId ? [asset.parentAssetId] : []), ...(project.frame?.assetReferences?.[asset.id]?.assetIds || [])]);
  const actualReferences = new Set(inputs.filter(item => item.owner.id !== asset.id).map(item => item.owner.id));
  ensure(expectedReferences.size === actualReferences.size && [...expectedReferences].every(id => actualReferences.has(id)), '资产候选的参考关系已变化，请重新生成');
  const expectedCreativeReferences=new Set(project.frame?.assetReferences?.[asset.id]?.creativeReferenceIds||[]);
  const actualCreativeReferences=new Set(task.inputCreativeReferenceIds||[]);
  ensure(expectedCreativeReferences.size===actualCreativeReferences.size&&[...expectedCreativeReferences].every(id=>actualCreativeReferences.has(id)),'资产候选的上传参考图已变化，请重新生成');
  if(task.inputCreativeReferenceSnapshots!==undefined)ensure(JSON.stringify(task.inputCreativeReferenceSnapshots)===JSON.stringify(frameCreativeReferenceSnapshots(project,task.inputCreativeReferencePoolIds??task.inputCreativeReferenceIds??[])),'资产候选的上传参考用途或内容已变化，请按当前参考重新生成');
  if(task.inputReferenceNotes!==undefined)ensure(task.inputReferenceNotes===(project.frame?.assetReferences?.[asset.id]?.notes||''),'资产候选的参考要求已变化，请重新生成');
  const creativePaths=(project.frame?.creativeReferences||[]).filter(reference=>expectedCreativeReferences.has(reference.id)).map(reference=>reference.imagePath);
  const paths = new Set(task.inputImagePaths || []), expectedPaths = new Set([...inputs.map(item => item.version.imagePath),...creativePaths]);
  ensure(paths.size === expectedPaths.size && [...expectedPaths].every(filename => paths.has(filename)), '资产候选缺少完整的参考输入记录，请重新生成');
  return task;
}

export async function checkpointDraft(runtime: DraftWritePort, input: Record<string, unknown>) {
  let project = runtime.getProject(input.projectId);
  ensure(draftMode(project), "请先由用户开启自动草稿策略");
  const stage = String(input.stage) as ProductionStage;
  ensure(["script", "assets", "shots", "video"].includes(stage), "草稿检查点阶段无效");
  ensure(typeof input.assessment === "string" && input.assessment.trim().length >= 8, "请先检查实际产物并记录具体自检结论");
  const hash = policyHash(project.automationPolicy!);
  const priorAudit = runtime.store.get<{ signature?: string; revisionId?: string; taskId?: string; images: number; issues: Array<{ severity: string }> }>("assistant-draft-audit", `${project.id}:${stage}:${input.targetId || "all"}`);
  if (!priorAudit || priorAudit.issues.some((issue) => issue.severity === "error")) workbenchProblem(
    "DRAFT_INSPECTION_REQUIRED",
    "请先通过 products.inspect 查看当前实际产物并处理自检错误",
    {projectId: project.id, stage},
  );
  if (priorAudit.signature !== draftAuditSignature(runtime, project, stage, input)) workbenchProblem(
    "DRAFT_INSPECTION_STALE",
    "自检对应的内容或策略已变化，请重新查看当前实际产物",
    {projectId: project.id, stage},
  );
  if ((stage === "assets" || stage === "video") && !(priorAudit.images > 0 && (stage === "assets" ? priorAudit.revisionId === input.revisionId : priorAudit.taskId === input.taskId))) workbenchProblem(
    "DRAFT_VISUAL_SAMPLE_REQUIRED",
    "自检未包含当前候选的实际图片或视频采样，请先查看",
    {projectId: project.id, stage, targetId: input.targetId || null},
  );
  if (stage === "assets") {
    const asset = runtime.assetOf(project, input.targetId);
    const revision = asset.revisions.find((item) => item.id === input.revisionId);
    ensure(revision, "资产候选缺失，请重新生成");
    await assertDraftAssetSource(runtime, project, asset, revision);
    const before = JSON.stringify([draftSignature(project, "assets"), projectSkillBinding(project), asset.revisions]);
    const audit = await inspectProject(runtime, project, "assets", asset.id, { revisionId: revision.id, expectedOutput: true });
    ensure(!audit.value.issues.some((issue) => issue.severity === "error"), "资产结构检查未通过，请先修复");
    project = runtime.getProject(project.id);
    let current = runtime.assetOf(project, asset.id);
    ensure(JSON.stringify([draftSignature(project, "assets"), projectSkillBinding(project), current.revisions]) === before, "检查期间资产版本或策略已变化");
    const sourceTask = await assertDraftAssetSource(runtime, project, current, revision);
    // Reading rule files yields: never save the pre-read project over a concurrent edit.
    project = runtime.getProject(project.id);
    current = runtime.assetOf(project, asset.id);
    ensure(JSON.stringify([draftSignature(project, "assets"), projectSkillBinding(project), current.revisions]) === before, "检查期间资产版本或策略已变化");
    ensure(!sourceTask || JSON.stringify(runtime.store.get<ProductionTask>("task", sourceTask.id)) === JSON.stringify(sourceTask), "检查期间生成来源已变化，请重新检查");
    current.draftRevisionId = revision.id;
  } else if (stage === "video") {
    const shot = runtime.shotOf(project, input.targetId);
    const task = runtime.getTask(input.taskId);
    ensure(task.projectId === project.id && task.targetId === shot.id && task.status === "completed" && task.filePath && task.automation?.draft && task.automation.policyHash === hash, "视频不是当前策略下已完成草稿任务");
    ensure(!shot.stale && taskMatchesShot(runtime, task), "草稿视频的上游内容已变化，请重新生成并检查");
    const before = draftSignature(project, "shots");
    const audit = await inspectProject(runtime, project, "video", shot.id, { taskId: task.id, expectedOutput: true });
    ensure(!audit.value.issues.some((issue) => issue.severity === "error"), "视频结构检查未通过，请先修复");
    project = runtime.getProject(project.id);
    ensure(draftSignature(project, "shots") === before && policyHash(project.automationPolicy!) === hash, "检查期间镜头或策略已变化");
    ensure(!runtime.shotOf(project, shot.id).stale && taskMatchesShot(runtime, runtime.getTask(task.id)), "检查期间视频来源已变化");
    runtime.shotOf(project, shot.id).draftTaskId = task.id;
    runtime.store.put("assistant-draft-video-check", `${project.id}:${shot.id}`, {projectId: project.id, taskId: task.id, signature: draftVideoReviewSignature(project,task), checkedAt: runtime.timestamp()});
  } else {
    ensure(project.script.trim(), "缺少剧本正文");
    if (stage === "shots") ensure(effectiveGate(project, "assets") && project.shots.length && project.shots.every((shot) => shot.prompt.trim() && shot.duration >= 4 && shot.duration <= 30 && shot.assetIds.length && shot.assetIds.every((id) => project.assets.some((asset) => asset.id === id))), "分镜脚本缺少有效时长、提示词或资产引用");
  }
  const allReady = stage === "assets" ? project.assets.length && project.assets.every((asset) => assetCandidate(asset, project))
    : stage === "video" ? draftVideosReady(runtime, project) : true;
  if (allReady) project.draftCheckpoints = { ...project.draftCheckpoints, [stage]: { signature: draftSignature(project, stage), policyHash: hash, checkedAt: runtime.timestamp(), assessment: String(input.assessment).slice(0, 4000) } };
  return runtime.saveProject(project);
}

export async function acceptDraft(runtime: DraftWritePort, projectId: unknown) {
  let project = runtime.getProject(projectId);
  if (!(draftMode(project) && ["script", "assets", "shots", "video"].every((stage) => hasDraftCheckpoint(project, stage as ProductionStage)))) workbenchProblem(
    "DRAFT_CHECKPOINTS_NOT_READY",
    "草稿检查点缺失或已过期，请先完成检查",
    {projectId: project.id, checkpoints: Object.keys(project.draftCheckpoints || {})},
  );
  ensure(draftVideosReady(runtime, project), "草稿视频的上游内容已变化或当前任务不可用，不能验收");
  const projection = draftProjection(runtime, project);
  const film = project.openFilm ? await readOpenFilm(runtime, project) : undefined;
  if (film) ensure(film.exists && !film.issues.some((issue) => issue.severity === "error"), "剪辑工程检查未通过，请先修复后再验收");
  const task = project.draftExportTaskId ? runtime.getTask(project.draftExportTaskId) : undefined;
  if (!(task?.status === "completed" && task.filePath && (film ? task.exportSignature === currentOpenFilmSignature(film) : matchesTimelineSignature(projection, task.exportSignature)))) workbenchProblem(
    "DRAFT_EXPORT_NOT_READY",
    "尚未成功导出当前草稿，请先导出并查看",
    {projectId: project.id, taskId: task?.id || null, taskStatus: task?.status || null},
  );
  ensure(await projectExportReady(runtime, project, task.id), "草稿成片文件缺失、越界或已过期，请重新导出后再验收");
  const before = JSON.stringify(project);
  const audit = await inspectProject(runtime, projection, "all");
  ensure(!audit.value.issues.some((issue) => issue.severity === "error"), "草稿实际产物检查未通过，未采用");
  if (!film) {
    const validation = await validateTimeline(runtime, projection);
    ensure(validation.valid, validation.issues.map((issue) => issue.message).join("；"));
  }
  project = runtime.getProject(project.id);
  ensure(JSON.stringify(project) === before, "验收期间草稿已变化，请重新查看当前版本");
  runtime.store.transaction(() => {
    for (const asset of project.assets) asset.adoptedRevisionId = assetCandidate(asset, project)?.id;
    for (const shot of project.shots) {
      const selected = projection.shots.find((item) => item.id === shot.id)!;
      shot.adoptedTaskId = selected.adoptedTaskId;
      shot.videoPath = selected.videoPath;
      shot.stale = false;
    }
    project.timeline = project.draftTimeline || [];
    project.lastExportTaskId = project.draftExportTaskId;
    runtime.store.put("project", project.id, project);
  });
  return runtime.saveProject(project);
}
