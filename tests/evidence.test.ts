import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createProductionService } from "../src/main/production/service";
import { mergeProjectEvidence, recordPromptRevision, snapshotHash } from "../src/main/production/evidence";
import type { ProductionProject, ProductionState } from "../src/shared/production-types";
import type { SkillRecord, TrainingJob } from "../src/shared/types";
import {Store} from '../src/main/core/store';
import {SkillLifecycle} from '../src/main/core/skill-lifecycle';
import {captureSkillContent} from '../src/main/core/skill-approval';

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "production-evidence-"));
  const skillRoot = path.join(directory, "skill");
  await fs.mkdir(path.join(skillRoot, "references"), { recursive: true });
  await fs.writeFile(path.join(skillRoot, "SKILL.md"), "---\nname: evidence-test\ndescription: Evidence fixture\n---\nActual observed visual style.");
  const framePath = path.join(directory, "S001-F0001.png");
  await sharp({ create: { width: 8, height: 8, channels: 3, background: "#748977" } }).png().toFile(framePath);
  await fs.copyFile(framePath, path.join(skillRoot, "references/frame.png"));
  const dimensions = { card: "lighting", composition_card: "composition", atmosphere_card: "atmosphere", performance_card: "performance" };
  for (const dimension of Object.values(dimensions)) await fs.writeFile(path.join(skillRoot, `references/${dimension}.md`), `Actual ${dimension} observation.`);
  await fs.writeFile(path.join(skillRoot, "references/library.json"), JSON.stringify({ frames: [{
    id: "S001-F0001", film: "Observed sample", source_id: "S001", image: "references/frame.png", seconds: 12.5,
    ...Object.fromEntries(Object.entries(dimensions).map(([key, value]) => [key, `references/${value}.md`])),
  }] }));
  const at = "2026-10-29T00:00:00.000Z";
  const skill: SkillRecord = { id: "style", title: "Observed style", slug: "observed-style", root: skillRoot, version: "1.0.0", template: "film", description: "Evidence fixture", createdAt: at, updatedAt: at, sourceJobId: "research", quality: { human: "pending", structure: "passed", behavior: "unverified", coverage: "partial" } };
  const identityStore = new Store(path.join(directory, 'fixture-core'));
  const lifecycle = new SkillLifecycle(identityStore, () => {}, () => false);
  lifecycle.save(skill);
  const approve = async () => {
    skill.quality.human = 'approved';
    skill.review = {version: skill.version, at, behavior: skill.quality.behavior, acceptedBehaviorFailures: true, contentHash: (await captureSkillContent(skill)).hash};
    lifecycle.save(skill);
  };
  const job = { id: "research", createdAt: at, skillId: skill.id, sources: [
    { id: "S001", name: "Actual source", kind: "file", original: "/fixture/film.mp4", status: "ready", detail: "Sampled one actual frame", frames: [{ id: "S001-F0001", sourceId: "S001", seconds: 12.5, path: framePath }], visualOnly: false },
    { id: "S002", name: "Failed source", kind: "url", original: "https://example.test/unavailable", status: "failed", detail: "Source did not provide a playable video", frames: [], visualOnly: false },
  ] } as TrainingJob;
  let sourceIds: string[] = [];
  const secret = { get: async () => undefined, set: async () => {} };
  const service = await createProductionService({
    dataDir: directory, ffmpeg: "unused", ffprobe: "unused", imageSecrets: secret, wechatSecrets: secret, emit() {},
    core: {
      captureSkillIdentity: lifecycle.captureIdentity.bind(lifecycle),
      assertSkillIdentity: lifecycle.assertIdentity.bind(lifecycle),
      call: async (action) => {
        if (action === "skills.get") return { skill: lifecycle.get(skill.id) };
        if (action === "jobs.create" || action === "jobs.get") return job;
        throw new Error(action);
      },
      runProduction: async () => ({ text: JSON.stringify({ script: "A girl enters.", assets: [{ key: "girl", kind: "character", name: "Girl", description: "Girl", prompt: "Observed lighting", sourceFrameIds: sourceIds }], shots: [{ title: "Entrance", scriptSegment: "A girl enters.", duration: 4, prompt: "Slow camera move", assetKeys: ["girl"], sourceFrameIds: sourceIds }] }) }),
    },
  });
  const call = <T = unknown>(action: string, payload?: Record<string, unknown>) => service.dispatch({ action, payload }) as Promise<T>;
  const project = await call<ProductionProject>("projects.create", { title: "Evidence project" });
  return { directory, skillRoot, framePath, skill, job, call, project, service, approve, lifecycle, sourceIds: (ids: string[]) => { sourceIds = ids; }, cleanup: async () => { service.close(); identityStore.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}

async function research(f: Awaited<ReturnType<typeof fixture>>) {
  let project = f.project;
  for (const source of f.job.sources) {
    project = await f.call<ProductionProject>("references.add", { projectId: project.id, name: source.name, kind: source.kind, value: source.original });
    await f.call("references.confirm", { projectId: project.id, referenceId: project.references.at(-1)!.id, confirmed: true });
  }
  return f.call<ProductionProject>("training.start", { projectId: project.id });
}

test("真实采样与风格四维卡建立版本化来源链，失败来源不生成虚构证据", async () => {
  const f = await fixture();
  try {
    const waiting = await research(f);
    assert.deepEqual(waiting.samplingBatches?.map((batch) => batch.status), ["pending", "pending"]);
    const project = (await f.call<ProductionState>("state")).projects[0];
    assert.equal(project.referenceFrames?.length, 1);
    assert.equal(project.analysisCards?.length, 1);
    assert.equal(project.references.length, 2);
    assert.deepEqual(project.samplingBatches?.map((batch) => batch.status), ["ready", "failed"]);
    assert.match(project.samplingBatches![1].detail, /playable/);
    const frame = project.referenceFrames!.find((item) => item.snapshotHash)!;
    assert.equal(project.referenceFrames![0].sourceFrameId, "S001-F0001");
    assert.ok(frame.id.includes(frame.snapshotHash!));
    assert.equal(frame.timecode, 12.5);
    assert.equal(path.isAbsolute(frame.imagePath!), true);
    const located = await f.service.resolveAsset(project.id, frame.imagePath!);
    assert.ok(located.filename.startsWith(await fs.realpath(f.service.projectRoot(project.id)) + path.sep));
    await fs.unlink(f.framePath);
    assert.ok((await fs.stat(located.filename)).size > 0);
    const card = project.analysisCards![0];
    assert.equal(card.lighting, "Actual lighting observation.");
    assert.equal(card.composition, "Actual composition observation.");
    assert.equal(card.atmosphere, "Actual atmosphere observation.");
    assert.equal(card.performance, "Actual performance observation.");
    assert.equal(card.reviewed, false);
    assert.equal(frame.certainty, "unverified");
    await f.call("evidence.sync", { projectId: project.id });
    const repeated = (await f.call<ProductionState>("state")).projects[0];
    assert.equal(repeated.referenceFrames?.length, 1);
    assert.equal(repeated.analysisCards?.length, 1);
    assert.equal(repeated.samplingBatches?.length, 2);
  } finally { await f.cleanup(); }
});

test("核验实际画面并补全四维分析才能完成人工复核，修改会撤销复核", async () => {
  const f = await fixture();
  try {
    await research(f);
    let project = (await f.call<ProductionState>("state")).projects[0];
    const card = project.analysisCards![0];
    const frame = project.referenceFrames!.find((item) => item.id === card.frameId)!;
    await assert.rejects(f.call("analysis.review", { projectId: project.id, cardId: card.id, reviewed: true }), /核验/);
    await f.call("evidence.review", { projectId: project.id, frameId: frame.id, certainty: "inferred" });
    project = await f.call<ProductionProject>("analysis.review", { projectId: project.id, cardId: card.id, reviewed: true });
    assert.equal(project.analysisCards![0].reviewed, true);
    assert.equal(project.analysisCards![0].certainty, "inferred");
    project = await f.call<ProductionProject>("analysis.save", { projectId: project.id, frameId: frame.id, patch: { performance: "" } });
    assert.equal(project.analysisCards![0].reviewed, false);
    await assert.rejects(f.call("analysis.review", { projectId: project.id, cardId: card.id, reviewed: true }), /四维分析/);
    await f.call("analysis.save", { projectId: project.id, frameId: frame.id, patch: { performance: "No visible person; performance is not applicable." } });
    await f.call("analysis.review", { projectId: project.id, cardId: card.id, reviewed: true });
    project = await f.call<ProductionProject>("evidence.review", { projectId: project.id, frameId: frame.id, certainty: "unverified" });
    assert.equal(project.analysisCards![0].reviewed, false);
  } finally { await f.cleanup(); }
});

test("失败采样保留原因，文件恢复后可按相同稳定 ID 重新读取", async () => {
  const f = await fixture();
  try {
    f.job.skillId = undefined;
    const restoredPath = path.join(f.directory, "delayed.png");
    f.job.sources[0].frames[0].path = restoredPath;
    await research(f);
    const failed = (await f.call<ProductionState>("state")).projects[0];
    assert.equal(failed.referenceFrames?.[0].status, "failed");
    assert.equal(failed.samplingBatches?.[0].status, "limited");
    assert.match(failed.referenceFrames![0].detail!, /ENOENT/);
    await fs.copyFile(f.framePath, restoredPath);
    const restored = await f.call<ProductionProject>("evidence.sync", { projectId: f.project.id });
    assert.equal(restored.referenceFrames?.length, 1);
    assert.equal(restored.referenceFrames?.[0].id, failed.referenceFrames![0].id);
    assert.equal(restored.referenceFrames?.[0].status, "ready");
    await f.service.resolveAsset(restored.id, restored.referenceFrames![0].imagePath!);
  } finally { await f.cleanup(); }
});

test("风格必须通过人工复核且项目快照的内容与 hash 冻结", async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.call("skills.bind", { projectId: f.project.id, skillId: f.skill.id }), /人工复核/);
    await assert.rejects(f.call("projects.create", { title: "Unreviewed", skillId: f.skill.id }), /人工复核/);
    await f.approve();
    const project = await f.call<ProductionProject>("skills.bind", { projectId: f.project.id, skillId: f.skill.id });
    const snapshot = path.join(f.service.projectRoot(project.id), project.skillSnapshotPath!);
    assert.equal(project.skillHash, await snapshotHash(snapshot));
    await fs.writeFile(path.join(f.skillRoot, "SKILL.md"), "Changed source style");
    assert.equal(project.skillHash, await snapshotHash(snapshot));
    assert.notEqual(project.skillHash, await snapshotHash(f.skillRoot));
    await assert.rejects(f.call('projects.create', {title: 'Changed unreviewed content', skillId: f.skill.id}), /内容在人工复核后已有修改/);
    await f.approve();
    const created = await f.call<ProductionProject>("projects.create", { title: "Preloaded evidence style", skillId: f.skill.id });
    assert.equal(created.referenceFrames?.[0].status, "ready");
    await f.service.resolveAsset(created.id, created.referenceFrames![0].imagePath!);
  } finally { await f.cleanup(); }
});

