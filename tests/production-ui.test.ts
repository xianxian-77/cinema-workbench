import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Context } from "../src/renderer/production/shared";
import { AssetsPanel } from "../src/renderer/production/panels/AssetsPanel";
import { VideoPanel } from "../src/renderer/production/panels/VideoPanel";
import { ShotPlanPanel } from "../src/renderer/production/panels/ShotPlanPanel";
import { ShotEditor } from "../src/renderer/production/panels/ShotEditor";
import { BatchSummary, TaskPanel } from "../src/renderer/production/panels/TaskPanel";
import { WorkflowFooter } from "../src/renderer/production/panels/WorkflowExtras";
import { ProductionStageRail } from "../src/renderer/production/ProductionStageRail";
import { ProjectDashboard } from "../src/renderer/production/ProjectDashboard";
import { batchProgress, blocksGeneration, needsTaskResolution, retryableTask } from "../src/renderer/production/task-state";
import { timelineSignature } from "../src/main/production/timeline-validation";
import { hasReadyFrameVideo, shotStatus } from "../src/renderer/production/project-status";
import type { ProductionBatch, ProductionProject, ProductionTask } from "../src/shared/production-types";
const at = "2026-10-29T00:00:00.000Z";
function fixture() {
    const project: ProductionProject = { id: "project", title: "UI fixture", brief: "", styleGoal: "", script: "An entrance", scriptRevisions: [], references: [], assets: [{ id: "asset", kind: "character", name: "Character", description: "Short hair", prompt: "Window light", revisions: [] }], shots: [{ id: "shot", order: 1, title: "Entrance", scriptSegment: "An entrance", duration: 4, prompt: "Slow camera", assetIds: ["asset"], stale: false }], timeline: [], musicVolume: 0.2, createdAt: at, updatedAt: at, skillId: "approved-style" };
    const context: React.ContextType<typeof Context> = { project, tasks: [], batches: [], settings: { image: { baseUrl: "https://example.test", model: "fixture-image", hasKey: true, quality: "auto", size: "1536x1024" }, video: { model: "fixture-video", resolution: "720p", ratio: "16:9", cliPath: "" }, wechat: { enabled: false, baseUrl: "", connected: false }, movieSearchUrl: "" }, act: async () => undefined, busy: "", dirty() { }, hasUnsaved: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { } };
    const render = (component: React.ReactNode) => renderToStaticMarkup(React.createElement(Context.Provider, { value: context }, component));
    return { context, project, render };
}
function task(status: ProductionTask["status"], patch: Partial<ProductionTask> = {}): ProductionTask {
    return { id: status, projectId: "project", targetId: "shot", kind: "video", status, prompt: "Shot", inputRevisionIds: [], createdAt: at, updatedAt: at, ...patch };
}
function buttonDisabled(markup: string, label: string) {
    const button = markup.match(new RegExp(`<button\\b[^>]*>(?:(?!<button)[\\s\\S])*?${label}(?:(?!<button)[\\s\\S])*?<\\/button>`))?.[0];
    assert.ok(button, `Missing button ${label}`);
    return /\bdisabled=""/.test(button);
}
test("资产与视频页面的生成主操作只检查实际输入并显示真实服务规格", () => {
    const f = fixture();
    let assets = f.render(React.createElement(AssetsPanel));
    assert.equal(buttonDisabled(assets, "批量生成"), false);
    assert.match(assets, /fixture-image/);
    assert.match(assets, /1536x1024/);
    assert.match(assets, /服务未提供估算/);
    assets = f.render(React.createElement(AssetsPanel));
    assert.equal(buttonDisabled(assets, "批量生成"), false);
    f.project.assets[0].revisions = [{ id: "revision", number: 1, imagePath: "image.png", prompt: "Window light", changeRequest: "", createdAt: at }];
    assets = f.render(React.createElement(AssetsPanel));
    assert.equal(buttonDisabled(assets, "重新生成"), false);
    assert.match(assets, /重新生成会保留旧版本/);
    const boundSkill = f.project.skillId;
    f.project.skillId = undefined;
    f.project.styleGoal = "参考一部作品但保持原创";
    const unbound = f.render(React.createElement(AssetsPanel));
    assert.match(unbound, /仅风格目标，尚未加载 Skill/);
    assert.match(unbound, /参考作品只影响画风，不会提供角色身份/);
    f.project.skillId = boundSkill;
    f.project.assets[0].adoptedRevisionId = "revision";
    let videos = f.render(React.createElement(VideoPanel));
    assert.equal(buttonDisabled(videos, "批量生成"), false);
    assert.match(videos, /编辑分镜脚本/);
    assert.match(videos, /fixture-video/);
    assert.match(videos, /720p/);
    videos = f.render(React.createElement(VideoPanel));
    assert.equal(buttonDisabled(videos, "批量生成"), false);
    assert.equal(buttonDisabled(videos, "生成视频"), false);
});
test("FRAME剪辑入口按当前方案的已采用segment视频判断，而不是旧版镜头videoPath", () => {
    const f = fixture();
    f.project.frame = { version: 1, selectedProgramId: "program", programs: [{ id: "program", revision: 1, inputSignature: "assets", scriptText: "An entrance", notes: "", createdAt: at, segments: [{ id: "segment-a", title: "A", order: 0, duration: 5, prompt: "A", sourceShotIds: ["shot"], referenceAssetIds: [] }, { id: "segment-b", title: "B", order: 1, duration: 5, prompt: "B", sourceShotIds: ["shot"], referenceAssetIds: [] }] }] };
    f.context.tasks = [task("completed", { id: "video-a", targetId: "segment-a", filePath: "a.mp4" }), task("completed", { id: "video-b", targetId: "segment-b", filePath: "b.mp4" })];
    f.project.frame.programs[0].segments[0].adoptedTaskId = "video-a";
    f.project.frame.programs[0].segments[1].adoptedTaskId = "video-b";
    assert.equal(hasReadyFrameVideo(f.project, f.context.tasks), true);
    f.context.tasks[1] = { ...f.context.tasks[1], targetId: "other-segment" };
    assert.equal(hasReadyFrameVideo(f.project, f.context.tasks), true);
    f.context.tasks[0] = { ...f.context.tasks[0], targetId: "other-segment" };
    assert.equal(hasReadyFrameVideo(f.project, f.context.tasks), false);
});
test("提交不明与已停止但未核对的任务持续阻止重复生成，核对后才允许重试", () => {
    const unknown = task("unknown", { submissionState: "unknown" });
    const cancelled = task("cancelled", { submissionState: "submitted", remoteId: "original-remote" });
    assert.equal(blocksGeneration(unknown), true);
    assert.equal(blocksGeneration(cancelled), true);
    assert.equal(retryableTask(cancelled), false);
    assert.equal(needsTaskResolution(cancelled), true);
    assert.equal(retryableTask({ ...cancelled, remoteResolution: "failed" }), true);
    assert.equal(blocksGeneration({ ...cancelled, remoteResolution: "failed" }), false);
    const f = fixture();
    f.project.assets[0].adoptedRevisionId = "revision";
    f.context.tasks = [unknown];
    const videos = f.render(React.createElement(VideoPanel));
    assert.match(videos, /先在队列核对原任务/);
    assert.equal(buttonDisabled(videos, "先在队列核对原任务"), true);
});
test("自动草稿在工作台展示真实进度和视频，最终集中验收，不冒充人工采用", () => {
    const f = fixture();
    f.project.automationPolicy = { mode: "draft-auto", maxSubmissions: 20, maxRetries: 1 };
    f.project.draftReadyStages = ["script", "assets", "shots", "video"];
    f.project.assets[0].revisions = [{ id: "candidate", number: 1, imagePath: "candidate.png", createdAt: at, prompt: "Window light", changeRequest: "" }];
    f.project.assets[0].draftRevisionId = "candidate";
    f.project.shots[0].draftTaskId = "draft-video";
    f.project.draftExportTaskId = "draft-export";
    f.context.tasks = [task("completed", { id: "draft-video", filePath: "draft.mp4" }), task("completed", { id: "draft-export", kind: "export", targetId: f.project.id, filePath: "export.mp4" })];
    const video = f.render(React.createElement(VideoPanel));
    assert.match(video, /草稿待验收/);
    assert.equal(buttonDisabled(video, "重新生成"), false);
    assert.doesNotMatch(video, /引用资产尚未采用/);
    const dashboard = f.render(React.createElement(ProjectDashboard, { project: f.project, tasks: f.context.tasks, goToStage() { }, openReference() { } }));
    assert.match(dashboard, /继续剪辑/);
    assert.match(dashboard, /资产草稿可用/);
    assert.doesNotMatch(dashboard, /个资产待采用/);
    const footer = f.render(React.createElement(WorkflowFooter, { step: 4 }));
    assert.equal(buttonDisabled(footer, "验收整份草稿"), false);
    assert.match(footer, /预览草稿成片/);
    assert.doesNotMatch(footer, /请先确认|确认全部视频/);
    const rail = f.render(React.createElement(ProductionStageRail, { step: 4, referenceOpen: false, onOpenReference() { } }));
    assert.equal(rail.match(/title="自动草稿已检查，待最终验收"/g)?.length, 2);
    f.project.lastExportTaskId = f.project.draftExportTaskId;
    assert.doesNotMatch(f.render(React.createElement(WorkflowFooter, { step: 4 })), /验收整份草稿/);
    assert.equal(f.project.assets[0].adoptedRevisionId, undefined);
    assert.equal(f.project.shots[0].adoptedTaskId, undefined);
    f.project.shots[0].adoptedTaskId = "draft-video";
    f.project.shots[0].videoPath = "draft.mp4";
    assert.equal(shotStatus(f.project, f.project.shots[0], f.context.tasks), "ready");
    assert.equal(shotStatus(f.project, f.project.shots[0], [...f.context.tasks, task("running", { projectId: "other" })]), "ready");
});
test("草稿检查过期或任务属于别的项目时，不显示可验收或可用视频", () => {
    const f = fixture();
    f.project.automationPolicy = { mode: "draft-auto", maxSubmissions: 20, maxRetries: 1 };
    f.project.shots[0].draftTaskId = "other-video";
    f.project.draftExportTaskId = "other-export";
    f.context.tasks = [task("completed", { id: "other-video", projectId: "other", filePath: "other.mp4" }), task("completed", { id: "other-export", kind: "export", projectId: "other", filePath: "other-export.mp4" })];
    assert.equal(buttonDisabled(f.render(React.createElement(WorkflowFooter, { step: 4 })), "验收整份草稿"), true);
    assert.doesNotMatch(f.render(React.createElement(VideoPanel)), /草稿待验收/);
});
test("分镜脚本和视频共用叙事序列与当前镜头，只呈现一份详情", () => {
    const f = fixture();
    f.project.shots = [
        { ...f.project.shots[0], id: "later", order: 2, title: "Later shot", scriptSegment: "Later dialogue", duration: 8 },
        { ...f.project.shots[0], id: "earlier", order: 1, title: "Earlier shot", scriptSegment: "Earlier dialogue" },
    ];
    f.context.selectedShotId = "later";
    f.project.aspectRatio = "9:16";
    const script = f.render(React.createElement(ShotPlanPanel));
    const video = f.render(React.createElement(VideoPanel));
    for (const markup of [script, video]) {
        const rail = markup.match(/<div[^>]*class="production-sequence-rail"[\s\S]*?<\/div>/)?.[0];
        assert.ok(rail);
        assert.ok(rail.indexOf("Earlier shot") < rail.indexOf("Later shot"));
        assert.equal((rail.match(/aria-pressed="true"/g) || []).length, 1);
        assert.match(rail, /aria-pressed="true"[^>]*aria-label="镜头 2：Later shot/);
        assert.equal((rail.match(/tabindex="0"/g) || []).length, 1);
        assert.match(rail, /8 秒/);
        assert.doesNotMatch(markup, /production-shot-workspace|production-video-grid/);
    }
    assert.equal((script.match(/class="production-shot-editor"/g) || []).length, 1);
    assert.equal((video.match(/class="production-video-card /g) || []).length, 1);
    assert.match(script, /aria-controls="production-shot-details"/);
    assert.match(video, /aria-controls="production-video-details"/);
    assert.match(video, /aspect-ratio:1080 \/ 1920/);
    assert.match(video, /fixture-video · 720p · 9:16/);
    const detail = video.slice(video.indexOf('<div id="production-video-details"'));
    assert.match(detail, /Later dialogue/);
    assert.doesNotMatch(detail, /Earlier dialogue/);
});
test("分镜默认展示拆解结果，无填写表单，旧镜头保留补全入口", () => {
    const f = fixture();
    const shot = f.project.shots[0];
    let markup = f.render(React.createElement(ShotEditor, { shot }));
    assert.doesNotMatch(markup, /<input\b|<textarea\b|<select\b/);
    assert.match(markup, /补全镜头/);
    assert.match(markup, /Slow camera/);
    assert.match(markup, /手动微调/);
    assert.match(markup, /确认此镜头/);
    shot.scene = "教室";
    shot.timeOfDay = "清晨";
    shot.action = "女孩推开教室门";
    shot.cameraMovement = "固定远景";
    shot.continuity = "接上一镜女孩来到门口，开门后站在教室内。";
    shot.dialogue = "早上好";
    markup = f.render(React.createElement(ShotEditor, { shot }));
    for (const text of ["教室", "清晨", "女孩推开教室门", "固定远景", "早上好", "Character", "手动微调"])
        assert.ok(markup.includes(text));
    assert.doesNotMatch(markup, /production-shot-ai-adjust|补全镜头|<input\b|<textarea\b/);
    assert.match(markup, /<details class="production-shot-source"><summary>提示词与剧本原文/);
    assert.doesNotMatch(markup, /<details[^>]*\bopen(?:=|\s|>)/);
});
test("批次显示成功失败未知和拒绝原因，保留全部任务入口而不是截断最近十五项", () => {
    const f = fixture();
    f.context.tasks = [task("queued"), task("pending", { remoteId: "provider-id", submissionState: "submitted" }), task("completed"), task("failed"), task("unknown", { submissionState: "unknown" })];
    const batch: ProductionBatch = { id: "batch", projectId: f.project.id, kind: "video", taskIds: f.context.tasks.map((item) => item.id), status: "running", concurrency: 2, rejected: [{ targetId: "other-shot", reason: "Referenced asset was not adopted" }], createdAt: at, updatedAt: at };
    assert.deepEqual(batchProgress(batch, f.context.tasks), { total: 6, accepted: 5, submitted: 2, processing: 1, queued: 1, completed: 1, failed: 1, unknown: 1, cancelled: 0, retryable: 1 });
    const summary = f.render(React.createElement(BatchSummary, { batch }));
    assert.match(summary, /Referenced asset was not adopted/);
    assert.match(summary, /待核对 1/);
    assert.match(summary, /暂停批次/);
    assert.match(summary, /重试失败项/);
    f.context.tasks = Array.from({ length: 23 }, (_, index) => task("pending", { id: String(index) }));
    const queue = f.render(React.createElement(TaskPanel));
    assert.match(queue, /共 23 项/);
    assert.match(queue, /查看队列与日志/);
});
test("摄影台词证据变化会使旧导出签名失效", () => {
    const f = fixture();
    f.project.timeline = [{ id: "clip", shotId: "shot", videoPath: "clip.mp4", inSeconds: 0, outSeconds: 4, volume: 1 }];
    const original = timelineSignature(f.project);
    for (const field of ["scene", "timeOfDay", "dialogue", "action", "cameraMovement"] as const) {
        f.project.shots[0][field] = "Updated direction";
        assert.notEqual(timelineSignature(f.project), original);
        delete f.project.shots[0][field];
    }
    f.project.shots[0].sourceFrameIds = ["observed-frame"];
    assert.notEqual(timelineSignature(f.project), original);
});
