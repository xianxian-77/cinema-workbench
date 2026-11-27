import {frameStageReady} from "./frame/state";
import { createHash } from "node:crypto";
import { ensure } from "../core/files";
import type {Store} from '../core/store';
import type { AutomationPolicy, ProductionAsset, ProductionProject, ProductionStage, ProductionTask } from "../../shared/production-types";
import {backfillFrameSubmissions} from './frame-submission-migration';
import {createTaskRepository} from './repositories';
import {AUTOMATION_SUBMISSION_LIMIT,AUTOMATION_RETRY_LIMIT} from '../../shared/frame-automation-budget';
import {frameAutomationRunId} from './frame/automation-context';

/**
 * 自动草稿的纯逻辑叶子模块。
 *
 * 只依赖共享类型和底层工具，
 * 不 import 任何调用方（队列、剪辑、检查、助手等）。
 * 因此 automation.ts / queue.ts / openfilm.ts / assistant-audit.ts 可以共同依赖本模块，
 * 而不会形成运行时循环依赖。
 */

export const defaultAutomationPolicy: AutomationPolicy = { mode: "manual", maxSubmissions: 500, maxRetries: 1 };

export function automationPolicy(value: unknown): AutomationPolicy {
  if (value === undefined) return { ...defaultAutomationPolicy };
  ensure(value && typeof value === "object" && !Array.isArray(value), "自动制作策略无效");
  const input = value as Record<string, unknown>;
  ensure(Object.keys(input).every((key) => ["mode", "maxSubmissions", "maxRetries"].includes(key)), "自动策略包含未知设置");
  ensure(input.mode === "manual" || input.mode === "draft-auto", "制作方式无效");
  ensure(Number.isSafeInteger(input.maxSubmissions) && Number(input.maxSubmissions) >= 1 && Number(input.maxSubmissions) <= AUTOMATION_SUBMISSION_LIMIT, `外部生成提交上限须为 1–${AUTOMATION_SUBMISSION_LIMIT} 次`);
  ensure(Number.isSafeInteger(input.maxRetries) && Number(input.maxRetries) >= 0 && Number(input.maxRetries) <= AUTOMATION_RETRY_LIMIT, `每项失败重试上限须为 0–${AUTOMATION_RETRY_LIMIT} 次`);
  return { mode: input.mode, maxSubmissions: Number(input.maxSubmissions), maxRetries: Number(input.maxRetries) };
}

export const policyHash = (policy: AutomationPolicy) => createHash("sha256").update(JSON.stringify(automationPolicy(policy))).digest("hex");

export type DraftAsset = Pick<ProductionAsset, "id" | "prompt" | "parentAssetId" | "adoptedRevisionId" | "draftRevisionId"> & {revisions: Array<{id: string}>};

export type DraftSignatureProject = Pick<ProductionProject, "script" | "skillHash" | "automationPolicy" | "draftCheckpoints"> & {
  assetMethodSnapshot?: Pick<NonNullable<ProductionProject['assetMethodSnapshot']>, 'hash'>;
  assets: DraftAsset[];
  shots: Array<Pick<ProductionProject["shots"][number], "id" | "order" | "prompt" | "scriptSegment" | "duration" | "assetIds" | "scene" | "timeOfDay" | "dialogue" | "action" | "cameraMovement" | "continuity" | "sourceFrameIds" | "draftTaskId" | "adoptedTaskId" | "stale">>;
};

export function draftMode(project: Pick<ProductionProject, "automationPolicy">) { return project.automationPolicy?.mode === "draft-auto"; }

export function assetCandidate<T extends {id: string}>(asset: Pick<ProductionAsset, "draftRevisionId" | "adoptedRevisionId"> & {revisions: T[]}, project: Pick<ProductionProject, "automationPolicy">) {
  return asset.revisions.find((revision) => draftMode(project) && revision.id === asset.draftRevisionId) || asset.revisions.find((revision) => revision.id === asset.adoptedRevisionId);
}