for (const change of ['update', 'revoke', 'restore'] as const) test(`新建项目预载 Skill 拒绝证据复制期间的 ${change} 且清理未提交项目`, async t => {
  const f = await fixture();
  try {
    await f.approve();
    const root = path.dirname(f.service.projectRoot(f.project.id));
    const before = (await fs.readdir(root)).sort();
    const original = structuredClone(f.skill);
    const copy = fs.copyFile;
    let changed = false;
    t.mock.method(fs, 'copyFile', (async (...args: Parameters<typeof fs.copyFile>) => {
      await copy(...args);
      if (!changed && String(args[1]).includes(`${path.sep}evidence${path.sep}`)) {
        changed = true;
        f.lifecycle.save(change === 'update' ? {...original, title: 'Changed title'} : {...original, quality: {...original.quality, human: 'pending'}, review: undefined});
        if (change === 'restore') f.lifecycle.save(original);
      }
    }) as typeof fs.copyFile);
    await assert.rejects(f.call('projects.create', {title: 'Concurrent creation', skillId: f.skill.id}), /绑定期间已有更新|复核已撤回/);
    assert.equal(changed, true, 'the revision changes during actual evidence import after the frozen package was validated');
    assert.deepEqual((await fs.readdir(root)).sort(), before);
    assert.deepEqual((await f.call<ProductionState>('state')).projects.map(project => project.id), [f.project.id]);
    assert.equal((await f.call<ProductionState>('state')).projects[0].skillSnapshotPath, undefined);
  } finally {await f.cleanup();}
});

