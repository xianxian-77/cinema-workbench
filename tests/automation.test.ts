import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import sharp from "sharp";
import { Store } from "../src/main/core/store";
import { createProductionService } from "../src/main/production/service";
import type { ProductionProject, ProductionTask, ProductionState } from "../src/shared/production-types";
import { reserveSubmission, freezeAutomation } from "../src/main/production/automation";
import { checkpointDraft, draftAuditSignature, policyHash } from '../src/main/production/automation';
import type { ProductionRuntime } from "../src/main/production/contracts";
const require = createRequire(import.meta.url);
const ffmpeg = require("ffmpeg-static") as string;
const ffprobe = (require("ffprobe-static") as {
    path: string;
}).path;
const secrets = () => ({ get: async () => "fixture-key", set: async () => { } });
test('video checkpoint requires separate current inspection of every completed draft shot', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'draft-each-review-')), store = new Store(directory);
    const file = path.join(directory, 'video.mp4');
    await new Promise<void>((resolve, reject) => { const child = spawn(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=160x90:r=24:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]); child.on('error', reject); child.on('close', code => code === 0 ? resolve() : reject(Error('video fixture'))); });
    let project = { id: 'p', title: 'p', script: 'two shots', assets: [], shots: ['one', 'two'].map((id, order) => ({ id, order, title: id, scriptSegment: id, prompt: id, duration: 4, assetIds: [], stale: false, draftTaskId: `task-${id}` })), timeline: [], automationPolicy: { mode: 'draft-auto', maxSubmissions: 20, maxRetries: 1 } } as unknown as ProductionProject;
    const runtime = { store, options: { ffmpeg, ffprobe }, uid: () => crypto.randomUUID(), timestamp: () => new Date().toISOString(), projectRoot: () => directory, getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => (project = structuredClone(value)), getTask: (id: string) => store.get<ProductionTask>('task', id)!, shotOf: (value: ProductionProject, id: string) => value.shots.find(shot => shot.id === id)!, assetOf: () => undefined, resolveAsset: async () => ({ filename: file }) } as unknown as ProductionRuntime;
    const hash = policyHash(project.automationPolicy!);
    try {
        for (const shot of project.shots)
            store.put('task', shot.draftTaskId!, { id: shot.draftTaskId!, projectId: 'p', targetId: shot.id, kind: 'video', status: 'completed', filePath: file, inputRevisionIds: [], sourcePrompt: shot.prompt, sourceDuration: 4, automation: { draft: true, policyHash: hash }, createdAt: '', updatedAt: '' });
        const check = async (id: string) => { const input = { projectId: 'p', stage: 'video', targetId: id, taskId: `task-${id}`, assessment: '已查看该镜头的实际视频画面并核对当前来源' }; store.put('assistant-draft-audit', `p:video:${id}`, { signature: draftAuditSignature(runtime, project, 'video', input), taskId: input.taskId, issues: [], images: 1 }); return checkpointDraft(runtime, input); };
        await check('one');
        assert.equal(project.draftCheckpoints?.video, undefined, 'the other completed task has no review');
        await check('two');
        assert.ok(project.draftCheckpoints?.video);
        const changed = runtime.getTask('task-two');
        changed.sourcePrompt = 'different';
        store.put('task', changed.id, changed);
        delete project.draftCheckpoints?.video;
        await check('one');
        assert.equal(project.draftCheckpoints?.video, undefined, 'changed task provenance invalidates its previous review');
    }
    finally {
        store.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test("atomic external submission limits survive restart, count retries and block a changed frozen policy", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "submission-limit-"));
    let store = new Store(directory);
    const project = { id: "p", automationPolicy: { mode: "draft-auto", maxSubmissions: 2, maxRetries: 0 } } as ProductionProject;
    const runtime = { get store() { return store; }, timestamp: () => "now", getProject: () => project, getTask: (id: string) => store.get<ProductionTask>("task", id)! } as unknown as ProductionRuntime;
    const task = (id: string, original?: ProductionTask) => {
        const value = { id, projectId: "p", kind: "image", targetId: id, status: "running", prompt: "P", inputRevisionIds: [], createdAt: "now", updatedAt: "now", retryOfTaskId: original?.id } as ProductionTask;
        freezeAutomation(project, value, original);
        store.put("task", id, value);
        return value;
    };
    try {
        const first = task("one");
        reserveSubmission(runtime, first.id);
        assert.throws(() => reserveSubmission(runtime, first.id), /重复提交/);
        const retry = task("retry", runtime.getTask(first.id));
        assert.throws(() => reserveSubmission(runtime, retry.id), /重试上限/);
        store.close();
        store = new Store(directory);
        task("two");
        reserveSubmission(runtime, "two");
        task("three");
        assert.throws(() => reserveSubmission(runtime, "three"), /提交上限/);
        project.automationPolicy!.maxSubmissions = 3;
        assert.throws(() => reserveSubmission(runtime, "three"), /策略已变化/);
        assert.equal(store.get<{
            count: number;
        }>("submission-ledger", "p")?.count, 2);
    }
    finally {
        store.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test("automatic draft reaches real image, video and export without fabricated human stages, then explicit acceptance adopts the exact bundle", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "draft-pipeline-"));
    let decisions: Array<{
        action: string;
        input: Record<string, unknown>;
    }> = [];
    let service!: Awaited<ReturnType<typeof createProductionService>>;
    let imageCalls = 0;
    let scriptInspected = false;
    let shotsInspected = false;
    const state = async () => service.dispatch({ action: "state" }) as Promise<ProductionState>;
    const choose = async () => {
        const current = await state();
        const project = current.projects[0];
        if (!project.script)
            return { action: "scripts.generate", input: { mode: "create" } };
        if (!project.draftCheckpoints?.script)
            return { action: "automation.checkpoint", input: { stage: "script", assessment: "已检查故事因果与镜头覆盖，原文和角色关系完整。" } };
        const asset = project.assets[0];
        if (!asset.revisions.length)
            return { action: "assets.generate", input: { assetId: asset.id } };
        if (!asset.draftRevisionId)
            return { action: "products.inspect", input: { scope: "assets", targetId: asset.id, revisionId: asset.revisions[0].id, expectedOutput: true } };
        if (!project.draftCheckpoints?.shots)
            return { action: "automation.checkpoint", input: { stage: "shots", assessment: "已核对台词、时长和角色引用，当前镜头覆盖故事。" } };
        const shot = project.shots[0];
        const video = current.tasks.find((task) => task.kind === "video");
        if (!video)
            return { action: "videos.generate", input: { shotId: shot.id } };
        if (!project.draftCheckpoints?.video)
            return { action: "products.inspect", input: { scope: "video", targetId: shot.id, taskId: video.id, expectedOutput: true } };
        if (!project.draftTimeline?.length)
            return { action: "timelines.assemble", input: {} };
        if (!project.draftExportTaskId)
            return { action: "timelines.export", input: {} };
        return undefined;
    };
    service = await createProductionService({ dataDir: directory, ffmpeg, ffprobe, imageSecrets: secrets(), wechatSecrets: secrets(), emit() { },
        createWechat: () => ({ login: async () => ({ url: "", qrCode: "", imageDataUrl: "" }), checkLogin: async () => ({ connected: false, detail: "" }), start() { }, stop() { }, status: () => ({ connected: false, detail: "" }) }),
        core: {
            async call() { return { jobs: [], skills: [], releases: [] }; },
            async runProduction() { return { text: JSON.stringify({ script: "厨师举起平底锅。", assets: [{ key: "chef", kind: "character", name: "厨师", description: "白帽厨师", prompt: "真实厨师身份板，白色厨师帽、完整脸部与服装，不含文字" }], shots: [{ title: "举锅", scriptSegment: "厨师举起平底锅。", duration: 4, prompt: "厨师举起平底锅，固定机位，中景", assetKeys: ["chef"] }] }) }; },
            async runConversation() {
                let decision = decisions.shift();
                if (!decision)
                    decision = await choose();
                if (decision?.action === "automation.checkpoint" && decision.input.stage === "script" && !scriptInspected) {
                    scriptInspected = true;
                    decisions.push(decision);
                    decision = { action: "products.inspect", input: { scope: "script" } };
                }
                if (decision?.action === "products.inspect" && decision.input.scope === "assets")
                    decisions.push({ action: "automation.checkpoint", input: { stage: "assets", targetId: decision.input.targetId, revisionId: decision.input.revisionId, assessment: "已查看实际人物图片，白帽服装完整且无明显身份漂移。" } });
                if (decision?.action === "automation.checkpoint" && decision.input.stage === "shots" && !shotsInspected) {
                    shotsInspected = true;
                    decisions.push(decision);
                    decision = { action: "products.inspect", input: { scope: "shots" } };
                }
                if (decision?.action === "products.inspect" && decision.input.scope === "video")
                    decisions.push({ action: "automation.checkpoint", input: { stage: "video", targetId: decision.input.targetId, taskId: decision.input.taskId, assessment: "已查看真实视频采样，镜头与时长一致；抽样不证明逐帧正确。" } });
                return { text: JSON.stringify(decision ? { kind: "tool", message: "", action: decision.action, input: JSON.stringify(decision.input), attachments: "auto" } : { kind: "complete", message: "草稿已制作，请验收。", action: "", input: "{}", attachments: "auto" }) };
            },
        },
        adapters: {
            async imageGenerate(input) { imageCalls++; const output = path.join(input.outputDir, "image.png"); await sharp({ create: { width: 160, height: 90, channels: 3, background: "#888888" } }).png().toFile(output); return output; },
            async videoSubmit(input) { const output = path.join(input.outputDir, "video.mp4"); await new Promise<void>((resolve, reject) => { const child = spawn(ffmpeg, ["-y", "-f", "lavfi", "-i", "color=c=gray:s=160x90:r=24:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", output], { stdio: "ignore" }); child.on("error", reject); child.on("close", (code) => code === 0 ? resolve() : reject(new Error("fixture video failed"))); }); return { status: "completed", remoteId: "v", filePath: output }; },
            async videoQuery() { return { status: "pending", remoteId: "v" }; }, async videoProbe() { return { ready: true, detail: "fixture" }; }, async videoLogin() { return { detail: "" }; }, async videoLoginCheck() { return { connected: false, detail: "" }; },
        },
    });
    try {
        await service.dispatch({ action: "settings.save", payload: { image: { baseUrl: "https://example.test/v1", model: "fixture-image", apiKey: "fixture-key" } } });
        const project = await service.dispatch({ action: "projects.create", payload: { title: "自动短片", brief: "厨师举锅", automationPolicy: { mode: "draft-auto", maxSubmissions: 5, maxRetries: 1 } } }) as ProductionProject;
        await service.dispatch({ action: "automation.start", payload: { projectId: project.id } });
        let completed: ProductionProject | undefined;
        for (let attempt = 0; attempt < 300; attempt++) {
            await service.assistant!.tick();
            await new Promise((resolve) => setTimeout(resolve, 10));
            completed = (await state()).projects[0];
            if (completed.draftExportTaskId)
                break;
        }
        if (!completed?.draftExportTaskId) {
            const inspect = new Store(path.join(directory, "production"));
            const rows = inspect.list<{
                history?: unknown;
            }>("assistant-session");
            inspect.close();
            assert.fail(JSON.stringify(rows));
        }
        assert.equal(imageCalls, 1);
        assert.deepEqual(completed.draftReadyStages, ["script", "assets", "shots", "video"]);
        assert.equal(completed.assets[0].adoptedRevisionId, undefined);
        assert.equal(completed.shots[0].adoptedTaskId, undefined);
        assert.ok(completed.assets[0].draftRevisionId);
        assert.ok(completed.shots[0].draftTaskId);
        const editedClips = completed.draftTimeline!.map((clip) => ({ ...clip, volume: 0.5 }));
        await service.dispatch({ action: "timelines.save", payload: { projectId: project.id, clips: editedClips } });
        const edited = (await state()).projects[0];
        assert.deepEqual(edited.timeline, []);
        assert.equal(edited.draftTimeline![0].volume, 0.5);
        assert.equal(edited.draftExportTaskId, undefined);
        await assert.rejects(service.dispatch({ action: "automation.accept", payload: { projectId: project.id } }), /尚未成功导出当前草稿/);
        const exported = await service.dispatch({ action: "timelines.export", payload: { projectId: project.id } }) as ProductionTask;
        for (let attempt = 0; attempt < 300; attempt++) {
            if ((await state()).tasks.find((task) => task.id === exported.id)?.status === "completed")
                break;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        const inspect = new Store(path.join(directory, "production"));
        const draftBeforeChange = structuredClone((await state()).projects[0]);
        await service.dispatch({ action: "assets.update", payload: { projectId: project.id, assetId: draftBeforeChange.assets[0].id, patch: { prompt: "新的角色外观" } } });
        assert.equal((await state()).projects[0].shots[0].videoPath, undefined);
        assert.equal((await state()).projects[0].shots[0].stale, true);
        assert.equal((await state()).projects[0].draftReadyStages?.includes("video"), false);
        inspect.put("project", project.id, draftBeforeChange);
        await service.dispatch({ action: "scripts.save", payload: { projectId: project.id, text: "新剧本：厨师放下锅。" } });
        assert.equal((await state()).projects[0].shots[0].stale, true);
        assert.deepEqual((await state()).projects[0].draftReadyStages, []);
        inspect.put("project", project.id, draftBeforeChange);
        const video = inspect.get<ProductionTask>("task", completed.shots[0].draftTaskId!)!;
        inspect.put("task", video.id, { ...video, sourcePrompt: "另一个镜头的旧来源" });
        await assert.rejects(service.dispatch({ action: "automation.accept", payload: { projectId: project.id } }), /上游内容已变化/);
        inspect.put("task", video.id, video);
        inspect.close();
        await service.dispatch({ action: "automation.accept", payload: { projectId: project.id } });
        const accepted = (await state()).projects[0];
        assert.ok(accepted.assets[0].adoptedRevisionId);
        assert.ok(accepted.shots[0].adoptedTaskId);
    }
    finally {
        service.close();
        await new Promise((resolve) => setTimeout(resolve, 20));
        await fs.rm(directory, { recursive: true, force: true });
    }
});
