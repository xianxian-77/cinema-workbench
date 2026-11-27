import { createMediaExecutionPort } from '../src/main/production/media-execution-host';
import { executeMediaTask } from '../src/main/production/media-task-execution';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { ProductionQueue } from '../src/main/production/queue';
import { createFrameAutomation, frameAutomationInput } from '../src/main/production/frame/automation';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionBatch, ProductionProject, ProductionTask } from '../src/shared/production-types';
const stamp = '2026-11-10T00:00:00.000Z';
const task = (id: string, patch: Partial<ProductionTask> = {}): ProductionTask => ({
    id, projectId: 'project', targetId: id, kind: 'video', status: 'queued', prompt: '',
    inputImagePaths: [], inputRevisionIds: [], createdAt: stamp, updatedAt: stamp, ...patch,
});
const project = (id: string): ProductionProject => ({
    id, title: id, script: '', brief: '', styleGoal: '', assets: [], shots: [], references: [],
    scriptRevisions: [], timeline: [], musicVolume: 1, createdAt: stamp, updatedAt: stamp,
    frame: { version: 1, programs: [] },
});
const batch = (id: string, taskIds: string[], status: ProductionBatch['status'] = 'queued'): ProductionBatch => ({
    id, projectId: 'project', kind: 'video', taskIds, status, concurrency: 3, createdAt: stamp, updatedAt: stamp,
});
async function fixture(context: {
    after: (work: () => Promise<void>) => void;
}) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'backend-scheduling-'));
    const store = new Store(root);
    const launched: string[] = [], loaded: string[] = [];
    const runtime = {
        store, active: new Map(), busyProjects: new Set(), isClosed: () => false,
        timestamp: () => stamp, options: { emit() { } }, closeStoreWhenIdle() { },
        getProject: (id: string) => { loaded.push(id); return store.get<ProductionProject>('project', id)!; },
        saveProject: (value: ProductionProject) => { store.put('project', value.id, value); return value; },
        saveTask: (value: ProductionTask) => { store.put('task', value.id, value); return value; },
        getTask: (id: string) => { loaded.push(id); return store.get<ProductionTask>('task', id)!; },
        launchTask: (value: ProductionTask) => {
            launched.push(value.id);
            runtime.active.set(value.id, new AbortController());
            store.put('task', value.id, { ...value, status: 'pending' });
            return new Promise<void>(() => { });
        },
    } as unknown as ProductionRuntime;
    const queue = new ProductionQueue(runtime, (task, signal) => executeMediaTask(createMediaExecutionPort(runtime), task, signal));
    context.after(async () => { queue.close(); store.close(); await rm(root, { recursive: true, force: true }); });
    return { store, runtime, queue, launched, loaded };
}
test('queue reads full payloads only for FIFO launches despite large completed histories', async (context) => {
    const f = await fixture(context);
    f.store.transaction(() => {
        for (let index = 0; index < 1000; index++)
            f.store.put('task', `history-${index}`, task(`history-${index}`, {
                status: 'completed', prompt: 'large-history'.repeat(1024), events: [],
            }));
    });
    for (const id of ['first', 'paused', 'second', 'third'])
        f.store.put('task', id, task(id, { queuePaused: id === 'paused' }));
    const originalList = f.store.list.bind(f.store);
    f.store.list = <T,>(kind: string) => { assert.notEqual(kind, 'task'); return originalList<T>(kind); };
    f.queue.refresh();
    await Promise.resolve();
    assert.deepEqual(f.launched, ['first', 'second']);
    assert.deepEqual(f.loaded, ['first', 'second']);
});
test('queue keeps unresolved and paused remote tasks in global, project and batch limits', async (context) => {
    const f = await fixture(context);
    const rows = [
        task('unknown', { projectId: 'other', status: 'unknown', remoteResolution: 'failed' }),
        task('cancelled', { status: 'cancelled', submissionState: 'submitted', batchId: 'batch' }),
        task('paused-pending', { status: 'pending', queuePaused: true, batchId: 'batch' }),
        task('cannot-submit', { batchId: 'batch' }),
        task('export', { kind: 'export', status: 'running' }),
    ];
    for (const row of rows)
        f.store.put('task', row.id, row);
    f.store.put('batch', 'batch', batch('batch', ['cancelled', 'paused-pending', 'cannot-submit']));
    f.queue.refresh();
    await Promise.resolve();
    assert.deepEqual(f.launched, []);
    assert.equal(f.store.get<ProductionBatch>('batch', 'batch')!.status, 'running');
    f.store.put('task', 'unknown', task('unknown', { status: 'completed', remoteResolution: 'completed' }));
    f.queue.refresh();
    await Promise.resolve();
    assert.deepEqual(f.launched, ['cannot-submit']);
});
test('batch synchronization retains missing, duplicate, paused and unresolved member semantics', async (context) => {
    const f = await fixture(context);
    const rows = [task('done', { status: 'completed' }), task('cancelled', { status: 'cancelled' }), task('failed', { status: 'failed' })];
    for (const row of rows)
        f.store.put('task', row.id, row);
    for (const value of [
        batch('terminal', ['done', 'failed']), batch('missing', ['done', 'absent']),
        batch('duplicate', ['done', 'done']), batch('unresolved', ['cancelled']),
        batch('paused', ['done'], 'paused'), batch('cancelled-batch', ['done'], 'cancelled'),
        batch('reopened', ['cancelled'], 'completed'),
    ])
        f.store.put('batch', value.id, value);
    f.queue.refresh();
    await Promise.resolve();
    assert.deepEqual(Object.fromEntries(f.store.list<ProductionBatch>('batch').map(value => [value.id, value.status])), {
        reopened: 'queued', 'cancelled-batch': 'cancelled', paused: 'paused', unresolved: 'queued',
        duplicate: 'queued', missing: 'queued', terminal: 'completed',
    });
});
test('queue continues to reject malformed persisted task payloads', async (context) => {
    const f = await fixture(context);
    f.store.execute('INSERT INTO records(kind,id,payload) VALUES(?,?,?)', ['task', 'malformed', 'invalid-json']);
    assert.throws(() => (f.queue as unknown as {
        pump(): void;
    }).pump(), /malformed JSON/);
});
test('FRAME tick reads only running project IDs and preserves cross-project dispatch', async (context) => {
    const f = await fixture(context);
    const automation = createFrameAutomation(f.runtime, async () => { throw new Error('Production calls are forbidden'); });
    f.store.transaction(() => {
        for (let index = 0; index < 1000; index++)
            f.store.put('project', `idle-${index}`, { ...project(`idle-${index}`), script: 'history'.repeat(1024) });
        for (const id of ['running-first', 'running-second']) {
            const value = project(id);
            value.frame!.automation = {
                id: `${id}-run`, status: 'running', stage: 'script', detail: '', startedAt: stamp, updatedAt: stamp,
                maxSubmissions: 2, maxRetries: 1, maxModelCalls: 10, submissionBaseline: 0, modelCallBaseline: 0,
                inputSignature: frameAutomationInput(value), attempts: {}, taskIds: [],
            };
            f.runtime.busyProjects.add(id);
            f.store.put('project', id, value);
        }
    });
    f.store.execute('INSERT INTO records(kind,id,payload) VALUES(?,?,?)', ['project', 'malformed', 'invalid-json']);
    f.store.list = () => { throw new Error('Tick must not load all project payloads'); };
    automation.tick();
    assert.deepEqual(f.loaded, ['running-second', 'running-first']);
});
test('FRAME startup still pauses interrupted runs and their remote tasks without changing budgets', async (context) => {
    const f = await fixture(context);
    const value = project('recovery');
    value.frame!.automation = {
        id: 'old-run', status: 'running', stage: 'video', detail: '', startedAt: stamp, updatedAt: stamp,
        maxSubmissions: 9, maxRetries: 1, maxModelCalls: 20, submissionBaseline: 5, modelCallBaseline: 7,
        inputSignature: frameAutomationInput(value), attempts: { 'video:segment': 1 }, taskIds: ['remote'],
    };
    f.store.put('project', value.id, value);
    f.store.put('task', 'remote', task('remote', { projectId: value.id, status: 'pending', frameAutomationRunId: 'old-run', remoteId: 'original-remote' }));
    createFrameAutomation(f.runtime, async () => { throw new Error('Production calls are forbidden'); });
    const recovered = f.store.get<ProductionProject>('project', value.id)!.frame!.automation!;
    assert.equal(recovered.status, 'paused');
    assert.equal(recovered.submissionBaseline, 5);
    assert.equal(recovered.modelCallBaseline, 7);
    assert.deepEqual(recovered.attempts, { 'video:segment': 1 });
    assert.deepEqual(f.store.get<ProductionTask>('task', 'remote')!.pauseSources, ['frame:old-run']);
    assert.equal(f.store.get<ProductionTask>('task', 'remote')!.remoteId, 'original-remote');
    assert.deepEqual(f.launched, []);
});
