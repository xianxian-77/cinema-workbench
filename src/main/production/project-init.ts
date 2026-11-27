import { promises as fs } from "node:fs";
import path from "node:path";
import { copyTree, ensure } from "../core/files";
import type { ProductionProject } from "../../shared/production-types";
import { projectAspectRatios, projectFormats } from "../../shared/project-format";
import type { ProjectAspectRatio } from "../../shared/production-types";
import { importSkillEvidence, snapshotHash } from "./evidence";
import { automationPolicy } from "./automation";
import {record} from "./validation";
import {copyCreationReferences, frameFromDefaults, frameIdea, normalizeFrameCreation} from "./frame/creation";
import {assertSkillApprovedContent, captureSkillContent} from '../core/skill-approval';
import {validateSkillBindingSources,type SkillBindingReader} from './skill-binding-validation';

/**
 * 建项目的唯一实现。
 *
 * 桌面「新建项目」与助手 `projects.create` 历史上各写一份：桌面建完项目立刻
 * 导入或生成剧本；助手只写一条空项目记录，造成「手机建的项目没有剧本正文、
 * 过不了剧本阶段确认」的语义分叉。
 *
 * 这里把「建项目记录 + 载入风格 + 准备剧本正文」收敛成一条流水线，
 * 两条入口只提供各自的输入（导入路径 / 是否创作剧本），不再各自复制实现。
 */

/** 建项目的输入：与桌面表单和助手工具字段同构。 */
export interface ProjectInitInput {
  title: string;
  brief?: string;
  styleGoal?: string;
  aspectRatio?: string;
  skillId?: string;
  automationPolicy?: unknown;
  workflow?: unknown;
  initialSetup?: unknown;
  initialScriptName?: unknown;
  frameConfig?: unknown;
}

/** 建项目后剧本正文的准备方式。 */
export type ScriptMode = "import" | "create" | "analyze";

export interface ProjectInitOptions {
  /** 导入剧本文件的绝对路径；与 scriptMode="import" 配合使用。 */
  sourcePath?: string;
  /** 剧本正文准备方式；省略表示本轮不准备正文。 */
  scriptMode?: ScriptMode;
}

/** 建项目结果：项目记录 + 剧本正文准备情况。 */
export interface ProjectInitResult {
  project: ProductionProject;
  /** 剧本正文是否已写入（导入或生成）。 */
  scriptPrepared: boolean;
  /** 剧本准备失败时的原因；项目本身已经创建成功。 */
  scriptIssue?: string;
}

export interface ProjectInitPort {
  root: string;
  uid: () => string;
  timestamp: () => string;
  saveProject: (project:ProductionProject) => ProductionProject;
  getProject: (id:string) => ProductionProject;
  active: Pick<Map<string,AbortController>,'set'|'delete'>;
  isClosed: () => boolean;
  closeStoreWhenIdle: () => void;
  skills: SkillBindingReader;
  importScript: (input:Record<string,unknown>) => Promise<ProductionProject>;
  generateScript: (input:Record<string,unknown>) => Promise<ProductionProject>;
}

