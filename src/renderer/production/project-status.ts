import type { ProductionAsset, ProductionProject, ProductionShot, ProductionStage, ProductionTask } from "../../shared/production-types";
import { needsTaskResolution } from '../../shared/task-state';

export const draftStageReady = (project: ProductionProject, stage: ProductionStage) => project.automationPolicy?.mode === "draft-auto" && project.draftReadyStages?.includes(stage) === true;
export const stageContentReady = (project: ProductionProject, stage: ProductionStage) => {
  if (stage === 'script') return Boolean(project.script.trim());
  if (stage === 'assets') {
    const referenced = new Set(project.shots.flatMap(shot => shot.assetIds));
    return !referenced.size ? project.shots.length > 0 : [...referenced].every(id => Boolean(project.assets.find(asset => asset.id === id)?.adoptedRevisionId));
  }
  if (stage === 'shots') return project.shots.length > 0;
  if (stage === 'video') return project.shots.length > 0 && project.shots.every(shot => Boolean(shot.videoPath && shot.adoptedTaskId && !shot.stale));
  return Boolean(project.lastExportTaskId);
};
export const stageReady = (project: ProductionProject, stage: ProductionStage) => stageContentReady(project, stage) || draftStageReady(project, stage);
export const assetReady = (project: ProductionProject, asset: ProductionAsset) => Boolean(asset.adoptedRevisionId || (project.automationPolicy?.mode === "draft-auto" && asset.draftRevisionId && asset.revisions.some((revision) => revision.id === asset.draftRevisionId)));
export function hasReadyFrameVideo(project: ProductionProject, tasks: ProductionTask[]): boolean {
  const program = project.frame?.programs.find(item => item.id === project.frame?.selectedProgramId);
  return Boolean(program?.segments.some(segment => {
    const task = tasks.find(item => item.id === segment.adoptedTaskId && item.projectId === project.id && item.kind === "video" && item.targetId === segment.id);
    return task?.status === "completed" && Boolean(task.filePath);
  }));
}
export function shotVideoPath(project: ProductionProject, shot: ProductionShot, tasks: ProductionTask[]) {
  if (shot.stale) return undefined;
  if (project.automationPolicy?.mode === "draft-auto" && shot.draftTaskId) {
    const draft = tasks.find((task) => task.id === shot.draftTaskId && task.projectId === project.id && task.targetId === shot.id && task.kind === "video" && task.status === "completed");
    if (draft?.filePath) return draft.filePath;
  }
  return shot.videoPath;
}

export type ShotStatus = "blocked" | "pending" | "active" | "unknown" | "ready" | "draft" | "stale" | "failed" | "review" | "paused";
export const shotStatusLabels: Record<ShotStatus, string> = {
  blocked: "缺少资产", pending: "待生成", active: "生成中", unknown: "结果待核对", ready: "已采用", draft: "草稿待验收", stale: "需要更新", failed: "生成失败", review: "待采用", paused: "已暂停",
};

export function shotVideoCandidate(project: ProductionProject, shot: ProductionShot, tasks: ProductionTask[]) {
  const members = tasks.filter(task => task.projectId === project.id && task.kind === 'video' && task.targetId === shot.id);
  const adopted = members.find(task => task.id === shot.adoptedTaskId);
  return members.filter(task => task.status === 'completed' && task.filePath && task.id !== shot.adoptedTaskId && task.filePath !== shot.videoPath && (!adopted || task.createdAt >= adopted.createdAt))
    .sort((first, second) => second.createdAt.localeCompare(first.createdAt) || second.id.localeCompare(first.id))[0];
}

export type VideoShotFilter = 'all' | 'pending' | 'active' | 'attention' | 'review' | 'ready' | 'blocked';
export function videoShotGroup(project: ProductionProject, shot: ProductionShot, tasks: ProductionTask[]): Exclude<VideoShotFilter, 'all'> {
  const status = shotStatus(project, shot, tasks);
  if (['unknown', 'failed', 'stale', 'paused'].includes(status)) return 'attention';
  if (status === 'active') return 'active';
  if (status === 'draft' || status === 'review') return 'review';
  if (status === 'ready') return 'ready';
  if (status === 'blocked') return 'blocked';
  return 'pending';
}

