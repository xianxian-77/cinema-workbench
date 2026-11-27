import {createTaskRepository} from './repositories';
import path from "node:path";
import {promises as fs} from "node:fs";
import type { ProductionProject, ProductionTask, WechatReplyContext } from "../../shared/production-types";
import type { ProductionRuntime } from "./contracts";
import type { Store } from '../core/store';
import { draftMode, hasDraftCheckpoint } from "./automation";
import {effectiveGate} from './draft-core';
import { taskMatchesShot } from "./queue";
import { wechatTextParts } from "./wechat-protocol";
import {frameBreakdownAvailable, frameProgramCurrent, frameProgramInputSignature, frameVideoSources, getFrameProgram} from './frame/state';
import {frameStages, type FrameStage} from '../../shared/frame-types';
import {frameAssetInEpisode, frameRequiredAssets, frameAssetOptional,frameAssetAdoptedUsable} from '../../shared/frame-asset-state';
import {assistantProjectLabel} from '../../shared/assistant-episodes';

export const stageLabels = {
  script: "剧本",
  assets: "资产",
  shots: "分镜脚本",
  video: "视频",
  edit: "剪辑",
} as const;

import {frameStageLabels} from '../../shared/frame-workflow';
export {frameStageLabels} from '../../shared/frame-workflow';

export type ResultScope = "all" | "progress" | "research" | "script" | "assets" | "shots" | "prompts" | "video" | "edit";

type AttachmentContextPort = Pick<ProductionRuntime,'getTask'|'projectRoot'|'resolveAsset'> & {store: Pick<Store,'query'>};
type CurrentVideoPort = Pick<ProductionRuntime,'getTask'|'getProject'|'shotOf'|'assetOf'>;
type ProjectContentsPort = CurrentVideoPort & {store: Pick<Store,'get'|'query'>};

export async function attachmentContext(runtime: AttachmentContextPort, project: ProductionProject | undefined, filename: string): Promise<{label: string; context: WechatReplyContext}> {
  const context: WechatReplyContext = {projectId: project?.id};
  const fallback = {label: /\.(mp4|mov|webm|m4v)$/i.test(filename) ? "项目视频" : "项目附件", context};
  if (!project) return fallback;
  const canonical = await fs.realpath(filename).catch(() => path.resolve(filename));
  const matches = async (registered: string) => {
    if (path.basename(registered) !== path.basename(filename)) return false;
    const located = await runtime.resolveAsset(project.id, registered).catch(() => undefined);
    return Boolean(located && (await fs.realpath(located.filename).catch(() => path.resolve(located.filename))) === canonical);
  };
  for (const asset of project.assets) {
    for (const revision of asset.revisions) {
      if (await matches(revision.imagePath)) return {label: `${asset.name} 第 ${revision.number} 版`, context: {...context, assetId: asset.id, revisionId: revision.id}};
    }
  }
  const filenames = [...new Set([filename, canonical, path.relative(runtime.projectRoot(project.id), canonical)])];
  const stored = runtime.store.query<{payload: string}>(`SELECT payload FROM records WHERE kind='task' AND json_extract(payload,'$.projectId')=? AND json_extract(payload,'$.filePath') IN (${filenames.map(() => '?').join(',')})`, [project.id, ...filenames]);
  const tasks = stored.map(row => JSON.parse(row.payload) as ProductionTask);
  for (const id of new Set([...project.shots.flatMap(shot => [shot.adoptedTaskId, shot.draftTaskId]), project.lastExportTaskId, project.draftExportTaskId].filter((id): id is string => Boolean(id)))) {
    if (tasks.some(task => task.id === id)) continue;
    try {tasks.push(runtime.getTask(id));} catch {}
  }
  for (const task of tasks) {
    if (task.projectId !== project.id || task.status !== 'completed' || !task.filePath || !await matches(task.filePath)) continue;
    if (task.kind === 'video') {
      const shot = project.shots.find(item => item.id === task.targetId);
      if (shot) return {label: `镜头 ${shot.order} · ${shot.title}`, context: {...context, shotId: shot.id, taskId: task.id}};
    }
    if (task.kind === 'export') return {label: '项目成片', context: {...context, taskId: task.id}};
  }
  for (const shot of project.shots) {
    if (shot.videoPath && await matches(shot.videoPath)) return {label: `镜头 ${shot.order} · ${shot.title}`, context: {...context, shotId: shot.id}};
  }
  return fallback;
}

