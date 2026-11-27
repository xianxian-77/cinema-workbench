import {createTaskRepository} from './repositories';
import {frameBreakdownAvailable, frameVideoTaskMatches, frameVideoSources, getFrameProgram} from './frame/state';
import { promises as fs } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { confined, ensure, fileList, readManifest } from "../core/files";
import { checkSkillReferences, localMarkdownReferences, resolveMarkdownReference, verifyEvidenceReview, type EvaluationEvidence } from "../core/skill-validation";
import type { SkillDetail, TestCaseResult, TrainingJob } from "../../shared/types";
import type { ProductionProject, ProductionTask } from "../../shared/production-types";
import { projectAspectRatio } from "../../shared/project-format";
import type { ProductionRuntime } from "./contracts";
import { matchesTimelineSignature, validateTimeline } from "./timeline-validation";
import { skillReviewState } from '../../shared/skill-review';
import { snapshotHash } from './evidence';
import { currentOpenFilmSignature, readOpenFilm } from './openfilm';
import {probeMedia,type MediaMetadata} from './media-probe';
import {videoDisplaySize,videoStreamDuration} from './media-validation';
import type {OpenFilmPort} from './editing-ports';

export interface SkillAuditPort {
  timestamp(): string;
  options: {core: {call(action: 'skills.get' | 'skills.check' | 'jobs.get', input: {id: string}): Promise<unknown>}};
}

export interface TrialAuditPort {
  timestamp(): string;
  options: {ffmpeg: string; ffprobe: string};
}

export interface AuditIssue {
  severity: "error" | "warning";
  targetId?: string;
  message: string;
}

export interface AuditResult {
  value: {
    kind: "project-audit" | "skill-audit" | "trial-audit";
    projectId?: string;
    skillId?: string;
    checkedAt: string;
    issues: AuditIssue[];
    visualReview: "requires-model-inspection" | "no-images";
    [key: string]: unknown;
  };
  images: string[];
}

function frame(ffmpeg: string, source: string, seconds: number, output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ["-v", "error", "-ss", String(seconds), "-i", source, "-frames:v", "1", "-vf", "scale=1024:1024:force_original_aspect_ratio=decrease", "-y", output], { stdio: ["ignore", "ignore", "pipe"] });
    let detail = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), 15000);
    child.stderr.on("data", (value) => { detail = (detail + String(value)).slice(-1000); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(detail || "无法解码视频抽样帧"));
    });
  });
}

function mediaDetails(ffprobe: string, filename: string): Promise<MediaMetadata> {
  return probeMedia(ffprobe,filename);
}