test('从子集绑定风格时参考帧写入共享目录，各集读取同一真实文件', async () => {
  const f = await fixture();
  try {
    await f.approve();
    const second = await f.call<ProductionProject>('episodes.create', {projectId: f.project.id});
    const bound = await f.call<ProductionProject>('skills.bind', {projectId: second.id, skillId: f.skill.id});
    const frame = bound.referenceFrames![0];
    assert.equal(frame.status, 'ready');
    const located = await f.service.resolveAsset(second.id, frame.imagePath!);
    const ownerRoot = await fs.realpath(f.service.projectRoot(f.project.id));
    assert.ok(located.filename.startsWith(ownerRoot + path.sep));
    assert.equal((await f.service.resolveAsset(f.project.id, frame.imagePath!)).filename, located.filename);
    assert.equal((await fs.stat(located.filename)).isFile(), true);
    const state = await f.call<ProductionState>('state');
    assert.equal(state.projects.find(project => project.id === f.project.id)?.referenceFrames?.[0].id, frame.id);
  } finally {await f.cleanup();}
});

test("资产与镜头的提示词版本只引用本项目已读取的真实帧", async () => {
  const f = await fixture();
  try {
    await research(f);
    const evidence = (await f.call<ProductionState>("state")).projects[0];
    const frameId = evidence.referenceFrames![0].id;
    f.sourceIds([frameId]);
    let project = await f.call<ProductionProject>("scripts.generate", { projectId: f.project.id, mode: "analyze", text: "A girl enters." });
    assert.equal(project.promptRevisions?.length, 2);
    assert.ok(project.promptRevisions?.every((revision) => revision.sourceFrameIds[0] === frameId && revision.adopted));
    assert.equal(project.assets[0].promptVersion, 1);
    assert.equal(project.shots[0].promptVersion, 1);
    await assert.rejects(f.call("shots.update", { projectId: project.id, shotId: project.shots[0].id, patch: { sourceFrameIds: ["invented-frame"] } }), /参考帧/);
    const firstRevision = project.promptRevisions!.find((revision) => revision.targetKind === "shot")!;
    project = await f.call<ProductionProject>("shots.update", { projectId: project.id, shotId: project.shots[0].id, patch: { prompt: "Updated camera move" } });
    assert.equal(project.shots[0].promptVersion, 2);
    assert.equal(project.promptRevisions?.find((revision) => revision.id === firstRevision.id)?.adopted, false);
    assert.equal(project.promptRevisions?.filter((revision) => revision.targetKind === "shot" && revision.adopted).length, 1);
    const unchanged = recordPromptRevision(project, "shot", project.shots[0].id, "Updated camera move", [frameId], () => "never", () => "never");
    assert.notEqual(unchanged.id, "never");
    assert.equal(project.promptRevisions?.length, 3);
  } finally { await f.cleanup(); }
});

