import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { reconcileOrphanedAssistantWaits } from '../src/main/production/assistant-wait-recovery';
import type { Session } from '../src/main/production/assistant-types';
import type { ProductionProject } from '../src/shared/production-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
async function fixture() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-wait-recovery-'));
    const store = new Store(root);
    const project = { id: 'project', title: '暴躁厨房', brief: '', trainingJobId: 'missing-job', assets: [], shots: [], script: '', styleGoal: '', references: [], timeline: [], scriptRevisions: [], musicVolume: .2, aspectRatio: '16:9', createdAt: '', updatedAt: '' } as ProductionProject;
    store.put('project', project.id, project);
    const session = { id: 'session', senderId: 'desktop', ownerId: 'desktop', projectId: project.id, epoch: 1, status: 'paused', goal: '继续', history: [], steps: 0, failures: {}, auditedErrors: [], auditFindings: {}, auditRefusals: 0, dirtyProjects: [], dirtySkills: [], dirtyTrials: [], images: [], uncertain: [], outbox: [], waits: [{ kind: 'job', id: 'missing-job' }], updatedAt: 'old' } as Session;
    store.put('assistant-session', session.id, session);
    const runtime = {
        getProject: (id: string) => id === project.id ? project : undefined,
        timestamp: () => '2026-11-04T00:00:00.000Z',
        options: { core: { call: async () => { throw new Error('找不到任务'); } } },
    } as unknown as ProductionRuntime;
    return { root, store, runtime, close: async () => { store.close(); await fs.rm(root, { recursive: true, force: true }); } };
}
test('startup clears an orphaned background wait without resuming the paused assistant', async () => {
    const f = await fixture();
    try {
        assert.equal(await reconcileOrphanedAssistantWaits(f.store, f.runtime), 1);
        const session = f.store.get<Session>('assistant-session', 'session')!;
        assert.equal(session.status, 'paused');
        assert.equal(session.waits, undefined);
        assert.match(session.history.at(-1)!.text, /missing-job/);
    }
    finally {
        await f.close();
    }
});
test('transient job lookup failures keep the wait and continue blocking', async () => {
    const f = await fixture();
    try {
        const runtime = { ...f.runtime, options: { core: { call: async () => { throw new Error('网络暂时不可用'); } } } } as unknown as ProductionRuntime;
        assert.equal(await reconcileOrphanedAssistantWaits(f.store, runtime), 0);
        assert.deepEqual(f.store.get<Session>('assistant-session', 'session')!.waits, [{ kind: 'job', id: 'missing-job' }]);
    }
    finally {
        await f.close();
    }
});
test('a terminal job wait is consumed even when the assistant remains paused', async () => {
    const f = await fixture();
    try {
        const runtime = { ...f.runtime, options: { core: { call: async () => ({ id: 'missing-job', status: 'stopped' }) } } } as unknown as ProductionRuntime;
        assert.equal(await reconcileOrphanedAssistantWaits(f.store, runtime), 1);
        const session = f.store.get<Session>('assistant-session', 'session')!;
        assert.equal(session.status, 'paused');
        assert.equal(session.waits, undefined);
        assert.match(session.history.at(-1)!.text, /结束或失效/);
    }
    finally {
        await f.close();
    }
});
