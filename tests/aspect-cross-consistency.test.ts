import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { createProductionService } from '../src/main/production/service';
import { aspectLockedMessage } from '../src/main/production/aspect-lock';
import { taskMatchesShot } from '../src/main/production/shot-match';
import { legacyTimelineSignature, timelineSignature } from '../src/main/production/timeline-validation';
import type { FrameState } from '../src/shared/frame-types';
import type { ProductionAdapters, ProductionProject, ProductionTask, ProductionWorkbenchState } from '../src/shared/production-types';
import { mediaTestFfprobe, writeTestVideo } from './helpers/video-media';
const stamp = '2026-10-30T00:00:00.000Z';
type Scenario = {
    name: string;
    /** 直接写库构造的根项目字段。 */
    root?: Partial<ProductionProject>;
    /** 直接写库构造的分集字段。 */
    episode?: Partial<ProductionProject>;
    /** 直接写库的任务（projectId 用 'ROOT' / 'EPISODE' 占位）。 */
    tasks?: Array<{
        id: string;
        projectId: 'ROOT' | 'EPISODE';
        kind: 'image' | 'video' | 'export';
    }>;
};
const emptyProject = (id: string, extra: Partial<ProductionProject> = {}): ProductionProject => ({
    id,
    title: 'Series',
    brief: '',
    styleGoal: '',
    script: '',
    scriptRevisions: [],
    references: [],
    analysisCards: [],
    samplingBatches: [],
    referenceFrames: [],
    assets: [],
    shots: [],
    timeline: [],
    musicVolume: 0.2,
    aspectRatio: '16:9',
    exportPreset: 'landscape',
    createdAt: stamp,
    updatedAt: stamp,
    ...extra,
});
async function fixture() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-aspect-consistency-'));
    const secret = { get: async () => undefined, set: async () => undefined };
    const service = await createProductionService({
        dataDir: directory,
        adapters: undefined as unknown as ProductionAdapters,
        ffmpeg: '',
        ffprobe: mediaTestFfprobe,
        imageSecrets: secret,
        wechatSecrets: secret,
        core: {
            call: async (action) => {
                if (action === 'jobs.taskIndex')
                    return { jobs: [], skills: [] };
                throw new Error(action);
            },
            runProduction: async () => ({ text: '{}' }),
        },
        emit() { },
        createWechat: () => ({
            login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }),
            checkLogin: async () => ({ connected: false, detail: '' }),
            start() { },
            stop() { },
            status: () => ({ connected: false, detail: '' }),
        }),
    });
    const call = <T,>(action: string, payload: Record<string, unknown> = {}) => service.dispatch({ action, payload }) as Promise<T>;
    const store = new Store(path.join(directory, 'production'));
    return {
        directory,
        service,
        store,
        call,
        close: async () => {
            service.close();
            store.close();
            await fs.rm(directory, { recursive: true, force: true });
        },
    };
}
const taskRecord = (id: string, projectId: string, kind: 'image' | 'video' | 'export'): ProductionTask => ({
    id,
    projectId,
    kind,
    targetId: kind === 'image' ? 'hero' : 'shot',
    status: 'completed',
    prompt: '',
    inputRevisionIds: [],
    createdAt: stamp,
    updatedAt: stamp,
});
/**
 * 组合一次真实的世界状态：对同一项目同时读取
 *   1. `workbench.state` 里 projects[].formatLocked（渲染层禁用画幅选择框的依据）
 *   2. `projects.update` 改画幅是否被拒绝（真正写库时的守卫）
 * 两者必须给出完全一致的结论。
 */