export async function inspectProject(
  runtime: OpenFilmPort & Pick<ProductionRuntime,'getTask'|'timestamp'>,
  project: ProductionProject,
  scope = "all",
  targetId?: string,
  candidate?: { revisionId?: string; taskId?: string; expectedOutput?: boolean },
): Promise<AuditResult> {
  const issues: AuditIssue[] = [];
  const images: string[] = [];
  const previews: Array<{ targetId: string; kind: string; seconds?: number; imageIndex: number }> = [];
  const media: Array<Record<string, unknown>> = [];
  const unsampled: Array<{ targetId: string; revisionId?: string; taskId?: string; reason: string }> = [];
  const directory = path.join(runtime.projectRoot(project.id), "inspections", randomUUID());
  await fs.mkdir(directory, { recursive: true });
  const add = (message: string, target?: string, severity: AuditIssue["severity"] = "error") => issues.push({ severity, targetId: target, message });
  const missingSeverity = candidate?.expectedOutput ? "error" : "warning";
  const includes = (stage: string) => scope === "all" || scope === stage;
  if (includes("script")) {
    if (!project.script.trim()) add("尚未编写剧本正文", undefined, missingSeverity);
    if (!project.brief.trim()) add("创作目标尚未说明", undefined, "warning");
  }
  const selectedTask = candidate?.taskId ? runtime.getTask(candidate.taskId) : undefined;
  ensure(!selectedTask || (selectedTask.projectId === project.id && selectedTask.kind === "video" && selectedTask.status === "completed" && selectedTask.filePath), "只能检查当前项目已完成的视频任务");
  if (selectedTask) { ensure(!targetId || targetId === selectedTask.targetId, "视频任务不属于指定镜头"); targetId = selectedTask.targetId; }
  if (candidate?.revisionId) {
    const owner = project.assets.find((asset) => asset.revisions.some((revision) => revision.id === candidate.revisionId));
    ensure(owner && (!targetId || owner.id === targetId), "图片版本不属于指定资产");
    targetId = owner.id;
  }
  const program = project.frame ? getFrameProgram(project) : undefined;
  const segment = program?.segments.find(item => item.id === targetId);
  if (project.frame && selectedTask) ensure(segment && program && selectedTask.targetType === 'segment' && frameVideoTaskMatches(project,program,segment,selectedTask), '片段视频与当前提示词或素材不一致');
  const assets = project.assets.filter((asset) => !targetId || asset.id === targetId);
  const shots = project.shots.filter((shot) => !targetId || shot.id === targetId);
  if (targetId && !assets.length && !shots.length && !segment) add("检查目标不属于当前项目", targetId);
  if (includes("assets")) {
    if (!project.assets.length) add("尚未从剧本提取资产", undefined, missingSeverity);
    for (const asset of assets) {
      if (!asset.prompt.trim()) add("资产缺少生成提示词", asset.id);
      const adopted = asset.revisions.find((revision) => revision.id === asset.adoptedRevisionId);
      if (asset.adoptedRevisionId && !adopted) add("采用的资产版本 ID 已失效", asset.id);
      if ((asset.sourceFrameIds || []).some((id) => !project.referenceFrames?.some((frame) => frame.id === id && frame.status === "ready"))) add("资产引用的证据帧不存在或尚未取得", asset.id);
      if (!adopted) add("资产尚未人工采用图片版本", asset.id, "warning");
      const latest = candidate?.revisionId ? asset.revisions.find((revision) => revision.id === candidate.revisionId) : asset.revisions.at(-1);
      const revisions = [latest, adopted].filter((revision, index, all) => revision && all.findIndex((entry) => entry?.id === revision.id) === index);
      if (!revisions.length) { add("资产尚无实际图片", asset.id, missingSeverity); continue; }
      for (const revision of revisions) {
      if (!revision) continue;
      try {
        const located = await runtime.resolveAsset(project.id, revision.imagePath);
        const stat = await fs.stat(located.filename);
        if (!stat.size || stat.size > 100 * 1024 * 1024) throw new Error("图片为空或超过检查上限 100MB");
        const metadata = await sharp(located.filename).metadata();
        if (!metadata.width || !metadata.height) throw new Error("无法解码图片尺寸");
        if (metadata.width * metadata.height > 40 * 1024 * 1024) throw new Error("图片像素超过本次检查上限 4000 万");
        await sharp(located.filename).stats();
        media.push({ kind: "image", targetId: asset.id, revisionId: revision.id, width: metadata.width, height: metadata.height, adopted: adopted?.id === revision.id, latest: latest?.id === revision.id });
        const assetPreviewLimit = (includes("video") || includes("edit")) && project.shots.some((shot) => shot.videoPath) ? 6 : 12;
        if (images.length < assetPreviewLimit) {
          const output = path.join(directory, `${images.length}.png`);
          await sharp(located.filename).resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).png().toFile(output);
          previews.push({ targetId: asset.id, kind: `image:${revision.id}`, imageIndex: images.length });
          images.push(output);
        } else unsampled.push({ targetId: asset.id, revisionId: revision.id, reason: "预览预算已满，需指定 targetId/revisionId 单独检查" });
      } catch (error) { add(`资产图片无法读取：${error instanceof Error ? error.message : String(error)}`, asset.id); }
      }
    }
  }
  if (includes("shots")) {
    if (!project.shots.length&&!frameBreakdownAvailable(project)) add("尚未采用分场", undefined, missingSeverity);
    const orders = new Set<number>();
    for (const shot of shots) {
      if (orders.has(shot.order)) add("镜头顺序重复", shot.id);
      orders.add(shot.order);
      if (!shot.prompt.trim() || !shot.scriptSegment.trim()) add("镜头提示词或对应剧本片段缺失", shot.id);
      if (!Number.isFinite(shot.duration) || (project.frame ? shot.duration <= 0 : shot.duration < 4 || shot.duration > 30)) add(project.frame ? "镜头时长须为正数" : "镜头时长须为 4–30 秒", shot.id);
      if (!shot.assetIds.length || shot.assetIds.some((id) => !project.assets.some((asset) => asset.id === id))) add("镜头资产关联缺失或失效", shot.id);
      if ((shot.sourceFrameIds || []).some((id) => !project.referenceFrames?.some((frame) => frame.id === id && frame.status === "ready"))) add("镜头引用的证据帧不存在或尚未取得", shot.id);
      if (!project.script.includes(shot.scriptSegment)) add("镜头对应原文与当前剧本不一致", shot.id, "warning");
      if (shot.stale) add("上游内容已变化，已有视频过期", shot.id);
    }
  }
  if (includes("video") || includes("edit")) {
    const videoTargets = project.frame ? frameVideoSources(project,createTaskRepository(runtime.store).adopted(project))
      .filter(source => !targetId || source.sourceId === targetId)
      .map(source => ({id:source.sourceId,title:source.title,duration:source.duration,inSeconds:source.inSeconds,outSeconds:source.outSeconds,videoPath:source.task?.filePath,adoptedTaskId:source.task?.id,stale:Boolean(program?.segments.find(item => item.id === source.sourceId)?.adoptedTaskId && !source.task)})) : shots.map(shot=>({...shot,inSeconds:0,outSeconds:shot.duration}));
    for(let index=0;index<videoTargets.length;index++){
      const target=videoTargets[index];
      if(selectedTask?.targetId===target.id){
        const required=program?.segments.find(item=>item.id===target.id)?.duration??target.duration;
        const playback=program?.segments.find(item=>item.id===target.id&&item.adoptedTaskId===selectedTask.id)?.adoptedPlayback;
        videoTargets[index]={...target,stale:project.frame?false:target.stale,videoPath:selectedTask.filePath,adoptedTaskId:selectedTask.id,duration:playback?playback.outSeconds-playback.inSeconds:required,inSeconds:playback?.inSeconds??0,outSeconds:playback?.outSeconds??required};
      }
    }
    if (project.frame && !videoTargets.length) add('尚无当前视频片段方案', targetId, missingSeverity);
    const videoShots = videoTargets.filter((shot) => shot.videoPath || selectedTask?.targetId === shot.id).map((shot) => selectedTask?.targetId === shot.id ? { ...shot, videoPath: selectedTask.filePath! } : shot);
    if (includes("video")) for (const shot of videoTargets) {
      if (!shot.videoPath && !selectedTask) add("镜头尚未生成实际视频", shot.id, missingSeverity);
      else if (shot.stale) add("镜头视频已过期", shot.id);
      const task = shot.adoptedTaskId ? runtime.store.get<ProductionTask>("task", shot.adoptedTaskId) : undefined;
      if (shot.videoPath && (task?.status !== "completed" || task.filePath !== shot.videoPath)) add("镜头未采用对应已完成任务", shot.id);
    }
    for (const shot of videoShots.slice(0, 24)) {
      try {
        const located = await runtime.resolveAsset(project.id, shot.videoPath!);
        const metadata = await mediaDetails(runtime.options.ffprobe, located.filename);
        const video = metadata.streams?.find((stream) => stream.codec_type === "video");
        if (!video) throw new Error("缺少视频轨道");
        const declaredDuration=videoStreamDuration(metadata);
        const duration = Number.isFinite(declaredDuration)?declaredDuration:Number(metadata.format?.duration);
        if (!Number.isFinite(duration) || duration <= 0) throw new Error("实际时长无效");
        if (duration + 0.05 < shot.outSeconds || shot.inSeconds < 0 || shot.outSeconds <= shot.inSeconds) add(`实际视频 ${duration.toFixed(2)} 秒，不能覆盖采用范围 ${shot.inSeconds}–${shot.outSeconds} 秒`, shot.id);
        const expectedRatio = projectAspectRatio(project) === "9:16" ? 9 / 16 : 16 / 9;
        const display=videoDisplaySize(metadata);
        if (!display.width || !display.height || Math.abs(display.width / display.height - expectedRatio) > 0.03) add(`视频尺寸 ${display.width || "?"}×${display.height || "?"} 与项目画幅 ${projectAspectRatio(project)} 不符`, shot.id);
        const [numerator, denominator] = (video.avg_frame_rate || "0/1").split("/").map(Number);
        const fps = denominator ? numerator / denominator : numerator;
        if (!Number.isFinite(fps) || fps <= 0) add("无法确认实际帧率", shot.id, "warning");
        const adoptedId=project.frame?program?.segments.find(item=>item.id===shot.id)?.adoptedTaskId:project.shots.find(item=>item.id===shot.id)?.adoptedTaskId;
        media.push({ kind: "video", targetId: shot.id, taskId: selectedTask?.id || shot.adoptedTaskId, duration, inSeconds:shot.inSeconds,outSeconds:shot.outSeconds,...display, fps, audio: metadata.streams?.some((stream) => stream.codec_type === "audio"), adopted: !selectedTask || selectedTask.id === adoptedId });
        if (images.length >= 12) unsampled.push({ targetId: shot.id, taskId: selectedTask?.id || shot.adoptedTaskId, reason: "预览预算已满，需指定 targetId/taskId 单独检查" });
        for (const fraction of [0.1, 0.5, 0.9]) {
          if (images.length >= 12) break;
          const output = path.join(directory, `${images.length}.png`);
          const seconds = Math.max(shot.inSeconds, Math.min(shot.outSeconds - 0.05, shot.inSeconds+(shot.outSeconds-shot.inSeconds)*fraction));
          await frame(runtime.options.ffmpeg, located.filename, seconds, output);
          await sharp(output).metadata();
          previews.push({ targetId: shot.id, kind: "video-frame", seconds, imageIndex: images.length });
          images.push(output);
        }
      } catch (error) { add(`镜头视频检查失败：${error instanceof Error ? error.message : String(error)}`, shot.id); }
    }
    if (videoShots.length > 24) {
      add("本次仅检查前 24 个实际视频；请对其余镜头逐项检查", undefined, "warning");
      unsampled.push(...videoShots.slice(24).map((shot) => ({ targetId: shot.id, taskId: shot.adoptedTaskId, reason: "元数据预算已满，需指定 targetId 单独检查" })));
    }
  }
  if (includes("edit")) {
    if (project.openFilm) {
      const film = await readOpenFilm(runtime, project);
      for (const issue of film.issues) add(`剪辑：${issue.message}`, issue.clipId, issue.severity === "warning" ? "warning" : "error");
      if (!film.exists) add("OpenFilm 工程不存在", undefined, missingSeverity);
    } else if (!project.timeline.length) add("尚未组装剪辑时间线", undefined, missingSeverity);
    else { const validation = await validateTimeline(runtime, project); for (const issue of validation.issues) add(`剪辑：${issue.message}`, issue.clipId); }
    if (!project.lastExportTaskId) add("尚未导出当前版本成片", undefined, missingSeverity);
  }
  if (includes("edit") && project.lastExportTaskId) {
    try {
      const exported = runtime.getTask(project.lastExportTaskId);
      if (exported.status !== "completed" || !exported.filePath) throw new Error("导出任务尚未完成");
      const current = project.openFilm ? exported.exportSignature === currentOpenFilmSignature(await readOpenFilm(runtime, project)) : matchesTimelineSignature(project, exported.exportSignature);
      if (!current) throw new Error("成片不是当前剪辑工程版本");
      const located = await runtime.resolveAsset(project.id, exported.filePath);
      const metadata = await mediaDetails(runtime.options.ffprobe, located.filename);
      const video = metadata.streams?.find((stream) => stream.codec_type === "video");
      if (!video) throw new Error("导出文件缺少视频轨道");
      const declaredDuration=videoStreamDuration(metadata);
      const duration = Number.isFinite(declaredDuration)?declaredDuration:Number(metadata.format?.duration);
      const expectedDuration = project.openFilm ? (await readOpenFilm(runtime, project)).duration : project.timeline.reduce((sum, clip) => sum + clip.outSeconds - clip.inSeconds, 0);
      if (!Number.isFinite(duration) || Math.abs(duration - expectedDuration) > 0.25) add(`成片实际时长 ${duration} 秒，与时间线 ${expectedDuration} 秒不符`);
      const expectedRatio = projectAspectRatio(project) === "9:16" ? 9 / 16 : 16 / 9;
      const display=videoDisplaySize(metadata);
      if (!display.width || !display.height || Math.abs(display.width / display.height - expectedRatio) > 0.03) add(`成片尺寸 ${display.width || "?"}×${display.height || "?"} 与项目画幅不符`);
      const [numerator, denominator] = (video.avg_frame_rate || "0/1").split("/").map(Number);
      const fps = denominator ? numerator / denominator : numerator;
      if (!Number.isFinite(fps) || fps <= 0) add("成片帧率无法确认");
      media.push({ kind: "export", taskId: exported.id, duration, width: video.width, height: video.height, fps, audio: metadata.streams?.some((stream) => stream.codec_type === "audio") });
      if (images.length >= 12) unsampled.push({ targetId: project.id, taskId: exported.id, reason: "成片仅检查元数据，需 scope:edit 单独抽样" });
      for (const fraction of [0.1, 0.5, 0.9]) {
        if (images.length >= 12 || !Number.isFinite(duration) || duration <= 0) break;
        const seconds = Math.max(0, Math.min(duration - 0.05, duration * fraction));
        const output = path.join(directory, `${images.length}.png`);
        await frame(runtime.options.ffmpeg, located.filename, seconds, output);
        previews.push({ targetId: project.id, kind: "export-frame", seconds, imageIndex: images.length });
        images.push(output);
      }
    } catch (error) { add(`成片检查失败：${error instanceof Error ? error.message : String(error)}`); }
  }
  if (project.skillId && !project.skillHash) add("项目风格缺少冻结版本 hash", undefined, "warning");
  return {
    value: {
      kind: "project-audit", projectId: project.id, checkedAt: runtime.timestamp(), scope,
      aspectRatio: projectAspectRatio(project), issues, media, previews, unsampled,
      counts: { assets: assets.length, shots: shots.length, clips: project.timeline.length, sampledImages: images.length },
      visualReview: images.length ? "requires-model-inspection" : "no-images",
      limits: "结构检查不等于画面质量通过。图片/视频抽样最多 12 张，视频元数据最多 24 个；未抽样部分不能宣称视觉检查通过，音频仅检查轨道存在。",
    },
    images,
  };
}

