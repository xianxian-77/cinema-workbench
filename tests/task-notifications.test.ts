import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { createTaskNotifications } from '../src/main/production/task-notifications';
import { createProductionService } from '../src/main/production/service';
import type { ProductionProject, ProductionTask, WechatBridge, WechatReply } from '../src/shared/production-types';
async function fixture() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-task-notification-'));
    const store = new Store(directory);
    const project = {
        id: 'project-1', title: '厨房短片', shots: [{ id: 'shot-1', order: 3, title: '追逐土豆' }],
        assets: [{ id: 'chef', name: '厨师', revisions: [{ id: 'old', number: 1, imagePath: 'old.png' }, { id: 'current', number: 2, imagePath: 'current.png' }] }],
    } as ProductionProject;
    const delivered: WechatReply[] = [];
    let closed = false;
    const options = {
        store,
        getProject(id: unknown) { assert.equal(id, project.id); return project; },
        assetOf(current: ProductionProject, id: unknown) { const asset = current.assets.find(item => item.id === id); assert.ok(asset); return asset; },
        sendTo: async (_sender: string, reply: WechatReply) => { delivered.push(reply); },
        isClosed: () => closed,
    };
    function add(id: string, patch: Partial<ProductionTask> = {}) {
        const task: ProductionTask = { id, projectId: project.id, kind: 'image', targetId: 'chef', status: 'completed', filePath: 'current.png', prompt: '', inputRevisionIds: ['old'], createdAt: '', updatedAt: '', ...patch };
        store.put('task', id, task);
        store.put('wechat-task', id, { senderId: 'owner' });
    }
    return { directory, store, options, project, delivered, add, closeStore() { if (!closed) {
            closed = true;
            store.close();
        } }, async cleanup() { if (!closed)
            store.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
test('orphan projects, missing assets and corrupt watcher reads do not stop healthy task notifications', async () => {
    const f = await fixture();
    const originalGet = f.store.get.bind(f.store);
    try {
        f.add('healthy');
        f.add('missing-asset', { targetId: 'deleted-asset' });
        f.add('missing-project', { projectId: 'deleted-project' });
        f.add('corrupt-watcher');
        f.store.get = ((kind: string, id: string) => { if (kind === 'wechat-task' && id === 'corrupt-watcher')
            throw new Error('invalid stored watcher'); return originalGet(kind, id); }) as typeof f.store.get;
        const notifications = createTaskNotifications(f.options);
        await assert.doesNotReject(notifications.poll());
        assert.deepEqual(f.delivered.map(reply => reply.deliveryId), ['task-healthy']);
        assert.equal(f.store.get('wechat-task', 'healthy'), undefined);
        assert.ok(f.store.get('wechat-task', 'missing-project'));
        assert.equal(notifications.busy, false);
    }
    finally {
        f.store.get = originalGet;
        await f.cleanup();
    }
});
test('a failed notification retries its original delivery without blocking other tasks or replaying successful sends', async () => {
    const f = await fixture();
    try {
        f.add('healthy');
        f.add('retry');
        let rejectFirst = true;
        const attempts: string[] = [];
        const notifications = createTaskNotifications({ ...f.options, sendTo: async (_sender, reply) => {
                attempts.push(reply.deliveryId!);
                if (reply.deliveryId === 'task-retry' && rejectFirst) {
                    rejectFirst = false;
                    throw new Error('temporary transport failure');
                }
                f.delivered.push(reply);
            } });
        await notifications.poll();
        assert.deepEqual(f.delivered.map(reply => reply.deliveryId), ['task-healthy']);
        await notifications.poll();
        assert.deepEqual(attempts, ['task-retry', 'task-healthy', 'task-retry']);
        assert.deepEqual(f.delivered.map(reply => reply.deliveryId), ['task-healthy', 'task-retry']);
    }
    finally {
        await f.cleanup();
    }
});
test('video completion and image comparisons retain exact project, object and version references', async () => {
    const f = await fixture();
    try {
        f.add('image');
        f.add('video', { kind: 'video', targetId: 'shot-1', filePath: 'shot.mp4' });
        f.add('failed', { status: 'failed', error: '生成服务失败', filePath: 'stale.png' });
        await createTaskNotifications(f.options).poll();
        const video = f.delivered.find(reply => reply.deliveryId === 'task-video')!;
        assert.equal(video.projectId, 'project-1');
        assert.equal(video.shotId, 'shot-1');
        assert.equal(video.taskId, 'video');
        assert.deepEqual(video.files, ['shot.mp4']);
        assert.deepEqual(video.fileContexts, [{ projectId: 'project-1', shotId: 'shot-1', taskId: 'video' }]);
        assert.deepEqual(video.fileLabels, ['镜头 3 · 追逐土豆']);
        const image = f.delivered.find(reply => reply.deliveryId === 'task-image')!;
        assert.deepEqual(image.files, ['old.png', 'current.png']);
        assert.deepEqual(image.fileContexts, [{ projectId: 'project-1', assetId: 'chef', revisionId: 'old' }, { projectId: 'project-1', assetId: 'chef', revisionId: 'current' }]);
        assert.equal(image.revisionId, 'current');
        assert.match(image.text, /引用图片.*是否采用.*怎样调整/);
        assert.doesNotMatch(image.text, /请回复|采用第/);
        assert.equal(f.delivered.find(reply => reply.deliveryId === 'task-failed')!.files, undefined);
    }
    finally {
        await f.cleanup();
    }
});
test('notification polls do not overlap and closing during delivery stops later store access', async () => {
    const f = await fixture();
    let release!: () => void;
    try {
        f.add('later');
        f.add('first');
        const waiting = new Promise<void>(resolve => { release = resolve; });
        let sends = 0;
        const notifications = createTaskNotifications({ ...f.options, sendTo: async () => { sends++; await waiting; } });
        const polling = notifications.poll();
        assert.equal(notifications.busy, true);
        await notifications.poll();
        assert.equal(sends, 1);
        f.closeStore();
        release();
        await assert.doesNotReject(polling);
        await assert.doesNotReject(notifications.poll());
        assert.equal(sends, 1);
        assert.equal(notifications.busy, false);
    }
    finally {
        release?.();
        await f.cleanup();
    }
});
test('a failed task-list read releases notification ownership without rejecting the poll', async () => {
    const f = await fixture();
    const originalQuery = f.store.query.bind(f.store);
    try {
        let idle = 0;
        f.store.query = (() => { throw new Error('temporary store read failure'); }) as typeof f.store.query;
        const notifications = createTaskNotifications({ ...f.options, onIdle: () => { idle++; } });
        await assert.doesNotReject(notifications.poll());
        assert.equal(notifications.busy, false);
        assert.equal(idle, 1);
        f.store.query = originalQuery;
        f.add('recovered');
        await notifications.poll();
        assert.equal(f.delivered.length, 1);
    }
    finally {
        f.store.query = originalQuery;
        await f.cleanup();
    }
});
test('FRAME segment completion preserves a typed segment reference and clears its watcher exactly once', async () => {
    const f = await fixture();
    try {
        f.project.frame = { version: 1, programs: [{ id: 'program', revision: 1, inputSignature: 'input', scriptText: '', notes: '', createdAt: '', segments: [{ id: 'segment', title: '窗前停顿', order: 0, duration: 5, prompt: '窗前', sourceShotIds: ['shot-1'], referenceAssetIds: [] }] }] };
        f.add('segment-video', { kind: 'video', targetType: 'segment', targetId: 'segment', filePath: 'segment.mp4', frame: { programId: 'program', segmentId: 'segment', inputSignature: 'input' } });
        const notifications = createTaskNotifications(f.options);
        await notifications.poll();
        await notifications.poll();
        assert.equal(f.delivered.length, 1);
        assert.equal(f.delivered[0].shotId, undefined);
        assert.equal(f.delivered[0].segmentId, 'segment');
        assert.deepEqual(f.delivered[0].fileContexts, [{ projectId: f.project.id, segmentId: 'segment', taskId: 'segment-video' }]);
        assert.deepEqual(f.delivered[0].fileLabels, ['片段 1 · 窗前停顿']);
        assert.equal(f.store.get('wechat-task', 'segment-video'), undefined);
    }
    finally {
        await f.cleanup();
    }
});
test('service polling owns the complete assistant tick and defers closing its store until the tick settles', async (context) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-service-poll-'));
    let poll!: () => void;
    const timer = { unref() { } };
    const originalClearInterval = globalThis.clearInterval;
    context.mock.method(globalThis, 'setInterval', (callback: () => void) => { poll = callback; return timer; });
    context.mock.method(globalThis, 'clearInterval', (value: unknown) => { if (value !== timer)
        originalClearInterval(value as NodeJS.Timeout); });
    const originalClose = Store.prototype.close;
    let storeCloses = 0;
    context.mock.method(Store.prototype, 'close', function (this: Store) { storeCloses++; originalClose.call(this); });
    const secrets = { get: async () => undefined, set: async () => { } };
    const service = await createProductionService({
        dataDir: directory, ffmpeg: '/usr/bin/false', ffprobe: '/usr/bin/false', imageSecrets: secrets, wechatSecrets: secrets, emit() { },
        core: { async call(action) { assert.equal(action, 'bootstrap'); return { jobs: [], skills: [], releases: [] }; }, async runProduction() { throw new Error('unexpected production'); } },
        createWechat: () => ({ login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }), checkLogin: async () => ({ connected: false, detail: '' }), start() { }, stop() { }, status: () => ({ connected: false, detail: '' }) } as WechatBridge),
    });
    let release!: () => void;
    try {
        await new Promise(resolve => setImmediate(resolve));
        const originalQuery = Store.prototype.query;
        let rejectTaskList = true;
        context.mock.method(Store.prototype, 'query', function <T>(this: Store, sql: string, params?: Array<string | number | null>): T[] {
            if (sql.includes("kind='task'") && sql.includes("='pending'") && rejectTaskList) {
                rejectTaskList = false;
                throw new Error('transient service task-list failure');
            }
            return originalQuery.call(this, sql, params) as T[];
        });
        let recoveredTicks = 0;
        service.assistant.tick = async () => { recoveredTicks++; };
        poll();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(rejectTaskList, false);
        poll();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(recoveredTicks, 2);
        let ticks = 0;
        const waiting = new Promise<void>(resolve => { release = resolve; });
        service.assistant.tick = async () => { ticks++; await waiting; };
        poll();
        poll();
        assert.equal(ticks, 1);
        service.close();
        poll();
        assert.equal(storeCloses, 0);
        release();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(storeCloses, 1);
        assert.equal(ticks, 1);
        poll();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(ticks, 1);
    }
    finally {
        release?.();
        service.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