export async function initProject(
  runtime: ProjectInitPort,
  input: ProjectInitInput,
  options: ProjectInitOptions = {},
): Promise<ProjectInitResult> {
  const {root, uid, timestamp, saveProject} = runtime;
  const workflow=input.workflow ?? (input.frameConfig!==undefined ? "frame-v1" : "legacy");
  ensure(workflow === "frame-v1"||workflow === "legacy", "项目制作流程无效");
  const frameConfig = workflow === "frame-v1" && input.frameConfig !== undefined ? normalizeFrameCreation(input.frameConfig) : undefined;
  const frameInput = workflow === "frame-v1" && input.frameConfig !== undefined ? record(input.frameConfig) : {};
  const aspectRatio = input.aspectRatio ?? "16:9";
  ensure(projectAspectRatios.some((ratio) => ratio === aspectRatio), "项目画幅仅支持 16:9 或 9:16");
  const format = projectFormats[aspectRatio as ProjectAspectRatio];
  const project: ProductionProject = {
    id: uid(),
    ...(workflow==="frame-v1" && input.initialSetup==="import" && typeof input.initialScriptName==="string" && input.initialScriptName
      ? {initialScriptName:path.basename(input.initialScriptName).slice(0,255)} : {}),
    ...(workflow==="frame-v1"&&(input.initialSetup==="generate"||input.initialSetup==="import")?{initialSetup:input.initialSetup}:{}),
    ...(workflow === "frame-v1" ? {frame: frameFromDefaults(frameConfig)} : {}),
    title: input.title,
    aspectRatio: aspectRatio as ProjectAspectRatio,
    exportPreset: format.exportPreset,
    brief: workflow === "frame-v1" ? frameIdea(input.brief ?? "") : String(input.brief || "").slice(0, 50000),
    styleGoal: String(input.styleGoal || "").slice(0, 10000),
    automationPolicy: workflow === "frame-v1" ? {mode:'manual',maxSubmissions:500,maxRetries:0} : automationPolicy(input.automationPolicy),
    script: "",
    scriptRevisions: [],
    references: [],
    referenceFrames: [],
    analysisCards: [],
    promptRevisions: [],
    samplingBatches: [],
    assets: [],
    shots: [],
    timeline: [],
    musicVolume: 0.2,
    createdAt: timestamp(),
    updatedAt: timestamp(),
  };
  const operationId = `project-create:${project.id}`, controller = new AbortController();
  runtime.active.set(operationId, controller);
  let saved = false, created: ProductionProject;
  try {
    await fs.mkdir(path.join(root, project.id), { recursive: true });
    if (project.frame) project.frame.creativeReferences = await copyCreationReferences(runtime, project.id, frameInput.references);
    if (input.skillId) {
      const reader = runtime.skills;
      const skill = structuredClone(await reader.getSkill(input.skillId));
      ensure(skill.quality.human === "approved", "请先在风格资产中完成人工复核");
      const identity = reader.captureSkillIdentity(skill);
      const approved = await assertSkillApprovedContent(skill);
      const relative = path.posix.join("skills", `${skill.id}-${uid()}`);
      const destination = path.join(root, project.id, relative);
      await copyTree(skill.root, destination);
      ensure((await captureSkillContent({root: destination, version: skill.version})).hash === approved.hash, '复制后的 Skill 与人工复核内容不一致，未应用到项目');
      project.skillId = skill.id;
      project.skillName = skill.title;
      project.skillVersion = skill.version;
      project.skillSnapshotPath = relative;
      project.skillHash = await snapshotHash(path.join(root, project.id, relative));
      await importSkillEvidence(runtime, project, { ...skill, root: path.join(root, project.id, relative) }, project.skillHash);
      await validateSkillBindingSources([skill], [approved]);
      reader.assertSkillIdentity([identity]);
    }
    ensure(!runtime.isClosed() && !controller.signal.aborted, "应用已关闭，本次项目未创建");
    created = saveProject(project); saved = true;
  } finally {
    if (!saved) await fs.rm(path.join(root, project.id), {recursive: true, force: true}).catch(() => undefined);
    runtime.active.delete(operationId); runtime.closeStoreWhenIdle();
  }
  const mode = options.scriptMode;
  if (!mode || project.frame) return {project: created, scriptPrepared: false};
  try {
    const updated = mode === "import"
      ? await runtime.importScript({projectId: created.id, path: options.sourcePath})
      : await runtime.generateScript({projectId: created.id, mode});
    return {project: updated, scriptPrepared: true};
  } catch (error) {
    // 剧本准备失败不应让已经建好的项目消失：
    // 调用方需要知道项目仍然存在，同时看到真正的原因。
    return {
      project: runtime.getProject(created.id),
      scriptPrepared: false,
      scriptIssue: error instanceof Error ? error.message : String(error),
    };
  }
}