export async function inspectSkill(runtime: SkillAuditPort, id: string): Promise<AuditResult> {
  const detail = await runtime.options.core.call("skills.get", { id }) as SkillDetail;
  const { skill } = detail;
  const issues: AuditIssue[] = [];
  let manifest: { name: string; description: string } | undefined;
  try { manifest = await readManifest(skill.root); }
  catch (error) { issues.push({ severity: "error", message: error instanceof Error ? error.message : String(error) }); }
  const files = await fileList(skill.root);
  if (manifest && manifest.name !== skill.slug) issues.push({ severity: "error", message: "SKILL.md 的 name 与库中技能标识不一致" });
  let freshChecks: TestCaseResult[] = [];
  try {
    const checked = await runtime.options.core.call("skills.check", { id }) as { checks: TestCaseResult[] };
    freshChecks = checked.checks;
    for (const item of freshChecks) if (!item.passed) issues.push({ severity: "error", message: `${item.name}：${item.detail}` });
  } catch { issues.push({ severity: "warning", message: "未取得当前版本的完整结构检查结果，不得以旧报告代替本次检查" }); }
  if (skill.quality.structure === "failed") issues.push({ severity: "error", message: "已有结构检查失败项" });
  if (skill.quality.behavior !== "passed") issues.push({ severity: "warning", message: "行为测试尚未通过，不能仅凭文件存在认定可用" });
  if (skill.quality.human !== "approved") issues.push({ severity: "warning", message: "等待人工复核，不能绑定正式项目或发布" });
  let reports: TrainingJob["reports"] = [];
  let reportCurrent = false;
  if (skill.sourceJobId) {
    try {
      const job = await runtime.options.core.call("jobs.get", { id: skill.sourceJobId }) as TrainingJob;
      const state = skillReviewState(job, skill);
      reports = job.reports;
      reportCurrent = state.current;
      if (!reportCurrent && reports.length) issues.push({severity: 'warning', message: '已有报告属于历史版本，请调用 skills.validate 验证当前版本'});
      if (reportCurrent) for (const item of state.report?.cases || []) if (!item.passed) issues.push({ severity: "error", message: `${item.name}：${item.detail}` });
    } catch {issues.push({severity: 'warning', message: '来源任务已不可读取，请验证当前版本，不能用历史状态代替'});}
  }
  const entry = files.find((file) => file.path === "SKILL.md");
  const instructions = entry && entry.bytes <= 200000 ? await fs.readFile(await confined(skill.root, entry.path), "utf8") : "";
  const referencedFiles: string[] = [];
  if (!freshChecks.some((check) => check.name === "技能本地引用")) {
    for (const check of await checkSkillReferences(skill.root)) if (!check.passed) issues.push({ severity: "error", message: `引用文件缺失或路径无效：${check.detail}` });
  }
  for (const target of localMarkdownReferences(instructions)) {
    try {
      const relative = resolveMarkdownReference("SKILL.md", target);
      if (relative && (await fs.stat(await confined(skill.root, relative))).isFile()) referencedFiles.push(relative);
    } catch {}
  }
  const referencePreviews: Array<{path: string; text: string}> = [];
  for (const relative of [...new Set(referencedFiles)].filter(file => /\.md$/i.test(file)).slice(0, 4)) {
    const entry = files.find(file => file.path === relative);
    if (entry && entry.bytes <= 200000) referencePreviews.push({path: relative, text: (await fs.readFile(await confined(skill.root, relative), 'utf8')).slice(0, 5000)});
  }
  const tests = files.find((file) => file.path === "tests.json");
  let declaredTests: unknown;
  if (tests && tests.bytes <= 200000) {
    try {
      const parsed = JSON.parse(await fs.readFile(await confined(skill.root, tests.path), "utf8")) as { cases?: Array<{ name?: string; prompt?: string; expected?: string }> };
      if (!Array.isArray(parsed.cases) || parsed.cases.length < 2 || parsed.cases.length > 6 || !parsed.cases.every((item) => [item.name, item.prompt, item.expected].every((value) => typeof value === "string" && value.trim()))) throw new Error("tests.json 应包含 2–6 条有效 name/prompt/expected 用例");
      declaredTests = parsed;
    } catch (error) { issues.push({ severity: "error", message: `声明用例无效：${error instanceof Error ? error.message : String(error)}` }); }
  }
  const images: string[] = [];
  for (const file of files.filter((item) => /\.(png|jpe?g|webp)$/i.test(item.path)).slice(0, 4)) {
    try {
      const filename = await confined(skill.root, file.path);
      if (file.bytes <= 50 * 1024 * 1024) { await sharp(filename).metadata(); images.push(filename); }
    } catch { issues.push({ severity: "error", message: `参考图无法读取：${file.path}` }); }
  }
  return { value: {
    kind: "skill-audit", skillId: skill.id, title: skill.title, checkedAt: runtime.timestamp(), issues, manifest,
    version: skill.version, contentHash: await snapshotHash(skill.root), quality: skill.quality, instructions, reports, reportCurrent, freshChecks, referencedFiles, referencePreviews, declaredTests,
    // 复核作废的事实必须出现在检查结果里：
    // 否则用户看到「人工复核：待确认」时，不知道是还没复核，还是复核被重置过。
    reviewInvalidated: skill.reviewInvalidated,
    files: files.slice(0, 200), totalFiles: files.length,
    visualReview: images.length ? "requires-model-inspection" : "no-images",
    limits: "仅读取实际文件、元数据和已有测试报告。人工复核独立于自动检查；未运行的行为测试不可宣称通过。",
  }, images };
}

