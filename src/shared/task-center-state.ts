import type {FramePromptTask} from './frame-types';
import type {FramePrevisTask} from './frame-previs';
/** Task index omits frozen rules, scene plans, prompt bodies and files. */
export type PrevisCenterSource=Pick<FramePrevisTask,'id'|'projectId'|'programId'|'segmentId'|'revision'|'status'|'phase'|'createdAt'|'updatedAt'|'error'|'adoptedProgramId'>;
import type { SkillRecord, TrainingJob } from "./types";
import type { ProductionAsset, ProductionProject, ProductionTask } from "./production-types";
// 纯类型环 T3（审计报告 §5.2.2）：import type 编译期擦除，无运行时边。
import type { AssistantOverview } from "./task-center-types";
import { needsTaskResolution, retryableTask } from "./task-state";
import { trainingFailure, trainingRecovery } from "./source-diagnostics";
import { researchNextStep } from "./research-next-step";
import { assistantActionLabel } from './assistant-progress';

export type TaskCenterProject = Pick<ProductionProject, 'id' | 'title' | 'archivedAt' | 'trainingJobId' | 'parentProjectId' | 'episodeNumber' | 'episodeTitle'> & {
  assets: Array<Pick<ProductionAsset, 'id' | 'name'> & {revisions: Array<{id: string; number: number}>}>;
  shots: Array<{id: string; order: number; title: string}>;
};
export type TaskCenterState = {projects: TaskCenterProject[]; archivedProjects?: TaskCenterProject[]; tasks: ProductionTask[]};

export type TaskFilter = "active" | "attention" | "done" | "all";
type TaskBase = { key: string; title: string; context?: string; projectIds: string[]; projectName: string; group: Exclude<TaskFilter, "all">; status: string; next: string; updatedAt: string };
export type CenterTask = TaskBase & (
  { kind: 'library'; source: import('./library-assets').LibraryAsset } |
  { kind: "frame"; source: FramePromptTask } |
  { kind: "previs"; source: PrevisCenterSource } |
  { kind: "assistant"; source: AssistantOverview } |
  { kind: "training"; source: TrainingJob } |
  { kind: "media"; source: ProductionTask }
);

export const mediaStatus = (task: ProductionTask) => needsTaskResolution(task) ? "待核对" : task.queuePaused && ["queued", "running", "pending"].includes(task.status) ? "已暂停" : ({ queued: "等待提交", running: "处理中", pending: "等待结果", unknown: "待核对", failed: "失败", completed: "已完成", cancelled: "已停止" }[task.status]);

function mediaTitle(task: ProductionTask, project?: TaskCenterProject) {
  if (task.kind === "export") return "成片导出";
  if (task.kind === "image") return `${project?.assets.find(asset => asset.id === task.targetId)?.name || "已移除的资产"} · 资产图片`;
  if (task.targetType === "segment") return "视频片段 · 生成任务";
  const shot = project?.shots.find(item => item.id === task.targetId);
  return `${shot ? `镜头 ${shot.order} · ${shot.title}` : "已移除的镜头"} · 视频`;
}

