import { createMediaExecutionPort } from '../src/main/production/media-execution-host';
import { executeMediaTask } from '../src/main/production/media-task-execution';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { ProductionQueue } from '../src/main/production/queue';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionBatch, ProductionProject, ProductionTask } from '../src/shared/production-types';
import { createFrameAutomation, frameAutomationInput } from '../src/main/production/frame/automation';
import { rememberFrameAutomationController, withFrameAutomationContext } from '../src/main/production/frame/automation-context';
import { taskPauseSources } from '../src/shared/task-pause';
const flush = () => new Promise<void>(resolve => setImmediate(resolve));
async function fixture(context: {
    after(fn: () => Promise<void>): void;
}) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'task-control-')), store = new Store(directory);
    const launches: string[] = [], events: Array<{
        id: string;
        type: string;
    }> = [];
    let serial = 0;
    const runtime = { store, options: { emit() { }, core: {} }, active: new Map(), queryControllers: new Map(), busyProjects: new Set(),
        timestamp: () => new Date().toISOString(), uid: () => String(++serial), isClosed: () => false, closeStoreWhenIdle() { },
        getProject: (id: unknown) => { const project = store.get<ProductionProject>('project', String(id)); assert.ok(project); return project; },
        saveProject: (project: ProductionProject) => { store.put('project', project.id, project); return project; },
        getTask: (id: unknown) => { const task = store.get<ProductionTask>('task', String(id)); assert.ok(task); return task; },
        saveTask: (task: ProductionTask) => { store.put('task', task.id, task); return task; },
        recordTaskEvent: (id: string, type: string) => events.push({ id, type }),
        launchTask: async (task: ProductionTask) => { launches.push(task.id); store.put('task', task.id, { ...task, status: 'running' }); },
    } as unknown as ProductionRuntime;
    const queue = new ProductionQueue(runtime, (task, signal) => executeMediaTask(createMediaExecutionPort(runtime), task, signal));
    runtime.queue = queue;
    const automatic = createFrameAutomation(runtime, async (request) => { throw Error('Unexpected production dispatch: ' + request.action); });
    const project: ProductionProject = { id: 'project', title: 'isolated control fixture', brief: 'fixture', styleGoal: '', script: 'A person stops.', scriptRevisions: [], references: [], assets: [{ id: 'asset', name: 'asset', description: 'asset', prompt: 'asset', kind: 'character', revisions: [] }], shots: [{ id: 'shot', order: 1, title: 'shot', scriptSegment: 'A person stops.', prompt: 'shot', duration: 4, assetIds: ['asset'], stale: false }], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', frame: { version: 1, programs: [] } };
    project.frame!.automation = { id: 'run', status: 'running', stage: 'assets', detail: 'fixture', startedAt: '', updatedAt: '', maxSubmissions: 5, maxRetries: 1, maxModelCalls: 10, submissionBaseline: 2, modelCallBaseline: 3, inputSignature: frameAutomationInput(project), attempts: { 'image:asset': 1 }, taskIds: ['task'] };
    runtime.saveProject(project);
    const task = (patch: Partial<ProductionTask> = {}): ProductionTask => ({ id: 'task', projectId: project.id, targetId: 'asset', kind: 'image', status: 'pending', remoteId: 'original-remote', submissionState: 'submitted', frameAutomationRunId: 'run', prompt: 'fixture', inputRevisionIds: [], createdAt: '', updatedAt: '', ...patch });
    runtime.saveTask(task());
    const batch = (patch: Partial<ProductionBatch> = {}): ProductionBatch => ({ id: 'batch', projectId: project.id, kind: 'image', concurrency: 2, status: 'queued', taskIds: ['task'], createdAt: '', updatedAt: '', ...patch });
    context.after(async () => { queue.close(); await flush(); store.close(); await rm(directory, { recursive: true, force: true }); });
    return { store, runtime, queue, automatic, project, task, batch, launches, events };
}
test('user task pause suspends its FRAME run and survives repeated ticks and restart', async (context) => {
    const f = await fixture(context);
    f.queue.pauseTask('task');
    assert.equal(f.runtime.getProject('project').frame!.automation!.status, 'paused');
    for (let index = 0; index < 4; index++) {
        f.automatic.tick();
        await flush();
    }
    const restarted = createFrameAutomation(f.runtime, async () => { throw Error('No request may be submitted'); });
    restarted.tick();
    await flush();
    assert.deepEqual(taskPauseSources(f.runtime.getTask('task')), ['user']);
    assert.equal(f.runtime.getTask('task').queuePaused, true);
    assert.deepEqual(f.events, [{ id: 'task', type: 'paused' }]);
    assert.deepEqual(f.launches, []);
    await assert.rejects(restarted.action('frame.automation.resume', { projectId: 'project' }), /单独暂停|批次暂停/);
});
test('FRAME resume removes only its own pause and preserves counters and original request', async (context) => {
    const f = await fixture(context), before = f.runtime.getProject('project').frame!.automation!;
    await f.automatic.action('frame.automation.pause', { projectId: 'project' });
    assert.deepEqual(taskPauseSources(f.runtime.getTask('task')), ['frame:run']);
    f.queue.pauseTask('task');
    await assert.rejects(f.automatic.action('frame.automation.resume', { projectId: 'project' }), /单独暂停|批次暂停/);
    assert.deepEqual(taskPauseSources(f.runtime.getTask('task')), ['frame:run', 'user']);
    f.queue.resumeTask('task');
    assert.equal(f.runtime.getTask('task').queuePaused, true);
    await f.automatic.action('frame.automation.resume', { projectId: 'project' });
    await flush();
    const task = f.runtime.getTask('task'), run = f.runtime.getProject('project').frame!.automation!;
    assert.equal(task.queuePaused, false);
    assert.deepEqual(task.pauseSources, []);
    assert.equal(task.remoteId, 'original-remote');
    assert.equal(task.status, 'pending');
    for (const field of ['submissionBaseline', 'modelCallBaseline', 'maxSubmissions', 'maxModelCalls'] as const)
        assert.deepEqual(run[field], before[field]);
    assert.equal(run.attempts['image:asset'], before.attempts['image:asset']);
    assert.equal(run.attempts.prompts, undefined, 'the run waits for the original reference image');
    assert.equal(run.status, 'running');
    assert.deepEqual(f.launches, []);
});
for (const userFirst of [true, false])
    test(`batch resume preserves user pause, user pause ${userFirst ? 'before' : 'after'} batch pause`, async (context) => {
        const f = await fixture(context);
        f.store.put('batch', 'batch', f.batch());
        if (userFirst)
            f.queue.pauseTask('task');
        f.queue.pauseBatch('batch');
        if (!userFirst)
            f.queue.pauseTask('task');
        f.queue.resumeBatch('batch');
        await flush();
        assert.equal(f.runtime.getTask('task').queuePaused, true);
        assert.deepEqual(taskPauseSources(f.runtime.getTask('task')), ['user']);
        assert.equal(f.runtime.getProject('project').frame!.automation!.status, 'paused');
        f.queue.resumeTask('task');
        await f.automatic.action('frame.automation.resume', { projectId: 'project' });
        await flush();
        assert.equal(f.runtime.getTask('task').queuePaused, false);
        assert.equal(f.runtime.getProject('project').frame!.automation!.status, 'running');
        assert.deepEqual(f.launches, []);
    });