export async function inspectTrial(runtime: TrialAuditPort, root: string, trialId: string, skillId: string, evidenceProvenance?: EvaluationEvidence): Promise<AuditResult> {
  const files = (await fileList(root)).filter((file) => !file.path.startsWith(".agents/") && !file.path.startsWith(".codex/"));
  const issues: AuditIssue[] = [];
  const images: string[] = [];
  const artifacts: Array<Record<string, unknown>> = [];
  const unsampled: string[] = [];
  let evidenceCheck: Awaited<ReturnType<typeof verifyEvidenceReview>> | undefined;
  if (evidenceProvenance || files.some((file) => file.path === "evidence-context.json")) {
    try {
      let manifest: EvaluationEvidence & { visualEvidenceRequired?: boolean };
      if (evidenceProvenance) manifest = {...evidenceProvenance, visualEvidenceRequired: true};
      else {
        const manifestFile = await confined(root, "evidence-context.json");
        ensure((await fs.stat(manifestFile)).size <= 2 * 1024 * 1024, "原图清单过大");
        manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
      }
      if (manifest.visualEvidenceRequired) {
        ensure(Array.isArray(manifest.frames) && manifest.frames.every((item) => item && typeof item.id === "string" && typeof item.path === "string" && item.path.startsWith(".agents/skills/") && typeof item.sha256 === "string"), "原图清单无效");
        ensure(Array.isArray(manifest.errors) && manifest.errors.every((item) => typeof item === "string"), "原图缺口清单无效");
        const result = await fs.readFile(await confined(root, "result.md"), "utf8").catch(() => "");
        evidenceCheck = await verifyEvidenceReview(root, manifest, result);
        for (const message of evidenceCheck.errors) issues.push({ severity: "error", message });
        for (const item of manifest.frames.slice(0, 6)) {
          try { const filename = await confined(root, item.path); await sharp(filename).metadata(); images.push(filename); }
          catch { issues.push({ severity: "error", message: `试用原图无法读取：${item.id}` }); }
        }
      }
    } catch (error) { issues.push({ severity: "error", message: `试用原图核验失败：${error instanceof Error ? error.message : String(error)}` }); }
  }
  const directory = path.join(root, ".studio", "inspection", randomUUID());
  await fs.mkdir(directory, { recursive: true });
  let textBudget = 80000;
  const productFiles = files.filter((file) => !["evidence-context.json", "evidence-review.json", "evidence-check.json"].includes(file.path));
  if (!productFiles.length) issues.push({ severity: "error", message: "试用没有生成实际产物文件，不能仅凭模型回复或证据清单认定完成" });
  for (const file of files.slice(0, 200)) {
    const filename = await confined(root, file.path);
    if (/\.(md|txt|json|yaml|yml|toml|html|css|csv)$/i.test(file.path) && file.bytes <= 2 * 1024 * 1024 && textBudget > 0) {
      const text = await fs.readFile(filename, "utf8");
      const content = text.slice(0, Math.min(textBudget, 20000));
      textBudget -= content.length;
      artifacts.push({ path: file.path, bytes: file.bytes, content, truncated: content.length < text.length });
      if (/\.json$/i.test(file.path)) {
        try { JSON.parse(text); } catch { issues.push({ severity: "error", message: `JSON 产物无法解析：${file.path}` }); }
      }
    } else if (/\.(png|jpe?g|webp)$/i.test(file.path)) {
      try {
        const metadata = await sharp(filename).metadata();
        if (!metadata.width || !metadata.height) throw new Error("图片尺寸无效");
        artifacts.push({ path: file.path, width: metadata.width, height: metadata.height });
        if (images.length < 12) {
          const output = path.join(directory, `${images.length}.png`);
          await sharp(filename).resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).png().toFile(output);
          images.push(output);
        } else unsampled.push(file.path);
      } catch (error) { issues.push({ severity: "error", message: `${file.path}：${error instanceof Error ? error.message : String(error)}` }); }
    } else if (/\.(mp4|mov|mkv|webm|m4v)$/i.test(file.path)) {
      try {
        const metadata = await mediaDetails(runtime.options.ffprobe, filename);
        const video = metadata.streams?.find((stream) => stream.codec_type === "video");
        const duration = Number(metadata.format?.duration || video?.duration);
        if (!video || !Number.isFinite(duration) || duration <= 0) throw new Error("缺少有效视频轨道或时长");
        artifacts.push({ path: file.path, ...video, duration, audio: metadata.streams?.some((stream) => stream.codec_type === "audio") });
        if (images.length < 12) {
          const output = path.join(directory, `${images.length}.png`);
          await frame(runtime.options.ffmpeg, filename, Math.max(0, duration / 2), output);
          images.push(output);
        } else unsampled.push(file.path);
      } catch (error) { issues.push({ severity: "error", message: `${file.path}：${error instanceof Error ? error.message : String(error)}` }); }
    } else unsampled.push(file.path);
  }
  return { value: {
    kind: "trial-audit", trialId, skillId, checkedAt: runtime.timestamp(), issues, artifacts, unsampled, evidenceCheck,
    files: files.slice(0, 200), totalFiles: files.length,
    visualReview: images.length ? "requires-model-inspection" : "no-images",
    limits: "仅检查试用实际生成文件；文字预览总计最多 8 万字符，图片最多 12 张，声音仅核对轨道。未抽样文件不能宣称已检查。",
  }, images };
}