test("同 Skill 新版使用独立帧卡身份，绑定后原包更新不污染当前冻结证据", async () => {
  const f = await fixture();
  try {
    await research(f);
    await f.approve();
    const first = await f.call<ProductionProject>("skills.bind", { projectId: f.project.id, skillId: f.skill.id });
    const oldFrame = first.referenceFrames!.find((frame) => frame.snapshotHash === first.skillHash)!;
    const oldImage = await fs.readFile((await f.service.resolveAsset(first.id, oldFrame.imagePath!)).filename);
    const oldCard = first.analysisCards!.find((card) => card.frameId === oldFrame.id)!;
    await sharp({ create: { width: 8, height: 8, channels: 3, background: "#c96843" } }).png().toFile(path.join(f.skillRoot, "references/frame.png"));
    await fs.writeFile(path.join(f.skillRoot, "references/lighting.md"), "New version lighting observation.");
    f.skill.version = "1.1.0";
    const unchanged = await f.call<ProductionProject>("evidence.sync", { projectId: first.id });
    assert.equal(unchanged.skillHash, first.skillHash);
    assert.equal(unchanged.referenceFrames!.filter((frame) => frame.snapshotHash === first.skillHash).length, 1);
    assert.equal(unchanged.referenceFrames!.filter((frame) => frame.snapshotHash === first.skillHash).length, 1);
    assert.equal(unchanged.analysisCards!.find((card) => card.frameId === oldFrame.id)!.lighting, oldCard.lighting);
    await assert.rejects(f.call('skills.bind', {projectId: first.id, skillId: f.skill.id}), /内容在人工复核后已有修改/);
    await f.approve();
    const second = await f.call<ProductionProject>("skills.bind", { projectId: first.id, skillId: f.skill.id });
    assert.notEqual(second.skillHash, first.skillHash);
    const current = second.referenceFrames!.filter((frame) => frame.snapshotHash === second.skillHash);
    assert.equal(current.length, 1);
    assert.notEqual(current[0].id, oldFrame.id);
    assert.notEqual(current[0].imagePath, oldFrame.imagePath);
    assert.equal(second.analysisCards!.find((card) => card.frameId === current[0].id)!.lighting, "New version lighting observation.");
    assert.ok(oldImage.equals(await fs.readFile((await f.service.resolveAsset(second.id, oldFrame.imagePath!)).filename)));
    await fs.writeFile(path.join(f.skillRoot, "references/lighting.md"), "Unbound later source edit.");
    await fs.writeFile(path.join(f.skillRoot, "references/library.json"), JSON.stringify({ frames: [] }));
    const again = await f.call<ProductionProject>("evidence.sync", { projectId: second.id });
    assert.equal(again.analysisCards!.find((card) => card.frameId === current[0].id)!.lighting, "New version lighting observation.");
    assert.equal(again.referenceFrames!.length, second.referenceFrames!.length);
  } finally { await f.cleanup(); }
});

