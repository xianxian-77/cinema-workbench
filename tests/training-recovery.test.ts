import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleTrainingAction, linkSupplementTraining } from '../src/main/production/handlers/training';
import { createEpisodeRepository } from '../src/main/production/episodes';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import type { NewJob, TrainingJob } from '../src/shared/types';
import { Store } from '../src/main/core/store';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
test('项目研究相同输入复用原任务，失败恢复不重复任务或采样批次，变更输入才另建', async (context) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-training-episodes-'));
    const store = new Store(directory);
    context.after(async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); });
    const jobs = new Map<string, TrainingJob>();
    const calls: string[] = [];
    const project = { id: 'project-1', title: '研究影片', script: '原剧本', styleGoal: '自然光', references: [{ id: 'reference-1', kind: 'url', value: 'https://example.test/film.m3u8', name: '参考影片', confirmed: true, startSeconds: 5, endSeconds: 10 }] } as ProductionProject;
    store.put('project', project.id, project);
    let pending = Promise.resolve();
    const runtime = {
        store,
        getProject: () => project,
        saveProject: (value: ProductionProject) => value,
        timestamp: () => 'now',
        withSubmissionLock<T>(_key: string, operation: () => Promise<T>) {
            const work = pending.then(operation);
            pending = work.then(() => undefined, () => undefined);
            return work;
        },
        options: { core: { call: async (action: string, payload: Record<string, unknown>) => {
                    calls.push(action);
                    if (action === 'jobs.create') {
                        const id = `job-${jobs.size + 1}`;
                        const job = { id, status: 'queued', request: payload as unknown as NewJob } as TrainingJob;
                        jobs.set(id, job);
                        return job;
                    }
                    const job = jobs.get(String(payload.id))!;
                    if (action === 'jobs.resume')
                        job.status = 'queued';
                    return job;
                } } },
    } as unknown as ProductionRuntime;
    const start = () => handleTrainingAction('training.start', { projectId: project.id }, runtime);
    await Promise.all([start(), start()]);
    assert.equal(jobs.size, 1);
    assert.equal(project.trainingJobId, 'job-1');
    assert.equal(project.samplingBatches?.length, 1);
    jobs.get('job-1')!.status = 'failed';
    jobs.get('job-1')!.retry = { attempts: 5, retryAt: '2099-01-01T00:00:00Z', reason: 'network', lastError: 'timeout' };
    await assert.rejects(start(), /达到本轮模型故障恢复上限/);
    assert.equal(calls.filter(action => action === 'jobs.resume').length, 0);
    assert.equal(jobs.size, 1);
    jobs.get('job-1')!.retry = undefined;
    await start();
    assert.equal(calls.filter(action => action === 'jobs.resume').length, 1);
    assert.equal(jobs.size, 1);
    assert.equal(project.samplingBatches?.length, 1);
    project.styleGoal = '雨夜';
    await assert.rejects(start(), /原研究任务仍在执行/);
    jobs.get('job-1')!.status = 'failed';
    await start();
    assert.equal(jobs.size, 2);
    assert.equal(project.trainingJobId, 'job-2');
    assert.equal(project.samplingBatches?.length, 2);
    assert.equal(calls.filter(action => action === 'jobs.create').length, 2);
});
test('增量研究关联当前项目共享进度，运行和失败状态不再指向旧任务，冻结风格不变', async (context) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-supplement-link-'));
    const store = new Store(directory);
    context.after(async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); });
    const project: ProductionProject = { id: 'root', title: '研究项目', aspectRatio: '16:9', brief: '', styleGoal: '', script: '', scriptRevisions: [], assets: [], shots: [], timeline: [], references: [{ id: 'ref', kind: 'url', name: '新增影片', value: 'https://example.test/new.m3u8', confirmed: false, startSeconds: 0 }], referenceFrames: [], analysisCards: [], musicVolume: 0.2, createdAt: 'now', updatedAt: 'now', trainingJobId: 'old-job', skillId: 'style', skillVersion: '1.0.0', skillHash: 'frozen', skillSnapshotPath: 'skills/frozen' };
    store.put('project', project.id, project);
    store.put('project', 'episode-2', { ...project, id: 'episode-2', parentProjectId: project.id, episodeNumber: 2 });
    const repository = createEpisodeRepository({ store, root: directory, normalize: value => value, timestamp: () => 'now', emit() { } });
    const old = { id: 'old-job', status: 'completed', skillId: 'style' } as TrainingJob;
    const supplement = { id: 'supplement', status: 'running', skillId: 'style', request: { supplement: true, baseSkillId: 'style', sources: [{ kind: 'url', value: 'https://example.test/new.m3u8', startSeconds: 0 }] } } as TrainingJob;
    const jobs = new Map([[old.id, old], [supplement.id, supplement]]);
    const runtime = { store, getProject: repository.get, saveProject: repository.save, timestamp: () => 'now', withSubmissionLock: async <T>(_key: string, operation: () => Promise<T>) => operation(), options: { core: { call: async (_action: string, input: {
                    id: string;
                }) => jobs.get(input.id) } } } as unknown as ProductionRuntime;
    await linkSupplementTraining(runtime, 'episode-2', 'style', supplement);
    const updated = runtime.getProject('episode-2');
    assert.equal(updated.trainingJobId, supplement.id);
    assert.equal(store.get<ProductionProject>('project', 'root')!.trainingJobId, supplement.id);
    assert.equal((await runtime.options.core.call('jobs.get', { id: updated.trainingJobId }) as TrainingJob).status, 'running');
    supplement.status = 'failed';
    assert.equal((await runtime.options.core.call('jobs.get', { id: runtime.getProject('root').trainingJobId }) as TrainingJob).status, 'failed');
    assert.deepEqual([updated.skillId, updated.skillVersion, updated.skillHash, updated.skillSnapshotPath], ['style', '1.0.0', 'frozen', 'skills/frozen']);
    assert.equal(updated.references[0].confirmed, false);
    assert.equal(updated.samplingBatches?.length, 1);
    assert.equal(updated.samplingBatches?.[0].status, 'pending');
    await linkSupplementTraining(runtime, 'episode-2', 'style', supplement);
    assert.equal(runtime.getProject('root').samplingBatches?.length, 1);
});
test('增量研究只关联匹配的已绑定或已有研究技能，其他项目和并发更换不会被改写', async (context) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-supplement-target-'));
    const store = new Store(directory);
    context.after(async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); });
    let project = { id: 'project', title: '项目', references: [], trainingJobId: 'old-job' } as unknown as ProductionProject;
    store.put('project', project.id, project);
    const supplement = { id: 'supplement', status: 'queued', skillId: 'style', request: { supplement: true, baseSkillId: 'style', sources: [] } } as unknown as TrainingJob;
    let readJob = async () => ({ id: 'old-job', skillId: 'other-style' });
    const runtime = { store, getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => { project = value; return value; }, timestamp: () => 'now', withSubmissionLock: async <T>(_key: string, operation: () => Promise<T>) => operation(), options: { core: { call: async () => readJob() } } } as unknown as ProductionRuntime;
    await linkSupplementTraining(runtime, project.id, 'style', supplement);
    assert.equal(project.trainingJobId, 'old-job');
    readJob = async () => ({ id: 'old-job', skillId: 'style' });
    await linkSupplementTraining(runtime, project.id, 'style', supplement);
    assert.equal(project.trainingJobId, supplement.id);
    project.trainingJobId = 'old-job';
    readJob = async () => {
        project.trainingJobId = 'concurrent-new-research';
        return { id: 'old-job', skillId: 'style' };
    };
    await linkSupplementTraining(runtime, project.id, 'style', supplement);
    assert.equal(project.trainingJobId, 'concurrent-new-research');
});
