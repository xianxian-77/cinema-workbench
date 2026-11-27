import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { migrateManualSubmissionLimits } from '../src/main/production/submission-policy-migration';
import { automationPolicy, freezeAutomation, reserveSubmission } from '../src/main/production/draft-core';
import { createProductionService, type ProductionOptions } from '../src/main/production/service';
import { initialAutomationPolicy } from '../src/renderer/production/AutomationPolicyFields';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { AutomationPolicy, ProductionProject, ProductionState, ProductionTask } from '../src/shared/production-types';
const at = '2026-10-31T00:00:00Z';
const manual = (maxSubmissions: number): AutomationPolicy => ({ mode: 'manual', maxSubmissions, maxRetries: 0 });
function project(id: string, policy?: AutomationPolicy): ProductionProject {
    return { id, title: id, brief: '', styleGoal: '', script: '', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: .2, createdAt: at, updatedAt: at, automationPolicy: policy };
}
function task(id: string, project: ProductionProject): ProductionTask {
    const task: ProductionTask = { id, projectId: project.id, kind: 'image', targetId: 'asset', status: 'queued', submissionState: 'not-submitted', queuePaused: true, prompt: '原有提示词', inputRevisionIds: [], createdAt: at, updatedAt: at };
    freezeAutomation(project, task);
    return task;
}
test('默认生成上限为500，显式额度可提高且拒绝越界或低于1的值', () => {
    assert.equal(automationPolicy(undefined).maxSubmissions, 500);
    assert.equal(initialAutomationPolicy.maxSubmissions, 500);
    assert.equal(automationPolicy(manual(501)).maxSubmissions, 501);
    assert.throws(() => automationPolicy(manual(1000001)), /1–1000000/);
    assert.throws(() => automationPolicy(manual(0)), /1–1000000/);
    assert.equal(automationPolicy(manual(5)).maxSubmissions, 5);
});
test('旧手动20额度迁移后可预留第21次，累计次数和500上限仍有效', async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-limit-migration-'));
    const store = new Store(directory);
    t.after(async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); });
    const previous = project('old', manual(20));
    store.put('project', previous.id, previous);
    store.put('submission-ledger', previous.id, { count: 20 });
    migrateManualSubmissionLimits(store, at);
    const current = store.get<ProductionProject>('project', previous.id)!;
    assert.equal(current.automationPolicy?.maxSubmissions, 500);
    assert.equal(store.get<{
        count: number;
    }>('submission-ledger', previous.id)?.count, 20);
    const next = task('next', current);
    next.queuePaused = false;
    next.status = 'running';
    store.put('task', next.id, next);
    const runtime = { store, timestamp: () => at, getProject: (id: string) => store.get<ProductionProject>('project', id)!, getTask: (id: string) => store.get<ProductionTask>('task', id)! } as unknown as ProductionRuntime;
    reserveSubmission(runtime, next.id);
    assert.equal(store.get<{
        count: number;
    }>('submission-ledger', previous.id)?.count, 21);
    assert.equal(store.get<ProductionTask>('task', next.id)?.budgetReservation?.submission, 21);
    store.put('submission-ledger', previous.id, { count: 500 });
    const beyond = task('beyond', current);
    beyond.queuePaused = false;
    store.put('task', beyond.id, beyond);
    assert.throws(() => reserveSubmission(runtime, beyond.id), /提交上限 500 次/);
    assert.equal(store.get<{
        count: number;
    }>('submission-ledger', previous.id)?.count, 500);
});
test('迁移保留自定义与自动模式，只同步未提交排队策略且不恢复任务', async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-limit-preserve-'));
    const store = new Store(directory);
    t.after(async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); });
    const old = project('old', manual(20));
    for (const value of [old, project('unset'), project('low', manual(5)), project('custom', manual(100)), project('auto', { mode: 'draft-auto', maxSubmissions: 20, maxRetries: 1 })])
        store.put('project', value.id, value);
    const queued = task('queued', old), completed = { ...task('completed', old), status: 'completed' as const, submissionState: 'submitted' as const, budgetReservation: { submission: 2, reservedAt: at } };
    queued.queuePaused = false;
    queued.pauseSources = [];
    const unknown = { ...task('unknown', old), status: 'unknown' as const, submissionState: 'unknown' as const };
    for (const value of [queued, completed, unknown])
        store.put('task', value.id, value);
    migrateManualSubmissionLimits(store, at);
    assert.equal(store.get<ProductionProject>('project', 'unset')?.automationPolicy?.maxSubmissions, 500);
    for (const [id, max] of [['low', 5], ['custom', 100], ['auto', 20]] as const)
        assert.equal(store.get<ProductionProject>('project', id)?.automationPolicy?.maxSubmissions, max);
    const migrated = store.get<ProductionTask>('task', 'queued')!;
    assert.equal(migrated.status, 'queued');
    assert.equal(migrated.queuePaused, true);
    assert.deepEqual(migrated.pauseSources, ['recovery']);
    assert.equal(migrated.submissionState, 'not-submitted');
    assert.equal(migrated.automation?.policy.maxSubmissions, 500);
    assert.deepEqual(store.get('task', 'completed'), JSON.parse(JSON.stringify(completed)));
    assert.deepEqual(store.get('task', 'unknown'), JSON.parse(JSON.stringify(unknown)));
    const changed = store.get<ProductionProject>('project', 'old')!;
    changed.automationPolicy = manual(20);
    store.put('project', 'old', changed);
    migrateManualSubmissionLimits(store, 'later');
    assert.equal(store.get<ProductionProject>('project', 'old')?.automationPolicy?.maxSubmissions, 20, '完成一次迁移后尊重用户明确设回20');
});
test('应用加载持久迁移历史默认，FRAME与普通新项目均默认500', async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-limit-host-'));
    const seed = new Store(path.join(directory, 'production'));
    const old = project('old', manual(20));
    const queued = task('old-queued', old);
    queued.queuePaused = false;
    queued.inputImagePaths = [];
    seed.put('project', 'old', old);
    seed.put('task', queued.id, queued);
    seed.put('submission-ledger', 'old', { count: 20 });
    seed.put('project', 'small', project('small', manual(4)));
    seed.close();
    let calls = 0, imageCalls = 0;
    const options: ProductionOptions = { dataDir: directory, ffmpeg: '/unused', ffprobe: '/unused', emit() { }, imageSecrets: { get: async () => undefined, set: async () => { } }, wechatSecrets: { get: async () => undefined, set: async () => { } }, core: { call: async () => ({ jobs: [], skills: [] }), runProduction: async () => { calls++; throw new Error('No model call expected'); } },
        adapters: { imageGenerate: async () => { imageCalls++; throw new Error('Must not resume queued generation'); }, videoSubmit: async () => ({ status: 'pending', remoteId: 'unused' }), videoQuery: async () => ({ status: 'pending', remoteId: 'unused' }), videoProbe: async () => ({ ready: false, detail: '' }), videoLogin: async () => ({ detail: '' }), videoLoginCheck: async () => ({ connected: false, detail: '' }) },
        createWechat: () => ({ login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }), checkLogin: async () => ({ connected: false, detail: '' }), start() { }, stop() { }, status: () => ({ connected: false, detail: '' }) }) };
    const service = await createProductionService(options);
    t.after(async () => { service.close(); await fs.rm(directory, { recursive: true, force: true }); });
    const state = await service.dispatch({ action: 'state' }) as ProductionState;
    assert.equal(state.projects.find(value => value.id === 'old')?.automationPolicy?.maxSubmissions, 500);
    assert.equal(state.projects.find(value => value.id === 'small')?.automationPolicy?.maxSubmissions, 4);
    assert.equal(state.tasks.find(value => value.id === 'old-queued')?.queuePaused, true);
    for (const workflow of [undefined, 'frame-v1']) {
        const fresh = await service.dispatch({ action: 'projects.create', payload: { title: '新项目', workflow } }) as ProductionProject;
        assert.equal(fresh.automationPolicy?.maxSubmissions, 500);
    }
    await service.dispatch({ action: 'frame.enable', payload: { projectId: 'small' } });
    const reloaded = await service.dispatch({ action: 'state' }) as ProductionState;
    assert.equal(reloaded.projects.find(value => value.id === 'small')?.automationPolicy?.maxSubmissions, 4, '启用新版流程同样保留已有明确低限额');
    assert.equal(calls, 0);
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(imageCalls, 0, '应用启动不能因迁移上限而自动提交旧排队任务');
    const persisted = new Store(path.join(directory, 'production'));
    assert.equal(persisted.get<ProductionProject>('project', 'old')?.automationPolicy?.maxSubmissions, 500);
    assert.equal(persisted.get<{
        count: number;
    }>('submission-ledger', 'old')?.count, 20);
    persisted.close();
});
