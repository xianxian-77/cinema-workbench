import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { filmHtml, readFilmFile } from "openfilm/film-doc";
import { Store } from "../src/main/core/store";
import { createOpenFilmHost, type OpenFilmHost } from "../src/main/openfilm-host";
import { handleOpenFilmAction } from "../src/main/production/handlers/openfilm";
import { captureOpenFilm, currentOpenFilmSignature, openFilmPath, openFilmRoot, prepareOpenFilm, readOpenFilm, restoreOpenFilmDocument, saveOpenFilm, withOpenFilmLock } from "../src/main/production/openfilm";
import { draftSignature, policyHash, projectExportReady } from "../src/main/production/automation";
import { handleProjectAction } from './fixtures/project-action';
import type { ProductionRuntime } from "../src/main/production/contracts";
import type { ProductionProject, ProductionTask, ProductionVersionSnapshot } from "../src/shared/production-types";
import type { OpenFilmProjectInfo, OpenFilmInspectResult } from "../src/shared/openfilm-types";
import { probeMedia } from "../src/main/production/timeline-validation";
import { probeChromiumLaunch, resolvePlaywrightHostPlatform, chromiumExecutablePresentSync, reportSkip } from "./helpers/environment";
const run = promisify(execFile);
const resources = path.resolve("resources");
const ffmpeg = path.join(resources, "runtime/bin/ffmpeg");
const ffprobe = path.join(resources, "runtime/bin/ffprobe");
const chromiumRoot = path.join(resources, "openfilm", "browsers");
/**
 * 重型测试守卫：本文件末尾有一条真实启动 Chromium 的端到端用例。
 * 缺少 Playwright Chromium 二进制时必须跳过，而不是让整条测试链失败。
 * 其余用例（不需要浏览器）仍然真实运行。
 */