export function draftSignature(project: DraftSignatureProject, stage: ProductionStage): string {
  const script = [project.script, project.skillHash, project.assetMethodSnapshot?.hash];
  const assets = project.assets.map((asset) => [asset.id, asset.prompt, asset.parentAssetId, assetCandidate(asset, project)?.id]);
  const shots = project.shots.map((shot) => [shot.id, shot.order, shot.prompt, shot.scriptSegment, shot.duration, shot.assetIds, shot.scene, shot.timeOfDay, shot.dialogue, shot.action, shot.cameraMovement, shot.continuity, shot.sourceFrameIds]);
  const videos = project.shots.map((shot) => [shot.id, shot.draftTaskId || shot.adoptedTaskId, shot.stale]);
  return createHash("sha256").update(JSON.stringify(stage === "script" ? script : stage === "assets" ? [script, assets] : stage === "shots" ? [script, assets, shots] : [script, assets, shots, videos])).digest("hex");
}

export function hasDraftCheckpoint(project: DraftSignatureProject, stage: ProductionStage) {
  const checkpoint = project.draftCheckpoints?.[stage];
  return Boolean(draftMode(project) && checkpoint && checkpoint.policyHash === policyHash(project.automationPolicy!) && checkpoint.signature === draftSignature(project, stage));
}

/** 阶段闸门：人工确认与草稿检查点分离，自动检查不写入人工确认。 */
export function effectiveGate(project: ProductionProject, stage: ProductionStage) {
  if (project.frame) return frameStageReady(project, stage);
  if (hasDraftCheckpoint(project, stage)) return true;
  if (stage === 'script') return Boolean(project.script.trim());
  if (stage === 'assets') {
    const referenced = new Set(project.shots.flatMap(shot => shot.assetIds));
    if (!referenced.size) return project.shots.length > 0;
    return [...referenced].every(id => {
      const asset = project.assets.find(item => item.id === id);
      return Boolean(asset?.adoptedRevisionId);
    });
  }
  if (stage === 'shots') return project.shots.length > 0;
  if (stage === 'video') return project.shots.length > 0 && project.shots.every(shot => Boolean(shot.videoPath && shot.adoptedTaskId && !shot.stale));
  return Boolean(project.lastExportTaskId);
}

/** 草稿投影：把草稿候选映射为“当前可见版本”，不改变任何存储内容。 */
export function draftProjection(runtime: {store: Pick<Store,'get'>}, project: ProductionProject): ProductionProject {
  if (!draftMode(project)) return project;
  return { ...project, assets: project.assets.map((asset) => ({ ...asset, adoptedRevisionId: assetCandidate(asset, project)?.id })), shots: project.shots.map((shot) => {
    const task = shot.draftTaskId ? runtime.store.get<ProductionTask>("task", shot.draftTaskId) : undefined;
    return task?.status === "completed" && task.filePath ? { ...shot, videoPath: task.filePath, adoptedTaskId: task.id } : shot;
  }), timeline: project.draftTimeline || project.timeline, lastExportTaskId: project.draftExportTaskId || project.lastExportTaskId };
}

export function freezeAutomation(project: ProductionProject, task: ProductionTask, original?: ProductionTask) {
  const policy = automationPolicy(project.automationPolicy);
  task.automation = { policy, policyHash: policyHash(policy), draft: draftMode(project), rootTaskId: original?.automation?.rootTaskId || original?.id || task.id };
  task.assetMethodHash = project.assetMethodSnapshot?.hash;
  const runId=frameAutomationRunId(project.id);
  if(runId){
    ensure(project.frame?.automation?.id===runId&&project.frame.automation.status==='running','自动制作已暂停或更换轮次，未创建任务');
    task.frameAutomationRunId=runId;
  }
}

export function frameAutomationUsedSubmissions(store:Pick<Store,'query'|'get'>,projectId:string,run:NonNullable<NonNullable<ProductionProject['frame']>['automation']>,projectSubmissions:number):number {
  return run.budgetScope==='run'?(run.olderSubmissions??0)+createTaskRepository(store).frameRunSubmissions(projectId,run.id):Math.max(0,projectSubmissions-run.submissionBaseline);
}