export function currentVideo(runtime: CurrentVideoPort, project: ProductionProject, shot: ProductionProject["shots"][number]): ProductionTask | undefined {
  if (shot.stale) return undefined;
  const draftId = draftMode(project) ? shot.draftTaskId : undefined;
  const id = draftId || shot.adoptedTaskId;
  try {
    const task = id ? runtime.getTask(id) : undefined;
    return task?.projectId === project.id &&
      task.targetId === shot.id &&
      task.kind === "video" &&
      task.status === "completed" &&
      task.filePath?.trim() &&
      (draftId || task.filePath === shot.videoPath) &&
      taskMatchesShot(runtime, task)
      ? task
      : undefined;
  } catch {
    return undefined;
  }
}

export function projectContents(runtime: ProjectContentsPort, project: ProductionProject, scope: ResultScope = "all", assetIds?: string[]): string {
  const selectedAssets = assetIds?.length
    ? assetIds.map((id) => project.assets.find((asset) => asset.id === id)).filter((asset): asset is ProductionProject["assets"][number] => Boolean(asset))
    : project.frame ? project.assets.filter(asset => frameAssetInEpisode(project, asset)) : project.assets;
  const lines = [`项目：${assistantProjectLabel(project)} · ${project.aspectRatio || "16:9"}`];
  let exported: ProductionTask | undefined;
  try {
    const id = draftMode(project) ? project.draftExportTaskId || project.lastExportTaskId : project.lastExportTaskId;
    exported = id ? runtime.getTask(id) : undefined;
  } catch {}
  const draftStates = {
    script: project.script.trim() ? "草稿待确认" : "未开始",
    assets: !project.assets.length ? "未开始" : project.assets.every((asset) => asset.adoptedRevisionId) ? "待确认" : "待生成或采用",
    shots: project.shots.length ? "已拆解待确认" : "未开始",
    video: project.shots.some((shot) => shot.stale) ? "有过期版本" : !project.shots.some((shot) => currentVideo(runtime, project, shot)) ? "未开始" : project.shots.every((shot) => currentVideo(runtime, project, shot)) ? "待确认" : "待完成或采用",
    edit: exported?.projectId === project.id && exported.kind === "export"
      ? exported.status === "completed"
        ? "已导出待检查"
        : exported.status === "failed"
          ? "导出失败"
          : exported.status === "cancelled"
            ? "导出已取消"
            : "正在导出"
      : project.openFilm || project.draftTimeline?.length || project.timeline?.length
        ? "待导出"
        : "未开始",
  };
  const frameSources = project.frame ? frameVideoSources(project, createTaskRepository(runtime.store).adopted(project)) : undefined;
  const program = project.frame ? getFrameProgram(project) : undefined;
  const requiredAssets = project.frame ? frameRequiredAssets(project).filter(asset=>selectedAssets.some(selected=>selected.id===asset.id)) : selectedAssets.filter(asset => !frameAssetOptional(asset));
  const frameDraftStates: Record<FrameStage,string> = {
    script: project.script.trim() ? '当前正文已保存' : '未开始',
    shots: frameBreakdownAvailable(project) ? '已有当前分场' : project.frame?.breakdownCandidates?.length ? '候选待选用' : '未开始',
    assets: !requiredAssets.length ? '未开始' : requiredAssets.every(asset => frameAssetAdoptedUsable(project,asset)) ? '已有可用图片' : '待生成或采用',
    prompts: program ? frameProgramCurrent(project,program,frameProgramInputSignature(project)) ? '已有当前方案' : '已选方案来源与当前内容不同，可回看或按原方案重制' : '未开始',
    video: !frameSources?.length ? '未开始' : frameSources.every(source => source.task) ? '已有已采用视频' : frameSources.some(source => source.task) ? '待完成或采用' : '待生成或采用',
    edit: draftStates.edit,
  };
  const stages = project.frame ? frameStages.map(stage => `${frameStageLabels[stage]}${frameDraftStates[stage]}`) : Object.entries(stageLabels).map(([id, label]) =>
    `${label}${hasDraftCheckpoint(project, id as keyof typeof stageLabels)
        ? "草稿已检查，待集中验收"
        : effectiveGate(project,id as keyof typeof stageLabels) ? "内容已准备" : draftStates[id as keyof typeof draftStates]}`,
  );
  lines.push(`制作进度：${stages.join(" → ")}`);
  lines.push(`已有产物：剧本 ${project.script.length} 字 · 资产 ${selectedAssets.length} 项 · ${project.frame ? "镜头" : "分镜脚本"} ${project.shots.length} 镜 / ${project.shots.reduce((total, shot) => total + shot.duration, 0)} 秒 · 视频 ${frameSources ? frameSources.filter(source => source.task).length : project.shots.filter((shot) => currentVideo(runtime, project, shot)).length} 段`);
  const labels: Record<ResultScope, string> = {
    all: "完整剧本、全部资产与分镜脚本（含提示词）",
    progress: "进度摘要",
    research: "风格研究结果",
    script: "剧本全文",
    assets: assetIds?.length ? "指定资产（含提示词）" : "全部资产（含提示词）",
    shots: "全部分镜脚本（含视频提示词）",
    prompts: "全部资产与视频提示词",
    video: "当前镜头视频",
    edit: "当前成片",
  };
  lines.push(`本次内容：${labels[scope]}`);
  if (scope === "video" && frameSources) {
    lines.push(...frameSources.map(source => `片段 ${source.order + 1} · ${source.title}：${source.task ? '已采用' : '尚无当前有效已采用视频'}`));
  }
  if (scope === "video" && !project.frame) {
    lines.push(...[...project.shots]
      .sort((first, second) => first.order - second.order)
      .map((shot) => {
        const video = currentVideo(runtime, project, shot);
        return `镜头 ${shot.order} · ${shot.title}：${shot.stale ? "上游已变化，旧视频已过期" : video ? shot.adoptedTaskId === video.id ? "已采用" : "草稿待验收" : "尚无可用视频"}`;
      }));
  }
  if (["all", "script"].includes(scope) && project.script.trim()) lines.push(`\n剧本全文：\n${project.script}`);
  if (project.frame && ["all", "shots"].includes(scope) && project.frame.breakdownCandidates?.length) {
    lines.push(`\n最新拆解候选（需人工选用）：\n${project.frame.breakdownCandidates.slice(-3).map(candidate => `${candidate.title} · ${candidate.id}${candidate.id === project.frame?.selectedBreakdownId ? ' · 已选用' : ' · 待选用'}\n${JSON.stringify(candidate.output)}`).join('\n\n')}`);
  }
  if (project.frame && ["all", "prompts"].includes(scope) && program) {
    lines.push(`\n视频提示词方案：第 ${program.revision} 版\n${program.segments.map(segment => `片段 ${segment.order + 1} · ${segment.title} · ${segment.duration} 秒\n${segment.prompt}`).join('\n\n')}`);
  }
  if (["all", "assets", "prompts"].includes(scope) && selectedAssets.length) {
    lines.push(`\n资产清单（共 ${selectedAssets.length} 项）：\n${selectedAssets.map((asset, index) => `${index + 1}. ${asset.kind === "character" ? "角色" : asset.kind === "scene" ? "场景" : "道具"} · ${asset.name}\n描述：${asset.description}\n提示词：${asset.prompt}`).join("\n\n")}`);
  }
  if ((["all", "shots"].includes(scope) || scope === "prompts" && !project.frame) && project.shots.length) {
    lines.push(`\n分镜脚本全文（共 ${project.shots.length} 镜）：\n${[...project.shots]
      .sort((first, second) => first.order - second.order)
      .map((shot) => `镜头 ${shot.order} · ${shot.title} · ${shot.duration} 秒\n剧本片段：${shot.scriptSegment}\n场景：${shot.scene || "待补充"}\n时段：${shot.timeOfDay || "待补充"}\n台词：${shot.dialogue || "无"}\n动作：${shot.action || "待补充"}\n运镜：${shot.cameraMovement || "待补充"}\n叙事衔接：${shot.continuity || "待补充"}\n${project.frame ? "镜头画面" : "视频提示词"}：${shot.prompt}\n引用资产：${shot.assetIds.map((id) => project.assets.find((asset) => asset.id === id)?.name || "失效引用").join("、")}`)
      .join("\n\n")}`);
  }
  if (!project.script && !project.assets.length && !project.shots.length) lines.push("项目已建立，尚未生成剧本、资产或分镜脚本。");
  return lines.join("\n");
}

export function resultChunks(body: string, title: string): string[] | undefined {
  const chunks = wechatTextParts({ text: body }, title);
  return chunks.length > 1 ? chunks : undefined;
}