test("异步证据同步仅合并新证据并保留最新项目编辑和人工复核", () => {
  const project = { references: [{ id: "ref", frameIds: [] }], referenceFrames: [{ id: "frame", referenceId: "ref", certainty: "verified" }], analysisCards: [{ id: "card", frameId: "frame", reviewed: true, lighting: "User edit" }], samplingBatches: [], title: "Latest title", script: "Latest script" } as unknown as ProductionProject;
  const pending = { ...structuredClone(project), title: "Old title", script: "Old script", referenceFrames: [{ id: "frame", referenceId: "ref", certainty: "unverified" }, { id: "new-frame", referenceId: "ref" }], analysisCards: [{ id: "card", frameId: "frame", reviewed: false, lighting: "Imported text" }], samplingBatches: [{ id: "batch", referenceId: "ref", frameIds: ["frame", "new-frame"], status: "ready" }] } as ProductionProject;
  const merged = mergeProjectEvidence(project, pending);
  assert.equal(merged.title, "Latest title");
  assert.equal(merged.script, "Latest script");
  assert.equal(merged.referenceFrames![0].certainty, "verified");
  assert.equal(merged.referenceFrames!.length, 2);
  assert.equal(merged.analysisCards![0].reviewed, true);
  assert.equal(merged.analysisCards![0].lighting, "User edit");
});