export function shotStatus(project: ProductionProject, shot: ProductionShot, tasks: ProductionTask[]): ShotStatus {
  tasks = tasks.filter((task) => task.projectId === project.id && task.kind === "video" && task.targetId === shot.id);
  if (tasks.some(needsTaskResolution)) return "unknown";
  if (tasks.some((task) => !task.queuePaused && ["queued", "running", "pending"].includes(task.status))) return "active";
  if (tasks.some((task) => task.queuePaused && ["queued", "running", "pending"].includes(task.status))) return 'paused';
  const latest = [...tasks].sort((first, second) => second.createdAt.localeCompare(first.createdAt) || second.id.localeCompare(first.id))[0];
  if (latest?.status === 'failed') return 'failed';
  if (project.automationPolicy?.mode === "draft-auto" && shot.draftTaskId && shotVideoPath(project, shot, tasks) && tasks.some((task) => task.id === shot.draftTaskId && task.status === "completed")) return shot.adoptedTaskId === shot.draftTaskId ? "ready" : "draft";
  if (shotVideoCandidate(project, shot, tasks)) return 'review';
  if (shot.stale) return "stale";
  if (shot.videoPath) return "ready";
  if (!shot.assetIds.length || shot.assetIds.some((id) => { const asset = project.assets.find((asset) => asset.id === id); return !asset || !assetReady(project, asset); })) return "blocked";
  return "pending";
}
export function nextStage(project: ProductionProject): number {
  if (!project.script.trim()) return 0;
  if (!project.assets.length || project.assets.some((asset) => !assetReady(project, asset))) return 1;
  if (!project.shots.length || !stageReady(project, "shots")) return 2;
  if (!stageReady(project, "video") || project.shots.some((shot) => shot.stale || (!shot.videoPath && !draftStageReady(project, "video")))) return 3;
  return 4;
}
export function projectBlockers(project: ProductionProject, tasks: ProductionTask[]) {
  const blockers: Array<{ label: string; detail: string; stage: number; reference?: boolean }> = [];
  if (!project.script.trim()) blockers.push({ label: "补充剧本", detail: "写下故事或导入已有剧本。", stage: 0 });
  const missing = project.assets.filter((asset) => !assetReady(project, asset));
  if (!project.assets.length && project.script.trim()) blockers.push({ label: "整理角色与场景", detail: "从剧本提取需要准备的资产。", stage: 0 });
  if (missing.length) blockers.push({ label: `${missing.length} 个资产待采用`, detail: missing.slice(0, 3).map((asset) => asset.name).join("、"), stage: 1 });
  if (!project.skillId) blockers.push({ label: "加载项目风格", detail: "选择复核过的风格，冻结本次制作依据。", stage: 0, reference: true });
  const stale = project.shots.filter((shot) => shot.stale).length;
  if (stale) blockers.push({ label: `${stale} 个镜头需要更新`, detail: "上游内容已有变化，请核对后重新生成。", stage: 3 });
  const latest = new Map<string, ProductionTask>();
  for (const task of tasks.filter((item) => item.projectId === project.id).sort((first, second) => second.createdAt.localeCompare(first.createdAt))) {
    const key = `${task.kind}:${task.targetId}`;
    if (!latest.has(key)) latest.set(key, task);
  }
  const failed = [...latest.values()].filter((task) => task.status === "failed" && !(task.kind === "image" && project.assets.some((asset) => asset.id === task.targetId && asset.adoptedRevisionId)) && !(task.kind === "video" && project.shots.some((shot) => shot.id === task.targetId && shot.videoPath && !shot.stale)));
  if (failed.length) blockers.push({ label: `${failed.length} 个任务需要处理`, detail: "在制作队列查看原因并重试。", stage: failed.some((task) => task.kind === "image") ? 1 : 3 });
  return blockers;
}
export function shortHash(project: ProductionProject) {
  return project.skillHash?.slice(0, 12) || "尚未记录";
}
export function lineDiff(before: string, after: string) {
  const oldLines = before ? before.split("\n") : [];
  const newLines = after ? after.split("\n") : [];
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) { oldEnd--; newEnd--; }
  const previous = oldLines.slice(start, oldEnd);
  const next = newLines.slice(start, newEnd);
  if (previous.length * next.length > 250000) return { removed: previous, added: next };
  const lengths = Array.from({ length: previous.length + 1 }, () => new Uint32Array(next.length + 1));
  for (let oldIndex = previous.length - 1; oldIndex >= 0; oldIndex--) {
    for (let newIndex = next.length - 1; newIndex >= 0; newIndex--) lengths[oldIndex][newIndex] = previous[oldIndex] === next[newIndex] ? 1 + lengths[oldIndex + 1][newIndex + 1] : Math.max(lengths[oldIndex + 1][newIndex], lengths[oldIndex][newIndex + 1]);
  }
  const removed: string[] = [];
  const added: string[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < previous.length || newIndex < next.length) {
    if (oldIndex < previous.length && newIndex < next.length && previous[oldIndex] === next[newIndex]) { oldIndex++; newIndex++; }
    else if (newIndex < next.length && (oldIndex === previous.length || lengths[oldIndex][newIndex + 1] >= lengths[oldIndex + 1][newIndex])) added.push(next[newIndex++]);
    else removed.push(previous[oldIndex++]);
  }
  return { removed, added };
}
