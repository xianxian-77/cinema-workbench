import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { Store } from "../src/main/core/store";
import { createAssistantTools } from "../src/main/production/assistant-tools";
import { inspectProject } from "../src/main/production/assistant-audit";
import { currentVideo, projectContents } from "../src/main/production/assistant-results";
import { timelineSignature } from "../src/main/production/timeline-validation";
import { shotInputSignature } from "../src/main/production/queue";
import { checkpointDraft, draftExportReady, draftProjection, draftSignature, policyHash } from "../src/main/production/automation";
import type { ProductionRuntime } from "../src/main/production/contracts";
import type { ProductionProject, ProductionTask } from "../src/shared/production-types";
import type { SkillRecord } from "../src/shared/types";
import { newFrameState } from "../src/main/production/frame/state";
import { skillTrialProjectContext } from "../src/shared/skill-trial-context";
import { writeTestVideo } from './helpers/video-media';
import { inspectVideoMedia } from '../src/main/production/media-validation';
const require = createRequire(import.meta.url);
const ffmpeg = require("ffmpeg-static") as string;
const ffprobe = (require("ffprobe-static") as {
    path: string;
}).path;
test('FRAME方案任务生成与恢复登记等待，各终态及缺失明确反馈且不泄露冻结输入', async () => {
    const f = await fixture();
    try {
        const task = { id: 'prompt-1', projectId: f.project.id, status: 'running', phase: 'planning', inputSignature: 'signature', notes: '', createdAt: 'now', updatedAt: 'now', completedSegments: 0, segments: [], request: { secret: 'PRIVATE_REQUEST' }, images: [], projectSkill: 'PRIVATE_RULES' };
        const tools = createAssistantTools(f.runtime, async () => task);
        for (const action of ['frame.program.generate', 'frame.program.resume']) {
            const result = await tools.execute(action, { projectId: f.project.id }, { senderId: 'owner', projectId: f.project.id });
            assert.deepEqual(result.waitFor, [{ kind: 'prompt', id: task.id }]);
        }
        for (const status of ['running', 'completed', 'failed', 'interrupted', 'cancelled']) {
            f.store.put('frame-prompt-task', task.id, { ...task, status, error: status + ' detail' });
            const observation = await tools.waitStatus([{ kind: 'prompt', id: task.id }]);
            assert.equal(observation.pending, status === 'running');
            assert.equal(Boolean(observation.failed), ['failed', 'interrupted', 'cancelled'].includes(status));
            assert.doesNotMatch(JSON.stringify(observation.value), /PRIVATE_/);
        }
        const missing = await tools.waitStatus([{ kind: 'prompt', id: 'missing' }]);
        assert.equal(missing.pending, false);
        assert.match(missing.failed!, /不存在/);
    }
    finally {
        await f.cleanup();
    }
});
async function fixture() {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "studio-assistant-tools-")));
    const root = path.join(directory, "projects", "project-1");
    const skillRoot = path.join(directory, "skill");
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(skillRoot);
    await fs.writeFile(path.join(skillRoot, "SKILL.md"), "---\nname: sample\ndescription: 用于测试的技能\n---\n读取实际材料，执行要求的任务并检查真实产物，说明未验证范围。\n");
    const project: ProductionProject = { id: "project-1", title: "短片", brief: "厨房喜剧", styleGoal: "动画喜剧", aspectRatio: "16:9", script: "小猫走进厨房。", scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: 0.2, createdAt: "now", updatedAt: "now" };
    const skill: SkillRecord = { id: "skill-1", title: "测试技能", slug: "sample", version: "1.0.0", template: "general", description: "测试", root: skillRoot, createdAt: "now", updatedAt: "now", quality: { structure: "passed", behavior: "passed", human: "pending", coverage: "partial" } };
    const store = new Store(path.join(directory, "store"));
    store.put("project", project.id, project);
    const dispatched: Array<{
        action: string;
        payload?: Record<string, unknown>;
    }> = [];
    const coreCalls: string[] = [];
    const corePayloads: Array<{
        action: string;
        payload?: Record<string, unknown>;
    }> = [];
    const runtime = {
        store, root: path.dirname(root), uid: () => "trial-1", timestamp: () => new Date().toISOString(),
        settings: { image: { hasKey: true, model: "fixture", baseUrl: "https://example.invalid" }, video: { model: "fixture" }, wechat: { ownerId: "private-owner", token: "private-token" } },
        normalizeProject: (value: ProductionProject) => value,
        getProject: (id: unknown) => { assert.equal(id, project.id); return project; },
        projectRoot: (id: unknown) => { assert.equal(id, project.id); return root; },
        getTask: (id: unknown) => { const task = store.get<ProductionTask>("task", String(id)); assert.ok(task, "missing task"); return task; },
        assetOf: (value: ProductionProject, id: unknown) => { const asset = value.assets.find((item) => item.id === id); assert.ok(asset); return asset; },
        shotOf: (value: ProductionProject, id: unknown) => { const shot = value.shots.find((item) => item.id === id); assert.ok(shot); return shot; },
        resolveAsset: async (id: string, requested: string) => {
            assert.equal(id, project.id);
            const filename = await fs.realpath(path.isAbsolute(requested) ? requested : path.join(root, requested));
            assert.ok(filename.startsWith(root + path.sep), "file outside project");
            return { filename, root };
        },
        options: {
            dataDir: directory, ffmpeg, ffprobe,
            core: { call: async (action: string, payload?: Record<string, unknown>) => {
                    coreCalls.push(action);
                    corePayloads.push({ action, payload });
                    if (action === "bootstrap")
                        return { settings: { provider: { apiKey: "PRIVATE-KEY" }, workspacePath: directory, author: "private author" }, jobs: [], skills: [skill], releases: [] };
                    if (action === "skills.get")
                        return { skill, files: [{ path: "SKILL.md", bytes: 140 }] };
                    if (action === "skills.check")
                        return { skill, checks: [{ name: "结构", passed: true, detail: "实际结构通过" }] };
                    if (action === "jobs.create")
                        return { id: "job-1", status: "queued" };
                    if (action === "jobs.get")
                        return { id: "job-1", title: "训练", status: "review", skillId: skill.id, reports: [] };
                    if (action === "skills.try") {
                        const trialRoot = path.join(directory, "trial");
                        await fs.mkdir(trialRoot, { recursive: true });
                        await fs.writeFile(path.join(trialRoot, "result.md"), "这是实际写入磁盘的试用产物。");
                        return { root: trialRoot, text: "模型自述", files: [{ path: "result.md", bytes: 60 }] };
                    }
                    return {};
                } },
        },
    } as unknown as ProductionRuntime;
    const tools = createAssistantTools(runtime, async (request) => {
        dispatched.push(request);
        if (request.action === "tasks.batch") {
            const targetIds = Array.isArray(request.payload?.targetIds) ? request.payload.targetIds.map(String) : [];
            return { id: "batch-1", projectId: project.id, taskIds: targetIds.map((_id, index) => `batch-task-${index + 1}`), rejected: [] };
        }
        return project;
    });
    return { directory, root, skillRoot, project, skill, store, runtime, tools, dispatched, coreCalls, corePayloads, cleanup: async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
test("草稿交付只认当前已完成导出，拒绝缺失文件、越界链接、来源变化和旧剪辑", async () => {
    const f = await fixture();
    try {
        const project = f.project;
        project.automationPolicy = { mode: "draft-auto", maxSubmissions: 20, maxRetries: 1 };
        project.shots = [{ id: "shot", order: 1, title: "进入", scriptSegment: "小猫走进厨房。", prompt: "固定镜头", duration: 4, assetIds: [], draftTaskId: "draft-video", stale: false }];
        project.draftTimeline = [{ id: "clip", shotId: "shot", videoPath: "video.mp4", inSeconds: 0, outSeconds: 4, volume: 1 }];
        project.draftExportTaskId = "draft-export";
        const video: ProductionTask = { id: "draft-video", projectId: project.id, targetId: "shot", kind: "video", status: "completed", filePath: "video.mp4", prompt: "固定镜头", sourcePrompt: "固定镜头", sourceDuration: 4, inputRevisionIds: [], createdAt: "now", updatedAt: "now" };
        video.automation = { policy: project.automationPolicy, policyHash: policyHash(project.automationPolicy), draft: true, rootTaskId: video.id };
        f.store.put("task", video.id, video);
        for (const stage of ["script", "assets", "shots", "video"] as const)
            project.draftCheckpoints = { ...project.draftCheckpoints, [stage]: { signature: draftSignature(project, stage), policyHash: policyHash(project.automationPolicy), checkedAt: "now", assessment: "已检查当前版本" } };
        await writeTestVideo(path.join(f.root, video.filePath!), 4);
        f.runtime.saveProject = value => value;
        await f.tools.execute('products.inspect', { projectId: project.id, scope: 'video', targetId: 'shot', taskId: video.id, expectedOutput: true }, { senderId: 'owner', projectId: project.id });
        await checkpointDraft(f.runtime, { projectId: project.id, stage: 'video', targetId: 'shot', taskId: video.id, assessment: '已逐项查看并核对当前视频实际内容' });
        const exported = { id: "draft-export", projectId: project.id, targetId: project.id, kind: "export", status: "completed", filePath: "export.mp4", exportSignature: timelineSignature(draftProjection(f.runtime, project)) } as ProductionTask;
        f.store.put("task", exported.id, exported);
        const filename = path.join(f.root, exported.filePath!);
        await writeTestVideo(filename, 4);
        assert.equal(await draftExportReady(f.runtime, project), true);
        const version = await f.tools.approvalVersion("automation.accept", { projectId: project.id });
        await fs.utimes(filename, new Date(0), new Date(0));
        assert.notEqual(await f.tools.approvalVersion("automation.accept", { projectId: project.id }), version);
        project.draftTimeline[0].volume = 0.5;
        assert.equal(await draftExportReady(f.runtime, project), false);
        project.draftTimeline[0].volume = 1;
        f.store.put("task", video.id, { ...video, sourcePrompt: "旧镜头" });
        assert.equal(await draftExportReady(f.runtime, project), false);
        f.store.put("task", video.id, video);
        f.store.put("task", exported.id, { ...exported, projectId: "another" });
        assert.equal(await draftExportReady(f.runtime, project), false);
        f.store.put("task", exported.id, exported);
        await fs.rm(filename);
        assert.equal(await draftExportReady(f.runtime, project), false);
        const outside = path.join(f.directory, "outside.mp4");
        await fs.writeFile(outside, "private fixture");
        await fs.symlink(outside, filename);
        assert.equal(await draftExportReady(f.runtime, project), false);
    }
    finally {
        await f.cleanup();
    }
});
test('分集工具独立接收编号与集名，非法编号和空更新在执行前拒绝', async () => {
    const f = await fixture();
    try {
        const context = { senderId: 'owner', projectId: f.project.id };
        const updated = await f.tools.validate('episodes.update', { id: f.project.id, number: 3 }, context);
        assert.deepEqual(updated, { id: f.project.id, number: 3 });
        await f.tools.execute('episodes.update', updated, context);
        assert.deepEqual(f.dispatched.at(-1), { action: 'episodes.update', payload: updated });
        assert.deepEqual(await f.tools.validate('episodes.update', { id: f.project.id, title: '' }, context), { id: f.project.id, title: '' });
        for (const number of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, '3'])
            await assert.rejects(f.tools.validate('episodes.update', { id: f.project.id, number }, context), /数字字段/);
        await assert.rejects(f.tools.validate('episodes.update', { id: f.project.id }, context), /填写分集编号或集名/);
        assert.equal(f.dispatched.length, 1);
    }
    finally {
        await f.cleanup();
    }
});
test("assistant catalogue covers all production and learning stages without arbitrary settings or shell", async () => {
    const f = await fixture();
    try {
        for (const action of ["projects.create", "scripts.generate", "references.add", "movies.search", "training.start", "skills.write", "skills.inspect", "skills.try", "trials.inspect", "assets.generate", "assets.produce", "assets.adoptAll", "shots.refine", "tasks.batch", "videos.generate", "videos.produce", "timelines.export", "products.inspect", "library.publish"])
            assert.ok(f.tools.catalogue.some((item) => item.name === action), action);
        for (const action of ["settings.save", "jobs.delete", "skills.delete", "shell", "bootstrap"])
            await assert.rejects(f.tools.execute(action, {}, { senderId: "owner" }), /不支持/);
        const context = JSON.stringify(await f.tools.context(f.project.id));
        assert.ok(!context.includes("PRIVATE-KEY") && !context.includes("private-token") && !context.includes("private author") && !context.includes(f.directory));
    }
    finally {
        await f.cleanup();
    }
});
test("Codex can use one semantic tool to produce or adopt all asset images", async () => {
    const f = await fixture();
    const context = { senderId: "owner", projectId: f.project.id };
    try {
        f.project.assets = [
            { id: "red", kind: "character", name: "红虫", description: "", prompt: "红虫", revisions: [] },
            { id: "yellow", kind: "character", name: "黄虫", description: "", prompt: "黄虫", revisions: [] },
        ];
        const produced = await f.tools.execute("assets.produce", {}, context);
        assert.deepEqual(produced.waitFor, [{ kind: "task", id: "batch-task-1" }, { kind: "task", id: "batch-task-2" }]);
        assert.deepEqual(f.dispatched.at(-1), { action: "tasks.batch", payload: { projectId: f.project.id, kind: "image", targetIds: ["red", "yellow"] } });
        for (const [id, color] of [["red", "#ef4444"], ["yellow", "#facc15"]] as const) {
            const filename = `${id}.png`;
            await sharp({ create: { width: 8, height: 8, channels: 4, background: color } }).png().toFile(path.join(f.root, filename));
            f.project.assets.find((asset) => asset.id === id)!.revisions.push({ id: `${id}-v1`, number: 1, imagePath: filename, prompt: "", changeRequest: "", createdAt: "now" });
        }
        await assert.rejects(f.tools.execute("assets.produce", {}, context), /已有图片/);
        const regenerated = await f.tools.execute("assets.produce", { regenerate: true }, context);
        assert.deepEqual(regenerated.waitFor, [{ kind: "task", id: "batch-task-1" }, { kind: "task", id: "batch-task-2" }]);
        assert.deepEqual(f.dispatched.at(-1), { action: "tasks.batch", payload: { projectId: f.project.id, kind: "image", targetIds: ["red", "yellow"] } });
        await assert.rejects(f.tools.execute("assets.adoptAll", {}, context), /用户确认/);
        const adopted = await f.tools.execute("assets.adoptAll", {}, { ...context, approved: true });
        assert.equal((adopted.value as {
            adopted: number;
        }).adopted, 2);
        assert.deepEqual(f.dispatched.slice(-2).map((item) => item.action), ["assets.adopt", "assets.adopt"]);
        assert.ok(f.dispatched.slice(-2).every(item => item.payload?.useSelectedVersion === true));
        await f.tools.execute('assets.adopt', { assetId: 'red', revisionId: 'red-v1' }, { ...context, approved: true });
        assert.equal(f.dispatched.at(-1)!.payload?.useSelectedVersion, true);
    }
    finally {
        await f.cleanup();
    }
});
test("the model-selected request scope binds real asset IDs before any asset mutation", async () => {
    const f = await fixture();
    const context = { senderId: "owner", projectId: f.project.id, text: "替换红虫", targetScope: { assetIds: ['red'] } };
    try {
        f.project.assets = [
            { id: "red", kind: "character", name: "红虫", description: "", prompt: "", revisions: [] },
            { id: "yellow", kind: "character", name: "黄虫", description: "", prompt: "", revisions: [] },
        ];
        await assert.rejects(f.tools.validate("assets.generate", { assetId: "yellow" }, context), (error: Error & {
            code?: string;
        }) => {
            assert.equal(error.code, "ASSET_TARGET_MISMATCH");
            assert.match(error.message, /本轮.*资产与工具目标不一致/);
            return true;
        });
        const narrowed = await f.tools.validate("assets.produce", { regenerate: true }, context);
        assert.deepEqual(narrowed.assetIds, ["red"]);
    }
    finally {
        await f.cleanup();
    }
});
test("large project context stays bounded while retaining IDs and requiring detail reads", async () => {
    const f = await fixture();
    try {
        f.project.script = "长剧本。".repeat(5000);
        f.project.assets = Array.from({ length: 30 }, (_entry, index) => ({
            id: `asset-${index}`, kind: "character", name: `角色-${index}`,
            description: "完整描述".repeat(300), prompt: "完整提示词".repeat(300), revisions: [],
        }));
        f.project.shots = Array.from({ length: 30 }, (_entry, index) => ({
            id: `shot-${index}`, order: index + 1, title: `镜头-${index}`, duration: 4,
            prompt: "镜头提示词".repeat(300), scriptSegment: "原文".repeat(300),
            scene: "厨房", timeOfDay: "夜", dialogue: "", action: "动作", cameraMovement: "跟拍",
            assetIds: [`asset-${index}`], stale: false,
        }));
        const context = await f.tools.context(f.project.id) as {
            currentProject: {
                assets: Array<{
                    id: string;
                }>;
                shots: Array<{
                    id: string;
                }>;
                limits: string;
            };
        };
        const serialized = JSON.stringify(context);
        assert.ok(serialized.length < 20000, String(serialized.length));
        assert.equal(context.currentProject.assets.length, 12);
        assert.equal(context.currentProject.shots.length, 12);
        assert.match(context.currentProject.limits, /projects\.get/);
        assert.equal(context.currentProject.assets[0].id, "asset-0");
        assert.equal(context.currentProject.shots[11].id, "shot-11");
    }
    finally {
        await f.cleanup();
    }
});
test("project context retains the newest tasks when generation history exceeds its summary limit", async () => {
    const f = await fixture();
    try {
        for (let number = 1; number <= 25; number++) {
            const task: ProductionTask = {
                id: `generation-${number}`, projectId: f.project.id, targetId: "asset-1", kind: "image",
                status: number === 25 ? "running" : "completed", progress: number === 25 ? 65 : 100,
                prompt: "角色母图", inputRevisionIds: [], createdAt: "now", updatedAt: "now",
            };
            f.store.put("task", task.id, task);
        }
        f.store.put("task", "other-project-task", {
            id: "other-project-task", projectId: "other-project", targetId: "asset-2", kind: "image",
            status: "queued", prompt: "其他项目", inputRevisionIds: [], createdAt: "now", updatedAt: "now",
        } satisfies ProductionTask);
        const context = await f.tools.context(f.project.id) as {
            currentProject: {
                tasks: Array<{
                    id: string;
                    status: string;
                    progress: number;
                }>;
            };
            tasks: Array<{
                id: string;
            }>;
        };
        assert.equal(context.currentProject.tasks.length, 20);
        assert.equal(context.currentProject.tasks[0].id, "generation-25");
        assert.equal(context.currentProject.tasks[0].status, "running");
        assert.equal(context.currentProject.tasks[0].progress, 65);
        assert.equal(context.currentProject.tasks.at(-1)?.id, "generation-6");
        assert.ok(!context.currentProject.tasks.some((task) => task.id === "generation-1"));
        assert.ok(!context.tasks.some((task) => task.id === "other-project-task"));
    }
    finally {
        await f.cleanup();
    }
});
test("project summaries and detail values hide absolute asset and video paths while retaining media attachments", async () => {
    const f = await fixture();
    try {
        await fs.mkdir(path.join(f.root, "images"));
        await fs.mkdir(path.join(f.root, "videos"));
        const image = path.join(f.root, "images", "identity.png");
        const video = path.join(f.root, "videos", "take.mp4");
        await sharp({ create: { width: 16, height: 9, channels: 3, background: "red" } }).png().toFile(image);
        await fs.writeFile(video, "video attachment fixture");
        f.project.assets = [{
                id: "asset-1", kind: "character", name: "小猫", description: "小猫身份母图", prompt: "小猫", adoptedRevisionId: "revision-1",
                revisions: [{ id: "revision-1", number: 1, imagePath: image, prompt: "小猫", changeRequest: "", createdAt: "now" }],
            }];
        f.project.shots = [{
                id: "shot-1", order: 1, title: "进入厨房", scriptSegment: f.project.script, prompt: "缓推", duration: 4,
                assetIds: ["asset-1"], videoPath: video, adoptedTaskId: "video-1", stale: false,
            }];
        f.store.put("task", "video-1", {
            id: "video-1", projectId: f.project.id, targetId: "shot-1", kind: "video", status: "completed",
            filePath: video, prompt: "缓推", sourcePrompt: "缓推", sourceDuration: 4,
            inputRevisionIds: ["revision-1"], createdAt: "now", updatedAt: "now",
        } satisfies ProductionTask);
        const context = await f.tools.context(f.project.id) as {
            currentProject: {
                shots: Array<{
                    videoPath: string;
                }>;
            };
        };
        assert.ok(!JSON.stringify(context).includes(f.directory));
        assert.equal(context.currentProject.shots[0].videoPath, "take.mp4");
        const execution = { senderId: "owner", projectId: f.project.id };
        for (const scope of ["assets", "video"] as const) {
            const result = await f.tools.execute("projects.get", { scope }, execution);
            const value = result.value as ProductionProject;
            assert.ok(!JSON.stringify(value).includes(f.directory));
            assert.equal(path.isAbsolute(value.assets[0].revisions[0].imagePath), false);
            assert.equal(path.isAbsolute(value.shots[0].videoPath!), false);
            assert.equal(path.basename(value.assets[0].revisions[0].imagePath), "identity.png");
            assert.equal(path.join(f.root, value.shots[0].videoPath!), video);
            assert.deepEqual(result.files, scope === "assets" ? [image] : [video]);
            if (scope === "assets")
                assert.deepEqual(result.images, [image]);
        }
    }
    finally {
        await f.cleanup();
    }
});
test("project asset previews select draft then adopted then latest images without requiring draft acceptance", async () => {
    const f = await fixture();
    try {
        f.project.automationPolicy = { mode: "draft-auto", maxSubmissions: 20, maxRetries: 1 };
        for (const [name, color] of [["adopted", "red"], ["draft", "blue"], ["latest", "green"]] as const) {
            await sharp({ create: { width: 16, height: 9, channels: 3, background: color } }).png().toFile(path.join(f.root, `${name}.png`));
        }
        const revisions = ["adopted", "draft", "latest"].map((name, index) => ({ id: name, number: index + 1, imagePath: `${name}.png`, prompt: "猫", changeRequest: "", createdAt: "now" }));
        f.project.assets = [
            { id: "draft-asset", kind: "character", name: "小猫", description: "", prompt: "猫", adoptedRevisionId: "adopted", draftRevisionId: "draft", revisions },
            { id: "adopted-asset", kind: "prop", name: "猫碗", description: "", prompt: "碗", adoptedRevisionId: "adopted", revisions },
            { id: "new-asset", kind: "scene", name: "厨房", description: "", prompt: "厨房", revisions },
        ];
        const execution = { senderId: "owner", projectId: f.project.id };
        const preview = await f.tools.execute("projects.get", { scope: "assets" }, execution);
        assert.deepEqual(preview.files, ["draft.png", "adopted.png", "latest.png"].map((filename) => path.join(f.root, filename)));
        assert.deepEqual(preview.images, preview.files);
        assert.equal(f.project.draftCheckpoints, undefined);
        assert.equal(f.project.assets[0].adoptedRevisionId, "adopted");
        const selected = await f.tools.execute("projects.get", { scope: "assets", assetIds: ["draft-asset"] }, execution);
        assert.deepEqual(selected.files, [path.join(f.root, "draft.png")]);
        f.project.automationPolicy.mode = "manual";
        const manual = await f.tools.execute("projects.get", { scope: "assets", assetIds: ["draft-asset"] }, execution);
        assert.deepEqual(manual.files, [path.join(f.root, "adopted.png")]);
        assert.equal(f.dispatched.length, 0);
    }
    finally {
        await f.cleanup();
    }
});
async function draftMediaFixture() {
    const f = await fixture();
    try {
        f.project.automationPolicy = { mode: "draft-auto", maxSubmissions: 20, maxRetries: 1 };
        f.project.assets = [{
                id: "cat", kind: "character", name: "小猫", description: "猫", prompt: "猫", adoptedRevisionId: "adopted-image", draftRevisionId: "draft-image",
                revisions: ["adopted-image", "draft-image", "latest-image"].map((id, index) => ({ id, number: index + 1, imagePath: `${id}.png`, prompt: "猫", changeRequest: "", createdAt: "now" })),
            }];
        f.project.shots = [{
                id: "shot-1", order: 1, title: "进入厨房", scriptSegment: f.project.script, prompt: "缓推", duration: 4,
                assetIds: ["cat"], videoPath: "adopted.mp4", adoptedTaskId: "adopted-video", draftTaskId: "draft-video", stale: false,
            }];
        await createVideo(path.join(f.root, "adopted.mp4"));
        await createVideo(path.join(f.root, "draft.mp4"));
        const adopted: ProductionTask = {
            id: "adopted-video", projectId: f.project.id, targetId: "shot-1", kind: "video", status: "completed", filePath: "adopted.mp4",
            prompt: "缓推", sourcePrompt: "缓推", sourceDuration: 4, sourceAspectRatio: "16:9", sourceShotSignature: shotInputSignature(f.project.shots[0]),
            inputRevisionIds: ["adopted-image"], createdAt: "now", updatedAt: "now",
        };
        const draft: ProductionTask = { ...adopted, id: "draft-video", filePath: "draft.mp4", inputRevisionIds: ["draft-image"] };
        f.store.put("task", adopted.id, adopted);
        f.store.put("task", draft.id, draft);
        return { ...f, adopted, draft };
    }
    catch (error) {
        await f.cleanup();
        throw error;
    }
}
test("real project video retrieval shares draft selection and source validation with textual progress", async () => {
    const f = await draftMediaFixture();
    try {
        const execution = { senderId: "owner", projectId: f.project.id };
        const shot = f.project.shots[0];
        const preview = await f.tools.execute("projects.get", { scope: "video" }, execution);
        assert.deepEqual(preview.files, [path.join(f.root, "draft.mp4")]);
        assert.equal(currentVideo(f.runtime, f.project, shot)?.id, "draft-video");
        assert.match(projectContents(f.runtime, f.project, "video"), /视频 1 段/);
        assert.match(projectContents(f.runtime, f.project, "video"), /草稿待验收/);
        assert.equal(f.project.draftCheckpoints, undefined);
        for (const patch of [
            { projectId: "another-project" }, { targetId: "another-shot" }, { kind: "image" }, { status: "failed" }, { filePath: "" },
            { inputRevisionIds: ["adopted-image"] }, { sourcePrompt: "旧提示词" }, { sourceDuration: 6 }, { sourceAspectRatio: "9:16" },
            { sourceShotSignature: "older-shot" }, { skillSnapshotPath: "old-skill" }, { assetMethodHash: "old-method" },
        ] as Array<Partial<ProductionTask>>) {
            f.store.put("task", f.draft.id, { ...f.draft, ...patch });
            assert.equal(currentVideo(f.runtime, f.project, shot), undefined, JSON.stringify(patch));
            const unavailable = await f.tools.execute("projects.get", { scope: "video" }, execution);
            assert.deepEqual(unavailable.files, [], JSON.stringify(patch));
            assert.match(projectContents(f.runtime, f.project, "video"), /视频 0 段/);
        }
        f.store.put("task", f.draft.id, f.draft);
        shot.draftTaskId = "missing-video";
        assert.deepEqual((await f.tools.execute("projects.get", { scope: "video" }, execution)).files, []);
        shot.draftTaskId = f.draft.id;
        const outside = path.join(f.directory, "outside-video.mp4");
        await fs.writeFile(outside, "not project media");
        f.store.put("task", f.draft.id, { ...f.draft, filePath: outside });
        await assert.rejects(f.tools.execute("projects.get", { scope: "video" }, execution), /outside project/);
        f.store.put("task", f.draft.id, { ...f.draft, filePath: "missing.mp4" });
        await assert.rejects(f.tools.execute("projects.get", { scope: "video" }, execution), /ENOENT/);
        f.store.put("task", f.draft.id, f.draft);
        shot.stale = true;
        assert.deepEqual((await f.tools.execute("projects.get", { scope: "video" }, execution)).files, []);
        shot.stale = false;
        f.project.assets[0].draftRevisionId = "latest-image";
        assert.deepEqual((await f.tools.execute("projects.get", { scope: "video" }, execution)).files, []);
        f.project.assets[0].draftRevisionId = "draft-image";
        delete shot.draftTaskId;
        delete f.project.assets[0].draftRevisionId;
        assert.deepEqual((await f.tools.execute("projects.get", { scope: "video" }, execution)).files, [path.join(f.root, "adopted.mp4")]);
        shot.draftTaskId = f.draft.id;
        f.project.assets[0].draftRevisionId = "draft-image";
        f.project.automationPolicy!.mode = "manual";
        assert.deepEqual((await f.tools.execute("projects.get", { scope: "video" }, execution)).files, [path.join(f.root, "adopted.mp4")]);
        shot.videoPath = "other-version.mp4";
        assert.deepEqual((await f.tools.execute("projects.get", { scope: "video" }, execution)).files, []);
        assert.equal(f.dispatched.length, 0);
    }
    finally {
        await f.cleanup();
    }
});
test("draft film previews use the current export without requiring acceptance and reject changed missing or foreign exports", async () => {
    const f = await draftMediaFixture();
    try {
        f.project.draftTimeline = [{ id: "clip-1", shotId: "shot-1", videoPath: "draft.mp4", inSeconds: 0, outSeconds: 4, volume: 1 }];
        f.project.draftExportTaskId = "draft-export";
        f.project.lastExportTaskId = "old-export";
        const output = path.join(f.root, "draft-export.mp4");
        await createVideo(output);
        const exported: ProductionTask = {
            id: "draft-export", projectId: f.project.id, targetId: f.project.id, kind: "export", status: "completed", filePath: "draft-export.mp4",
            exportSignature: timelineSignature(draftProjection(f.runtime, f.project)), prompt: "", inputRevisionIds: [], createdAt: "now", updatedAt: "now",
        };
        f.store.put("task", exported.id, exported);
        f.store.put("task", "old-export", { ...exported, id: "old-export", filePath: "adopted.mp4", exportSignature: "old-export-signature" });
        const execution = { senderId: "owner", projectId: f.project.id };
        assert.equal(await draftExportReady(f.runtime, f.project), false);
        assert.deepEqual((await f.tools.execute("projects.get", { scope: "edit" }, execution)).files, [output]);
        await fs.writeFile(output, 'corrupted export');
        await assert.rejects(f.tools.execute("projects.get", { scope: "edit" }, execution), /不可用/);
        await createVideo(output);
        exported.mediaValidation = await inspectVideoMedia({ffmpeg, ffprobe, filename: output});
        f.store.put("task", exported.id, exported);
        assert.deepEqual((await f.tools.execute("projects.get", { scope: "edit" }, execution)).files, [output]);
        const original = await fs.readFile(output);
        await writeTestVideo(output, 4);
        await assert.rejects(f.tools.execute("projects.get", { scope: "edit" }, execution), /不可用/);
        await fs.writeFile(output, original);
        for (const patch of [
            { projectId: "another-project" }, { targetId: "another-project" }, { kind: "video" }, { status: "failed" }, { filePath: "" }, { exportSignature: "old-export-signature" },
        ] as Array<Partial<ProductionTask>>) {
            f.store.put("task", exported.id, { ...exported, ...patch });
            await assert.rejects(f.tools.execute("projects.get", { scope: "edit" }, execution));
        }
        f.store.put("task", exported.id, exported);
        f.project.draftTimeline[0].volume = 0.5;
        await assert.rejects(f.tools.execute("projects.get", { scope: "edit" }, execution), /已过期/);
        f.project.draftTimeline[0].volume = 1;
        f.project.shots[0].stale = true;
        await assert.rejects(f.tools.execute("projects.get", { scope: "edit" }, execution), /已过期/);
        f.project.shots[0].stale = false;
        await fs.rm(output);
        await assert.rejects(f.tools.execute("projects.get", { scope: "edit" }, execution), /文件缺失/);
        const outside = path.join(f.directory, "private.mp4");
        await fs.writeFile(outside, "outside project");
        await fs.symlink(outside, output);
        await assert.rejects(f.tools.execute("projects.get", { scope: "edit" }, execution), /不可用/);
        assert.equal(f.dispatched.length, 0);
    }
    finally {
        await f.cleanup();
    }
});
test('execution planning validates bounded steps without mutating project content or approving outputs', async () => {
    const f = await fixture();
    try {
        const execution = { senderId: 'owner', projectId: f.project.id };
        const before = JSON.stringify(f.project);
        const plan = { revision: 1, steps: [{ title: '读取剧本并拆解文字分镜', status: 'in_progress' }, { title: '检查并返回实际产物', status: 'pending' }] };
        const result = await f.tools.execute('execution.plan', plan, execution);
        assert.deepEqual(result.value, { kind: 'execution-plan', ...plan });
        assert.equal(JSON.stringify(f.project), before);
        assert.equal(f.dispatched.length, 0);
        assert.equal(f.coreCalls.length, 0);
        await assert.rejects(f.tools.execute('execution.plan', { ...plan, steps: [] }, execution), /计划不能为空/);
        await assert.rejects(f.tools.execute('execution.plan', { ...plan, steps: plan.steps.map(step => ({ ...step, status: 'in_progress' })) }, execution), /最多一项/);
        await assert.rejects(f.tools.execute('execution.plan', { ...plan, steps: [{ title: '伪造复核', status: 'approved' }] }, execution), /字段仅支持/);
    }
    finally {
        await f.cleanup();
    }
});
test('工具目录提供与执行校验共用的完整嵌套参数结构', async () => {
    const f = await fixture();
    try {
        const schema = f.tools.catalogue.find(tool => tool.name === 'execution.plan')!.inputSchema as any;
        assert.deepEqual(schema.required, ['revision', 'steps']);
        assert.equal(schema.additionalProperties, false);
        const requirement = schema.properties.requirements.items;
        assert.deepEqual(requirement.required, ['title', 'kind', 'status', 'evidenceIds']);
        assert.deepEqual(requirement.properties.kind.enum, ['result', 'source-analysis']);
        assert.deepEqual(requirement.properties.status.enum, ['pending', 'completed']);
        assert.equal(requirement.properties.evidenceIds.type, 'array');
        assert.equal(requirement.additionalProperties, false);
        const plan = { revision: 1, steps: [{ title: '核对来源', status: 'in_progress' }], requirements: [{ title: '研究真实影片', kind: 'source-analysis', status: 'pending', evidenceIds: [], sourceName: '指定影片' }] };
        await f.tools.validate('execution.plan', plan, { senderId: 'owner', projectId: f.project.id });
        await assert.rejects(f.tools.validate('execution.plan', { ...plan, requirements: [{ ...plan.requirements[0], source: '错误字段' }] }, { senderId: 'owner' }), /不接受字段 source/);
    }
    finally {
        await f.cleanup();
    }
});
test("assistant storage recovery accepts NAS-only source IDs without allowing arbitrary paths or cross-project backups", async () => {
    const f = await fixture();
    const context = { senderId: "owner", projectId: f.project.id };
    try {
        for (const action of ["storage.verify", "storage.backups", "storage.catalog", "storage.backup", "storage.restore", "video.probe"])
            assert.ok(f.tools.catalogue.some(item => item.name === action));
        await f.tools.execute("storage.backup", {}, context);
        assert.deepEqual(f.dispatched.at(-1), { action: "storage.backup", payload: { projectId: f.project.id } });
        await f.tools.execute("storage.backups", { projectId: "nas-only-project" }, context);
        assert.equal(f.dispatched.at(-1)?.payload?.projectId, "nas-only-project");
        await f.tools.execute("storage.restore", { sourceProjectId: "nas-only-project", backupId: "backup-1" }, context);
        assert.deepEqual(f.dispatched.at(-1), { action: "storage.restore", payload: { projectId: "nas-only-project", backupId: "backup-1" } });
        const before = f.dispatched.length;
        await assert.rejects(f.tools.execute("storage.backup", { projectId: f.project.id }, { ...context, projectId: "another-project" }), /先切换/);
        for (const action of ["storage.backup", "storage.catalog", "storage.verify", "video.probe"])
            await assert.rejects(f.tools.execute(action, { path: "/private/files", nasPath: "/Volumes/other" }, context), /不接受字段/);
        await assert.rejects(f.tools.execute("storage.restore", { sourceProjectId: f.project.id, backupId: "backup-1", overwrite: true }, context), /不接受字段/);
        assert.equal(f.dispatched.length, before);
        f.project.archivedAt = "2026-10-30T00:00:00Z";
        await f.tools.execute("storage.verify", {}, context);
        await f.tools.execute("storage.backups", {}, context);
        await assert.rejects(f.tools.execute("storage.backup", {}, context), /回收站/);
    }
    finally {
        await f.cleanup();
    }
});
test("assistant distinguishes configured providers from tested availability without generating or logging in", async () => {
    const f = await fixture();
    try {
        const current = await f.tools.context(f.project.id) as {
            capabilities: {
                imageConfigured: boolean;
                imageConnection: string;
                videoConnection: string;
            };
        };
        assert.equal(current.capabilities.imageConfigured, true);
        assert.match(current.capabilities.imageConnection, /未实测/);
        assert.match(current.capabilities.videoConnection, /video.probe/);
        f.runtime.settings.image.baseUrl = "";
        assert.equal((await f.tools.context() as typeof current).capabilities.imageConfigured, false);
        assert.equal(f.dispatched.length, 0);
        await f.tools.execute("video.probe", {}, { senderId: "owner" });
        assert.deepEqual(f.dispatched, [{ action: "video.probe", payload: {} }]);
        assert.ok(!f.tools.catalogue.some(item => item.name === "video.login"));
    }
    finally {
        await f.cleanup();
    }
});
test("assistant rejects forged approval, nested fields, arbitrary paths and file sources before dispatch", async () => {
    const f = await fixture();
    const context = { projectId: f.project.id, senderId: "owner" };
    try {
        await assert.rejects(f.tools.execute("projects.create", { title: "X", approved: true }, context), /不接受字段 approved/);
        await assert.rejects(f.tools.execute("projects.create", { title: "X", aspectRatio: ["16:9"] }, context), /字段仅支持/);
        await assert.rejects(f.tools.execute("projects.update", { patch: { title: "X", settings: { token: "x" } } }, context), /不接受字段 settings/);
        await assert.rejects(f.tools.execute("skills.read", { id: f.skill.id, path: "../private.md" }, context), /越界/);
        await assert.rejects(f.tools.execute("skills.write", { id: f.skill.id, path: "scripts/run.sh", content: "bad" }, context), /文字规则文件/);
        await assert.rejects(f.tools.execute("references.add", { kind: "file", value: "/etc/passwd" }, context), /不能读取任意/);
        await assert.rejects(f.tools.execute("jobs.create", { title: "T", slug: "t", template: "film", goal: "G", sources: [{ kind: "file", value: "/etc/passwd" }] }, context), /不能读取任意/);
        assert.equal(f.dispatched.length, 0);
    }
    finally {
        await f.cleanup();
    }
});
test("assistant cannot silently enable automatic generation, change its limits or accept its own draft", async () => {
    const f = await fixture();
    const context = { senderId: "owner", projectId: f.project.id };
    const policy = { mode: "draft-auto", maxSubmissions: 20, maxRetries: 1 };
    try {
        await assert.rejects(f.tools.execute("projects.create", { title: "自动片", automationPolicy: policy }, context), /用户确认/);
        await assert.rejects(f.tools.execute("projects.update", { patch: { automationPolicy: policy } }, context), /用户确认/);
        await assert.rejects(f.tools.execute("automation.accept", {}, context), /用户确认/);
        assert.equal(f.dispatched.length, 0);
        await f.tools.execute("projects.update", { patch: { automationPolicy: policy } }, { ...context, approved: true });
        assert.equal(f.dispatched.at(-1)?.action, "projects.update");
    }
    finally {
        await f.cleanup();
    }
});
test("phone users can start the automatic draft pipeline only after confirming it", async () => {
    const f = await fixture();
    const context = { senderId: "owner", projectId: f.project.id };
    try {
        // 自动草稿会触发真实外部生成，必须先有人工确认。
        await assert.rejects(f.tools.execute("automation.start", {}, context), /用户确认/);
        assert.equal(f.dispatched.length, 0);
        // 未开启自动草稿策略时不能启动流水线。
        await assert.rejects(f.tools.execute("automation.start", {}, { ...context, approved: true }), /自动草稿/);
        assert.equal(f.dispatched.length, 0);
        // 确认后应复用服务层同一条启动路径，与桌面行为一致。
        f.project.automationPolicy = { mode: "draft-auto", maxSubmissions: 20, maxRetries: 1 };
        const started = await f.tools.execute("automation.start", {}, { ...context, approved: true });
        assert.equal(started.projectId, f.project.id);
        assert.deepEqual(f.dispatched.at(-1), { action: "automation.start", payload: { projectId: f.project.id } });
    }
    finally {
        await f.cleanup();
    }
});
test("a completed inspection cannot approve a script or shot changed after the inspection", async () => {
    const f = await fixture();
    const context = { senderId: "owner", projectId: f.project.id };
    f.project.automationPolicy = { mode: "draft-auto", maxSubmissions: 20, maxRetries: 1 };
    try {
        await f.tools.execute("products.inspect", { scope: "script" }, context);
        f.project.script = "新的剧本，需要重新检查。";
        await assert.rejects(checkpointDraft(f.runtime, { projectId: f.project.id, stage: "script", assessment: "此前的剧本已经核对完整。" }), /自检对应的内容或策略已变化/);
        await f.tools.execute("products.inspect", { scope: "shots" }, context);
        f.project.shots.push({ id: "new-shot", order: 1, title: "新增镜头", duration: 4, prompt: "中景", scriptSegment: f.project.script, assetIds: [], stale: false });
        await assert.rejects(checkpointDraft(f.runtime, { projectId: f.project.id, stage: "shots", assessment: "此前的分镜脚本已经检查。" }), /自检对应的内容或策略已变化/);
        assert.equal(f.project.draftCheckpoints, undefined);
    }
    finally {
        await f.cleanup();
    }
});
test("project recycle bin tools preserve ownership, require archive approval and keep active workspace isolated", async () => {
    const f = await fixture();
    const context = { senderId: "owner", projectId: f.project.id };
    try {
        for (const action of ["projects.update", "projects.archive", "projects.archived", "projects.restore"])
            assert.ok(f.tools.catalogue.some((item) => item.name === action));
        await f.tools.execute("projects.update", { patch: { title: "新名称", aspectRatio: "9:16" } }, context);
        assert.equal(f.dispatched.at(-1)?.payload?.id, f.project.id);
        await assert.rejects(f.tools.execute("projects.archive", { id: f.project.id }, context), /用户确认/);
        await f.tools.execute("projects.archive", { id: f.project.id }, { ...context, approved: true });
        assert.equal(f.dispatched.at(-1)?.action, "projects.archive");
        f.project.archivedAt = "2026-10-29T00:00:00Z";
        f.store.put("project", f.project.id, f.project);
        assert.deepEqual((await f.tools.execute("projects.list", {}, context)).value, []);
        assert.equal(((await f.tools.execute("projects.archived", {}, context)).value as Array<{
            title: string;
        }>)[0].title, f.project.title);
        await assert.rejects(f.tools.execute("scripts.save", { text: "不能写入回收站" }, context), /回收站/);
        await f.tools.execute("projects.restore", { id: f.project.id }, context);
        assert.equal(f.dispatched.at(-1)?.action, "projects.restore");
        delete f.project.archivedAt;
        await assert.rejects(f.tools.execute("scripts.save", { projectId: f.project.id, text: "跨项目写入" }, { senderId: "owner", projectId: "another-project" }), /先切换/);
    }
    finally {
        await f.cleanup();
    }
});
test("assistant accepts only exact current attachment files for imports, persists jobs and actual trial text", async () => {
    const f = await fixture();
    try {
        const attachment = path.join(f.directory, "script.txt");
        await fs.writeFile(attachment, "小猫走进厨房。");
        const context = { senderId: "owner", projectId: f.project.id, files: [attachment] };
        await f.tools.execute("scripts.import", { path: "attachment:0" }, context);
        assert.equal(f.dispatched[0].payload?.path, attachment);
        const trained = await f.tools.execute("jobs.create", { title: "T", slug: "t", template: "general", goal: "G", sources: [{ kind: "file", value: "attachment:0" }] }, context);
        assert.deepEqual(trained.waitFor, [{ kind: "job", id: "job-1" }]);
        const wait = await f.tools.waitStatus(trained.waitFor!);
        assert.equal(wait.pending, false);
        assert.equal((wait.value as Array<{
            skillId: string;
        }>)[0].skillId, f.skill.id);
        const trial = await f.tools.execute("skills.try", { id: f.skill.id, prompt: "创建一个实际结果" }, context);
        assert.match(JSON.stringify(trial.value), /实际写入磁盘的试用产物/);
        const inspected = await f.tools.execute("trials.inspect", { id: "trial-1" }, context);
        assert.match(JSON.stringify(inspected.value), /实际写入磁盘的试用产物/);
        assert.ok(!JSON.stringify(trial.value).includes(f.directory));
    }
    finally {
        await f.cleanup();
    }
});
test("skills.try automatically carries the current project's world context", async () => {
    const f = await fixture();
    try {
        f.project.script = "真人电影：厨师在夜里的厨房收拾残局，冰箱压迫着狭窄走道。";
        f.project.assets = [{ id: "chef", kind: "character", name: "厨师", description: "围裙和疲惫表情", prompt: "厨师", revisions: [] }];
        f.project.shots = [{ id: "shot-1", order: 1, title: "冰箱旁", scriptSegment: "厨师贴着冰箱走过。", prompt: "肩后跟拍", duration: 4, assetIds: ["chef"], scene: "夜间厨房", action: "贴着冰箱走过", cameraMovement: "肩后跟拍", stale: false }];
        await f.tools.execute("skills.try", { id: f.skill.id, prompt: "根据当前项目生成一条可执行提示词" }, { senderId: "owner", projectId: f.project.id });
        const call = f.corePayloads.find((item) => item.action === "skills.try");
        assert.equal(call?.payload?.projectId, f.project.id, 'Skill image trials use the selected project submission ledger');
        const context = String(call?.payload?.projectContext || "");
        assert.match(context, /项目：短片/);
        assert.match(context, /真人电影：厨师在夜里的厨房/);
        assert.match(context, /\"name\":\"厨师\"/);
        assert.match(context, /\"title\":\"冰箱旁\"/);
        assert.match(context, /当前分集完整剧本与镜头/);
    }
    finally {
        await f.cleanup();
    }
});
test("project trial context preserves complete story facts and marks current visual evidence", async () => {
    const f = await fixture();
    try {
        const project = { ...f.project, brief: '目标'.repeat(30000), script: '剧本开场。'.repeat(10000) + '故事末尾不可丢失' };
        project.assets = Array.from({ length: 50 }, (_, index) => ({ id: `asset-${index}`, kind: 'character' as const, name: `角色${index}`, description: '固定身份', prompt: '外观描述'.repeat(200), revisions: [] }));
        project.shots = Array.from({ length: 70 }, (_, index) => ({ id: `shot-${index}`, order: index, title: `镜头${index}`, scriptSegment: '具体动作', prompt: '镜头描述'.repeat(200), duration: 4, assetIds: [], scene: '厨房', action: '逃跑', cameraMovement: '低机位', stale: false }));
        const context = skillTrialProjectContext(project);
        assert(context.includes(project.brief));
        assert(context.includes(project.script));
        const assets = JSON.parse(context.split('资产与当前采用状态：')[1].split('\n')[0]) as Array<{
            id: string;
        }>;
        const shots = JSON.parse(context.split('完整镜头清单：')[1].split('\n')[0]) as Array<{
            id: string;
        }>;
        assert.equal(assets.length, 50);
        assert.equal(shots.length, 70);
        assert.equal(assets.at(-1)?.id, 'asset-49');
        assert.equal(shots.at(-1)?.id, 'shot-69');
        assert.match(context, /文件路径和文字记录不等于图片输入/);
    }
    finally {
        await f.cleanup();
    }
});
test("assistant approval fingerprints supporting skill content and latest project candidate", async () => {
    const f = await fixture();
    try {
        const reference = path.join(f.skillRoot, "reference.md");
        await fs.writeFile(reference, "aaaa");
        const before = await f.tools.approvalVersion("skills.review", { id: f.skill.id, approved: true });
        await fs.writeFile(reference, "bbbb");
        const after = await f.tools.approvalVersion("skills.review", { id: f.skill.id, approved: true });
        assert.notEqual(before, after);
    }
    finally {
        await f.cleanup();
    }
});
test("asset upload approval expires when attachment content changes despite identical path size and modification time", async () => {
    const f = await fixture();
    try {
        const attachment = path.join(f.directory, "replacement.svg");
        const firstImage = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><rect width="16" height="9" fill="#ff0000"/></svg>';
        const secondImage = firstImage.replace("#ff0000", "#0000ff");
        const modifiedAt = new Date("2026-01-01T00:00:00.000Z");
        await fs.writeFile(attachment, firstImage);
        await fs.utimes(attachment, modifiedAt, modifiedAt);
        f.project.assets = [{ id: "asset-1", kind: "character", name: "小猫", description: "", prompt: "小猫", revisions: [] }];
        const payload = await f.tools.validate("assets.upload", { assetId: "asset-1", path: "attachment:0" }, {
            senderId: "owner", projectId: f.project.id, files: [attachment],
        });
        assert.equal(payload.path, attachment);
        const originalStat = await fs.stat(attachment);
        const approvedVersion = await f.tools.approvalVersion("assets.upload", payload);
        assert.equal(await f.tools.approvalVersion("assets.upload", payload), approvedVersion);
        await fs.writeFile(attachment, secondImage);
        await fs.utimes(attachment, modifiedAt, modifiedAt);
        const replacementStat = await fs.stat(attachment);
        assert.equal(replacementStat.size, originalStat.size);
        assert.equal(replacementStat.mtimeMs, originalStat.mtimeMs);
        assert.notEqual(await f.tools.approvalVersion("assets.upload", payload), approvedVersion);
        assert.equal(f.dispatched.length, 0);
    }
    finally {
        await f.cleanup();
    }
});
test("product inspection decodes latest candidate before adoption and flags corrupt real files", async () => {
    const f = await fixture();
    try {
        const old = path.join(f.root, "old.png");
        const latest = path.join(f.root, "latest.png");
        await sharp({ create: { width: 160, height: 90, channels: 3, background: "red" } }).png().toFile(old);
        await fs.writeFile(latest, "not an image");
        f.project.assets = [{ id: "asset-1", name: "小猫", kind: "character", description: "猫", prompt: "猫照片", adoptedRevisionId: "revision-old", revisions: [{ id: "revision-old", number: 1, imagePath: old, prompt: "猫", changeRequest: "", createdAt: "now" }, { id: "revision-new", number: 2, imagePath: latest, prompt: "猫", changeRequest: "", createdAt: "now" }] }];
        const audit = await inspectProject(f.runtime, f.project, "assets");
        assert.ok(audit.value.issues.some((issue) => issue.severity === "error" && /无法读取/.test(issue.message)));
        assert.equal(audit.images.length, 1);
        assert.equal(audit.value.visualReview, "requires-model-inspection");
        await sharp({ create: { width: 90, height: 160, channels: 3, background: "blue" } }).png().toFile(latest);
        const candidate = await inspectProject(f.runtime, f.project, "assets", "asset-1", { revisionId: "revision-new" });
        const media = candidate.value.media as Array<{
            revisionId: string;
            adopted: boolean;
            latest: boolean;
        }>;
        assert.ok(media.some((item) => item.revisionId === "revision-new" && item.latest && !item.adopted));
        assert.equal(candidate.images.length, 2);
    }
    finally {
        await f.cleanup();
    }
});
test("explicit expected output flags missing requested files while overview keeps future work pending", async () => {
    const f = await fixture();
    try {
        f.project.script = "";
        const overview = await inspectProject(f.runtime, f.project, "all");
        assert.ok(!overview.value.issues.some((issue) => issue.severity === "error"));
        const expected = await inspectProject(f.runtime, f.project, "script", undefined, { expectedOutput: true });
        assert.ok(expected.value.issues.some((issue) => issue.severity === "error" && /剧本/.test(issue.message)));
        const longId = `skill:${"a".repeat(150)}:frame-1`;
        await f.tools.validate("analysis.save", { frameId: longId, patch: { composition: "真实参考画面分析" } }, { senderId: "owner", projectId: f.project.id });
    }
    finally {
        await f.cleanup();
    }
});
async function createVideo(output: string, size = "160x90") {
    await new Promise<void>((resolve, reject) => {
        const child = spawn(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=blue:s=${size}:d=4:r=24`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", output], { stdio: ["ignore", "ignore", "pipe"] });
        let error = "";
        child.stderr.on("data", (value) => { error += String(value); });
        child.on("error", reject);
        child.on("close", (code) => code === 0 ? resolve() : reject(new Error(error)));
    });
}
test("product inspection decodes unadopted actual video frames and measures ratio/fps/duration", async () => {
    const f = await fixture();
    try {
        const video = path.join(f.root, "video.mp4");
        await createVideo(video, "90x160");
        f.project.shots = [{ id: "shot-1", order: 1, title: "进厨房", scriptSegment: "小猫走进厨房。", prompt: "缓推", duration: 4, assetIds: [], stale: false }];
        const task: ProductionTask = { id: "task-1", projectId: f.project.id, targetId: "shot-1", kind: "video", status: "completed", filePath: video, prompt: "缓推", inputRevisionIds: [], createdAt: "now", updatedAt: "now" };
        f.store.put("task", task.id, task);
        const audit = await inspectProject(f.runtime, f.project, "video", undefined, { taskId: task.id });
        assert.equal(audit.images.length, 3);
        assert.ok(audit.value.issues.some((issue) => /尺寸/.test(issue.message)));
        const metadata = (audit.value.media as Array<{
            fps: number;
            width: number;
            duration: number;
        }>)[0];
        assert.equal(metadata.fps, 24);
        assert.equal(metadata.width, 90);
        assert.ok(metadata.duration >= 4);
        assert.ok((await sharp(audit.images[1]).metadata()).width);
        f.project.timeline = [{ id: "clip-1", shotId: "shot-1", videoPath: video, inSeconds: 0, outSeconds: 3, volume: 1 }];
        f.project.lastExportTaskId = "export-1";
        f.store.put("task", "export-1", { ...task, id: "export-1", kind: "export", targetId: f.project.id, exportSignature: timelineSignature(f.project) });
        const exported = await inspectProject(f.runtime, f.project, "edit");
        assert.ok(exported.value.issues.some((issue) => /时长/.test(issue.message)));
    }
    finally {
        await f.cleanup();
    }
});
test("skills inspection checks actual declared references and tests instead of cached quality", async () => {
    const f = await fixture();
    try {
        await fs.appendFile(path.join(f.skillRoot, "SKILL.md"), "\n[参考规则](references/missing.md)\n");
        await fs.writeFile(path.join(f.skillRoot, "tests.json"), '{"cases":[{"name":"only one"}]}');
        const result = await f.tools.execute("skills.inspect", { id: f.skill.id }, { senderId: "owner" });
        const audit = result.value as {
            issues: Array<{
                message: string;
            }>;
        };
        assert.ok(audit.issues.some((issue) => /引用文件缺失/.test(issue.message)));
        assert.ok(audit.issues.some((issue) => /声明用例无效/.test(issue.message)));
        assert.ok(f.coreCalls.includes("skills.check"));
    }
    finally {
        await f.cleanup();
    }
});
test("FRAME context keeps six-stage production and white-model tools available without mandatory film research", async () => {
    const f = await fixture();
    try {
        f.project.frame = newFrameState();
        const context = await f.tools.context(f.project.id) as {
            journey: {
                stage: string;
                steps: Array<{
                    id: string;
                }>;
                allowedTools: string[];
                nextActions: string[];
            };
        };
        assert.equal(context.journey.stage, "production");
        assert.deepEqual(context.journey.steps.map(step => step.id), ["script", "shots", "assets", "prompts", "video", "edit"]);
        for (const action of ["frame.script.breakdown", "frame.route.set", "frame.previs.generate", "frame.previs.adopt", "frame.video.generate"])
            assert(context.journey.allowedTools.includes(action), action);
        assert(!context.journey.nextActions.some(action => action.includes("movies.search")));
    }
    finally {
        await f.cleanup();
    }
});
