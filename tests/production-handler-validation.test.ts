import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createProductionService } from '../src/main/production/service';
import { Store } from '../src/main/core/store';
import { handleMediaAction } from '../src/main/production/handlers/media';
import { handleReferenceAction } from '../src/main/production/handlers/reference';
import { createSettingsRuntime, handleSettingsAction } from '../src/main/production/handlers/settings';
import { handleTimelineAction } from '../src/main/production/handlers/timeline';
import { UNHANDLED, type ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject, ProductionState, ProductionTask } from '../src/shared/production-types';
const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static') as string;
const ffprobe = (require('ffprobe-static') as {
    path: string;
}).path;
const at = '2026-10-30T00:00:00Z';
function project(id: string): ProductionProject {
    return {
        id, title: `项目 ${id}`, brief: '', styleGoal: '', script: '剧本正文',
        scriptRevisions: [], references: [],
        assets: [{ id: 'asset', name: '女主', kind: 'character', prompt: '提示词', description: '', revisions: [] }],
        shots: [{ id: 'shot', order: 1, title: '回眸', scriptSegment: '正文', duration: 4, prompt: '镜头提示词', assetIds: ['asset'], stale: false }],
        timeline: [], musicVolume: 0.2, createdAt: at, updatedAt: at,
    } as unknown as ProductionProject;
}
/** 构造一个最小但自洽的 ProductionRuntime，只用于参数校验分支。 */
async function fixture() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-handler-validation-'));
    const store = new Store(directory);
    const current = project('p1');
    store.put('project', current.id, current);
    const tasks = new Map<string, ProductionTask>();
    const settings = { image: { provider: 'openai' as const, baseUrl: 'https://example.test/v1', model: 'test-image', quality: 'auto', size: 'auto', hasKey: true }, video: { cliPath: '', model: '', resolution: '720p', ratio: '16:9' }, wechat: { enabled: false, connected: false, baseUrl: '' }, movieSearchUrl: '' };
    const runtime = {
        store,
        options: {
            dataDir: directory, ffmpeg, ffprobe,
            imageSecrets: { get: async () => 'fixture-key', set: async () => undefined },
            wechatSecrets: { get: async () => undefined, set: async () => undefined },
            core: { call: async (action: string) => { if (action === 'bootstrap')
                    return { settings }; throw new Error(action); }, runProduction: async () => ({ text: '{}' }) },
            emit: () => { },
            adapters: {
                videoProbe: async () => ({ ready: true, detail: 'fixture' }),
                videoLogin: async () => ({ detail: 'fixture' }),
                videoLoginCheck: async () => ({ connected: false, detail: '' }),
            },
        },
        settings,
        adapters: {},
        active: new Map(), queryControllers: new Map(), busyProjects: new Set(),
        queue: { cancelTask: () => undefined, pauseTask: () => undefined, resumeTask: () => undefined, pauseBatch: () => undefined, resumeBatch: () => undefined, cancelBatch: () => undefined, getBatch: () => undefined, createBatch: () => ({}), addToBatch: () => ({}), refresh: () => undefined },
        uid: () => 'uid-1',
        timestamp: () => at,
        getProject: (id: unknown) => { assert.equal(id, current.id); return current; },
        projectRoot: () => path.join(directory, current.id),
        saveProject: (value: ProductionProject) => { store.put('project', value.id, value); return value; },
        saveTask: (task: ProductionTask) => { tasks.set(task.id, task); store.put('task', task.id, task); return task; },
        recordTaskEvent: () => undefined,
        withSubmissionLock: async <T>(_key: string, work: () => Promise<T>) => work(),
        getTask: (id: unknown) => store.get<ProductionTask>('task', String(id))!,
        assetOf: (value: ProductionProject, id: unknown) => {
            const asset = value.assets.find(item => item.id === String(id));
            if (!asset)
                throw new Error(`找不到资产 ${String(id)}`);
            return asset;
        },
        shotOf: (value: ProductionProject, id: unknown) => {
            const shot = value.shots.find(item => item.id === String(id));
            if (!shot)
                throw new Error(`找不到镜头 ${String(id)}`);
            return shot;
        },
        normalizeProject: (value: ProductionProject) => value,
        persistSettings: () => undefined,
        setMovieSearchUrl: async (value: string) => { settings.movieSearchUrl = value; },
        resetStages: () => undefined,
        resolveAsset: async (_projectId: string, requested: string) => ({ filename: path.resolve(directory, requested), root: directory }),
        newTask: () => ({}) as ProductionTask,
        skillInstructions: async () => '',
        completeVideo: async () => ({}) as ProductionTask,
        completeImage: async () => ({}) as ProductionTask,
        launchTask: async () => undefined,
        isClosed: () => false,
        closeStoreWhenIdle: () => undefined,
        getWechat: () => ({ login: async () => ({}), checkLogin: async () => ({}), status: () => ({}) }),
    } as unknown as ProductionRuntime;
    return { runtime, store, directory, project: current, close: async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
test('媒体处理器对未知动作返回未处理标记', async () => {
    const f = await fixture();
    try {
        assert.equal(await handleMediaAction('assets.unknown', { projectId: f.project.id }, f.runtime), UNHANDLED);
    }
    finally {
        await f.close();
    }
});
test('参考处理器对未知动作返回未处理标记', async () => {
    const f = await fixture();
    try {
        assert.equal(await handleReferenceAction('references.unknown', { projectId: f.project.id }, f.runtime), UNHANDLED);
    }
    finally {
        await f.close();
    }
});
test('设置处理器对未知动作返回未处理标记', async () => {
    const f = await fixture();
    try {
        assert.equal(await handleSettingsAction('settings.unknown', {}, createSettingsRuntime(f.runtime)), UNHANDLED);
    }
    finally {
        await f.close();
    }
});
test('时间线处理器对未知动作返回未处理标记', async () => {
    const f = await fixture();
    try {
        assert.equal(await handleTimelineAction('timelines.unknown', { projectId: f.project.id }, f.runtime), UNHANDLED);
    }
    finally {
        await f.close();
    }
});
test('参考来源类型不在允许范围内时拒绝新增', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleReferenceAction('references.add', { projectId: f.project.id, kind: 'video', value: 'https://a.test/x' }, f.runtime), /来源类型无效/);
    }
    finally {
        await f.close();
    }
});
test('参考网址不是合法 HTTP 地址时拒绝新增', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleReferenceAction('references.add', { projectId: f.project.id, kind: 'url', value: 'ftp://a.test/x' }, f.runtime), /影片网址必须是有效的 HTTP\(S\) 地址/);
    }
    finally {
        await f.close();
    }
});
test('参考片段终点早于起点时拒绝新增', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleReferenceAction('references.add', { projectId: f.project.id, kind: 'text', value: '文本', startSeconds: 10, endSeconds: 5 }, f.runtime), /片段终点超出范围/);
    }
    finally {
        await f.close();
    }
});
test('参考更新后自动取消已确认状态', async () => {
    const f = await fixture();
    try {
        await handleReferenceAction('references.add', { projectId: f.project.id, kind: 'text', value: '原始资料' }, f.runtime);
        const added = f.project.references[0];
        await handleReferenceAction('references.confirm', { projectId: f.project.id, referenceId: added.id, confirmed: true }, f.runtime);
        assert.equal(f.project.references[0].confirmed, true);
        await handleReferenceAction('references.update', { projectId: f.project.id, referenceId: added.id, patch: { name: '新名称' } }, f.runtime);
        assert.equal(f.project.references[0].confirmed, false);
    }
    finally {
        await f.close();
    }
});
test('参考更新在引用不存在时报错', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleReferenceAction('references.update', { projectId: f.project.id, referenceId: 'missing', patch: { name: 'x' } }, f.runtime), /找不到参考影片/);
    }
    finally {
        await f.close();
    }
});
test('证据核验在没有真实参考画面时拒绝标注', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleReferenceAction('evidence.review', { projectId: f.project.id, frameId: 'frame-1', certainty: 'verified' }, f.runtime), /请先读取实际参考画面/);
    }
    finally {
        await f.close();
    }
});
test('分析卡在没有参考画面时拒绝保存', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleReferenceAction('analysis.save', { projectId: f.project.id, frameId: 'frame-1', patch: { lighting: '暗' } }, f.runtime), /找不到实际参考画面/);
    }
    finally {
        await f.close();
    }
});
test('分析复核在分析卡不存在时报错', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleReferenceAction('analysis.review', { projectId: f.project.id, cardId: 'card-1', reviewed: true }, f.runtime), /找不到分析卡/);
    }
    finally {
        await f.close();
    }
});
test('资产修改在期望内容与当前不符时拒绝覆盖', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleMediaAction('assets.update', { projectId: f.project.id, assetId: 'asset', patch: { description: '新描述' }, expected: { description: '旧描述' } }, f.runtime), /已在其他位置更新/);
    }
    finally {
        await f.close();
    }
});
test('资产修改在缺少期望内容时拒绝覆盖', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleMediaAction('assets.update', { projectId: f.project.id, assetId: 'asset', patch: { description: '新描述' }, expected: {} }, f.runtime), /请提供修改字段的原始内容/);
    }
    finally {
        await f.close();
    }
});
test('资产修改在目标资产不存在时报错', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleMediaAction('assets.update', { projectId: f.project.id, assetId: 'missing', patch: { description: '新描述' } }, f.runtime), /找不到资产/);
    }
    finally {
        await f.close();
    }
});
test('资产采用在版本不存在时拒绝采用', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleMediaAction('assets.adopt', { projectId: f.project.id, assetId: 'asset', revisionId: 'missing' }, f.runtime), /找不到素材版本/);
    }
    finally {
        await f.close();
    }
});
test('镜头更新在时长超出允许范围时拒绝保存', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleMediaAction('shots.update', { projectId: f.project.id, shotId: 'shot', patch: { duration: 999 } }, f.runtime), /时长超出范围/);
    }
    finally {
        await f.close();
    }
});
test('FRAME 镜头时长不受视频片段的 4-30 秒范围限制', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        project.frame = { version: 1 } as never;
        project.shots = [{ id: 'shot', order: 1, title: '长镜', scriptSegment: '正文', duration: 60, prompt: '镜头提示词', assetIds: [], stale: false }] as never;
        f.runtime.saveProject(project);
        // 60 秒的单镜预算是合法的拆解结果，不能因为视频片段的范围被拒绝。
        const updated = await handleMediaAction('shots.update', { projectId: f.project.id, shotId: 'shot', patch: { duration: 45 } }, f.runtime) as ProductionProject;
        assert.equal(updated.shots[0].duration, 45);
    }
    finally {
        await f.close();
    }
});
test('FRAME 镜头时长可以按剧本设定在多镜之间重新分配', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        project.frame = { version: 1, breakdownSettings: { targetDurationSec: 30 } } as never;
        project.shots = [
            { id: 'shot', order: 1, title: '一', scriptSegment: '正文', duration: 10, prompt: '提示词', assetIds: [], stale: false, sourceBreakdownShotId: 'b1' },
            { id: 'shot2', order: 2, title: '二', scriptSegment: '正文', duration: 20, prompt: '提示词', assetIds: [], stale: false, sourceBreakdownShotId: 'b2' },
        ] as never;
        f.runtime.saveProject(project);
        // 单次修改会暂时偏离总时长，这是允许的：在确认镜头阶段才做校验。
        const updated = await handleMediaAction('shots.update', { projectId: f.project.id, shotId: 'shot', patch: { duration: 15 } }, f.runtime) as ProductionProject;
        assert.equal(updated.shots[0].duration, 15);
    }
    finally {
        await f.close();
    }
});
test('镜头更新在复核状态无效时拒绝保存', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleMediaAction('shots.update', { projectId: f.project.id, shotId: 'shot', patch: { reviewState: 'approved' } }, f.runtime), /镜头复核状态无效/);
    }
    finally {
        await f.close();
    }
});
test('镜头更新在关联不存在的资产时拒绝保存', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleMediaAction('shots.update', { projectId: f.project.id, shotId: 'shot', patch: { assetIds: ['missing'] } }, f.runtime), /找不到资产/);
    }
    finally {
        await f.close();
    }
});
test('批量任务在类型无效时拒绝创建', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleMediaAction('tasks.batch', { projectId: f.project.id, kind: 'audio' }, f.runtime), /批量任务类型无效/);
    }
    finally {
        await f.close();
    }
});
test('批量任务在并发数超出允许范围时拒绝创建', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleMediaAction('tasks.batch', { projectId: f.project.id, kind: 'image', concurrency: 99 }, f.runtime), /并发任务数超出范围/);
    }
    finally {
        await f.close();
    }
});
test('任务重试在任务不是失败或已停止时拒绝重试', async () => {
    const f = await fixture();
    try {
        const task = { id: 'task-1', projectId: f.project.id, targetId: 'shot', kind: 'video', status: 'completed', prompt: '', inputRevisionIds: [], createdAt: at, updatedAt: at } as ProductionTask;
        f.store.put('task', task.id, task);
        await assert.rejects(handleMediaAction('tasks.retry', { id: task.id }, f.runtime), /只有失败或已停止的任务可以重试/);
    }
    finally {
        await f.close();
    }
});
test('任务人工核对在状态不符合时拒绝核对', async () => {
    const f = await fixture();
    try {
        const task = { id: 'task-2', projectId: f.project.id, targetId: 'shot', kind: 'video', status: 'completed', prompt: '', inputRevisionIds: [], createdAt: at, updatedAt: at } as ProductionTask;
        f.store.put('task', task.id, task);
        await assert.rejects(handleMediaAction('tasks.confirm', { id: task.id, resolution: 'failed' }, f.runtime), /只有提交不明或已停止的任务需要人工核对/);
    }
    finally {
        await f.close();
    }
});
test('任务人工核对在核对结果无效时拒绝核对', async () => {
    const f = await fixture();
    try {
        const task = { id: 'task-3', projectId: f.project.id, targetId: 'shot', kind: 'video', status: 'unknown', prompt: '', inputRevisionIds: [], createdAt: at, updatedAt: at } as ProductionTask;
        f.store.put('task', task.id, task);
        await assert.rejects(handleMediaAction('tasks.confirm', { id: task.id, resolution: 'maybe' }, f.runtime), /人工核对结果无效/);
    }
    finally {
        await f.close();
    }
});
test('时间线保存缺少片段列表时拒绝保存', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleTimelineAction('timelines.save', { projectId: f.project.id }, f.runtime), /时间线格式无效/);
    }
    finally {
        await f.close();
    }
});
test('时间线保存的片段终点必须晚于起点', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleTimelineAction('timelines.save', { projectId: f.project.id, clips: [{ shotId: 'shot', videoPath: 'a.mp4', inSeconds: 5, outSeconds: 1 }] }, f.runtime), /裁切终点超出范围/);
    }
    finally {
        await f.close();
    }
});
test('时间线保存的导出预设无效时拒绝保存', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleTimelineAction('timelines.save', { projectId: f.project.id, clips: [], exportPreset: 'cinema' }, f.runtime), /导出预设无效/);
    }
    finally {
        await f.close();
    }
});
test('旧时间线只合并剪辑字段，保留同期剧本且拒绝覆盖另一份剪辑', async () => {
    const f = await fixture();
    try {
        const read = () => f.store.get<ProductionProject>('project', f.project.id)!;
        f.runtime.getProject = read;
        const clips = [{ id: 'clip', shotId: 'shot', videoPath: 'video.mp4', inSeconds: 0, outSeconds: 2, volume: 1 }];
        const save = (concurrentEdit: (project: ProductionProject) => void) => {
            let release!: (value: Awaited<ReturnType<typeof f.runtime.resolveAsset>>) => void;
            const ready = new Promise<Awaited<ReturnType<typeof f.runtime.resolveAsset>>>(resolve => { release = resolve; });
            f.runtime.resolveAsset = () => ready;
            const task = handleTimelineAction('timelines.save', { projectId: f.project.id, clips }, f.runtime);
            const current = read();
            concurrentEdit(current);
            f.runtime.saveProject(current);
            release({filename:path.join(f.directory, 'video.mp4'),root:f.directory});
            return task;
        };
        await save(project => { project.script = '同期保存的新正文'; });
        assert.equal(read().script, '同期保存的新正文');
        assert.deepEqual(read().timeline, clips);
        await assert.rejects(save(project => { project.timeline[0].outSeconds = 3; }), /保存期间时间线或画幅已变化/);
        assert.equal(read().timeline[0].outSeconds, 3);
        await assert.rejects(save(project => { project.shots[0].adoptedTaskId = 'new-video'; }), /片段的视频来源已变化/);
        assert.equal(read().shots[0].adoptedTaskId, 'new-video');
    }
    finally {
        await f.close();
    }
});
test('设置保存的图片接口类型无效时拒绝保存', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleSettingsAction('settings.save', { image: { provider: 'midjourney' } }, createSettingsRuntime(f.runtime)), /图片接口类型无效/);
    }
    finally {
        await f.close();
    }
});
test('设置保存的影片检索地址不是 HTTP(S) 时拒绝保存', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleSettingsAction('settings.save', { movieSearchUrl: 'ftp://tv.example.test/' }, createSettingsRuntime(f.runtime)), /影片检索地址必须是有效的 HTTP\(S\) 地址/);
    }
    finally {
        await f.close();
    }
});
test('设置保存时切换图片服务地址必须同时提供该服务的密钥', async () => {
    const f = await fixture();
    try {
        await assert.rejects(handleSettingsAction('settings.save', { image: { baseUrl: 'https://other.test/v1', model: 'test-image' } }, createSettingsRuntime(f.runtime)), /切换图片服务地址时/);
    }
    finally {
        await f.close();
    }
});
test('设置保存接受合法的影片检索地址', async () => {
    const f = await fixture();
    try {
        const settings = await handleSettingsAction('settings.save', { movieSearchUrl: 'https://tv.example.test/' }, createSettingsRuntime(f.runtime)) as {
            movieSearchUrl: string;
        };
        assert.equal(settings.movieSearchUrl, 'https://tv.example.test/');
    }
    finally {
        await f.close();
    }
});
/**
 * service 层调用链：真实 createProductionService 走 dispatch → handlers → 参数校验。
 * 校验失败必须在 service 层就抛出可读错误，而不是把非法输入放行到后端。
 */
