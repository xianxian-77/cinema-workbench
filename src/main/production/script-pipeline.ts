import path from "node:path";
import {promises as fs} from "node:fs";
import { ensure } from "../core/files";
import type { ProductionProject, ProductionSettings, ProductionShot } from "../../shared/production-types";
import { projectAspectRatio } from "../../shared/project-format";
import { scriptSchema } from "./script-schema";
import { json, number, record, text } from "./validation";
import type { ProductionOptions, ProductionRuntime } from "./contracts";
import type {Store} from '../core/store';
import { recordPromptRevision, validateSourceFrameIds } from "./evidence";
import { assetMethodInstructions, mergePlannedAssets } from "./asset-method";
import { shotInputSignature } from "./shot-match";
import { extractDocument } from "../media";
import {projectWorldModelGuidance} from './world-model-context';

type ScriptWritePort=Pick<ProductionRuntime,'getProject'|'saveProject'|'resetStages'|'uid'|'timestamp'>;
export type ScriptAnalysisPort=ScriptWritePort & Pick<ProductionRuntime,'root'|'projectRoot'|'skillInstructions'|'closeStoreWhenIdle'> & {
  store:Pick<Store,'put'>;
  settings:{image:Pick<ProductionSettings['image'],'size'>};
  busyProjects:Pick<Set<string>,'has'|'add'|'delete'>;
  options:Pick<ProductionOptions,'resourcesDir'> & {core:Pick<ProductionOptions['core'],'runProduction'>};
};

/**
 * 剧本正文的唯一写入口。
 *
 * 桌面「新建项目」与助手 `projects.create` 都要在创建后立刻准备剧本正文，
 * 因此这里的保存、导入与生成逻辑必须只有一份，否则两条路径会得到不同的项目状态
 * （助手建出的项目历史上是空壳，没有剧本正文，也就永远过不了剧本阶段确认）。
 *
 * 本模块只依赖叶子模块与 runtime，不反向依赖 handlers/ 或 assistant，
 * 因此 handlers/project.ts 与 project-init.ts 可以共同引用它而不产生循环依赖。
 */

export async function saveScript(runtime: ScriptWritePort, input: Record<string, unknown>): Promise<ProductionProject> {
  const {getProject, saveProject, resetStages} = runtime;
  const project = getProject(input.projectId);
  const nextScript = text(input.text, "剧本");
  const previousScript = project.script;
  project.script = nextScript;
  project.scriptRevisions.push({
    id: runtime.uid(),
    text: project.script,
    createdAt: runtime.timestamp(),
  });
  resetStages(project, "script");
  if (previousScript !== nextScript) project.shots.forEach((shot) => {
    if (!nextScript.includes(shot.scriptSegment)) { shot.stale = Boolean(shot.videoPath || shot.draftTaskId); shot.reviewState = "pending"; }
  });
  return saveProject(project);
}

export async function importScript(runtime: ScriptWritePort, input: Record<string, unknown>): Promise<ProductionProject> {
  const {getProject, saveProject, resetStages} = runtime;
  const project = getProject(input.projectId);
  const filename = text(input.path, "剧本文件");
  const result = await extractDocument(
    filename,
    path.extname(filename).toLowerCase(),
  );
  ensure(result.text.trim(), "文件没有可提取的剧本文字");
  project.script = result.text;
  project.scriptRevisions.push({
    id: runtime.uid(),
    text: result.text,
    createdAt: runtime.timestamp(),
  });
  resetStages(project, "script");
  project.shots.forEach((shot) => {
    if (!result.text.includes(shot.scriptSegment)) { shot.stale = Boolean(shot.videoPath || shot.draftTaskId); shot.reviewState = "pending"; }
  });
  return saveProject(project);
}