test('pausing FRAME automation leaves manual text work running', async (context) => {
    const f=await fixture(context),project=f.runtime.getProject('project');
    project.frame!.promptTaskId='manual-prompt';
    f.runtime.saveProject(project);
    f.store.put('frame-prompt-task','manual-prompt',{id:'manual-prompt',projectId:project.id,status:'running',segments:[]});
    f.store.put('frame-previs-task','manual-white',{id:'manual-white',projectId:project.id,status:'rendering',revision:1,createdAt:''});
    const manualPrompt=new AbortController(),manualPrevis=new AbortController(),manualDirect=new AbortController();
    f.runtime.active.set('manual-prompt',manualPrompt);
    f.runtime.active.set('manual-white',manualPrevis);
    f.runtime.active.set('frame-direct:project',manualDirect);
    await f.automatic.action('frame.automation.pause',{projectId:project.id});
    assert.equal(manualPrompt.signal.aborted,false);
    assert.equal(manualPrevis.signal.aborted,false);
    assert.equal(manualDirect.signal.aborted,false);
    assert.deepEqual(taskPauseSources(f.runtime.getTask('task')),['frame:run']);
    const resumed=f.runtime.getProject(project.id);
    resumed.frame!.automation!.status='running';
    f.runtime.saveProject(resumed);
    const ownDirect=new AbortController();
    withFrameAutomationContext(project.id,()=>rememberFrameAutomationController(project.id,ownDirect),'run');
    f.runtime.active.set('frame-direct:project',ownDirect);
    await f.automatic.action('frame.automation.pause',{projectId:project.id});
    assert.equal(ownDirect.signal.aborted,true);
});
test('restarting a running FRAME run layers its pause over legacy unattributed pauses', async (context) => {
    const f = await fixture(context);
    f.runtime.saveTask(f.task({ queuePaused: true }));
    const recovered = createFrameAutomation(f.runtime, async () => { throw Error('No generation permitted'); });
    assert.deepEqual(taskPauseSources(f.runtime.getTask('task')), ['user', 'frame:run']);
    await assert.rejects(recovered.action('frame.automation.resume', { projectId: 'project' }), /单独暂停|批次暂停/);
    f.queue.resumeTask('task');
    await recovered.action('frame.automation.resume', { projectId: 'project' });
    await flush();
    assert.equal(f.runtime.getTask('task').queuePaused, false);
});
test('explicit FRAME resume recovers only its own tasks after a restart', async (context) => {
    const f = await fixture(context);
    const recovered = createFrameAutomation(f.runtime, async () => { throw Error('No generation permitted'); });
    assert.deepEqual(taskPauseSources(f.runtime.getTask('task')), ['frame:run']);
    await recovered.action('frame.automation.resume', { projectId: 'project' });
    await flush();
    assert.equal(f.runtime.getTask('task').queuePaused, false);
    assert.equal(f.runtime.getTask('task').remoteId, 'original-remote');
    assert.deepEqual(f.launches, []);
});
for (const status of ['paused', 'queued', 'running', 'cancelled', 'completed'] as const)
    test(`an unrelated ${status} batch cannot raise another project's default video concurrency`, async (context) => {
        const f = await fixture(context);
        f.store.put('batch', 'foreign', f.batch({ id: 'foreign', projectId: 'foreign', kind: 'video', concurrency: 3, status, taskIds: [] }));
        for (let index = 0; index < 4; index++)
            f.runtime.saveTask(f.task({ id: 'video-' + index, projectId: 'other', kind: 'video', status: 'queued', submissionState: 'not-submitted', remoteId: undefined, frameAutomationRunId: undefined, inputImagePaths: [] }));
        f.queue.refresh();
        await flush();
        await flush();
        assert.equal(f.launches.length, 2);
    });