async function checkScenario(scenario: Scenario) {
    const f = await fixture();
    try {
        const root = await f.call<ProductionProject>('projects.create', { title: 'Series' });
        const episode = await f.call<ProductionProject>('episodes.create', { projectId: root.id });
        const rootRecord = emptyProject(root.id, scenario.root);
        const episodeRecord = emptyProject(episode.id, {
            parentProjectId: root.id,
            episodeNumber: 2,
            episodeTitle: '第2集',
            ...scenario.episode,
        });
        f.store.put('project', root.id, rootRecord);
        f.store.put('project', episode.id, episodeRecord);
        for (const task of scenario.tasks || []) {
            const projectId = task.projectId === 'ROOT' ? root.id : episode.id;
            f.store.put('task', task.id, taskRecord(task.id, projectId, task.kind));
        }
        const state = await f.call<ProductionWorkbenchState>('workbench.state');
        const summaryOf = (id: string) => {
            const summary = state.projects.find(project => project.id === id);
            assert.ok(summary, `缺少项目摘要：${id}`);
            return summary;
        };
        const rootSummary = summaryOf(root.id);
        const episodeSummary = summaryOf(episode.id);
        // 端到端结论：`projects.update` 改画幅是否被拒绝。
        let updateRejected = false;
        let updateMessage = '';
        try {
            const updated = await f.call<ProductionProject>('projects.update', { id: root.id, patch: { aspectRatio: '9:16' } });
            assert.equal(updated.aspectRatio, '9:16');
        }
        catch (error) {
            updateRejected = true;
            updateMessage = error instanceof Error ? error.message : String(error);
        }
        return { rootSummary, episodeSummary, updateRejected, updateMessage };
    }
    finally {
        await f.close();
    }
}
const scenarios: Scenario[] = [
    { name: '空项目：根项目与分集都没有任务、素材、视频', root: {}, episode: {} },
    {
        name: '根项目有资产版本：锁定',
        root: {
            assets: [{
                    id: 'hero', name: 'Hero', kind: 'character', description: '', prompt: '',
                    revisions: [{ id: 'r1', number: 1, imagePath: 'hero.png', prompt: '', changeRequest: '', createdAt: stamp }],
                    adoptedRevisionId: 'r1',
                }],
        },
        episode: {},
    },
    { name: '根项目有 ready 参考帧但没有 imagePath：不锁定', root: { referenceFrames: [{ id: 'f1', referenceId: 'r', timecode: 0, status: 'ready', certainty: 'verified' }] }, episode: {} },
    { name: '根项目参考帧未就绪：不锁定', root: { referenceFrames: [{ id: 'f1', referenceId: 'r', timecode: 0, status: 'pending', imagePath: 'frame.png', certainty: 'verified' }] }, episode: {} },
    { name: '根项目有实际参考帧画面：锁定', root: { referenceFrames: [{ id: 'f1', referenceId: 'r', timecode: 0, status: 'ready', imagePath: 'frame.png', certainty: 'verified' }] }, episode: {} },
    {
        name: '只有音乐、参考影片与采样批次：不锁定',
        root: {
            musicPath: 'music.mp3',
            references: [{ id: 'r', name: 'Ref', kind: 'file', value: 'ref.mp4', confirmed: true, startSeconds: 0 }],
            samplingBatches: [{ id: 'b1', referenceId: 'r', jobId: 'j1', sourceId: 's1', status: 'ready', detail: '', frameIds: [], createdAt: stamp }],
        },
        episode: {},
    },
    { name: '镜头已有视频：锁定', root: { shots: [{ id: 'shot', order: 1, title: 'Shot', scriptSegment: '', prompt: '', duration: 4, assetIds: [], stale: false, videoPath: 'shot.mp4' }] }, episode: {} },
    { name: '根项目有图片任务：锁定', root: {}, episode: {}, tasks: [{ id: 't-image', projectId: 'ROOT', kind: 'image' }] },
    { name: '分集有视频任务：整组锁定', root: {}, episode: {}, tasks: [{ id: 't-video', projectId: 'EPISODE', kind: 'video' }] },
    { name: '分集有镜头视频：整组锁定', root: {}, episode: { shots: [{ id: 'shot', order: 1, title: 'Shot', scriptSegment: '', prompt: '', duration: 4, assetIds: [], stale: false, videoPath: 'shot.mp4' }] } },
];
test('workbench.state 的 formatLocked 与 projects.update 改画幅守卫结论完全一致', async () => {
    for (const scenario of scenarios) {
        const result = await checkScenario(scenario);
        const expectedLocked = result.updateRejected;
        assert.equal(result.rootSummary.formatLocked, expectedLocked, `根项目画幅锁定结论不一致：${scenario.name}`);
        assert.equal(result.episodeSummary.formatLocked, expectedLocked, `分集画幅锁定结论不一致：${scenario.name}`);
        if (expectedLocked)
            assert.equal(result.updateMessage, aspectLockedMessage, `拒绝原因不一致：${scenario.name}`);
    }
});
test('画幅锁定组合逐项验证（有素材/任务/视频锁定，纯元数据不锁定）', async () => {
    const withMaterial = await checkScenario(scenarios[1]);
    assert.equal(withMaterial.rootSummary.formatLocked, true);
    assert.equal(withMaterial.updateRejected, true);
    const metadataOnly = await checkScenario(scenarios[5]);
    assert.equal(metadataOnly.rootSummary.formatLocked, false);
    assert.equal(metadataOnly.updateRejected, false);
});
test('分集任务与分集视频都会把整组（含根项目）标记为画幅锁定', async () => {
    const episodeTask = await checkScenario(scenarios[8]);
    assert.equal(episodeTask.rootSummary.formatLocked, true, '分集有任务时根项目摘要也应锁定');
    assert.equal(episodeTask.episodeSummary.formatLocked, true);
    assert.equal(episodeTask.updateRejected, true);
    const episodeVideo = await checkScenario(scenarios[9]);
    assert.equal(episodeVideo.rootSummary.formatLocked, true, '分集有视频时根项目摘要也应锁定');
    assert.equal(episodeVideo.updateRejected, true);
});
test('a known failed historical task permits a new target format and retains its original request', async () => {
    const f = await fixture();
    try {
        const project = await f.call<ProductionProject>('projects.create', { title: 'Failed history' });
        const failed = { ...taskRecord('known-failed', project.id, 'video'), status: 'failed' as const, submissionState: 'submitted' as const, remoteResolution: 'failed' as const, sourceAspectRatio: '16:9' as const };
        f.store.put('task', failed.id, failed);
        const state = await f.call<ProductionWorkbenchState>('workbench.state');
        assert.equal(state.projects.find(item => item.id === project.id)?.formatLocked, false);
        const changed = await f.call<ProductionProject>('projects.update', { id: project.id, patch: { aspectRatio: '9:16' } });
        assert.equal(changed.aspectRatio, '9:16');
        assert.deepEqual(changed.canvasSize, { width: 1080, height: 1920 });
        assert.deepEqual(changed.formatVersions?.map(version => version.aspectRatio), ['16:9', '9:16']);
        assert.deepEqual(f.store.get('task', failed.id), failed);
    }
    finally {
        await f.close();
    }
});
test('explicit format version updates all episodes and retains old material, plans, clips and task history', async () => {
    const f = await fixture();
    try {
        const root = await f.call<ProductionProject>('projects.create', { title: 'Shared version' });
        const episode = await f.call<ProductionProject>('episodes.create', { projectId: root.id });
        const asset = { id: 'hero', name: 'Hero', kind: 'character' as const, description: '', prompt: '', adoptedRevisionId: 'image-v1', revisions: [{ id: 'image-v1', number: 1, imagePath: path.join(f.directory, 'original-landscape.png'), prompt: '', changeRequest: '', createdAt: stamp }] };
        const shot = { id: 'shot', order: 1, title: 'Shot', scriptSegment: 'Scene', prompt: 'Action', duration: 4, assetIds: ['hero'], stale: false, videoPath: path.join(f.directory, 'original-landscape.mp4'), adoptedTaskId: 'video-v1' };
        const timeline = [{ id: 'clip', shotId: 'shot', videoPath: shot.videoPath, inSeconds: 0, outSeconds: 4, volume: 1 }];
        for (const [id, parentProjectId] of [[root.id, undefined], [episode.id, root.id]] as const) {
            const project = emptyProject(id, { parentProjectId, assets: parentProjectId ? [] : [asset], shots: [shot], timeline, lastExportTaskId: 'export-v1', frame: { version: 1, programs: [] }, canvasSize: { width: 2048, height: 1152 } });
            f.store.put('project', id, project);
        }
        const before = (await f.call<ProductionWorkbenchState>('workbench.state', { selectedProjectId: root.id })).selectedProject!;
        const filePath = path.join(f.directory, 'production', 'projects', root.id, 'old-export.mp4');
        await writeTestVideo(filePath, 4);
        const oldExport = {...taskRecord('export-v1', root.id, 'export'), filePath, exportSignature: legacyTimelineSignature(before)};
        f.store.put('task', oldExport.id, oldExport);
        const task = { ...taskRecord('video-v1', episode.id, 'video'), filePath: shot.videoPath, sourceAspectRatio: '16:9' as const };
        f.store.put('task', task.id, task);
        assert.equal((await f.call<FrameState>('frame.state', {projectId: root.id})).ready?.edit, true);
        await f.call('frame.script.save', {projectId:root.id,text:'只编辑剧本，保留剪辑。'});
        assert.equal((await f.call<FrameState>('frame.state', {projectId: root.id})).ready?.edit, true);
        const draft=await f.call<FrameState>('frame.program.createDraft',{projectId:root.id,route:'direct'});
        const withSegment=await f.call<FrameState>('frame.segment.save',{projectId:root.id,programId:draft.program!.id,expectedRevision:draft.program!.revision,patch:{prompt:'原提示词'}});
        await f.call('frame.segment.save',{projectId:root.id,programId:withSegment.program!.id,expectedRevision:withSegment.program!.revision,segmentId:withSegment.program!.segments[0].id,patch:{prompt:'只修改视频提示词'}});
        assert.equal((await f.call<FrameState>('frame.state', {projectId: root.id})).ready?.edit, true);
        const migratedExport = {...oldExport,exportSignature:timelineSignature(before)};
        assert.deepEqual(f.store.get('task', oldExport.id), migratedExport);
        await assert.rejects(f.call('projects.update', { id: episode.id, patch: { aspectRatio: '9:16' } }), /画幅版本/);
        const updated = await f.call<ProductionProject>('projects.update', { id: episode.id, patch: { aspectRatio: '9:16', createFormatVersion: true } });
        const state = await f.call<ProductionWorkbenchState>('workbench.state', { selectedProjectId: root.id });
        assert.equal(state.projects.find(item => item.id === root.id)?.aspectRatio, '9:16');
        assert.equal(updated.formatVersions?.length, 2);
        assert.deepEqual(updated.canvasSize, { width: 1152, height: 2048 });
        const current = state.selectedProject!;
        assert.equal(current.formatVersionId, updated.formatVersionId);
        assert.deepEqual(current.formatVersions, updated.formatVersions);
        assert.deepEqual(current.assets, [{ ...asset, library: { role: 'subject', traits: {} } }]);
        assert.deepEqual(current.timeline, timeline);
        assert.equal(current.shots[0].videoPath, shot.videoPath);
        assert.equal(current.shots[0].stale, true);
        assert.equal(current.lastExportTaskId, 'export-v1');
        const progress = await f.call<FrameState>('frame.state', {projectId: root.id});
        assert.equal(progress.ready?.edit, false);
        assert.deepEqual(f.store.get('task', oldExport.id), migratedExport);
        assert.deepEqual(f.store.get('task', task.id), task);
        assert.equal(f.store.get<ProductionProject>('project', episode.id)?.lastExportTaskId, 'export-v1');
    }
    finally {
        await f.close();
    }
});
test('in-flight and unresolved tasks reject a format version without changing requests or project state', async () => {
    for (const patch of [
        { status: 'queued', submissionState: 'not-submitted', queuePaused: true },
        { status: 'running', submissionState: 'submitting' },
        { status: 'pending', submissionState: 'submitted', remoteId: 'remote-original' },
        { status: 'unknown', submissionState: 'unknown' },
        { status: 'failed', submissionState: 'unknown' },
        { status: 'cancelled', submissionState: 'submitted', remoteId: 'remote-original' },
    ] as const) {
        const f = await fixture();
        try {
            const project = await f.call<ProductionProject>('projects.create', { title: 'Unresolved task' });
            const task = { ...taskRecord('original-task', project.id, 'video'), ...patch };
            f.store.put('task', task.id, task);
            const before = f.store.get('project', project.id);
            await assert.rejects(f.call('projects.update', { id: project.id, patch: { aspectRatio: '9:16', createFormatVersion: true } }), /original-task.*任务中心/);
            assert.deepEqual(f.store.get('project', project.id), before);
            assert.deepEqual(f.store.get('task', task.id), task);
        }
        finally {
            await f.close();
        }
    }
});
test('legacy shot tasks retain unversioned compatibility but never cross format versions', () => {
    const project = emptyProject('legacy', { shots: [{ id: 'shot', order: 1, title: 'Shot', scriptSegment: 'Scene', prompt: 'Action', duration: 4, assetIds: [], stale: false }] });
    const task = { ...taskRecord('video', project.id, 'video'), sourcePrompt: 'Action', sourceDuration: 4, sourceAspectRatio: '16:9' as const };
    const runtime = { getProject: () => project, shotOf: () => project.shots[0], assetOf: () => project.assets[0] };
    assert.equal(taskMatchesShot(runtime, task), true);
    project.formatVersionId = 'landscape-v3';
    assert.equal(taskMatchesShot(runtime, task), false);
    assert.equal(taskMatchesShot(runtime, { ...task, sourceFormatVersionId: 'landscape-v3' }), true);
    assert.equal(taskMatchesShot(runtime, { ...task, sourceFormatVersionId: 'landscape-v1' }), false);
});
test('legacy square projects preserve original history and use a supported rectangular target', async () => {
    const f = await fixture();
    try {
        const project = await f.call<ProductionProject>('projects.create', { title: 'Legacy square' });
        f.store.put('project', project.id, { ...project, aspectRatio: undefined, exportPreset: 'square' });
        const changed = await f.call<ProductionProject>('projects.update', { id: project.id, patch: { aspectRatio: '16:9', createFormatVersion: true } });
        assert.deepEqual(changed.canvasSize, { width: 1920, height: 1080 });
        assert.deepEqual(changed.formatVersions?.map(({ aspectRatio, width, height }) => ({ aspectRatio, width, height })), [{ aspectRatio: '1:1', width: 1080, height: 1080 }, { aspectRatio: '16:9', width: 1920, height: 1080 }]);
    }
    finally {
        await f.close();
    }
});
test('format snapshots restore dimensions and version identity, preserve history and reject unresolved requests', async () => {
    const f = await fixture();
    try {
        const project = await f.call<ProductionProject>('projects.create', { title: 'Format recovery' });
        f.store.put('project', project.id, { ...project, canvasSize: { width: 2048, height: 1152 } });
        const portrait = await f.call<ProductionProject>('projects.update', { id: project.id, patch: { aspectRatio: '9:16', createFormatVersion: true } });
        const snapshot = await f.call<{
            id: string;
        }>('projects.snapshot.create', { projectId: project.id, label: 'Portrait' });
        const landscape = await f.call<ProductionProject>('projects.update', { id: project.id, patch: { aspectRatio: '16:9', createFormatVersion: true } });
        const pending = { ...taskRecord('pending-recovery', project.id, 'video'), status: 'unknown' as const, submissionState: 'unknown' as const };
        f.store.put('task', pending.id, pending);
        const before = f.store.get('project', project.id);
        await assert.rejects(f.call('projects.snapshot.restore', { projectId: project.id, snapshotId: snapshot.id }), /pending-recovery/);
        assert.deepEqual(f.store.get('project', project.id), before);
        assert.deepEqual(f.store.get('task', pending.id), pending);
        f.store.put('task', pending.id, { ...pending, status: 'failed', submissionState: 'not-submitted' });
        const restored = await f.call<ProductionProject>('projects.snapshot.restore', { projectId: project.id, snapshotId: snapshot.id });
        assert.equal(restored.formatVersionId, portrait.formatVersionId);
        assert.equal(restored.aspectRatio, '9:16');
        assert.deepEqual(restored.canvasSize, { width: 1152, height: 2048 });
        assert.deepEqual(restored.formatVersions, landscape.formatVersions);
    }
    finally {
        await f.close();
    }
});