export function collectCenterTasks(state: TaskCenterState | null, jobs: TrainingJob[], sessions: AssistantOverview[], skills: SkillRecord[] = []): CenterTask[] {
  const projects = [...(state?.projects || []), ...(state?.archivedProjects || [])];
  const projectName = (ids: string[]) => ids.map(id => projects.find(project => project.id === id)?.title || "已移除的项目").join("、") || "独立风格研究";
  const media: CenterTask[] = (state?.tasks || []).map(task => {
    const project = projects.find(item => item.id === task.projectId);
    const unresolved = needsTaskResolution(task);
    const group = unresolved || task.status === "failed" || task.queuePaused && ["queued", "running", "pending"].includes(task.status) ? "attention" : ["completed", "cancelled"].includes(task.status) ? "done" : "active";
    return { key: `media:${task.id}`, kind: "media", source: task, title: mediaTitle(task, project), projectIds: [task.projectId], projectName: projectName([task.projectId]), group, status: mediaStatus(task), updatedAt: task.updatedAt,
      next: unresolved ? "查询原任务或在项目队列核对，避免重复提交" : task.queuePaused ? "继续任务后恢复本地排队或查询" : task.status === "failed" ? retryableTask(task) ? "核对原因后按当前项目风格重试" : "回项目检查并重新导出" : task.status === "completed" ? task.kind === "export" ? "查看成片" : "回项目查看并采用结果" : task.status === "cancelled" ? "已停止本地任务" : task.status === "queued" ? "等待后台提交" : "等待生成服务返回结果" };
  });
  const training: CenterTask[] = jobs.map(job => {
    const failures = trainingFailure(job);
    const recovery = trainingRecovery(job);
    const nextStep = researchNextStep(job, skills.find(skill => skill.id === job.skillId));
    const ids = projects.filter(project => project.trainingJobId === job.id || job.skillId && jobs.find(item => item.id === project.trainingJobId)?.skillId === job.skillId).map(project => project.id);
    const group = job.status === "review" ? "attention" : nextStep.status === '历史研究记录' ? 'done' : nextStep.status || ["failed", "stopped"].includes(job.status) ? "attention" : job.status === "completed" ? "done" : "active";
    return { key: `training:${job.id}`, kind: "training", source: job, title: job.title, projectIds: ids, projectName: projectName(ids), group,
      status: recovery?.waiting ? recovery.label : nextStep.status || { queued: "等待研究", running: "研究中", stopped: "已暂停", failed: "研究失败", review: "待人工复核", completed: "已完成" }[job.status], updatedAt: job.updatedAt,
      next: recovery?.next || (nextStep.status || job.status === "review" ? nextStep.detail : job.status === "failed" ? failures.length ? `${failures[0].name}：${failures[0].reason}${failures.length > 1 ? `，共 ${failures.length} 个来源失败` : ""}。修复后继续原研究` : "查看失败原因后继续原研究" : job.status === "stopped" ? "继续风格研究" : job.status === "completed" ? "查看风格研究成果" : job.stage || "等待研究结果") };
  });
  const assistant: CenterTask[] = sessions.filter(session => session.goal || !["idle", "ready"].includes(session.status)).map(session => {
    const finished = ["complete", "completed"].includes(session.status);
    const pending = Boolean(session.hasPendingWork || session.approval || session.waiting.length);
    const group = finished ? pending ? "attention" : "done" : ["waiting", "running", "ready"].includes(session.status) && !session.approval ? "active" : "attention";
    const ids = session.projectId ? [session.projectId] : [];
    const currentRequest = session.currentRequest?.trim();
    const title = currentRequest || session.goal || "自动制作";
    return { key: `assistant:${session.id}`, kind: "assistant", source: session, title, context: session.goal && title !== session.goal ? `长期目标：${session.goal}` : undefined, projectIds: ids, projectName: session.projectTitle || (ids.length ? projectName(ids) : "待建立项目"), group,
      status: session.approval ? "待确认" : finished && pending ? "待核对" : session.status === "waiting" && session.retryAt ? session.retryReason === "payload" ? "压缩后重试" : session.retryReason === "network" ? "网络重连" : session.retryReason === "server" ? "服务恢复等待" : "限流等待" : session.status === "idle" && session.goal ? "等待下一步" : { ready: "准备执行", running: "自动执行中", waiting: "等待制作结果", review: "待确认", paused: "已暂停", interrupted: "执行中断", blocked: "需要处理", complete: "已完成", completed: "已完成", idle: "等待目标" }[session.status] || "需要处理", updatedAt: session.updatedAt,
      next: session.approval?.message || session.handoff?.message || session.blockedReason || (session.status === "waiting" && session.retryAt ? `${new Date(session.retryAt).toLocaleTimeString("zh-CN", { hour12: false })} 后自动继续，可查看结果或暂停` : assistantActionLabel(session.currentAction)) || (session.status === "waiting" ? "制作结果就绪后自动继续" : session.status === "paused" ? "继续本项目的自动制作" : ["complete", "completed"].includes(session.status) ? "查看项目产物" : "回复微信“继续制作”或在这里继续原目标；也可以直接发送修改要求") };
  });
  return [...assistant, ...training, ...media].sort((first, second) => second.updatedAt.localeCompare(first.updatedAt) || first.key.localeCompare(second.key));
}