test('explicit batch concurrency three is scoped to its members and capped globally', async (context) => {
    const f = await fixture(context);
    f.store.put('batch', 'videos', f.batch({ id: 'videos', kind: 'video', concurrency: 3, taskIds: ['v0', 'v1', 'v2', 'v3'] }));
    for (let index = 0; index < 4; index++)
        f.runtime.saveTask(f.task({ id: 'v' + index, kind: 'video', batchId: 'videos', status: 'queued', submissionState: 'not-submitted', remoteId: undefined, frameAutomationRunId: undefined, inputImagePaths: [] }));
    f.queue.refresh();
    await flush();
    await flush();
    assert.equal(f.launches.length, 3);
    f.runtime.saveTask(f.task({ id: 'foreign-video', projectId: 'foreign', kind: 'video', status: 'queued', submissionState: 'not-submitted', remoteId: undefined, frameAutomationRunId: undefined, inputImagePaths: [] }));
    f.queue.refresh();
    await flush();
    assert.equal(f.launches.length, 3);
});
test('ordinary projects share a fixed global video ceiling while unresolved remote requests retain capacity', async (context) => {
    const f = await fixture(context);
    f.runtime.saveTask(f.task({ id: 'unresolved', kind: 'video', projectId: 'unknown-project', status: 'unknown', submissionState: 'unknown', remoteId: undefined }));
    for (const projectId of ['first', 'second'])
        for (let index = 0; index < 3; index++)
            f.runtime.saveTask(f.task({ id: projectId + index, projectId, kind: 'video', status: 'queued', submissionState: 'not-submitted', remoteId: undefined, frameAutomationRunId: undefined, inputImagePaths: [] }));
    f.queue.refresh();
    await flush();
    await flush();
    assert.equal(f.launches.length, 2);
    const unresolved = f.runtime.getTask('unresolved');
    unresolved.remoteResolution = 'failed';
    unresolved.status = 'failed';
    f.runtime.saveTask(unresolved);
    f.queue.refresh();
    await flush();
    await flush();
    assert.equal(f.launches.length, 3);
    for (const projectId of ['first', 'second'])
        assert.ok(f.launches.filter(id => id.startsWith(projectId)).length <= 2);
});
test('local pause aborts preparation while adding another owner never clears the original owner', async (context) => {
    const f = await fixture(context), controller = new AbortController();
    f.runtime.saveTask(f.task({ status: 'running', remoteId: undefined, submissionState: 'not-submitted' }));
    f.runtime.active.set('task', controller);
    f.queue.pauseTask('task');
    assert.equal(controller.signal.aborted, true);
    f.queue.pauseTask('task', 'frame:run');
    f.queue.resumeTask('task', 'frame:run');
    assert.equal(f.runtime.getTask('task').queuePaused, true);
    assert.deepEqual(taskPauseSources(f.runtime.getTask('task')), ['user']);
    assert.deepEqual(f.launches, []);
});
test('queue capabilities cannot call models or submit adapters directly', () => {
    const verify = (runtime: import('../src/main/production/queue').QueueRuntime) => {
        // @ts-expect-error The scheduler has no model execution capability.
        void runtime.options.core;
        // @ts-expect-error Media submission belongs to the injected task executor.
        void runtime.adapters;
        // @ts-expect-error Scheduler dependencies cannot recursively own their queue.
        void runtime.queue;
    };
    assert.equal(typeof verify, 'function');
});