/**
 * 预留一次外部生成提交额度：防重复提交 + 提交上限 + 重试上限。
 * 保持在叶子模块内，避免 automation.ts 与 queue.ts 互相引用函数值。
 */
export interface SubmissionBudgetRuntime {
  store: Pick<Store,'get'|'put'|'query'|'transaction'>;
  getTask(id:unknown):ProductionTask;
  getProject(id:unknown):ProductionProject;
  timestamp():string;
}

export function reserveSubmission(runtime: SubmissionBudgetRuntime, taskId: string) {
  // Reconciliation can reveal an old FRAME submission after startup. Persist that
  // evidence even when the next reservation is rejected by the project limit.
  backfillFrameSubmissions(runtime.store,runtime.timestamp(),runtime.getTask(taskId).projectId);
  runtime.store.transaction(() => {
    const task = runtime.getTask(taskId);
    ensure(task.status !== "cancelled" && !task.queuePaused, "任务已停止或暂停");
    const project = runtime.getProject(task.projectId);
    ensure(!project.archivedAt, "项目已在回收站，未提交生成请求");
    const policy = automationPolicy(project.automationPolicy);
    if (task.automation) ensure(task.automation.policyHash === policyHash(policy), "制作策略已变化，请取消旧排队任务并按当前策略重新生成");
    else freezeAutomation(project, task);
    ensure(task.kind !== 'image' || task.assetMethodHash === project.assetMethodSnapshot?.hash, "资产制作方法已变化，请取消旧排队任务并重新生成");
    ensure(!task.budgetReservation, "原任务已预留提交额度，不能重复提交，请查询原请求");
    const ledger = runtime.store.get<{ count: number }>("submission-ledger", project.id) || { count: 0 };
    if(task.frameAutomationRunId){const run=project.frame?.automation;ensure(run?.id===task.frameAutomationRunId&&run.status==='running','自动制作已暂停，未提交生成');ensure(frameAutomationUsedSubmissions(runtime.store,project.id,run,ledger.count)<run.maxSubmissions,'本轮自动制作已达到提交预算，未提交生成');}
    ensure(ledger.count < policy.maxSubmissions, `本项目已达到外部生成提交上限 ${policy.maxSubmissions} 次（含重试和结果不明请求）`);
    const rootId = task.automation!.rootTaskId;
    const retries = createTaskRepository(runtime.store).reservedRetryCount(project.id,rootId,task.id);
    const automatedRetry = Boolean(task.automation?.draft || task.frameAutomationRunId);
    ensure(!task.retryOfTaskId || !automatedRetry || retries < policy.maxRetries, `自动制作中的此项已达到失败重试上限 ${policy.maxRetries} 次；可暂停自动制作后由用户手动重试`);
    task.budgetReservation = { submission: ledger.count + 1, reservedAt: runtime.timestamp() };
    task.submissionState = "submitting";
    runtime.store.put("submission-ledger", project.id, { count: ledger.count + 1 });
    runtime.store.put("task", task.id, task);
  });
}

export function releaseUnsubmittedReservation(runtime:SubmissionBudgetRuntime,taskId:string){
  runtime.store.transaction(()=>{
    const task=runtime.getTask(taskId);
    if(!task.budgetReservation||task.remoteId||task.status==='unknown'||task.submissionState==='unknown'||task.remoteResolution==='completed'||task.remoteResolution==='failed')return;
    const ledger=runtime.store.get<{count:number}>('submission-ledger',task.projectId);
    ensure(ledger&&ledger.count>0,'未找到可退回的本地提交额度');
    runtime.store.put('submission-ledger',task.projectId,{count:ledger.count-1});
    delete task.budgetReservation;
    task.submissionState='confirmed-not-submitted';task.remoteResolution='not-submitted';
    runtime.store.put('task',task.id,task);
  });
}
