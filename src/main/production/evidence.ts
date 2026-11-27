import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { confined, ensure, fileList } from "../core/files";
import type { SkillRecord, TrainingJob } from "../../shared/types";
import type { ProductionProject, PromptRevision } from "../../shared/production-types";
import type { ProductionOptions, ProductionRuntime } from "./contracts";
import { sharedProjectRoot } from "./episodes";

export type EvidenceRuntime=Pick<ProductionRuntime,'root'|'timestamp'>;
export type EvidenceSyncRuntime=EvidenceRuntime & {options:{core:Pick<ProductionOptions['core'],'call'>}};

export async function snapshotHash(root: string): Promise<string> {
  const hash = createHash("sha256");
  for (const entry of await fileList(root, true)) {
    const bytes = await fs.readFile(await confined(root, entry.path));
    hash.update(entry.path).update("\0").update(String(bytes.length)).update("\0").update(bytes);
  }
  return hash.digest("hex");
}

export function validateSourceFrameIds(project: ProductionProject, value: unknown): string[] {
  ensure(Array.isArray(value) && value.every((id) => typeof id === "string"), "参考帧列表无效");
  const ids = [...new Set(value as string[])];
  ensure(ids.every((id) => project.referenceFrames?.some((frame) => frame.id === id && frame.status === "ready")), "引用了当前项目中不存在或未读取的参考帧");
  return ids;
}

export function recordPromptRevision(
  project: ProductionProject,
  targetKind: PromptRevision["targetKind"],
  targetId: string,
  prompt: string,
  frameIds: string[],
  uid: () => string,
  timestamp: () => string,
): PromptRevision {
  const ids = validateSourceFrameIds(project, frameIds);
  project.promptRevisions ||= [];
  const previous = project.promptRevisions.filter((revision) => revision.targetKind === targetKind && revision.targetId === targetId);
  const unchanged = previous.find((revision) => revision.adopted && revision.prompt === prompt && JSON.stringify(revision.sourceFrameIds) === JSON.stringify(ids));
  if (unchanged) return unchanged;
  previous.forEach((revision) => { revision.adopted = false; });
  const revision: PromptRevision = { id: uid(), targetKind, targetId, prompt, sourceFrameIds: ids, adopted: true, createdAt: timestamp() };
  project.promptRevisions.push(revision);
  const target = targetKind === "shot" ? project.shots.find((shot) => shot.id === targetId) : project.assets.find((asset) => asset.id === targetId);
  if (target) { target.sourceFrameIds = ids; target.promptVersion = previous.length + 1; }
  return revision;
}

async function copyEvidenceImage(runtime: EvidenceRuntime, project: ProductionProject, source: string, namespace: string, id: string): Promise<string> {
  const extension = path.extname(source).toLowerCase();
  ensure([".png", ".jpg", ".jpeg", ".webp"].includes(extension), "参考帧不是支持的图片文件");
  ensure((await fs.stat(source)).isFile(), "参考帧文件不可读");
  const relative = path.join("evidence", namespace.replace(/[^a-zA-Z0-9_-]/g, "_"), `${id.replace(/[^a-zA-Z0-9_-]/g, "_")}${extension}`);
  const target = await confined(sharedProjectRoot(runtime, project), relative, true);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(source, target);
  return relative;
}

function seconds(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return 0;
  const parts = value.split(":").map(Number);
  return parts.every(Number.isFinite) ? parts.reduce((sum, part) => sum * 60 + part, 0) : 0;
}