const chromiumPresent = chromiumExecutablePresentSync(chromiumRoot);
if (!chromiumPresent) {
    reportSkip('openfilm', `未找到 Chromium headless shell（目录 ${chromiumRoot}），请运行 npx playwright install chromium-headless-shell`);
}
async function fixture(host?: OpenFilmHost) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "yuanzhu-openfilm-"));
    const store = new Store(directory);
    const project = { id: "project-a", title: "剪辑回归", aspectRatio: "16:9", shots: [], timeline: [], assets: [], musicVolume: 0.5, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as unknown as ProductionProject;
    store.put('project', project.id, project);
    await fs.mkdir(path.join(directory, project.id));
    const controllers = new Map<string, AbortController>();
    const jobs = new Map<string, Promise<void>>();
    let resets = 0;
    const runtime = {
        store, options: { ffmpeg, ffprobe }, openFilmHost: host, busyProjects: new Set(), busyScopes: new Set(),
        projectRoot: (id: unknown) => path.join(directory, String(id)),
        getProject: (id: unknown) => { assert.equal(id, project.id); return project; },
        timestamp: () => new Date().toISOString(),
        uid: () => randomUUID(),
        saveProject: (value: ProductionProject) => { Object.assign(project, value); store.put("project", project.id, project); return project; },
        resetStages: () => { resets++; },
        resolveAsset: async (id: string, relative: string) => ({ filename: path.resolve(directory, id, relative) }),
        saveTask: (task: ProductionTask) => { store.put("task", task.id, task); return task; },
        getTask: (id: string) => store.get<ProductionTask>("task", id)!,
        newTask: (_project: ProductionProject, kind: ProductionTask["kind"], targetId: string) => {
            const task = { id: randomUUID(), projectId: project.id, targetId, kind, status: "queued", createdAt: new Date().toISOString() } as ProductionTask;
            store.put("task", task.id, task);
            return task;
        },
        withSubmissionLock: <T>(key: string, work: () => Promise<T>) => withOpenFilmLock(`${directory}:${key}`, work),
        recordTaskEvent: () => undefined,
        launchTask: async (task: ProductionTask, work: (signal: AbortSignal) => Promise<void>) => {
            const controller = new AbortController();
            controllers.set(task.id, controller);
            task.status = "running";
            store.put("task", task.id, task);
            const job = work(controller.signal).catch((error) => {
                const fresh = store.get<ProductionTask>("task", task.id)!;
                fresh.status = controller.signal.aborted ? "cancelled" : "failed";
                fresh.error = error.message;
                store.put("task", fresh.id, fresh);
            });
            jobs.set(task.id, job);
            await job;
        },
    } as unknown as ProductionRuntime;
    const addShot = async (id: string, color = "red") => {
        const filename = path.join(runtime.projectRoot(project.id), `${id}.mp4`);
        await fs.mkdir(path.dirname(filename), { recursive: true });
        await run(ffmpeg, ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=160x90:r=4`, "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", filename]);
        const taskId = `adopted-${id}`;
        project.shots.push({ id, order: project.shots.length, title: id, scriptSegment: id, prompt: id, assetIds: [], duration: 1, stale: false, videoPath: filename, adoptedTaskId: taskId });
        store.put("task", taskId, { id: taskId, projectId: project.id, targetId: id, kind: "video", status: "completed", filePath: filename });
    };
    return { runtime, project, store, directory, addShot, jobs, controllers, resets: () => resets, close: async () => { await Promise.all(jobs.values()); store.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
test("OpenFilm refuses empty and unadopted projects without leaving an empty film", async () => {
    const f = await fixture();
    try {
        await assert.rejects(prepareOpenFilm(f.runtime, f.project), /采用/);
        assert.equal((await readOpenFilm(f.runtime, f.project)).exists, false);
        await f.addShot("s1");
        delete f.project.shots[0].adoptedTaskId;
        await assert.rejects(prepareOpenFilm(f.runtime, f.project), /采用/);
        assert.equal((await readOpenFilm(f.runtime, f.project)).exists, false);
    }
    finally {
        await f.close();
    }
});
test("Codex初剪读取真实工程并保存可审计的裁切操作，而不是只建立序列", async () => {
    const f = await fixture();
    try {
        await f.addShot("s1");
        await f.addShot("s2", "blue");
        await prepareOpenFilm(f.runtime, f.project);
        const mutable = f.runtime as unknown as {
            openFilmHost: OpenFilmHost;
            options: {
                core: {
                    runFrame: (directory: string, prompt: string, schema: unknown, options?: {
                        images?: string[];
                    }) => Promise<{
                        text: string;
                    }>;
                };
            };
        };
        mutable.openFilmHost = { open: async () => undefined, inspect: async () => ({ valid: true, detail: "实际采样可用", images: [] }) } as unknown as OpenFilmHost;
        let sent = "";
        mutable.options.core = { runFrame: async (_directory, prompt, _schema, options) => {
                sent = prompt;
                assert.ok((options?.images?.length || 0) > 0, "初剪必须携带真实画面采样");
                const clipId = /\"id\":\"([^\"]+)\"/.exec(prompt)?.[1];
                assert.ok(clipId);
                return { text: JSON.stringify({ summary: "缩短首段空余，保留第二段动作", operations: [{ type: "trim", clipId, inSeconds: 0, outSeconds: 0.5 }, { type: "fade", clipId, fadeInSeconds: .1, fadeOutSeconds: .1 }], music: { mode: "generate", bpm: 108, rootMidi: 45, scale: "minorPentatonic", volume: .2, sections: [{ startSec: 0, endSec: 1, intensity: .4, mood: "playful" }] } }) };
            } };
        const result = await handleOpenFilmAction("edits.autoEdit", { projectId: f.project.id, instruction: "初剪更紧凑", musicMode: "generate" }, f.runtime) as OpenFilmProjectInfo & {
            plan: {
                summary: string;
                operations: unknown[];
            };
        };
        assert.match(sent, /openfilm-editor/);
        assert.match(sent, /初剪更紧凑/);
        assert.match(sent, /画面1=片段「s1」前、中、后三个真实采样帧/);
        assert.equal(result.clips[0].outSeconds, 0.5);
        assert.equal(result.clips[0].outSeconds - result.clips[0].inSeconds, 0.5);
        assert.equal(result.clips[0].fadeInSeconds, .1);
        assert.equal(result.clips[0].fadeOutSeconds, .1);
        assert.equal(result.plan.operations.length, 6);
        assert.ok(f.store.list<{
            operations: unknown[];
        }>("openfilm-edit-plan").length);
        assert.ok(f.resets() >= 1);
        assert.ok(f.project.musicPath);
        await fs.access(path.join(f.runtime.projectRoot(f.project.id), f.project.musicPath));
        const recovery = await readOpenFilm(f.runtime, f.project);
        assert.ok(recovery.recoveryPoints?.length);
        assert.equal(recovery.editPlan?.operations.length, 6);
        const music = recovery.clips.find(clip => clip.id === "music");
        assert.ok(music);
        assert.ok(Math.abs(music.durationSeconds - recovery.duration) <= .05);
        assert.equal(music.volume, .2);
    }
    finally {
        await f.close();
    }
});
test("剪辑要求自动生成、保留人工修改，并按修改版执行且不重复生成", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        await f.addShot("b", "blue");
        const prepared = await prepareOpenFilm(f.runtime, f.project);
        const mutable = f.runtime as unknown as {
            options: {
                core: {
                    runFrame: (directory: string, prompt: string, schema: unknown, options?: {
                        images?: string[];
                        stage?: string;
                    }) => Promise<{
                        text: string;
                    }>;
                };
            };
        };
        let calls = 0, lastPrompt = "";
        mutable.options.core = { runFrame: async (_directory, prompt, _schema, options) => {
                calls++;
                lastPrompt = prompt;
                if (options?.stage === "剪辑要求")
                    return { text: JSON.stringify({
                            summary: "保留发现、危机和结尾反应，压缩重复起势",
                            targetDurationSeconds: 1.4,
                            mustKeep: ["第一段发现动作", "第二段危机反应"],
                            tighten: ["片尾完成后没有新信息的停顿"],
                            speedNotes: ["第二段危机反应保持 1×，避免动作声变形"],
                            orderNotes: ["保持原始镜头顺序"],
                            soundNotes: ["关键动作声保持清晰"],
                            transitions: [{ fromClipId: prepared.clips[0].id, toClipId: prepared.clips[1].id, kind: "dip-black", reason: "危机前后需要明确断开" }],
                            music: "轻巧但带有潜伏感，避开对白",
                            reviewPoints: ["检查黑场是否遮住动作结果"],
                        }) };
                const clipId = /\"id\":\"([^\"]+)\"/.exec(prompt)?.[1];
                assert.ok(clipId);
                return { text: JSON.stringify({
                        summary: "按人工修改后的要求收紧节奏",
                        operations: [{ type: "trim", clipId, inSeconds: 0, outSeconds: .7 }],
                        music: { mode: "generate", bpm: 106, rootMidi: 45, scale: "minorPentatonic", volume: .12, sections: [{ startSec: 0, endSec: 1.4, intensity: .45, mood: "light tension" }] },
                    }) };
            } };
        const generated = await handleOpenFilmAction("edits.brief", { projectId: f.project.id }, f.runtime) as OpenFilmProjectInfo;
        assert.match(generated.editBrief?.text || "", /目标成片时长：1\.4 秒/);
        assert.match(generated.editBrief?.text || "", /第一段发现动作/);
        assert.equal(generated.hash, prepared.hash, "生成要求不能修改时间线");
        assert.equal(f.project.openFilmBrief?.sourceSignature, generated.briefSourceSignature);
        await handleOpenFilmAction("edits.brief", { projectId: f.project.id }, f.runtime);
        assert.equal(calls, 1, "当前版本已有要求时不得重复调用模型");
        const editedText = "剪辑目标\n- 保留发现和危机反应。\n- 目标成片时长：1.4 秒。\n\n人工补充\n- 第二镜结尾多停 0.2 秒。";
        const saved = await handleOpenFilmAction("edits.brief.save", { projectId: f.project.id, text: editedText }, f.runtime) as OpenFilmProjectInfo;
        assert.equal(saved.editBrief?.text, editedText);
        assert.ok(saved.editBrief?.editedAt);
        const result = await handleOpenFilmAction("edits.autoEdit", { projectId: f.project.id }, f.runtime) as OpenFilmProjectInfo;
        assert.match(lastPrompt, /第二镜结尾多停 0\.2 秒/);
        assert.equal(result.clips[0].outSeconds - result.clips[0].inSeconds, .7);
        assert.equal(result.editBrief?.text, editedText);
        f.project.script = "原稿已经更新";
        const stale = await readOpenFilm(f.runtime, f.project);
        assert.equal(stale.editBrief?.stale, true);
        assert.equal(stale.editBrief?.text, editedText);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm受控操作支持叠化、黑场、白场和单向淡入淡出", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        await f.addShot("b", "blue");
        let info = await prepareOpenFilm(f.runtime, f.project);
        const from = info.clips[0].id, to = info.clips[1].id;
        info = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "transition", kind: "dissolve", fromClipId: from, toClipId: to, durationSeconds: .2 }]);
        assert.equal(info.clips.find(clip => clip.id === to)?.at, .8);
        assert.equal(info.clips.find(clip => clip.id === to)?.fadeInSeconds, .2);
        const layeredOrder = info.clips.filter(clip => /\.(?:mp4|mov|mkv|webm|m4v)$/i.test(clip.src)).sort((first, second) => first.at - second.at).map(clip => clip.id);
        const unchanged = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "order", clipIds: layeredOrder }]);
        assert.equal(unchanged.hash, info.hash, "保持当前叙事顺序时，分层剪辑不能被误判为无效排序");
        info = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "transition", kind: "dip-black", fromClipId: from, toClipId: to, durationSeconds: .4 }]);
        assert.equal(info.clips.find(clip => clip.id === from)?.fadeOutSeconds, .2);
        assert.equal(info.clips.find(clip => clip.id === to)?.fadeInSeconds, .2);
        info = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "transition", kind: "dip-white", fromClipId: from, toClipId: to, durationSeconds: .4 }]);
        assert.ok(info.clips.some(clip => clip.title === "白场转场"));
        await fs.access(path.join(openFilmRoot(f.runtime, f.project), "transitions", "white.html"));
        info = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "transition", kind: "fade-in", toClipId: to, durationSeconds: .1 }, { type: "transition", kind: "fade-out", fromClipId: from, durationSeconds: .1 }]);
        assert.equal(info.clips.find(clip => clip.id === to)?.fadeInSeconds, .1);
        assert.equal(info.clips.find(clip => clip.id === from)?.fadeOutSeconds, .1);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm叠化保持叙事顺序，只让后片段覆盖转场时长并顺延全时间线", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        await f.addShot("b", "blue");
        await f.addShot("c", "green");
        const initial = await prepareOpenFilm(f.runtime, f.project);
        const [a, b, c] = initial.clips;
        const info = await saveOpenFilm(f.runtime, f.project, initial.hash!, [{ type: "transition", kind: "dissolve", fromClipId: a.id, toClipId: b.id, durationSeconds: .2 }]);
        const byId = new Map(info.clips.map(clip => [clip.id, clip]));
        assert.equal(byId.get(a.id)?.at, 0);
        assert.equal(byId.get(a.id)?.durationSeconds, 1);
        assert.equal(byId.get(b.id)?.at, .8);
        assert.equal(byId.get(b.id)?.durationSeconds, 1);
        assert.equal(byId.get(c.id)?.at, 1.8);
        assert.equal(info.duration, 2.8);
        const doc = readFilmFile(await fs.readFile(openFilmPath(f.runtime, f.project), "utf8")).doc!;
        assert.equal(doc.tracks.flatMap(track => track.clips).some(clip => clip.id === a.id), true);
        assert.equal(doc.tracks.flatMap(track => track.clips).some(clip => clip.id === b.id), true);
        assert.equal(doc.tracks.flatMap(track => track.clips).some(clip => clip.id === c.id), true);
        assert.ok(doc.tracks.some(track => track.clips.length === 1 && track.clips[0].id === b.id), "叠化后片段必须位于单独上层");
    }
    finally {
        await f.close();
    }
});
test("OpenFilm支持视频调速并按实际播放时长顺延后续片段", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        await f.addShot("b", "blue");
        await f.addShot("c", "green");
        let info = await prepareOpenFilm(f.runtime, f.project);
        const first = info.clips[0].id;
        info = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "speed", clipId: first, speed: .5 }]);
        assert.equal(info.clips.find(clip => clip.id === first)?.speed, .5);
        assert.equal(info.clips.find(clip => clip.id === first)?.durationSeconds, 2);
        assert.equal(info.clips[1].at, 2);
        assert.equal(info.clips[2].at, 3);
        assert.equal(info.duration, 4);
        const restored = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "speed", clipId: first, speed: 1 }]);
        assert.equal(restored.clips[1].at, 1);
        assert.equal(restored.clips[2].at, 2);
        assert.equal(restored.duration, 3);
        await assert.rejects(saveOpenFilm(f.runtime, f.project, restored.hash!, [{ type: "speed", clipId: first, speed: .1 }]), /0\.25/);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm preserves manual layers, rejects stale writes and locked edits, reflows contiguous trim, and restores recovery", async () => {
    const f = await fixture();
    try {
        await f.addShot("s1");
        await f.addShot("s2", "blue");
        const initial = await prepareOpenFilm(f.runtime, f.project);
        const filename = openFilmPath(f.runtime, f.project);
        const original = await fs.readFile(filename, "utf8");
        const doc = readFilmFile(original).doc!;
        doc.tracks[0].clips[0].attrs = { ...doc.tracks[0].clips[0].attrs, title: "人工标题" };
        await fs.writeFile(filename, filmHtml(doc, original));
        const manual = await readOpenFilm(f.runtime, f.project);
        await assert.rejects(saveOpenFilm(f.runtime, f.project, initial.hash!, [{ type: "volume", clipId: initial.clips[0].id, volume: 0.3 }]), /修改/);
        const saved = await saveOpenFilm(f.runtime, f.project, manual.hash!, [{ type: "trim", clipId: manual.clips[0].id, inSeconds: 0, outSeconds: 0.5 }]);
        assert.equal(saved.clips[1].at, 0.5);
        assert.equal(readFilmFile(await fs.readFile(filename, "utf8")).doc!.tracks[0].clips[0].attrs?.title, "人工标题");
        assert.equal(saved.recoveryPoints!.length, 1);
        const recovered = await saveOpenFilm(f.runtime, f.project, saved.hash!, [{ type: "restore", recoveryId: saved.recoveryPoints![0] }]);
        assert.equal(recovered.hash, manual.hash);
        const locked = readFilmFile(await fs.readFile(filename, "utf8")).doc!;
        locked.tracks[0].locked = true;
        await fs.writeFile(filename, filmHtml(locked));
        const lockedInfo = await readOpenFilm(f.runtime, f.project);
        await assert.rejects(saveOpenFilm(f.runtime, f.project, lockedInfo.hash!, [{ type: "volume", clipId: lockedInfo.clips[0].id, volume: 0.1 }]), /锁定/);
        const unchanged = await fs.readFile(filename, "utf8");
        await prepareOpenFilm(f.runtime, f.project);
        assert.equal(await fs.readFile(filename, "utf8"), unchanged);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm detects replaced adopted video, syncs only changed sources, adds new shots and rejects escaped files", async () => {
    const f = await fixture();
    try {
        await f.addShot("s1");
        await f.addShot("s2", "blue");
        const initial = await prepareOpenFilm(f.runtime, f.project);
        const replacement = path.join(f.directory, "replacement.mp4");
        await fs.copyFile(f.project.shots[1].videoPath!, replacement);
        f.project.shots[0].videoPath = replacement;
        const adopted = f.store.get<ProductionTask>("task", f.project.shots[0].adoptedTaskId!)!;
        adopted.filePath = replacement;
        f.store.put("task", adopted.id, adopted);
        const stale = await readOpenFilm(f.runtime, f.project);
        assert.equal(stale.clips[0].stale, true);
        assert.equal(stale.clips[1].stale, false);
        await f.addShot("s3", "green");
        const synced = await saveOpenFilm(f.runtime, f.project, stale.hash!, [{ type: "sync-sources" }]);
        assert.equal(synced.clips.length, 3);
        assert.equal(synced.clips[1].src, initial.clips[1].src);
        assert.equal(synced.issues.length, 0);
        const source = path.join(openFilmRoot(f.runtime, f.project), synced.clips[0].src);
        await fs.unlink(source);
        await fs.symlink(replacement, source);
        const escaped = await readOpenFilm(f.runtime, f.project);
        assert(escaped.issues.some((issue) => /符号链接/.test(issue.message)));
    }
    finally {
        await f.close();
    }
});
test("OpenFilm rejects map from another project, actual media overtrim and invalid project aspect", async () => {
    const f = await fixture();
    try {
        await f.addShot("s1");
        const initial = await prepareOpenFilm(f.runtime, f.project);
        const filename = openFilmPath(f.runtime, f.project);
        const doc = readFilmFile(await fs.readFile(filename, "utf8")).doc!;
        doc.stage = { w: 100, h: 100 };
        doc.tracks[0].clips[0].time = [0, 20];
        await fs.writeFile(filename, filmHtml(doc));
        const info = await readOpenFilm(f.runtime, f.project);
        assert(info.issues.some((issue) => /画幅/.test(issue.message)));
        assert(info.issues.some((issue) => /裁切/.test(issue.message)));
        const mapFile = path.join(openFilmRoot(f.runtime, f.project), "project-map.json");
        const map = JSON.parse(await fs.readFile(mapFile, "utf8"));
        map.projectId = "other-project";
        await fs.writeFile(mapFile, JSON.stringify(map));
        assert((await readOpenFilm(f.runtime, f.project)).issues.some(issue => issue.severity === 'error' && /不匹配/.test(issue.message)));
        assert.equal(initial.issues.length, 0);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm syncs changed project music, preserves manual mix and trim, and respects locked tracks", async () => {
    const f = await fixture();
    try {
        await f.addShot("s1");
        let info = await prepareOpenFilm(f.runtime, f.project);
        const firstMusic = path.join(f.directory, "first.wav");
        const nextMusic = path.join(f.directory, "next.wav");
        for (const [filename, frequency] of [[firstMusic, 220], [nextMusic, 440]] as const) {
            await run(ffmpeg, ["-y", "-v", "error", "-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=8000`, "-t", "1", filename]);
        }
        f.project.musicPath = firstMusic;
        info = await readOpenFilm(f.runtime, f.project);
        assert(info.issues.some((issue) => /配乐尚未同步/.test(issue.message)));
        info = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "sync-sources" }]);
        assert.equal(info.issues.length, 0);
        info = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "music-volume", volume: 0.15 }, { type: "trim", clipId: "music", inSeconds: 0.1, outSeconds: 0.8 }]);
        f.project.musicPath = nextMusic;
        const changed = await readOpenFilm(f.runtime, f.project);
        assert(changed.clips.find((clip) => clip.id === "music")?.stale);
        assert.equal(changed.clips.find((clip) => clip.shotId)?.stale, false);
        const filename = openFilmPath(f.runtime, f.project);
        const doc = readFilmFile(await fs.readFile(filename, "utf8")).doc!;
        doc.tracks[1].locked = true;
        await fs.writeFile(filename, filmHtml(doc));
        const locked = await readOpenFilm(f.runtime, f.project);
        await assert.rejects(saveOpenFilm(f.runtime, f.project, locked.hash!, [{ type: "sync-sources" }]), /锁定/);
        doc.tracks[1].locked = false;
        await fs.writeFile(filename, filmHtml(doc));
        info = await saveOpenFilm(f.runtime, f.project, (await readOpenFilm(f.runtime, f.project)).hash!, [{ type: "sync-sources" }]);
        assert.equal(info.issues.length, 0);
        const music = info.clips.find((clip) => clip.id === "music")!;
        assert.equal(music.volume, 0.15);
        assert.equal(music.inSeconds, 0.1);
        assert.equal(music.outSeconds, 0.8);
        const renamed = path.join(f.directory, "renamed.wav");
        await fs.copyFile(nextMusic, renamed);
        f.project.musicPath = renamed;
        info = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "sync-sources" }]);
        assert.equal(info.issues.length, 0);
        delete f.project.musicPath;
        info = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "sync-sources" }]);
        assert.equal(info.issues.length, 0);
        assert.equal(info.clips.length, 1);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm project snapshots restore the actual document and page changes invalidate export signatures", async () => {
    const f = await fixture();
    try {
        await f.addShot("s1");
        await handleOpenFilmAction("edits.prepare", { projectId: f.project.id }, f.runtime);
        const initial = await readOpenFilm(f.runtime, f.project);
        const snapshot = await handleProjectAction("projects.snapshot.create", { projectId: f.project.id, label: "初剪" }, f.runtime) as ProductionVersionSnapshot;
        assert(snapshot.openFilmDocument?.film);
        const changed = await saveOpenFilm(f.runtime, f.project, initial.hash!, [{ type: "trim", clipId: initial.clips[0].id, inSeconds: 0.2, outSeconds: 0.8 }]);
        assert.notEqual(changed.hash, initial.hash);
        await handleProjectAction("projects.snapshot.restore", { projectId: f.project.id, snapshotId: snapshot.id }, f.runtime);
        assert.equal((await readOpenFilm(f.runtime, f.project)).hash, initial.hash);
        const page = path.join(openFilmRoot(f.runtime, f.project), "scenes/title.html");
        await fs.writeFile(page, "<h1>第一稿</h1>");
        const first = currentOpenFilmSignature(await readOpenFilm(f.runtime, f.project));
        await fs.writeFile(page, "<h1>第二稿</h1>");
        assert.notEqual(currentOpenFilmSignature(await readOpenFilm(f.runtime, f.project)), first);
    }
    finally {
        await f.close();
    }
});
for (const corruption of ['missing', 'invalid'] as const)
    test(`OpenFilm restores valid history over a ${corruption} map and preserves exact corrupt evidence and resources`, async () => {
        const f = await fixture();
        try {
            await f.addShot('s1');
            await handleOpenFilmAction('edits.prepare', { projectId: f.project.id }, f.runtime);
            const snapshot = await handleProjectAction('projects.snapshot.create', { projectId: f.project.id, label: 'valid' }, f.runtime) as ProductionVersionSnapshot;
            const map = path.join(openFilmRoot(f.runtime, f.project), 'project-map.json'), originalFilm = await fs.readFile(openFilmPath(f.runtime, f.project), 'utf8');
            const page = path.join(openFilmRoot(f.runtime, f.project), 'scenes/new.html');
            await fs.writeFile(page, 'raw current resource');
            const corruptMap = '{"broken":';
            if (corruption === 'missing')
                await fs.unlink(map);
            else
                await fs.writeFile(map, corruptMap);
            const damaged = await readOpenFilm(f.runtime, f.project);
            assert(damaged.issues.some(issue => issue.severity === 'error' && /来源记录/.test(issue.message)));
            assert.equal((await prepareOpenFilm(f.runtime, f.project)).hash, damaged.hash, '损坏来源记录仍可读取问题和恢复入口，准备不覆盖工程');
            await assert.rejects(captureOpenFilm(f.runtime, f.project));
            const raw = await captureOpenFilm(f.runtime, f.project, true);
            assert.equal(raw?.mapUnavailable, corruption);
            await assert.rejects(restoreOpenFilmDocument(f.runtime, f.project, snapshot.openFilmDocument, raw, { validate() { }, commit() { throw Error('metadata rejected'); } }), /metadata rejected/);
            assert.equal(await fs.readFile(openFilmPath(f.runtime, f.project), 'utf8'), originalFilm);
            assert.equal(await fs.readFile(page, 'utf8'), 'raw current resource');
            if (corruption === 'missing')
                await assert.rejects(fs.access(map));
            else
                assert.equal(await fs.readFile(map, 'utf8'), corruptMap);
            await handleProjectAction('projects.snapshot.restore', { projectId: f.project.id, snapshotId: snapshot.id }, f.runtime);
            assert.equal((await readOpenFilm(f.runtime, f.project)).hash, snapshot.openFilm?.hash);
            const backup = f.project.versionSnapshots!.at(-1)!.openFilmDocument!;
            assert.equal(backup.mapUnavailable, corruption);
            assert.equal(backup.map, corruption === 'missing' ? '' : corruptMap);
            const resource = backup.resources!.find(resource => resource.relativePath === 'scenes/new.html')!;
            assert(resource);
            assert.equal(await fs.readFile(path.join(f.runtime.projectRoot(f.project.id), resource.snapshotPath), 'utf8'), 'raw current resource');
            await assert.rejects(fs.access(page));
            await assert.rejects(restoreOpenFilmDocument(f.runtime, f.project, backup, await captureOpenFilm(f.runtime, f.project)), /损坏工程证据/);
        }
        finally {
            await f.close();
        }
    });