async function serviceFixture() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-service-validation-'));
    const secret = { get: async () => undefined, set: async () => undefined };
    const service = await createProductionService({
        dataDir: directory,
        ffmpeg,
        ffprobe,
        imageSecrets: secret,
        wechatSecrets: secret,
        core: {
            call: async (action: string) => {
                if (action === 'bootstrap')
                    return { settings: { image: { provider: 'openai', baseUrl: 'https://example.test/v1', model: 'test-image', quality: 'auto', size: 'auto', hasKey: true } } };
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
    const project = await call<ProductionProject>('projects.create', { title: '校验项目' });
    return { directory, service, call, project, close: async () => { service.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
test('service 层把处理器的参数校验错误原样抛出，不放行非法输入', async () => {
    const f = await serviceFixture();
    try {
        await assert.rejects(f.call('assets.update', { projectId: f.project.id, assetId: 'missing', patch: { description: '新描述' } }), /找不到素材卡/);
        await assert.rejects(f.call('references.add', { projectId: f.project.id, kind: 'video', value: 'https://a.test/x' }), /制作参数无效.*payload.kind/);
        await assert.rejects(f.call('timelines.save', { projectId: f.project.id }), /制作参数无效.*payload.clips/);
        await assert.rejects(f.call('settings.save', { image: { provider: 'midjourney' } }), /制作参数无效.*payload.image/);
    }
    finally {
        await f.close();
    }
});
test('service 层拒绝不支持的制作操作，并保留完整旧 state 载荷', async () => {
    const f = await serviceFixture();
    try {
        await assert.rejects(f.call('assets.unknown', { projectId: f.project.id }), /不支持的制作操作/);
        const state = await f.call<ProductionState>('state');
        assert.equal(state.projects.some((item) => item.id === f.project.id), true);
        assert.equal(state.projects.find((item) => item.id === f.project.id)?.title, '校验项目');
        assert.ok(Array.isArray(state.tasks));
        assert.equal(state.settings.image.hasKey, false);
        assert.equal(state.settings.video.ratio, '16:9');
    }
    finally {
        await f.close();
    }
});
