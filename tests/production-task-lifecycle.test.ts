import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { createProductionTasks } from '../src/main/production/task-lifecycle';
import { SubmissionNotStartedError, SubmissionUnknownError } from '../src/main/production/adapters';
import type { ProductionProject } from '../src/shared/production-types';
async function fixture(t: {
    after(work: () => Promise<void>): void;
}) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'production-tasks-')), store = new Store(root);
    t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
    const project = { id: 'project', assets: [{ id: 'asset', revisions: [] }], shots: [] } as unknown as ProductionProject;
    const active = new Map<string, AbortController>();
    let closed = false, refreshes = 0, emits = 0, settled = 0, released = 0, sequence = 0;
    const tasks = createProductionTasks({
        store: { get: store.get.bind(store), put: store.put.bind(store), transaction: store.transaction.bind(store) },
        ffmpeg: '', ffprobe: '', active, uid: () => `id-${++sequence}`, timestamp: () => `at-${sequence}`,
        getProject: () => project, saveProject: value => value,
        assetOf: () => project.assets[0], shotOf: () => { throw new Error('No video shot expected'); },
        resolveAsset: async (_id, filename) => ({ filename, root }), resetStages() { }, isClosed: () => closed, emit() { emits++; },
        refresh: () => { refreshes++; }, closeStoreWhenIdle: () => { settled++; }, releaseReservation: () => { released++; },
    });
    return { store, project, active, tasks, close: () => { closed = true; }, counts: () => ({ refreshes, emits, settled, released }) };
}
test('task owner records status changes and details once and prevents new archived-project tasks', async (t) => {
    const f = await fixture(t), created = f.tasks.newTask(f.project, 'image', 'asset', 'Original prompt', []);
    assert.deepEqual(created.events?.map(event => event.type), ['queued']);
    const quiet = f.counts();
    f.tasks.saveTask(f.tasks.getTask(created.id));
    assert.deepEqual(f.counts(), quiet, 'unchanged polling results must not rewrite the task or notify subscribers');
    assert.equal(f.tasks.getTask(created.id).events?.length, 1);
    f.tasks.saveTask({ ...f.tasks.getTask(created.id), error: 'Provider unavailable' });
    assert.deepEqual(f.tasks.getTask(created.id).events?.map(event => event.type), ['queued', 'detail']);
    f.project.archivedAt = 'now';
    assert.throws(() => f.tasks.newTask(f.project, 'image', 'asset', 'Do not submit', []), /回收站/);
    const existing = f.tasks.getTask(created.id);
    existing.status = 'cancelled';
    f.tasks.saveTask(existing);
    assert.equal(f.tasks.getTask(created.id).status, 'cancelled');
});
test('shutdown during local preparation pauses for recovery while a submitted interruption stays unknown', async (t) => {
    const f = await fixture(t), local = f.tasks.newTask(f.project, 'image', 'asset', 'Prepare', []);
    await f.tasks.launchTask(local, async () => { f.close(); throw new Error('Shutdown'); });
    const paused = f.tasks.getTask(local.id);
    assert.equal(paused.status, 'queued');
    assert.deepEqual(paused.pauseSources, ['recovery']);
    assert.equal(paused.submissionState, 'not-submitted');
    assert.equal(f.active.size, 0);
    const remote = f.tasks.newTask(f.project, 'video', 'shot', 'Submit', []);
    await f.tasks.launchTask(remote, async () => {
        const task = f.tasks.getTask(remote.id);
        task.submissionState = 'submitting';
        task.budgetReservation = { submission: 1, reservedAt: 'now' };
        f.tasks.saveTask(task);
        f.active.get(remote.id)!.abort();
        throw new Error('Connection lost');
    });
    assert.equal(f.tasks.getTask(remote.id).status, 'unknown');
    assert.equal(f.tasks.getTask(remote.id).submissionState, 'unknown');
    assert.equal(f.tasks.getTask(remote.id).budgetReservation?.submission, 1);
    assert.equal(f.counts().released, 0);
    assert.equal(f.counts().settled, 2);
});
test('only confirmed not-started execution releases a reservation and unknown errors keep it', async (t) => {
    const f = await fixture(t);
    for (const error of [new SubmissionNotStartedError('Not started'), new SubmissionUnknownError('Unknown')]) {
        const task = f.tasks.newTask(f.project, 'image', 'asset', 'Submit', []);
        task.submissionState = 'submitting';
        task.budgetReservation = { submission: 1, reservedAt: 'now' };
        f.tasks.saveTask(task);
        await f.tasks.launchTask(task, async () => { throw error; });
        assert.equal(f.tasks.getTask(task.id).status, error instanceof SubmissionUnknownError ? 'unknown' : 'failed');
    }
    assert.equal(f.counts().released, 1);
});
test('a cancelled image result retains remote evidence without adding an asset candidate', async (t) => {
    const f = await fixture(t), task = f.tasks.newTask(f.project, 'image', 'asset', 'Original', []);
    task.status = 'cancelled';
    f.tasks.saveTask(task);
    f.close();
    const result = await f.tasks.completeImage(task, { status: 'completed', remoteId: 'original-remote', filePath: '/fixture/image.png' });
    assert.equal(result.status, 'cancelled');
    assert.equal(result.remoteId, 'original-remote');
    assert.equal(result.remoteResolution, 'completed');
    assert.equal(result.filePath, '/fixture/image.png');
    assert.deepEqual(f.project.assets[0].revisions, []);
});