test('OpenFilm edit recovery remains reachable after its map is damaged', async () => {
    const f = await fixture();
    try {
        await f.addShot('s1');
        await handleOpenFilmAction('edits.prepare', { projectId: f.project.id }, f.runtime);
        const initial = await readOpenFilm(f.runtime, f.project);
        const changed = await saveOpenFilm(f.runtime, f.project, initial.hash!, [{ type: 'trim', clipId: initial.clips[0].id, inSeconds: .1, outSeconds: .8 }]);
        await fs.writeFile(path.join(openFilmRoot(f.runtime, f.project), 'project-map.json'), 'bad map bytes');
        const current = await readOpenFilm(f.runtime, f.project);
        const restored = await saveOpenFilm(f.runtime, f.project, current.hash!, [{ type: 'restore', recoveryId: changed.recoveryPoints![0] }]);
        assert.equal(restored.hash, initial.hash);
        const backups = await Promise.all(restored.recoveryPoints!.map(async (id) => JSON.parse(await fs.readFile(path.join(openFilmRoot(f.runtime, f.project), '.film/recovery', id, 'document.json'), 'utf8'))));
        assert(backups.some(document => document.mapUnavailable === 'invalid' && document.map === 'bad map bytes'));
    }
    finally {
        await f.close();
    }
});
test('OpenFilm cannot import or synchronize changed bytes under an already accepted video task', async () => {
    const f = await fixture();
    try {
        const { inspectVideoMedia } = await import('../src/main/production/media-validation');
        await f.addShot('s1');
        const task = f.runtime.getTask(f.project.shots[0].adoptedTaskId!);
        task.mediaValidation = await inspectVideoMedia({ ffmpeg, ffprobe, filename: task.filePath! });
        f.runtime.saveTask(task);
        const original = await fs.readFile(task.filePath!);
        await fs.appendFile(task.filePath!, 'changed before import');
        await assert.rejects(prepareOpenFilm(f.runtime, f.project), /已采用视频内容已变化/);
        await fs.writeFile(task.filePath!, original);
        const info = await prepareOpenFilm(f.runtime, f.project);
        await fs.appendFile(task.filePath!, 'changed before sync');
        assert.ok((await readOpenFilm(f.runtime, f.project)).issues.some(issue => issue.severity === 'error'));
        await assert.rejects(saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: 'sync-sources' }]), /已采用视频内容已变化/);
        assert.equal((await readOpenFilm(f.runtime, f.project)).hash, info.hash);
    }
    finally {
        await f.close();
    }
});
test('OpenFilm恢复在最后版本核对失败时保留当前文件，元数据提交失败时回滚本次替换', async () => {
    const f = await fixture();
    try {
        await f.addShot('s1');
        await handleOpenFilmAction('edits.prepare', { projectId: f.project.id }, f.runtime);
        const original = await captureOpenFilm(f.runtime, f.project);
        const initial = await readOpenFilm(f.runtime, f.project);
        await saveOpenFilm(f.runtime, f.project, initial.hash!, [{ type: 'trim', clipId: initial.clips[0].id, inSeconds: 0.2, outSeconds: 0.8 }]);
        const edited = await captureOpenFilm(f.runtime, f.project);
        let committed = false;
        await assert.rejects(restoreOpenFilmDocument(f.runtime, f.project, original, edited, { validate() { throw new Error('shared version changed'); }, commit() { committed = true; } }), /shared version changed/);
        assert.equal(committed, false);
        assert.deepEqual(await captureOpenFilm(f.runtime, f.project), edited);
        await assert.rejects(restoreOpenFilmDocument(f.runtime, f.project, original, edited, { validate() { }, commit() { throw new Error('metadata write failed'); } }), /metadata write failed/);
        assert.deepEqual(await captureOpenFilm(f.runtime, f.project), edited);
        assert.ok(!(await fs.readdir(openFilmRoot(f.runtime, f.project))).some(filename => /^\.(film-|map-)/.test(filename)));
    }
    finally {
        await f.close();
    }
});
test("OpenFilm accepts checked draft video without writing human adoption or completed edit stages", async () => {
    const f = await fixture();
    try {
        await f.addShot("s1");
        const shot = f.project.shots[0];
        shot.draftTaskId = shot.adoptedTaskId;
        delete shot.adoptedTaskId;
        delete shot.videoPath;
        f.project.automationPolicy = { mode: "draft-auto", maxSubmissions: 20, maxRetries: 1 };
        assert.equal((await readOpenFilm(f.runtime, f.project)).videoGatePassed, false);
        f.project.draftCheckpoints = { video: { signature: draftSignature(f.project, "video"), policyHash: policyHash(f.project.automationPolicy), checkedAt: new Date().toISOString(), assessment: "已查看当前候选视频" } };
        assert.equal((await readOpenFilm(f.runtime, f.project)).videoGatePassed, true);
        const prepared = await prepareOpenFilm(f.runtime, f.project);
        assert.equal(prepared.videoGatePassed, true);
        assert.equal(prepared.clips.length, 1);
        assert.equal(prepared.issues.length, 0);
        assert.equal(shot.adoptedTaskId, undefined);
        assert.equal(shot.videoPath, undefined);
        delete f.project.draftCheckpoints.video;
        const expired = await readOpenFilm(f.runtime, f.project);
        assert.equal(expired.videoGatePassed, false);
        assert(expired.issues.some((issue) => /变化/.test(issue.message)));
    }
    finally {
        await f.close();
    }
});
test("OpenFilm actions return complete open data, preserve no-op gates, and reject unsuccessful real inspection", async () => {
    const host: OpenFilmHost = { open: async () => ({ url: "http://127.0.0.1:3333/open" }), inspect: async () => ({ images: ["actual.png"], detail: "look failed", valid: false }), render: async () => undefined, close() { } };
    const f = await fixture(host);
    try {
        await f.addShot("s1");
        await handleOpenFilmAction("edits.prepare", { projectId: f.project.id }, f.runtime);
        assert.equal(f.resets(), 1);
        await handleOpenFilmAction("edits.prepare", { projectId: f.project.id }, f.runtime);
        assert.equal(f.resets(), 1);
        const opened = await handleOpenFilmAction("edits.open", { projectId: f.project.id }, f.runtime) as OpenFilmProjectInfo;
        assert.equal(opened.clips.length, 1);
        assert(opened.url);
        assert.equal(opened.duration, 1);
        const result = await handleOpenFilmAction("edits.inspect", { projectId: f.project.id }, f.runtime) as OpenFilmInspectResult;
        assert.equal(result.valid, false);
        assert(result.issues.some((issue) => /look failed/.test(issue.message)));
    }
    finally {
        await f.close();
    }
});
test("OpenFilm export deduplicates concurrent requests and reports cancellation and render failure", async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const host: OpenFilmHost = { open: async () => ({ url: "http://127.0.0.1:3333/open" }), inspect: async () => ({ images: [], detail: "" }), render: async () => { await wait; throw new Error("render failure"); }, close() { } };
    const f = await fixture(host);
    try {
        await f.addShot("s1");
        await prepareOpenFilm(f.runtime, f.project);
        const tasks = await Promise.all([1, 2].map(() => handleOpenFilmAction("edits.export", { projectId: f.project.id, fps: 2 }, f.runtime))) as ProductionTask[];
        assert.equal(tasks[0].id, tasks[1].id);
        f.controllers.get(tasks[0].id)!.abort();
        release();
        await f.jobs.get(tasks[0].id);
        assert.equal(f.runtime.getTask(tasks[0].id).status, "cancelled");
        const failed = await handleOpenFilmAction("edits.export", { projectId: f.project.id, fps: 2 }, f.runtime) as ProductionTask;
        await f.jobs.get(failed.id);
        assert.equal(f.runtime.getTask(failed.id).status, "failed");
        assert.equal(f.project.lastExportTaskId, undefined);
    }
    finally {
        release();
        await f.close();
    }
});
test("OpenFilm keeps a new timeline or frame-rate request separate from the active export", async () => {
    let release!: () => void, started!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const rendering = new Promise<void>(resolve => { started = resolve; });
    const snapshots: Array<{duration:number;fps:number}> = [];
    const host: OpenFilmHost = {open: async () => ({url:""}), inspect: async () => ({images:[],detail:""}), close(){}, render: async (directory, _output, fps) => {
        const film = readFilmFile(await fs.readFile(path.join(directory,"film.html"),"utf8")).doc!;
        snapshots.push({duration:film.tracks[0].clips[0].time![1]!,fps});
        started();
        await wait;
        throw Error("test stops before rendering");
    }};
    const f = await fixture(host);
    try {
        await f.addShot("clip");
        const film = await prepareOpenFilm(f.runtime,f.project);
        const request = (fps:number, expectedHash:string) => handleOpenFilmAction("edits.export",{projectId:f.project.id,fps,expectedHash},f.runtime) as Promise<ProductionTask>;
        const original = await request(2,film.hash!);
        await rendering;
        assert.equal((await request(2,film.hash!)).id,original.id);
        const edited = await saveOpenFilm(f.runtime,f.project,film.hash!,[{type:"trim",clipId:film.clips[0].id,inSeconds:0,outSeconds:.75}]);
        const editedTask = await request(2,edited.hash!);
        const faster = await request(4,edited.hash!);
        assert.equal(new Set([original.id,editedTask.id,faster.id]).size,3);
        assert.notEqual(editedTask.exportSignature,original.exportSignature);
        assert.equal(faster.exportSignature,editedTask.exportSignature);
        assert.equal((await request(4,edited.hash!)).id,faster.id);
        release();
        await Promise.all(f.jobs.values());
        assert.deepEqual(snapshots,[{duration:1,fps:2},{duration:.75,fps:2},{duration:.75,fps:4}]);
    } finally {
        release();
        await f.close();
    }
});
test("self-contained OpenFilm worker checks actual film, isolates API and exports a valid project MP4", { timeout: 120000 }, async (context) => {
    if (!chromiumPresent) {
        context.skip(`未找到 Chromium headless shell（目录 ${chromiumRoot}），请运行 npx playwright install chromium-headless-shell`);
        return;
    }
    const chromium = await probeChromiumLaunch(chromiumRoot);
    if (!chromium.available) {
        reportSkip('openfilm', chromium.reason);
        context.skip(`Chromium 运行环境不可用：${chromium.reason}`);
        return;
    }
    // 受限环境里 os.cpus() 可能返回空数组，Playwright 会误判为 mac-x64 而找不到 arm64 浏览器。
    const platform = resolvePlaywrightHostPlatform();
    const previousOverride = process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE;
    if (platform)
        process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = platform;
    const hostDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "yuanzhu-openfilm-host-"));
    const host = createOpenFilmHost({ dataDir: hostDirectory, resourcesDir: resources, ffmpeg, ffprobe });
    const f = await fixture(host);
    try {
        await f.addShot("s1");
        const music = path.join(f.runtime.projectRoot(f.project.id), "score.wav");
        await run(ffmpeg, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "1", music]);
        f.project.musicPath = music;
        await handleOpenFilmAction("edits.prepare", { projectId: f.project.id }, f.runtime);
        const film = openFilmPath(f.runtime, f.project), document = readFilmFile(await fs.readFile(film, "utf8")).doc!;
        await fs.writeFile(path.join(openFilmRoot(f.runtime, f.project), "title.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><rect width="1920" height="1080" fill="#00ff00"/></svg>');
        await fs.writeFile(path.join(openFilmRoot(f.runtime, f.project), "scenes", "title.html"), '<html><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}img{width:100%;height:100%}</style><img src="../title.svg"><script>window.film={duration:1,width:1920,height:1080,ready:document.querySelector("img").decode(),frame(){}}</script></html>');
        document.tracks.unshift({ clips: [{ id: "title", src: "scenes/title.html", at: 0, time: [0, 1] }] });
        await fs.writeFile(film, filmHtml(document));
        const opened = await handleOpenFilmAction("edits.open", { projectId: f.project.id }, f.runtime) as OpenFilmProjectInfo;
        const again = await host.open(f.project.id, openFilmRoot(f.runtime, f.project));
        assert.equal(again.url, opened.url);
        const url = new URL(opened.url!);
        const headers = { "x-studio-key": url.searchParams.get("key")!, "content-type": "application/json" };
        const listed = await fetch(`${url.origin}/api/projects`, { headers }).then((response) => response.json()) as {
            projects: Array<{
                id: string;
            }>;
        };
        const id = listed.projects[0].id;
        for (const [route, method] of [["browse?path=/tmp", "GET"], ["skills", "GET"], ["prefs", "PUT"], ["projects/fetch", "POST"], [`projects/${id}/exports`, "POST"], [`projects/${id}/history/discard`, "POST"], [`projects/${id}`, "DELETE"], [`projects/${id}/files/bring`, "POST"]]) {
            const response = await fetch(`${url.origin}/api/${route}`, { method, headers, ...(method !== "GET" ? { body: "{}" } : {}) });
            assert.equal(response.status, 403, route);
        }
        const outside = await fetch(`${url.origin}/api/open`, { method: "POST", headers, body: JSON.stringify({ path: os.tmpdir() }) });
        assert.equal(outside.status, 403);
        const inspection = await handleOpenFilmAction("edits.inspect", { projectId: f.project.id }, f.runtime) as OpenFilmInspectResult;
        assert.equal(inspection.valid, true, JSON.stringify(inspection.issues));
        assert(inspection.images.length > 0);
        const task = await handleOpenFilmAction("edits.export", { projectId: f.project.id, fps: 2 }, f.runtime) as ProductionTask;
        await f.jobs.get(task.id);
        const completed = f.runtime.getTask(task.id);
        assert.equal(completed.status, "completed", completed.error);
        assert.equal(f.project.lastExportTaskId, task.id);
        assert.equal(await projectExportReady(f.runtime, f.project, task.id), true);
        const media = await probeMedia(ffprobe, completed.filePath!);
        assert.equal(media.streams?.find((stream) => stream.codec_type === "video")?.width, 1920);
        assert.ok(media.streams?.some(stream => stream.codec_type === "audio"));
        assert.equal(completed.exportSettings?.requireAudio, true);
        const thumbnail = path.join(f.directory, "export-check.png");
        await run(ffmpeg, ["-y", "-v", "error", "-i", completed.filePath!, "-frames:v", "1", "-vf", "scale=1:1", thumbnail]);
        const pixel = await (await import("sharp")).default(thumbnail).removeAlpha().raw().toBuffer();
        assert.ok(pixel[1] > 180 && pixel[0] < 80, `frozen HTML must resolve its relative SVG resource: ${[...pixel]}`);
        const controller = new AbortController();
        await assert.rejects(host.render(openFilmRoot(f.runtime, f.project), path.join(openFilmRoot(f.runtime, f.project), "cancelled.mp4"), 24, controller.signal, () => controller.abort()), /取消/);
        const reopened = await host.open(f.project.id, openFilmRoot(f.runtime, f.project));
        assert(reopened.url);
        f.runtime.recordTaskEvent = () => { f.project.shots[0].stale = true; return f.runtime.getTask(completed.id); };
        const obsolete = await handleOpenFilmAction("edits.export", { projectId: f.project.id, fps: 2 }, f.runtime) as ProductionTask;
        await f.jobs.get(obsolete.id);
        assert.equal(await projectExportReady(f.runtime, f.project, task.id), false);
        assert.equal(f.runtime.getTask(obsolete.id).status, "completed");
        assert.notEqual(f.project.lastExportTaskId, obsolete.id);
        f.project.shots[0].stale = false;
        const otherRoot = path.join(f.directory, "project-b");
        await fs.mkdir(otherRoot);
        await fs.writeFile(path.join(otherRoot, "film.html"), filmHtml({ stage: { w: 160, h: 90 }, tracks: [] }));
        const other = await host.open("project-b", otherRoot);
        assert.notEqual(new URL(other.url).origin, url.origin);
        await assert.rejects(host.inspect(openFilmRoot(f.runtime, f.project)), /超出/);
    }
    finally {
        host.close();
        await f.close();
        await fs.rm(hostDirectory, { recursive: true, force: true });
        if (platform) {
            if (previousOverride === undefined)
                delete process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE;
            else
                process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE = previousOverride;
        }
    }
});
test("OpenFilm lays out trims and speeds before layered transitions without collapsing later clips", async () => {
    for (const change of ["first-trim", "last-trim", "speed"] as const) {
        const f = await fixture();
        try {
            for (const id of ["a", "b", "c"])
                await f.addShot(id);
            const initial = await prepareOpenFilm(f.runtime, f.project), [a, b, c] = initial.clips;
            const operation = change === "speed" ? { type: "speed", clipId: a.id, speed: 2 } : { type: "trim", clipId: change === "first-trim" ? a.id : c.id, inSeconds: 0, outSeconds: .8 };
            const result = await saveOpenFilm(f.runtime, f.project, initial.hash!, [operation, { type: "transition", kind: "dissolve", fromClipId: a.id, toClipId: b.id, durationSeconds: .2 }]);
            const firstLength = change === "speed" ? .5 : change === "first-trim" ? .8 : 1;
            assert.ok(Math.abs(result.clips.find(clip => clip.id === b.id)!.at - (firstLength - .2)) < .001);
            assert.ok(Math.abs(result.clips.find(clip => clip.id === c.id)!.at - (firstLength + .8)) < .001);
            assert.ok(Math.abs(result.duration - (change === "speed" ? 2.3 : 2.6)) < .001);
            assert.equal(result.issues.length, 0);
        }
        finally {
            await f.close();
        }
    }
});
test("OpenFilm rejects the complete transition impact on locked tracks before changing the document", async () => {
    const f = await fixture();
    try {
        for (const id of ["a", "b", "c"])
            await f.addShot(id);
        await prepareOpenFilm(f.runtime, f.project);
        const filename = openFilmPath(f.runtime, f.project), doc = readFilmFile(await fs.readFile(filename, "utf8")).doc!;
        const [a, b] = doc.tracks[0].clips;
        doc.tracks.push({ locked: true, clips: [doc.tracks[0].clips.pop()!] });
        const before = filmHtml(doc);
        await fs.writeFile(filename, before);
        const mapBefore = await fs.readFile(path.join(openFilmRoot(f.runtime, f.project), "project-map.json"), "utf8");
        const info = await readOpenFilm(f.runtime, f.project);
        await assert.rejects(saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "transition", kind: "dissolve", fromClipId: a.id, toClipId: b.id, durationSeconds: .2 }]), /移动锁定/);
        assert.equal(await fs.readFile(filename, "utf8"), before);
        assert.equal(await fs.readFile(path.join(openFilmRoot(f.runtime, f.project), "project-map.json"), "utf8"), mapBefore);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm sync preserves deliberate cuts while importing never-synced sources", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        await f.addShot("b");
        await prepareOpenFilm(f.runtime, f.project);
        const filename = openFilmPath(f.runtime, f.project), doc = readFilmFile(await fs.readFile(filename, "utf8")).doc!;
        doc.tracks[0].clips.pop();
        await fs.writeFile(filename, filmHtml(doc));
        const cut = await readOpenFilm(f.runtime, f.project);
        assert.equal(cut.issues.length, 0);
        let synced = await saveOpenFilm(f.runtime, f.project, cut.hash!, [{ type: "sync-sources" }]);
        assert.deepEqual(synced.clips.map(clip => clip.id), ["shot-a"]);
        await f.addShot("c");
        synced = await saveOpenFilm(f.runtime, f.project, synced.hash!, [{ type: "sync-sources" }]);
        assert.deepEqual(synced.clips.map(clip => clip.id), ["shot-a", "shot-c"]);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm hashes every local scene resource including root images, media, hidden files and nested film pages", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        await prepareOpenFilm(f.runtime, f.project);
        const root = openFilmRoot(f.runtime, f.project);
        for (const relative of ["title.png", "scenes/voice.wav", "scenes/film.html", ".captions/track.vtt", "scenes/animation.bin"]) {
            const filename = path.join(root, relative);
            await fs.mkdir(path.dirname(filename), { recursive: true });
            await fs.writeFile(filename, "before");
            const before = currentOpenFilmSignature(await readOpenFilm(f.runtime, f.project));
            await fs.writeFile(filename, "after");
            assert.notEqual(currentOpenFilmSignature(await readOpenFilm(f.runtime, f.project)), before, relative);
        }
        const before = currentOpenFilmSignature(await readOpenFilm(f.runtime, f.project));
        await fs.mkdir(path.join(root, ".film", "recovery", "audit"), { recursive: true });
        await fs.writeFile(path.join(root, ".film", "recovery", "audit", "film.html"), "history");
        assert.equal(currentOpenFilmSignature(await readOpenFilm(f.runtime, f.project)), before, "recovery must not stale its own edit");
    }
    finally {
        await f.close();
    }
});
test("OpenFilm renders a frozen resource snapshot and invalidates current delivery after live scene changes", async () => {
    const f = await fixture();
    let snapshot = "";
    try {
        await f.addShot("a");
        await prepareOpenFilm(f.runtime, f.project);
        const root = openFilmRoot(f.runtime, f.project), resource = path.join(root, "scenes", "voice.wav");
        await fs.writeFile(resource, "before");
        f.runtime.openFilmHost = { open: async () => ({ url: "" }), inspect: async () => ({ images: [], detail: "" }), close() { }, render: async (directory, output) => {
                snapshot = directory;
                assert.notEqual(directory, root);
                assert.equal(await fs.readFile(path.join(directory, "scenes", "voice.wav"), "utf8"), "before");
                await fs.writeFile(resource, "after");
                assert.equal(await fs.readFile(path.join(directory, "scenes", "voice.wav"), "utf8"), "before");
                await run(ffmpeg, ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=1920x1080:r=4", "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", output]);
            } };
        const task = await handleOpenFilmAction("edits.export", { projectId: f.project.id, fps: 4 }, f.runtime) as ProductionTask;
        await f.jobs.get(task.id);
        assert.equal(f.runtime.getTask(task.id).status, "completed", f.runtime.getTask(task.id).error);
        assert.notEqual(f.project.lastExportTaskId, task.id);
        assert.ok(f.runtime.getTask(task.id).mediaValidation?.decoded);
        await assert.rejects(fs.access(snapshot), /ENOENT/);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm verifies requested fps and audible tracks, while allowing an explicitly muted score", async () => {
    for (const scenario of ["wrong-fps", "missing-audio", "valid-audio", "muted"] as const) {
        const f = await fixture();
        try {
            await f.addShot("a");
            const music = path.join(f.runtime.projectRoot(f.project.id), "music.wav");
            await run(ffmpeg, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "1", music]);
            f.project.musicPath = music;
            f.project.musicVolume = scenario === "muted" ? 0 : .5;
            await prepareOpenFilm(f.runtime, f.project);
            f.runtime.openFilmHost = { open: async () => ({ url: "" }), inspect: async () => ({ images: [], detail: "" }), close() { }, render: async (_directory, output) => {
                    await run(ffmpeg, ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=red:s=1920x1080:r=${scenario === "wrong-fps" ? 12 : 4}`, ...(scenario === "valid-audio" ? ["-i", music] : []), "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", ...(scenario === "valid-audio" ? ["-c:a", "aac"] : []), output]);
                } };
            const task = await handleOpenFilmAction("edits.export", { projectId: f.project.id, fps: 4 }, f.runtime) as ProductionTask;
            await f.jobs.get(task.id);
            const result = f.runtime.getTask(task.id);
            if (scenario === "wrong-fps" || scenario === "missing-audio") {
                assert.equal(result.status, "failed");
                assert.match(result.error || "", scenario === "wrong-fps" ? /帧率/ : /音轨/);
                assert.notEqual(f.project.lastExportTaskId, task.id);
            }
            else {
                assert.equal(result.status, "completed", result.error);
                assert.equal(f.project.lastExportTaskId, task.id);
            }
            assert.equal(result.exportSettings?.fps, 4);
        }
        finally {
            await f.close();
        }
    }
});
function mockAutoEdit(f: Awaited<ReturnType<typeof fixture>>, operations: Array<Record<string, unknown>>, mode = "keep", volume = 0) {
    (f.runtime.options as unknown as {
        core: unknown;
    }).core = { runFrame: async () => ({ text: JSON.stringify({ summary: "审查回归", operations, music: { mode, bpm: 108, rootMidi: 45, scale: "minorPentatonic", volume, sections: [{ startSec: 0, endSec: 1, intensity: .3 }] } }) }) };
}
test("OpenFilm auto edit has explicit keep, none and generate music modes and preserves zero volume", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        let info = await prepareOpenFilm(f.runtime, f.project);
        const clipId = info.clips[0].id;
        mockAutoEdit(f, [{ type: "volume", clipId, volume: 1 }], "generate", 0);
        await handleOpenFilmAction("edits.autoEdit", { projectId: f.project.id }, f.runtime);
        assert.equal(f.project.musicPath, undefined, "model cannot authorize generating unsolicited music");
        info = await handleOpenFilmAction("edits.autoEdit", { projectId: f.project.id, musicMode: "generate" }, f.runtime) as OpenFilmProjectInfo;
        assert.ok(f.project.musicPath);
        assert.equal(f.project.musicVolume, 0);
        assert.equal(info.clips.find(clip => clip.id === "music")?.volume, 0);
        const existing = f.project.musicPath;
        info = await handleOpenFilmAction("edits.autoEdit", { projectId: f.project.id, musicMode: "keep" }, f.runtime) as OpenFilmProjectInfo;
        assert.equal(f.project.musicPath, existing);
        assert.equal(info.clips.find(clip => clip.id === "music")?.volume, 0);
        info = await handleOpenFilmAction("edits.autoEdit", { projectId: f.project.id, musicMode: "none" }, f.runtime) as OpenFilmProjectInfo;
        assert.equal(f.project.musicPath, undefined);
        assert.equal(info.clips.some(clip => clip.id === "music"), false);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm auto edit protects unsampled dialogue while explicit manual edits remain possible", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        await f.addShot("b");
        f.project.shots[0].dialogue = "请等我说完。";
        const info = await prepareOpenFilm(f.runtime, f.project), [a, b] = info.clips;
        assert.equal(a.speechProtected, true);
        for (const operation of [{ type: "trim", clipId: a.id, inSeconds: .1, outSeconds: .9 }, { type: "speed", clipId: a.id, speed: 2 }, { type: "volume", clipId: a.id, volume: 0 }, { type: "fade", clipId: a.id, fadeInSeconds: 0, fadeOutSeconds: .2 }, { type: "transition", kind: "dissolve", fromClipId: a.id, toClipId: b.id, durationSeconds: .2 }]) {
            mockAutoEdit(f, [operation]);
            await assert.rejects(handleOpenFilmAction("edits.autoEdit", { projectId: f.project.id }, f.runtime), /含对白.*人工/);
            assert.equal((await readOpenFilm(f.runtime, f.project)).hash, info.hash);
        }
        const manual = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "trim", clipId: a.id, inSeconds: .1, outSeconds: .9 }]);
        assert.equal(manual.clips.find(clip => clip.id === a.id)?.inSeconds, .1);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm rejects out-of-range trims without persisting the invalid edit", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        const info = await prepareOpenFilm(f.runtime, f.project);
        await assert.rejects(saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "trim", clipId: info.clips[0].id, inSeconds: 0, outSeconds: 8 }]), /裁切范围/);
        assert.equal((await readOpenFilm(f.runtime, f.project)).hash, info.hash);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm trims within adopted FRAME playback ranges without changing the following segment's continuity", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        await f.addShot("b");
        f.project.script = "两个接续动作。";
        const { frameSegmentSignature, frameProgramDependencySignature } = await import("../src/main/production/frame/state");
        const { inspectVideoMedia } = await import("../src/main/production/media-validation");
        const segments = f.project.shots.map((shot, index) => ({ id: `segment-${shot.id}`, title: shot.title, order: index, duration: .7, prompt: "动作", sourceShotIds: [shot.id], referenceAssetIds: [], adoptedTaskId: shot.adoptedTaskId }));
        const program = { id: "program", revision: 1, inputSignature: "", scriptText: f.project.script, notes: "", createdAt: f.runtime.timestamp(), segments };
        f.project.frame = { version: 1, selectedProgramId: program.id, programs: [program] };
        const typedProgram = f.project.frame.programs[0];
        typedProgram.dependencySignature = frameProgramDependencySignature(f.project, typedProgram);
        for (const [index, segment] of typedProgram.segments.entries()) {
            const task = f.runtime.getTask(segment.adoptedTaskId!);
            task.targetId = segment.id;
            task.targetType = "segment";
            task.mediaValidation = await inspectVideoMedia({ ffmpeg, ffprobe, filename: task.filePath! });
            segment.adoptedPlayback = { inSeconds: index === 0 ? .1 : 0, outSeconds: index === 0 ? .8 : .7, mediaHash: task.mediaValidation.hash };
            task.frame = { inputSignature: frameSegmentSignature(f.project, typedProgram, segment) } as ProductionTask["frame"];
            f.runtime.saveTask(task);
        }
        const info = await prepareOpenFilm(f.runtime, f.project), first = info.clips.find(clip => clip.sourceId === segments[0].id)!;
        assert.equal(first.inSeconds, .1);
        assert.equal(first.outSeconds, .8);
        assert.ok(Math.abs(first.durationSeconds - .7) < .001);
        const changed = await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: "trim", clipId: first.id, inSeconds: .2, outSeconds: .6 }]);
        assert.equal(changed.clips.find(clip => clip.id === first.id)?.outSeconds, .6);
        assert.equal(changed.issues.length,0);
        const synced=await saveOpenFilm(f.runtime,f.project,changed.hash!,[{type:'sync-sources'}]);
        assert.equal(synced.clips.find(clip=>clip.id===first.id)?.outSeconds,.6);
        assert.equal(synced.videoGatePassed,true);
        await assert.rejects(saveOpenFilm(f.runtime, f.project, changed.hash!, [{ type: "trim", clipId: first.id, inSeconds: .1, outSeconds: .9 }]), /已采用播放区间/);
    }
    finally {
        await f.close();
    }
});
test("OpenFilm failed music changes preserve committed project paths and manual mixes", async () => {
    const f = await fixture();
    try {
        await f.addShot("a");
        const music = path.join(f.runtime.projectRoot(f.project.id), "manual.wav");
        await run(ffmpeg, ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "1", music]);
        f.project.musicPath = music;
        f.project.musicVolume = 0;
        await prepareOpenFilm(f.runtime, f.project);
        const filename = openFilmPath(f.runtime, f.project), doc = readFilmFile(await fs.readFile(filename, "utf8")).doc!;
        doc.tracks[1].locked = true;
        await fs.writeFile(filename, filmHtml(doc));
        const hash = (await readOpenFilm(f.runtime, f.project)).hash;
        mockAutoEdit(f, [], "none");
        await assert.rejects(handleOpenFilmAction("edits.autoEdit", { projectId: f.project.id, musicMode: "none" }, f.runtime), /锁定/);
        assert.equal(f.project.musicPath, music);
        assert.equal(f.project.musicVolume, 0);
        assert.equal((await readOpenFilm(f.runtime, f.project)).hash, hash);
        mockAutoEdit(f, [], "generate");
        await assert.rejects(handleOpenFilmAction("edits.autoEdit", { projectId: f.project.id, musicMode: "generate" }, f.runtime), /锁定/);
        assert.equal(f.project.musicPath, music);
        assert.equal(f.project.musicVolume, 0);
        assert.equal((await readOpenFilm(f.runtime, f.project)).hash, hash);
    }
    finally {
        await f.close();
    }
});
test('OpenFilm refuses mixed-track reorder without deleting a manual title page', async () => {
    const f = await fixture();
    try {
        await f.addShot('a');
        await f.addShot('b');
        await prepareOpenFilm(f.runtime, f.project);
        const filename = openFilmPath(f.runtime, f.project), doc = readFilmFile(await fs.readFile(filename, 'utf8')).doc!;
        doc.tracks[0].clips.splice(1, 0, { id: 'manual-title', src: 'scenes/title.html', at: 1, time: [0, .2] });
        doc.tracks[0].clips[2].at = 1.2;
        await fs.writeFile(path.join(openFilmRoot(f.runtime, f.project), 'scenes/title.html'), '<h1>Manual title</h1>');
        await fs.writeFile(filename, filmHtml(doc));
        const before = await fs.readFile(filename, 'utf8'), info = await readOpenFilm(f.runtime, f.project);
        await assert.rejects(saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: 'order', clipIds: ['shot-b', 'shot-a'] }]), /手工页面/);
        assert.equal(await fs.readFile(filename, 'utf8'), before);
    }
    finally {
        await f.close();
    }
});
test('OpenFilm synchronizes changed adopted playback even when the media bytes are unchanged', async () => {
    const f = await fixture();
    try {
        await f.addShot('a');
        await f.addShot('b');
        f.project.script = '两个接续动作。';
        const { frameSegmentSignature, frameProgramDependencySignature } = await import('../src/main/production/frame/state');
        const { inspectVideoMedia } = await import('../src/main/production/media-validation');
        const program = { id: 'program', revision: 1, inputSignature: '', scriptText: f.project.script, notes: '', createdAt: f.runtime.timestamp(), segments: f.project.shots.map((shot, index) => ({ id: `segment-${shot.id}`, title: shot.title, order: index, duration: .7, prompt: '动作', sourceShotIds: [shot.id], referenceAssetIds: [], adoptedTaskId: shot.adoptedTaskId })) };
        f.project.frame = { version: 1, selectedProgramId: program.id, programs: [program] };
        const current = f.project.frame.programs[0];
        current.dependencySignature = frameProgramDependencySignature(f.project, current);
        for (const segment of current.segments) {
            const task = f.runtime.getTask(segment.adoptedTaskId!);
            task.targetType = 'segment';
            task.targetId = segment.id;
            task.mediaValidation = await inspectVideoMedia({ ffmpeg, ffprobe, filename: task.filePath! });
            segment.adoptedPlayback = { inSeconds: 0, outSeconds: .7, mediaHash: task.mediaValidation.hash };
            task.frame = { inputSignature: frameSegmentSignature(f.project, current, segment) } as ProductionTask['frame'];
            f.runtime.saveTask(task);
        }
        const initial = await prepareOpenFilm(f.runtime, f.project);
        current.segments[0].adoptedPlayback!.outSeconds = 1;
        const second = f.runtime.getTask(current.segments[1].adoptedTaskId!);
        second.frame!.inputSignature = frameSegmentSignature(f.project, current, current.segments[1]);
        f.runtime.saveTask(second);
        assert.ok((await readOpenFilm(f.runtime, f.project)).issues.some(issue => issue.severity === 'error'));
        const synced = await saveOpenFilm(f.runtime, f.project, initial.hash!, [{ type: 'sync-sources' }]);
        assert.equal(synced.clips[0].outSeconds, 1);
        assert.equal(synced.clips[1].at, 1);
        assert.deepEqual(synced.issues, []);
    }
    finally {
        await f.close();
    }
});
test('OpenFilm saves merge current project metadata and reject concurrently changed media sources', async () => {
    for (const action of ['edits.prepare', 'edits.save', 'edits.brief.save'] as const) {
        const f = await fixture();
        try {
            await f.addShot('a');
            let info = await prepareOpenFilm(f.runtime, f.project);
            f.runtime.getProject = () => structuredClone(f.project);
            const resolve = f.runtime.resolveAsset;
            let changed = false;
            f.runtime.resolveAsset = async (...args) => { if (!changed) {
                changed = true;
                f.project.title = 'New user title';
                f.runtime.saveProject(f.project);
            } return resolve(...args); };
            await handleOpenFilmAction(action, { projectId: f.project.id, expectedHash: info.hash, operations: [{ type: 'trim', clipId: info.clips[0].id, inSeconds: .1, outSeconds: .9 }], text: 'Keep the ending' }, f.runtime);
            assert.equal(f.project.title, 'New user title');
            info = await readOpenFilm(f.runtime, f.project);
            changed = false;
            f.runtime.resolveAsset = async (...args) => { if (!changed) {
                changed = true;
                f.project.shots[0].prompt = 'new visual';
                f.runtime.saveProject(f.project);
            } return resolve(...args); };
            const before = await fs.readFile(openFilmPath(f.runtime, f.project), 'utf8');
            await assert.rejects(handleOpenFilmAction('edits.save', { projectId: f.project.id, expectedHash: info.hash, operations: [{ type: 'volume', clipId: info.clips[0].id, volume: .5 }] }, f.runtime), /来源|采用视频已变化/);
            assert.equal(await fs.readFile(openFilmPath(f.runtime, f.project), 'utf8'), before);
            assert.equal(f.project.shots[0].prompt, 'new visual');
        }
        finally {
            await f.close();
        }
    }
});
test('OpenFilm snapshots and edit recovery restore actual changed or deleted page resources atomically', async () => {
    const f = await fixture();
    try {
        await f.addShot('a');
        await handleOpenFilmAction('edits.prepare', { projectId: f.project.id }, f.runtime);
        const root = openFilmRoot(f.runtime, f.project), image = path.join(root, 'scenes/image.png'), sound = path.join(root, 'scenes/sound.wav');
        await fs.writeFile(image, 'original image');
        await fs.writeFile(sound, 'original sound');
        const snapshot = await handleProjectAction('projects.snapshot.create', { projectId: f.project.id, label: 'resources' }, f.runtime) as ProductionVersionSnapshot;
        assert.ok(snapshot.openFilmDocument?.resources?.length);
        const initial = currentOpenFilmSignature(await readOpenFilm(f.runtime, f.project));
        await fs.writeFile(image, 'changed image');
        await fs.rm(sound);
        await fs.writeFile(path.join(root, 'scenes/new.txt'), 'new');
        const current = await captureOpenFilm(f.runtime, f.project);
        await assert.rejects(restoreOpenFilmDocument(f.runtime, f.project, snapshot.openFilmDocument, current, { validate() { }, commit() { throw new Error('metadata failed'); } }), /metadata failed/);
        assert.equal(await fs.readFile(image, 'utf8'), 'changed image');
        await assert.rejects(fs.access(sound), /ENOENT/);
        assert.equal(await fs.readFile(path.join(root, 'scenes/new.txt'), 'utf8'), 'new');
        await handleProjectAction('projects.snapshot.restore', { projectId: f.project.id, snapshotId: snapshot.id }, f.runtime);
        assert.equal(await fs.readFile(image, 'utf8'), 'original image');
        assert.equal(await fs.readFile(sound, 'utf8'), 'original sound');
        await assert.rejects(fs.access(path.join(root, 'scenes/new.txt')), /ENOENT/);
        assert.equal(currentOpenFilmSignature(await readOpenFilm(f.runtime, f.project)), initial);
        const info = await readOpenFilm(f.runtime, f.project);
        await saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: 'trim', clipId: info.clips[0].id, inSeconds: .1, outSeconds: .9 }]);
        const recovery = (await readOpenFilm(f.runtime, f.project)).recoveryPoints![0];
        await fs.writeFile(image, 'third image');
        await saveOpenFilm(f.runtime, f.project, (await readOpenFilm(f.runtime, f.project)).hash!, [{ type: 'restore', recoveryId: recovery }]);
        assert.equal(await fs.readFile(image, 'utf8'), 'original image');
        const doc = await captureOpenFilm(f.runtime, f.project), blob = doc!.resources!.find(resource => resource.relativePath === 'scenes/image.png')!;
        await fs.writeFile(image, 'fourth image');
        const changed = await captureOpenFilm(f.runtime, f.project);
        await fs.writeFile(path.resolve(f.runtime.projectRoot(f.project.id), blob.snapshotPath), 'corrupt');
        await assert.rejects(restoreOpenFilmDocument(f.runtime, f.project, doc, changed), /资源缺失或已损坏/);
        assert.equal(await fs.readFile(image, 'utf8'), 'fourth image');
    }
    finally {
        await f.close();
    }
});
test('OpenFilm uses exact custom canvas dimensions, detects changed resolution and preserves manual canvas until explicit sync', async () => {
    const f = await fixture();
    try {
        f.project.canvasSize = { width: 2048, height: 1152 };
        await f.addShot('custom');
        const initial = await prepareOpenFilm(f.runtime, f.project);
        assert.deepEqual([initial.width, initial.height], [2048, 1152]);
        assert.deepEqual(initial.issues, []);
        const filename = openFilmPath(f.runtime, f.project), document = readFilmFile(await fs.readFile(filename, 'utf8')).doc!;
        document.stage = { ...document.stage, w: 1920, h: 1080 };
        await fs.writeFile(filename, filmHtml(document));
        const manual = await readOpenFilm(f.runtime, f.project);
        assert(manual.issues.some(issue => /2048 × 1152.*同步采用素材/.test(issue.message)));
        const untouched = await prepareOpenFilm(f.runtime, f.project);
        assert.equal(untouched.hash, manual.hash);
        assert.deepEqual(untouched.recoveryPoints, manual.recoveryPoints);
        const synced = await saveOpenFilm(f.runtime, f.project, manual.hash!, [{ type: 'sync-sources' }]);
        assert.deepEqual([synced.width, synced.height], [2048, 1152]);
        assert.deepEqual(synced.issues, []);
        f.project.canvasSize = { width: 2560, height: 1440 };
        const resized = await prepareOpenFilm(f.runtime, f.project);
        assert.deepEqual([resized.width, resized.height], [2560, 1440]);
        assert.deepEqual(resized.issues, []);
        const repeated = await prepareOpenFilm(f.runtime, f.project);
        assert.equal(repeated.hash, resized.hash);
        assert.deepEqual(repeated.recoveryPoints, resized.recoveryPoints);
    }
    finally {
        await f.close();
    }
});
for (const target of ['9:16', '16:9'] as const)
    test(`OpenFilm migrates to ${target} through prepare while preserving locked edits, layers, resources and complete recovery`, async () => {
        const f = await fixture();
        try {
            f.project.aspectRatio = target === '9:16' ? '16:9' : '9:16';
            f.project.canvasSize = target === '9:16' ? { width: 2048, height: 1152 } : { width: 1152, height: 2048 };
            await f.addShot('format');
            await prepareOpenFilm(f.runtime, f.project);
            const root = openFilmRoot(f.runtime, f.project), filename = openFilmPath(f.runtime, f.project), before = await fs.readFile(filename, 'utf8'), document = readFilmFile(before).doc!;
            document.tracks[0].clips[0].time = [.1, .9];
            document.tracks[0].clips[0].volume = .4;
            document.tracks[0].locked = true;
            document.tracks.push({ locked: true, clips: [{ id: 'manual-title', src: 'scenes/title.html', at: .2, time: [0, .4], attrs: { title: '人工标题' } }] });
            await fs.writeFile(path.join(root, 'scenes/title.html'), '<h1>人工标题</h1>');
            await fs.writeFile(path.join(root, 'scenes/source.bin'), 'original resource');
            await fs.writeFile(filename, filmHtml(document, before).replace('</head>', '<style id="manual-style">h1{color:red}</style></head>'));
            const frozen = await captureOpenFilm(f.runtime, f.project), initial = await readOpenFilm(f.runtime, f.project);
            await handleProjectAction('projects.update', { id: f.project.id, patch: { aspectRatio: target, createFormatVersion: true } }, f.runtime);
            const migrated = await handleOpenFilmAction('edits.prepare', { projectId: f.project.id }, f.runtime) as OpenFilmProjectInfo;
            const expected = target === '9:16' ? [1152, 2048] : [2048, 1152];
            assert.deepEqual([migrated.width, migrated.height], expected);
            assert.deepEqual(migrated.issues, []);
            const html = await fs.readFile(filename, 'utf8'), current = readFilmFile(html).doc!;
            assert.deepEqual(current.tracks, document.tracks);
            assert.match(html, /manual-style/);
            assert.equal(await fs.readFile(path.join(root, 'scenes/source.bin'), 'utf8'), 'original resource');
            const map = JSON.parse(await fs.readFile(path.join(root, 'project-map.json'), 'utf8'));
            assert.deepEqual(map.canvasSize, { width: expected[0], height: expected[1] });
            assert.equal(map.formatVersionId, f.project.formatVersionId);
            assert.notEqual(currentOpenFilmSignature(migrated), currentOpenFilmSignature(initial));
            assert.equal(migrated.recoveryPoints!.length, 1);
            const recovery = migrated.recoveryPoints![0], recovered = JSON.parse(await fs.readFile(path.join(root, '.film/recovery', recovery, 'document.json'), 'utf8'));
            assert.deepEqual(recovered, frozen);
            const repeated = await prepareOpenFilm(f.runtime, f.project);
            assert.equal(repeated.hash, migrated.hash);
            assert.deepEqual(repeated.recoveryPoints, migrated.recoveryPoints);
            await fs.writeFile(path.join(root, 'scenes/source.bin'), 'changed resource');
            await saveOpenFilm(f.runtime, f.project, migrated.hash!, [{ type: 'restore', recoveryId: recovery }]);
            assert.equal(await fs.readFile(filename, 'utf8'), frozen!.film);
            assert.equal(await fs.readFile(path.join(root, 'scenes/source.bin'), 'utf8'), 'original resource');
        }
        finally {
            await f.close();
        }
    });
test('OpenFilm explicit source sync repairs legacy format maps and exports the project target dimensions', async () => {
    let requested: {
        width: number;
        height: number;
    } | undefined;
    const host = { open: async () => undefined, render: async (directory: string, output: string, fps: number) => {
            const document = readFilmFile(await fs.readFile(path.join(directory, 'film.html'), 'utf8')).doc!;
            requested = { width: document.stage.w, height: document.stage.h };
            await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=blue:s=${document.stage.w}x${document.stage.h}:r=${fps}`, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', output]);
        } } as unknown as OpenFilmHost;
    const f = await fixture(host);
    try {
        f.project.canvasSize = { width: 320, height: 180 };
        await f.addShot('export');
        await prepareOpenFilm(f.runtime, f.project);
        const mapPath = path.join(openFilmRoot(f.runtime, f.project), 'project-map.json'), map = JSON.parse(await fs.readFile(mapPath, 'utf8'));
        delete map.canvasSize;
        delete map.formatVersionId;
        await fs.writeFile(mapPath, JSON.stringify(map));
        const filename = openFilmPath(f.runtime, f.project), document = readFilmFile(await fs.readFile(filename, 'utf8')).doc!;
        document.stage = { w: 1920, h: 1080 };
        await fs.writeFile(filename, filmHtml(document));
        const legacy = await readOpenFilm(f.runtime, f.project);
        assert(legacy.issues.some(issue => /同步采用素材/.test(issue.message)));
        const prepared = await prepareOpenFilm(f.runtime, f.project);
        assert.equal(prepared.hash, legacy.hash, '未记录目标基线的旧工程须明确同步，不能猜测用户手调画布');
        await handleOpenFilmAction('edits.save', { projectId: f.project.id, expectedHash: prepared.hash, operations: [{ type: 'sync-sources' }] }, f.runtime);
        const exported = await handleOpenFilmAction('edits.export', { projectId: f.project.id, fps: 4 }, f.runtime) as ProductionTask;
        await f.jobs.get(exported.id);
        const task = f.runtime.getTask(exported.id);
        assert.equal(task.status, 'completed', task.error);
        assert.deepEqual(requested, { width: 320, height: 180 });
        assert.deepEqual([task.exportSettings?.width, task.exportSettings?.height], [320, 180]);
        assert(task.filePath);
        const metadata = await probeMedia(ffprobe, task.filePath!);
        const video = metadata.streams!.find(stream => stream.codec_type === 'video')!;
        assert.deepEqual([video.width, video.height], [320, 180]);
        assert.notEqual(task.exportSignature, currentOpenFilmSignature(legacy));
    }
    finally {
        await f.close();
    }
});
test('OpenFilm format migration rejects a concurrent project version change without replacing the current document or map', async () => {
    const f = await fixture();
    try {
        await f.addShot('guard');
        await prepareOpenFilm(f.runtime, f.project);
        const filename = openFilmPath(f.runtime, f.project), mapPath = path.join(openFilmRoot(f.runtime, f.project), 'project-map.json');
        const before = await fs.readFile(filename, 'utf8'), mapBefore = await fs.readFile(mapPath, 'utf8');
        f.project.aspectRatio = '9:16';
        f.project.formatVersionId = 'requested';
        const resolve = f.runtime.resolveAsset;
        let changed = false;
        f.runtime.resolveAsset = async (...args) => { const result = await resolve(...args); if (!changed) {
            changed = true;
            f.project.formatVersionId = 'newer';
        } return result; };
        await assert.rejects(prepareOpenFilm(f.runtime, f.project), /画幅版本或目标尺寸已变化/);
        assert(changed);
        assert.equal(await fs.readFile(filename, 'utf8'), before);
        assert.equal(await fs.readFile(mapPath, 'utf8'), mapBefore);
        assert.equal(f.project.formatVersionId, 'newer');
    }
    finally {
        await f.close();
    }
});
test('OpenFilm source sync leaves the canvas and map unchanged when a locked source conflicts with migration', async () => {
    const f = await fixture();
    try {
        await f.addShot('locked');
        await prepareOpenFilm(f.runtime, f.project);
        const filename = openFilmPath(f.runtime, f.project), mapPath = path.join(openFilmRoot(f.runtime, f.project), 'project-map.json'), document = readFilmFile(await fs.readFile(filename, 'utf8')).doc!;
        document.tracks[0].locked = true;
        await fs.writeFile(filename, filmHtml(document));
        const before = await fs.readFile(filename, 'utf8'), mapBefore = await fs.readFile(mapPath, 'utf8'), replacement = path.join(f.runtime.projectRoot(f.project.id), 'replacement.mp4');
        await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=4', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', replacement]);
        f.project.shots[0].videoPath = replacement;
        const task = f.runtime.getTask(f.project.shots[0].adoptedTaskId!);
        task.filePath = replacement;
        f.runtime.saveTask(task);
        f.project.canvasSize = { width: 2048, height: 1152 };
        const info = await readOpenFilm(f.runtime, f.project);
        await assert.rejects(saveOpenFilm(f.runtime, f.project, info.hash!, [{ type: 'sync-sources' }]), /锁定/);
        assert.equal(await fs.readFile(filename, 'utf8'), before);
        assert.equal(await fs.readFile(mapPath, 'utf8'), mapBefore);
    }
    finally {
        await f.close();
    }
});
test('OpenFilm canvas migration detects concurrent source-map edits before committing either file', async (t) => {
    const f = await fixture();
    try {
        await f.addShot('map');
        await prepareOpenFilm(f.runtime, f.project);
        const filename = openFilmPath(f.runtime, f.project), mapPath = path.join(openFilmRoot(f.runtime, f.project), 'project-map.json'), before = await fs.readFile(filename, 'utf8');
        const source = await fs.readFile(mapPath, 'utf8'), updated = JSON.stringify({ ...JSON.parse(source), externalNote: 'concurrent edit' });
        f.project.aspectRatio = '9:16';
        f.project.formatVersionId = 'portrait';
        const write = fs.writeFile.bind(fs);
        t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => { await write(...args); if (String(args[0]).includes('/.map-'))
            await write(mapPath, updated); });
        await assert.rejects(prepareOpenFilm(f.runtime, f.project), /来源记录已被并发修改/);
        assert.equal(await fs.readFile(filename, 'utf8'), before);
        assert.equal(await fs.readFile(mapPath, 'utf8'), updated);
    }
    finally {
        await f.close();
    }
});
test('OpenFilm auto edit cannot cut an unsampled thirteenth clip', async () => {
    const f = await fixture();
    try {
        for (let index = 0; index < 13; index++)
            await f.addShot(`s${index}`);
        const info = await prepareOpenFilm(f.runtime, f.project), last = info.clips.at(-1)!;
        mockAutoEdit(f, [{ type: 'trim', clipId: last.id, inSeconds: .2, outSeconds: .8 }]);
        await assert.rejects(handleOpenFilmAction('edits.autoEdit', { projectId: f.project.id }, f.runtime), /未采样片段/);
        assert.equal((await readOpenFilm(f.runtime, f.project)).hash, info.hash);
    }
    finally {
        await f.close();
    }
});