export async function generateScript(runtime: ScriptAnalysisPort, input: Record<string, unknown>): Promise<ProductionProject> {
  const {
    options,
    settings,
    uid,
    timestamp,
    getProject,
    projectRoot,
    saveProject,
    resetStages,
    busyProjects,
    closeStoreWhenIdle,
  } = runtime;
  const project = getProject(input.projectId);
  ensure(!busyProjects.has(project.id), "此项目正在分析，请等待");
  busyProjects.add(project.id);
  try {
    const scriptText = String(
      input.text || project.script || project.brief,
    );
    ensure(scriptText.trim(), "请先填写创意或导入剧本");
    const method = await assetMethodInstructions(runtime, project);
    const worldModelGuidance=await projectWorldModelGuidance(runtime);
    const guide=await fs.readFile(path.join(options.resourcesDir||path.resolve('resources'),'production','references','script-pipeline.md'),'utf8');
    const reply = await options.core.runProduction(
      path.join(projectRoot(project.id), "analysis", uid()),
      `${guide}\n\n${worldModelGuidance}\n\n本次模式：${input.mode === "analyze" ? "analyze（保留原文）" : "generate（根据创意创作）"}\n已应用资产方法：${method}\n已有资产：${JSON.stringify(project.assets.map((asset) => ({key: asset.sourceKey || asset.name, id: asset.id, kind: asset.kind, purpose: asset.purpose, name: asset.name, description: asset.description, parentAssetId: asset.parentAssetId, hasImages: !!asset.revisions.length, adoptedRevisionId: asset.adoptedRevisionId})))}\n项目参考帧：${JSON.stringify((project.referenceFrames || []).filter((frame) => frame.status === "ready" && (!project.skillHash || frame.snapshotHash === project.skillHash)).map((frame) => ({ id: frame.id, timecode: frame.timecode, detail: frame.detail })))}\n项目画幅：${projectAspectRatio(project)}，资产分辨率${settings.image.size}\n项目风格：${project.styleGoal}\n独立风格规则：${project.skillSnapshotPath ? await runtime.skillInstructions(project) : "未加载额外风格 Skill；按剧本媒介、项目设计和已应用资产方法制作。"}\n用户输入：${scriptText}`,
      scriptSchema,
      {executionContext:{projectId:project.id,stage:input.mode==='analyze'?'剧本拆解':'剧本创作'}},
    );
    const result = json(reply.text);
    const fresh = getProject(project.id);
    ensure(
      fresh.updatedAt === project.updatedAt,
      "项目已在分析期间修改，请重新分析以保留编辑",
    );
    fresh.assetMethodSnapshot = project.assetMethodSnapshot;
    fresh.script =
      input.mode === "analyze"
        ? scriptText
        : text(result.script, "生成剧本");
    fresh.scriptRevisions.push({
      id: uid(),
      text: fresh.script,
      createdAt: timestamp(),
    });
    ensure(
      Array.isArray(result.assets) && Array.isArray(result.shots),
      "剧本分析格式无效",
    );
    const {keys, changedIds} = mergePlannedAssets(fresh, result.assets, uid, (value) => validateSourceFrameIds(fresh, value), settings.image.size, worldModelGuidance);
    const reusedShotIds = new Set<string>();
    const shots: ProductionShot[] = result.shots
      .slice(0, 200)
      .map((value, index) => {
        const row = record(value);
        ensure(Array.isArray(row.assetKeys), "镜头资产无效");
        const ids = row.assetKeys.map((key) => {
          const id = keys.get(String(key));
          ensure(id, "镜头引用未知资产");
          return id;
        });
        const title = text(row.title, "镜头标题", 200);
        const scriptSegment = text(row.scriptSegment, "对应段落");
        const previous = fresh.shots.find((shot) => !reusedShotIds.has(shot.id) && shot.scriptSegment === scriptSegment) || fresh.shots.find((shot) => !reusedShotIds.has(shot.id) && shot.title === title);
        if (previous) reusedShotIds.add(previous.id);
        const shot: ProductionShot = {
          ...previous,
          id: previous?.id || uid(),
          order: index + 1,
          title,
          scriptSegment,
          duration: number(row.duration, "镜头时长", 4, 30),
          prompt: text(row.prompt, "视频提示词"),
          assetIds: ids,
          stale: false,
          scene: String(row.scene || "").slice(0, 1000),
          timeOfDay: String(row.timeOfDay || "").slice(0, 100),
          dialogue: String(row.dialogue || "").slice(0, 10000),
          action: String(row.action || "").slice(0, 10000),
          cameraMovement: String(row.cameraMovement || "").slice(0, 10000),
          continuity: String(row.continuity || "").slice(0, 10000),
          sourceFrameIds: validateSourceFrameIds(fresh, row.sourceFrameIds || []),
          promptVersion: previous?.promptVersion || 0,
          reviewState: previous?.reviewState || "pending",
        };
        if (previous && (shotInputSignature(previous) !== shotInputSignature(shot) || ids.some((id) => changedIds.has(id)) || !fresh.script.includes(scriptSegment))) {
          shot.stale = Boolean(previous.videoPath || previous.draftTaskId);
          shot.reviewState = "pending";
        } else if (previous) shot.stale = previous.stale;
        return shot;
      });
    if (fresh.shots.length) {
      runtime.store.put("shot-history", uid(), {
        projectId: fresh.id,
        shots: fresh.shots,
        at: timestamp(),
      });
    }
    fresh.shots = shots;
    for (const shot of fresh.shots) recordPromptRevision(fresh, "shot", shot.id, shot.prompt, shot.sourceFrameIds || [], uid, timestamp);
    for (const asset of fresh.assets) recordPromptRevision(fresh, "asset", asset.id, asset.prompt, asset.sourceFrameIds || [], uid, timestamp);
    fresh.timeline = fresh.timeline.filter((clip) => shots.some((shot) => shot.id === clip.shotId));
    resetStages(fresh, "script");
    return saveProject(fresh);
  } finally {
    busyProjects.delete(project.id);
    closeStoreWhenIdle();
  }
}