async function libraryRows(root: string): Promise<Array<Record<string, unknown>>> {
  const rows = new Map<string, Record<string, unknown>>();
  for (const filename of ["library.json", "参考帧索引.json", "构图参考帧索引.json", "情绪色彩氛围参考帧索引.json", "人物表演参考帧索引.json"]) {
    let data: { frames?: unknown[] };
    try { data = JSON.parse(await fs.readFile(await confined(root, `references/${filename}`), "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    for (const value of data.frames || []) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const row = value as Record<string, unknown>;
      if (typeof row.id === "string") rows.set(row.id, { ...rows.get(row.id), ...row });
    }
    if (filename === "library.json" && rows.size) break;
  }
  return [...rows.values()];
}

export async function importSkillEvidence(runtime: EvidenceRuntime, project: ProductionProject, skill: Pick<SkillRecord, "id" | "root" | "title" | "version" | "sourceJobId">, contentHash?: string): Promise<void> {
  project.referenceFrames ||= [];
  project.analysisCards ||= [];
  project.samplingBatches ||= [];
  const fingerprint = contentHash || await snapshotHash(skill.root);
  const namespace = `${skill.id}:${skill.version}:${fingerprint}`;
  for (const row of await libraryRows(skill.root)) {
    const sourceId = String(row.source_id || "unknown");
    const sampled = project.referenceFrames.find((frame) => frame.sourceFrameId === row.id && frame.snapshotHash === fingerprint) || (skill.sourceJobId ? project.referenceFrames.find((frame) => frame.sourceFrameId === row.id && !frame.snapshotHash && project.samplingBatches?.some((batch) => batch.id === frame.samplingBatchId && batch.jobId === skill.sourceJobId && batch.sourceId === sourceId)) : undefined);
    let frameId = sampled?.id || `skill:${namespace}:${String(row.id)}`;
    const referenceId = sampled?.referenceId || `skill:${skill.id}:${sourceId}`;
    const batchId = sampled?.samplingBatchId || `skill:${namespace}:${sourceId}`;
    const existing = sampled || project.referenceFrames.find((frame) => frame.id === frameId);
    if (sampled && !sampled.snapshotHash) {
      const oldId = sampled.id;
      sampled.id = `${oldId}:skill-${fingerprint}`;
      frameId = sampled.id;
      sampled.snapshotHash = fingerprint;
      for (const batch of project.samplingBatches) batch.frameIds = batch.frameIds.map((id) => id === oldId ? sampled!.id : id);
      for (const reference of project.references) reference.frameIds = (reference.frameIds || []).map((id) => id === oldId ? sampled!.id : id);
      for (const card of project.analysisCards) if (card.frameId === oldId) card.frameId = sampled.id;
      for (const revision of project.promptRevisions || []) revision.sourceFrameIds = revision.sourceFrameIds.map((id) => id === oldId ? sampled!.id : id);
      for (const asset of project.assets) asset.sourceFrameIds = (asset.sourceFrameIds || []).map((id) => id === oldId ? sampled!.id : id);
      for (const shot of project.shots) shot.sourceFrameIds = (shot.sourceFrameIds || []).map((id) => id === oldId ? sampled!.id : id);
    }
    if (!project.references.some((reference) => reference.id === referenceId)) {
      const url = typeof row.source_url === "string" && /^https?:\/\//.test(row.source_url) ? row.source_url : "";
      project.references.push({ id: referenceId, name: String(row.film || sourceId), kind: url ? "url" : "text", value: url || `来源登记：${sourceId}（${skill.title || skill.id} ${skill.version}）`, confirmed: false, startSeconds: 0, frameIds: [] });
    }
    let batch = project.samplingBatches.find((item) => item.id === batchId);
    if (!batch) {
      batch = { id: batchId, referenceId, jobId: skill.sourceJobId || "", sourceId, snapshotHash: fingerprint, status: "ready", detail: `已从风格包 ${skill.version} 读取实际帧和分析卡；原片连续视听未由此验证。`, frameIds: [], createdAt: runtime.timestamp() };
      project.samplingBatches.push(batch);
    }
    if (!existing || existing.status !== "ready") {
      const frame = existing || { id: frameId, referenceId, samplingBatchId: batchId, sourceFrameId: String(row.id), snapshotHash: fingerprint, timecode: seconds(row.seconds ?? row.timecode), status: "ready" as "ready" | "failed", certainty: "unverified" as const, imagePath: undefined as string | undefined, detail: String(row.caution || "待核验实际画面与分析结论") };
      try { ensure(typeof row.image === "string", "索引缺少图片路径"); frame.imagePath = await copyEvidenceImage(runtime, project, await confined(skill.root, row.image), namespace, String(row.id)); frame.status = "ready"; }
      catch (error) { frame.status = "failed"; frame.detail = error instanceof Error ? error.message : String(error); batch.status = "limited"; }
      if (!existing) project.referenceFrames.push(frame);
    }
    if (!batch.frameIds.includes(frameId)) batch.frameIds.push(frameId);
    const reference = project.references.find((item) => item.id === referenceId)!;
    reference.frameIds ||= [];
    if (!reference.frameIds.includes(frameId)) reference.frameIds.push(frameId);
    if (project.analysisCards.some((card) => card.frameId === frameId)) continue;
    const paths = { lighting: row.card, composition: row.composition_card, atmosphere: row.atmosphere_card, performance: row.performance_card };
    const content: Record<string, string> = {};
    for (const [dimension, relative] of Object.entries(paths)) {
      if (typeof relative !== "string") continue;
      try { content[dimension] = (await fs.readFile(await confined(skill.root, relative), "utf8")).slice(0, 100000); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    if (Object.keys(content).length) project.analysisCards.push({ id: `analysis:${frameId}`, frameId, ...content, certainty: "unverified", sourcePath: JSON.stringify(paths), reviewed: false, createdAt: runtime.timestamp() });
  }
}

export async function syncProjectEvidence(runtime: EvidenceSyncRuntime, project: ProductionProject, job: TrainingJob): Promise<void> {
  project.samplingBatches ||= [];
  project.referenceFrames ||= [];
  const linked = new Set<string>();
  for (const source of job.sources || []) {
    const registered = project.samplingBatches.find((batch) => batch.id === `${job.id}:${source.id}`);
    const reference = registered ? project.references.find((item) => item.id === registered.referenceId && item.kind === source.kind && item.value === source.original) : project.references.find((item) => !linked.has(item.id) && item.kind === source.kind && item.value === source.original);
    if (!reference) continue;
    linked.add(reference.id);
    const batchId = `${job.id}:${source.id}`;
    let batch = project.samplingBatches.find((item) => item.id === batchId);
    if (!batch) { batch = { id: batchId, referenceId: reference.id, jobId: job.id, sourceId: source.id, status: source.status, detail: source.detail, frameIds: [], createdAt: job.createdAt }; project.samplingBatches.push(batch); }
    batch.status = source.status;
    batch.detail = source.detail;
    for (const sample of source.frames || []) {
      const id = `${job.id}:${sample.id}`;
      const existing = project.referenceFrames.find((frame) => frame.id === id || (frame.sourceFrameId === sample.id && frame.samplingBatchId === batchId));
      if (!existing || existing.status !== "ready") {
        const frame = existing || { id, referenceId: reference.id, samplingBatchId: batchId, sourceFrameId: sample.id, timecode: sample.seconds, status: "ready" as "ready" | "failed", certainty: "unverified" as const, imagePath: undefined as string | undefined, detail: "已读取采样文件；画面与结论待人工核验" };
        try { frame.imagePath = await copyEvidenceImage(runtime, project, sample.path, job.id, sample.id); frame.status = "ready"; frame.detail = "已读取采样文件；画面与结论待人工核验"; }
        catch (error) { frame.status = "failed"; frame.detail = error instanceof Error ? error.message : String(error); batch.status = "limited"; }
        if (!existing) project.referenceFrames.push(frame);
      }
      if (!batch.frameIds.includes(id)) batch.frameIds.push(id);
      reference.frameIds ||= [];
      if (!reference.frameIds.includes(id)) reference.frameIds.push(id);
    }
  }
  if (project.skillId && project.skillSnapshotPath) {
    const root = await confined(sharedProjectRoot(runtime, project), project.skillSnapshotPath);
    if (!project.referenceFrames.some((frame) => frame.snapshotHash === project.skillHash)) {
      await importSkillEvidence(runtime, project, { id: project.skillId, root, title: project.title, version: project.skillVersion || "unknown", sourceJobId: job.skillId === project.skillId ? job.id : undefined }, project.skillHash);
    }
  } else if (job.skillId) {
    const detail = await runtime.options.core.call("skills.get", { id: job.skillId }) as { skill: SkillRecord };
    await importSkillEvidence(runtime, project, detail.skill);
  }
  const uniqueFrames = new Map<string, typeof project.referenceFrames[number]>();
  for (const frame of project.referenceFrames) {
    const key = frame.snapshotHash ? `${frame.snapshotHash}:${frame.sourceFrameId || frame.id}` : frame.id;
    if (!uniqueFrames.has(key)) uniqueFrames.set(key, frame);
  }
  project.referenceFrames = [...uniqueFrames.values()];
}

export function mergeProjectEvidence(current: ProductionProject, incoming: ProductionProject): ProductionProject {
  const existingReferenceIds = new Set(current.references.map((reference) => reference.id));
  for (const reference of incoming.references) {
    const existing = current.references.find((item) => item.id === reference.id);
    if (existing) existing.frameIds = [...new Set([...(existing.frameIds || []), ...(reference.frameIds || [])])];
    else if (reference.id.startsWith("skill:")) current.references.push(reference);
  }
  current.referenceFrames ||= [];
  for (const frame of incoming.referenceFrames || []) {
    if (!existingReferenceIds.has(frame.referenceId) && !frame.referenceId.startsWith("skill:")) continue;
    if (current.referenceFrames.some((item) => item.snapshotHash && item.snapshotHash === frame.snapshotHash && item.sourceFrameId === frame.sourceFrameId)) continue;
    const existing = current.referenceFrames.find((item) => item.id === frame.id);
    if (!existing) current.referenceFrames.push(frame);
    else if (existing.status !== "ready" && frame.status === "ready") { existing.status = "ready"; existing.imagePath = frame.imagePath; existing.detail = frame.detail; }
  }
  current.analysisCards ||= [];
  for (const card of incoming.analysisCards || []) {
    if (current.referenceFrames.some((frame) => frame.id === card.frameId) && !current.analysisCards.some((item) => item.frameId === card.frameId)) current.analysisCards.push(card);
  }
  current.samplingBatches ||= [];
  for (const batch of incoming.samplingBatches || []) {
    if (!current.references.some((reference) => reference.id === batch.referenceId)) continue;
    const existing = current.samplingBatches.find((item) => item.id === batch.id);
    if (existing) { existing.status = batch.status; existing.detail = batch.detail; existing.frameIds = [...new Set([...existing.frameIds, ...batch.frameIds])]; }
    else current.samplingBatches.push(batch);
  }
  return current;
}