export function filterCenterTasks(tasks: CenterTask[], filter: TaskFilter, projectId: string) {
  return tasks.filter(task => (filter === "all" || task.group === filter) && (!projectId || (projectId === "unassigned" ? !task.projectIds.length : task.projectIds.includes(projectId))));
}

export const TASKS_PER_PAGE = 20;

export function canClearCenterTask(task: CenterTask) {
  if (task.group !== "done") return false;
  if (task.kind === 'library') return task.source.status==='completed';
  if (task.kind === "previs") return task.source.status === 'completed' && !!task.source.adoptedProgramId;
  if (task.kind === "frame") return ["completed","cancelled"].includes(task.source.status);
  if (task.kind === "training") return task.source.status === "completed";
  if (task.kind === "assistant") return ["complete", "completed"].includes(task.source.status) && !task.source.hasPendingWork && !task.source.approval && !task.source.waiting.length;
  return ["completed", "cancelled"].includes(task.source.status) && !needsTaskResolution(task.source);
}

export function partitionCenterTasks(tasks: CenterTask[], hiddenKeys: string[]) {
  const hidden = new Set(hiddenKeys);
  return {
    current: tasks.filter(task => !hidden.has(task.key) || !canClearCenterTask(task)),
    cleared: tasks.filter(task => hidden.has(task.key) && canClearCenterTask(task)),
  };
}

export function paginateCenterTasks(tasks: CenterTask[], requestedPage: number) {
  return paginateItems(tasks, requestedPage);
}

export function paginateItems<T>(items: T[], requestedPage: number, pageSize = TASKS_PER_PAGE) {
  const size = Math.max(1, Math.min(100, Math.trunc(pageSize) || TASKS_PER_PAGE));
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const page = Math.max(1, Math.min(pageCount, Math.trunc(requestedPage) || 1));
  const offset = (page - 1) * size;
  return { page, pageCount, offset, items: items.slice(offset, offset + size) };
}

export function safeTaskText(value: string) {
  return value.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "内部标识");
}

export function framePromptCenterTasks(tasks: FramePromptTask[],projects: TaskCenterProject[]): CenterTask[] {
  return tasks.filter(task=>projects.some(project=>project.id===task.projectId&&!project.archivedAt)).map(task=>({key:`frame:${task.id}`,kind:'frame',source:task,title:task.route==='previs'?'整集白模片段规划':'整集视频提示词',projectIds:[task.projectId],projectName:projects.find(project=>project.id===task.projectId)?.title || '项目',group:task.status==='running'?'active':['completed','cancelled'].includes(task.status)?'done':'attention',status:({running:'编写中',interrupted:'已中断',failed:'失败',cancelled:'已停止',completed:'已完成'})[task.status],next:`已保存 ${task.completedSegments} / ${task.totalSegments ?? '待规划'} 段；${task.status==='running'?'切换页面不会重复提交':'到制作方案阶段查看或继续'}`,updatedAt:task.updatedAt}));
}

export function framePrevisCenterTasks(tasks:PrevisCenterSource[],projects:TaskCenterProject[]):CenterTask[]{
 return tasks.filter(task=>projects.some(project=>project.id===task.projectId&&!project.archivedAt)).map(task=>{
  const active=task.status==='planning'||task.status==='rendering',adopted=task.status==='completed'&&!!task.adoptedProgramId;
  return {key:`previs:${task.id}`,kind:'previs',source:task,title:`白模预演 · 版本 ${task.revision}`,projectIds:[task.projectId],projectName:projects.find(project=>project.id===task.projectId)!.title,group:active?'active':adopted?'done':'attention',status:({planning:'编制白模中',rendering:'渲染白模中',review:'待核对与采用',completed:adopted?'已采用':'待核对与采用',failed:'白模制作失败',cancelled:'已停止，可继续',interrupted:'已中断，可继续'})[task.status],next:active?(task.phase||'正在制作本地白模，切换页面不会重复提交'):adopted?'到制作方案查看已采用白模与对应提示词':task.status==='review'||task.status==='completed'?'到制作方案预览，核对后一起采用白模与提示词':'查看原因后继续原白模任务，已完成内容保留',updatedAt:task.updatedAt};
 });
}
