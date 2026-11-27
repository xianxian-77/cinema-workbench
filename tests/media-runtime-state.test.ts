import { frameProgramInputSignature, frameSegmentSignature } from '../src/main/production/frame/state';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { Store } from '../src/main/core/store';
import { createProductionService, type ProductionOptions } from '../src/main/production/service';
import { SubmissionRejectedError, SubmissionNotStartedError, SubmissionUnknownError, createProductionAdapters } from '../src/main/production/adapters';
import { backfillFrameSubmissions } from '../src/main/production/frame-submission-migration';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ImageGenerationInput, ProductionProject, ProductionTask, VideoSubmissionInput } from '../src/shared/production-types';
type Request = {
    prompt: string;
    images: string[];
    output: string;
};
test('查询原远端任务可修复坏文件或恢复已停止的视频，不另行提交或自动采用', async t => {
    const f = await fixture(t, {ffmpeg:path.resolve('resources/runtime/bin/ffmpeg'),ffprobe:path.resolve('resources/runtime/bin/ffprobe')});
    const {project} = await prepare(f,'frame-video',false);
    const root = f.service.projectRoot(project.id), movie = path.join(root,'source.mp4');
    await promisify(execFile)(f.options.ffmpeg,['-v','error','-f','lavfi','-i','color=c=red:s=90x160:r=10:d=10','-c:v','libx264','-pix_fmt','yuv420p',movie]);
    const queries:string[]=[];
    f.setVideoQuery(async(remoteId,directory)=>{
        queries.push(remoteId);
        if(remoteId==='original-failed'&&queries.length===1)throw Error('fixture disconnected');
        if(remoteId==='original-failed'&&queries.length===2)return {status:'pending',remoteId,error:'即梦已完成，视频文件尚未下载'};
        const output=path.join(directory,'outputs','result.mp4');
        await fs.mkdir(path.dirname(output),{recursive:true});
        await fs.copyFile(movie,output);
        return {status:'completed',remoteId,filePath:output};
    });
    const current=f.store.get<ProductionProject>('project',project.id)!;
    const program=current.frame!.programs[0];
    const signature=frameSegmentSignature(current,program,program.segments[0]);
    for(const status of ['failed','cancelled'] as const){
        const id=`original-${status}`, invalid=path.join(root,'generations',id,'outputs','result.mp4');
        await fs.mkdir(path.dirname(invalid),{recursive:true});await fs.writeFile(invalid,'broken old video');
        f.store.put('task',id,{id,kind:'video',status,targetType:'segment',targetId:'segment',projectId:project.id,prompt:'原请求',inputRevisionIds:[],createdAt:'',updatedAt:'',sourceDuration:10,sourceAspectRatio:'9:16',sourceRequiresAudio:false,remoteId:id,submissionState:'submitted',remoteResolution:status==='failed'?'completed':undefined,error:'生成结果未通过媒体验收',filePath:invalid,frame:{programId:program.id,segmentId:'segment',inputSignature:signature}});
        if(status==='failed'){
            await assert.rejects(f.call('tasks.query',{id}),/fixture disconnected/);
            const interrupted=f.store.get<ProductionTask>('task',id)!;
            assert.match(interrupted.error??'',/查询原视频任务失败.*fixture disconnected/);
            assert.equal(interrupted.remoteId,id);
            assert.equal(interrupted.status,'failed');
            assert.equal(interrupted.remoteResolution,'completed');
            const waiting=await f.call<ProductionTask>('tasks.query',{id});
            assert.equal(waiting.status,'failed');
            assert.equal(waiting.remoteResolution,'completed');
            assert.equal(waiting.filePath,invalid);
            assert.match(waiting.error??'',/视频文件尚未下载/);
            assert.equal(f.store.get<ProductionTask>('task',id)?.error,waiting.error);
        }
        const recovered=await f.call<ProductionTask>('tasks.query',{id});
        assert.equal(recovered.status,'completed',recovered.error);
        assert.equal(recovered.remoteResolution,'completed');
        assert.notEqual(recovered.filePath,invalid);
        assert.ok(recovered.mediaValidation?.hash);
        assert.equal(await fs.readFile(invalid,'utf8'),'broken old video');
        assert.equal(f.store.get<ProductionProject>('project',project.id)!.frame!.programs[0].segments[0].adoptedTaskId,undefined);
    }
    await f.call('frame.video.adopt',{projectId:project.id,segmentId:'segment',taskId:'original-cancelled'});
    assert.equal(f.store.get<ProductionProject>('project',project.id)!.frame!.programs[0].segments[0].adoptedTaskId,'original-cancelled');
    assert.deepEqual(queries,['original-failed','original-failed','original-failed','original-cancelled']);
    assert.equal(f.videos.length,0);
    assert.equal(f.ledger(project.id),0);
});
async function eventually<T>(read: () => T, ready: (value: T) => boolean): Promise<T> {
    for (let attempt = 0; attempt < 500; attempt++) {
        const value = read();
        if (ready(value))
            return value;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('媒体任务未到达预期状态');
}
type Entry = 'image' | 'legacy-video' | 'frame-video';
async function prepare(f: Awaited<ReturnType<typeof fixture>>, entry: Entry, bound = true) {
    const project = await f.create(entry, { single: true, bound, legacy: entry === 'legacy-video' });
    if (entry === 'frame-video')
        f.frameVideo(project.id);
    const action = entry === 'image' ? 'frame.asset.generate' : entry === 'legacy-video' ? 'videos.generate' : 'frame.video.generate';
    const payload = { projectId: project.id, assetId: 'target', shotId: 'shot', segmentId: 'segment' };
    return { project, action, payload };
}
const paused = (f: Awaited<ReturnType<typeof fixture>>, id: string) => eventually(() => f.store.get<ProductionTask>('task', id)!, task => task.status === 'queued' && task.queuePaused === true);
async function compiling(f: Awaited<ReturnType<typeof fixture>>, id: string, count: number) {
    const current = await eventually(() => ({ count: f.requests.length, task: f.store.get<ProductionTask>('task', id)! }), value => value.count === count || ['failed', 'cancelled', 'unknown'].includes(value.task.status));
    assert.equal(current.count, count, current.task.error);
}
test('real adapters distinguish local validation from requests that may already have submitted', async (t) => {
    const f = await fixture(t), cli = path.join(f.directory, 'fixture-dreamina');
    await fs.writeFile(cli, '#!/bin/sh\nprintf \'seedance2.5 --video\\n\'\n');
    await fs.chmod(cli, 0o755);
    const adapters = createProductionAdapters({ dataDir: f.directory, dreamina: cli, getSettings: () => ({ image: { baseUrl: 'https://fixture.test/v1', model: 'image', quality: 'auto', size: 'auto', hasKey: true }, video: { cliPath: cli, model: 'seedance2.5', resolution: 'invalid', ratio: '16:9' }, wechat: { enabled: false, baseUrl: '', connected: false }, movieSearchUrl: '' }), getImageKey: async () => 'fixture-key' });
    await assert.rejects(adapters.imageGenerate({ prompt: 'fixture', references: [path.join(f.directory, 'missing.png')], outputDir: f.directory }), SubmissionNotStartedError);
    await assert.rejects(adapters.videoSubmit({ prompt: 'fixture', images: [], duration: 10, outputDir: f.directory }), SubmissionNotStartedError);
});
test('upload merges its own revision without reverting simultaneous script edits', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'image', false), original = fs.copyFile;
    let release!: () => void, started!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { started = resolve; });
    fs.copyFile = (async (...args: Parameters<typeof fs.copyFile>) => { if (String(args[1]).includes('/uploads/')) {
        started();
        await blocked;
    } return original(...args); }) as typeof fs.copyFile;
    t.after(() => { fs.copyFile = original; release(); });
    const upload = f.call('assets.upload', { projectId: p.project.id, assetId: 'target', path: p.project.reference });
    await reached;
    const changed = f.store.get<ProductionProject>('project', p.project.id)!;
    changed.script = '同时保存的新剧本';
    f.store.put('project', changed.id, changed);
    release();
    await upload;
    const saved = f.store.get<ProductionProject>('project', changed.id)!;
    assert.equal(saved.script, changed.script);
    assert.equal(saved.assets[1].revisions.length, 1);
});
for (const conflict of ['asset', 'archive'] as const)
    test(`upload refuses a concurrent ${conflict} change without replacing it`, async (t) => {
        const f = await fixture(t), p = await prepare(f, 'image', false), original = fs.copyFile;
        let release!: () => void, started!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { started = resolve; });
        fs.copyFile = (async (...args: Parameters<typeof fs.copyFile>) => { if (String(args[1]).includes('/uploads/')) {
            started();
            await blocked;
        } return original(...args); }) as typeof fs.copyFile;
        t.after(() => { fs.copyFile = original; release(); });
        const upload = f.call('assets.upload', { projectId: p.project.id, assetId: 'target', path: p.project.reference });
        await reached;
        const changed = f.store.get<ProductionProject>('project', p.project.id)!;
        if (conflict === 'asset')
            changed.assets[1].prompt = '同时保存的新提示词';
        else
            changed.archivedAt = 'now';
        f.store.put('project', changed.id, changed);
        const rejected = assert.rejects(upload, /期间资产已变化|回收站/);
        release();
        await rejected;
        assert.deepEqual(f.store.get<ProductionProject>('project', changed.id), changed);
    });
test('legacy batch images use the legacy image generator', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'legacy-video', false);
    const batch = await f.call<{
        taskIds: string[];
        rejected: unknown[];
    }>('tasks.batch', { projectId: p.project.id, kind: 'image', targetIds: ['target'] });
    assert.deepEqual(batch.rejected, []);
    assert.equal(batch.taskIds.length, 1);
    assert.equal((await f.settled(batch.taskIds[0])).status, 'completed');
    assert.equal(f.images.length, 1);
    assert.equal(f.videos.length, 0);
});
test('retry rejects a foreign project, wrong kind or cancelled batch before creating a task', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'legacy-video', false);
    f.options.adapters!.videoSubmit = async () => { throw new SubmissionNotStartedError('fixture preflight'); };
    const task = await f.call<ProductionTask>(p.action, p.payload);
    await f.settled(task.id);
    const before = f.store.list<ProductionTask>('task').length;
    for (const batch of [
        { id: 'foreign', projectId: 'another-project', kind: 'video', status: 'queued' },
        { id: 'wrong-kind', projectId: p.project.id, kind: 'image', status: 'queued' },
        { id: 'cancelled', projectId: p.project.id, kind: 'video', status: 'cancelled' },
    ]) {
        f.store.put('batch', batch.id, { ...batch, taskIds: [], concurrency: 2, createdAt: '', updatedAt: '' });
        await assert.rejects(f.call('tasks.retry', { id: task.id, batchId: batch.id }), /批次不属于/);
        assert.equal(f.store.list<ProductionTask>('task').length, before);
        assert.equal(f.ledger(p.project.id), 0);
    }
});
test('retry rechecks batch cancellation after preparing inputs and registers accepted batch membership', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'legacy-video', false);
    f.options.adapters!.videoSubmit = async () => { throw new SubmissionNotStartedError('fixture preflight'); };
    const task = await f.call<ProductionTask>(p.action, p.payload);
    await f.settled(task.id);
    const batch = { id: 'retry-batch', projectId: p.project.id, kind: 'video', status: 'paused', taskIds: [], concurrency: 2, createdAt: '', updatedAt: '' };
    f.store.put('batch', batch.id, batch);
    const original = fs.realpath;
    let release!: () => void, started!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { started = resolve; });
    fs.realpath = (async (...args: Parameters<typeof fs.realpath>) => { if (String(args[0]) === task.inputImagePaths![0]) {
        started();
        await blocked;
    } return original(...args); }) as typeof fs.realpath;
    t.after(() => { fs.realpath = original; release(); });
    const before = f.store.list<ProductionTask>('task').length;
    const retry = f.call('tasks.retry', { id: task.id, batchId: batch.id });
    await reached;
    await f.call('batches.cancel', { id: batch.id });
    const rejected = assert.rejects(retry, /批次不属于/);
    release();
    await rejected;
    assert.equal(f.store.list<ProductionTask>('task').length, before);
    fs.realpath = original;
    f.store.put('batch', batch.id, batch);
    const accepted = await f.call<ProductionTask>('tasks.retry', { id: task.id, batchId: batch.id });
    assert.ok(f.store.get<{
        taskIds: string[];
    }>('batch', batch.id)!.taskIds.includes(accepted.id));
    await f.call('batches.cancel', { id: batch.id });
    assert.equal(f.store.get<ProductionTask>('task', accepted.id)!.status, 'cancelled');
    assert.equal(f.ledger(p.project.id), 0);
});
test('FRAME first submissions respect the persistent video queue limit', async (t) => {
    const f = await fixture(t), first = await prepare(f, 'frame-video', false), second = await prepare(f, 'frame-video', false), third = await prepare(f, 'frame-video', false), fourth = await prepare(f, 'frame-video', false);
    const one = await f.call<ProductionTask>(first.action, first.payload);
    await f.settled(one.id);
    const two = await f.call<ProductionTask>(second.action, second.payload);
    await f.settled(two.id);
    const three = await f.call<ProductionTask>(third.action, third.payload);
    await f.settled(three.id);
    const four = await f.call<ProductionTask>(fourth.action, fourth.payload);
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(f.videos.length, 3);
    assert.equal(f.store.get<ProductionTask>('task', four.id)!.status, 'queued');
    assert.equal(f.ledger(fourth.project.id), 0);
});
test('cancellation of a reserved task keeps unresolved budget and cannot be retried', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'legacy-video', false);
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    f.options.adapters!.videoSubmit = async () => { await blocked; throw new SubmissionNotStartedError('late local failure'); };
    const task = await f.call<ProductionTask>(p.action, p.payload);
    await eventually(() => f.ledger(p.project.id), count => count === 1);
    await f.call('tasks.cancel', { id: task.id });
    release();
    await new Promise(resolve => setImmediate(resolve));
    const cancelled = f.store.get<ProductionTask>('task', task.id)!;
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(f.ledger(p.project.id), 1);
    assert.ok(cancelled.budgetReservation);
    await assert.rejects(f.call('tasks.retry', { id: task.id }), /远端执行|核对/);
});
for (const entry of ['image', 'legacy-video', 'frame-video'] as const)
    test(`${entry} proven local preflight failure refunds only its unused reservation`, async (t) => {
        const f = await fixture(t), p = await prepare(f, entry, false);
        const fail = async () => { throw new SubmissionNotStartedError('fixture local validation'); };
        if (entry === 'image')
            f.options.adapters!.imageGenerate = fail;
        else
            f.options.adapters!.videoSubmit = fail;
        const first = await f.call<ProductionTask>(p.action, p.payload), failed = await f.settled(first.id);
        assert.equal(failed.status, 'failed');
        assert.equal(f.ledger(p.project.id), 0);
        assert.equal(failed.budgetReservation, undefined);
        assert.equal(failed.remoteResolution, 'not-submitted');
        if (entry === 'image')
            f.options.adapters!.imageGenerate = async () => { throw new SubmissionUnknownError('result unknown'); };
        else
            f.options.adapters!.videoSubmit = async () => { throw new SubmissionUnknownError('result unknown'); };
        const second = await f.call<ProductionTask>(p.action, p.payload), unknown = await f.settled(second.id);
        assert.equal(unknown.status, 'unknown');
        assert.equal(f.ledger(p.project.id), 1);
        assert.ok(unknown.budgetReservation);
        if (entry === 'frame-video' || entry === 'image')
            assert.equal((await f.call<ProductionTask>(p.action, p.payload)).id, second.id);
        else
            await assert.rejects(f.call(p.action, p.payload), /提交状态不明/);
    });
test('FRAME实际提交计入第500次，再次生成被额度拦截且不重复预留', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'frame-video', false);
    f.store.put('submission-ledger', p.project.id, { count: 499 });
    f.options.adapters!.videoSubmit = async (input) => { f.videos.push(input); return { status: 'failed', remoteId: 'rejected-remote', error: 'fixture remote failed' }; };
    const first = await f.call<ProductionTask>(p.action, p.payload), failed = await f.settled(first.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.submissionState, 'submitted');
    assert.equal(failed.budgetReservation?.submission, 500);
    assert.equal(f.ledger(p.project.id), 500);
    const second = await f.call<ProductionTask>(p.action, p.payload), limited = await f.settled(second.id);
    assert.equal(limited.status, 'failed');
    assert.match(limited.error!, /提交上限 500/);
    assert.equal(limited.budgetReservation, undefined);
    assert.equal(f.videos.length, 1);
    assert.equal(f.ledger(p.project.id), 500);
});
test('FRAME明确自定义低额度同样生效，额度已满时不发送视频', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'frame-video', false);
    const project = f.store.get<ProductionProject>('project', p.project.id)!;
    project.automationPolicy = { mode: 'manual', maxSubmissions: 2, maxRetries: 1 };
    f.store.put('project', project.id, project);
    f.store.put('submission-ledger', project.id, { count: 2 });
    const task = await f.call<ProductionTask>(p.action, p.payload), done = await f.settled(task.id);
    assert.equal(done.status, 'failed');
    assert.match(done.error!, /提交上限 2/);
    assert.equal(f.videos.length, 0);
    assert.equal(f.ledger(project.id), 2);
});
for (const entry of ['image', 'legacy-video'] as const)
    for (const immediate of [false, true])
        test(`${entry}文件准备期间暂停${immediate ? '并立即继续' : '后再继续'}不会卡在running`, async (t) => {
            const f = await fixture(t), p = await prepare(f, entry);
            const original = fs.mkdir;
            let release!: () => void, started!: () => void;
            const blocked = new Promise<void>(resolve => { release = resolve; });
            const reached = new Promise<void>(resolve => { started = resolve; });
            const generations = path.join(f.service.projectRoot(p.project.id), 'generations');
            fs.mkdir = (async (...args: Parameters<typeof fs.mkdir>) => {
                if (path.dirname(String(args[0])) === generations) {
                    started();
                    await blocked;
                }
                return original(...args);
            }) as typeof fs.mkdir;
            t.after(() => { fs.mkdir = original; release(); });
            const created = await f.call<ProductionTask>(p.action, p.payload);
            await reached;
            await f.call('tasks.pause', { id: created.id });
            if (immediate)
                await f.call('tasks.resume', { id: created.id });
            release();
            if (!immediate) {
                const waiting = await paused(f, created.id);
                assert.equal(waiting.submissionState, 'not-submitted');
                assert.equal(waiting.budgetReservation, undefined);
                assert.equal(f.requests.length, 0);
                assert.equal(f.images.length + f.videos.length, 0);
                await f.call('tasks.resume', { id: created.id });
            }
            const done = await f.settled(created.id);
            assert.equal(done.status, entry === 'image' ? 'completed' : 'pending', done.error);
            assert.equal(f.requests.length, 1);
            assert.equal(f.images.length + f.videos.length, 1);
            assert.equal(f.ledger(p.project.id), 1);
        });
for (const entry of ['image', 'legacy-video'] as const)
    test(`${entry}编译时暂停保留未提交状态，继续重新编译并只提交一次`, async (t) => {
        const f = await fixture(t), p = await prepare(f, entry);
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        f.setCompile(async (request) => { await blocked; return JSON.stringify({ prompt: request.output + (request.images.length > 1 ? ' @图片2 仅用于前段尾帧接续。' : '') }); });
        const created = await f.call<ProductionTask>(p.action, p.payload);
        await compiling(f, created.id, 1);
        await f.call('tasks.pause', { id: created.id });
        release();
        const waiting = await paused(f, created.id);
        assert.equal(waiting.submissionState, 'not-submitted');
        assert.equal(waiting.budgetReservation, undefined);
        assert.equal(f.ledger(p.project.id), 0);
        assert.equal(f.images.length + f.videos.length, 0);
        f.setCompile(undefined);
        await f.call('tasks.resume', { id: created.id });
        const done = await f.settled(created.id);
        assert.equal(done.status, entry === 'image' ? 'completed' : 'pending', done.error);
        assert.equal(f.requests.length, 2);
        assert.equal(f.images.length + f.videos.length, 1);
        assert.equal(f.ledger(p.project.id), 1);
        assert.ok(done.prompt.includes(f.requests[1].output));
        assert.ok(!done.prompt.includes(f.requests[0].output));
    });
for (const entry of ['image'] as const)
    test(`${entry}暂停后立即继续，忽略abort的旧模型晚回不会覆盖新执行或重复提交`, async (t) => {
        const f = await fixture(t), p = await prepare(f, entry);
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        let first = true;
        f.setCompile(async (request) => { if (first) {
            first = false;
            await blocked;
        } return JSON.stringify({ prompt: request.output + (request.images.length > 1 ? ' @图片2 仅用于前段尾帧接续。' : '') }); });
        const created = await f.call<ProductionTask>(p.action, p.payload);
        await compiling(f, created.id, 1);
        await f.call('tasks.pause', { id: created.id });
        await f.call('tasks.resume', { id: created.id });
        await new Promise(resolve => setTimeout(resolve, 15));
        assert.equal(f.requests.length, 1, '旧worker退出前不能并发启动同一任务');
        release();
        const done = await f.settled(created.id);
        assert.equal(done.status, entry === 'image' ? 'completed' : 'pending', done.error);
        assert.equal(f.requests.length, 2);
        assert.equal(f.images.length + f.videos.length, 1);
        assert.equal(f.ledger(p.project.id), 1);
        assert.ok(done.prompt.includes(f.requests[1].output));
        assert.ok(!done.prompt.includes(f.requests[0].output));
    });
for (const entry of ['image', 'legacy-video'] as const)
    test(`${entry}本地准备中断重启后保持暂停，不误判unknown也不自动重放`, async (t) => {
        const f = await fixture(t), p = await prepare(f, entry);
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        f.setCompile(async (request) => { await blocked; return JSON.stringify({ prompt: request.output + (request.images.length > 1 ? ' @图片2 仅用于前段尾帧接续。' : '') }); });
        const created = await f.call<ProductionTask>(p.action, p.payload);
        await eventually(() => f.requests.length, count => count === 1);
        const durable = f.store.get<ProductionTask>('task', created.id)!;
        assert.equal(durable.status, 'running');
        assert.equal(durable.submissionState, 'not-submitted');
        assert.equal(durable.budgetReservation, undefined);
        f.service.close();
        release();
        await paused(f, created.id);
        // Recreate the exact durable snapshot left by a hard process exit during local preparation.
        f.store.put('task', created.id, durable);
        f.setCompile(undefined);
        const restarted = await createProductionService(f.options);
        try {
            const waiting = await paused(f, created.id);
            assert.equal(waiting.submissionState, 'not-submitted');
            assert.equal(f.ledger(p.project.id), 0);
            await new Promise(resolve => setTimeout(resolve, 20));
            assert.equal(f.requests.length, 1);
            assert.equal(f.images.length + f.videos.length, 0);
            await restarted.dispatch({ action: 'tasks.resume', payload: { id: created.id } });
            const done = await f.settled(created.id);
            assert.equal(done.status, entry === 'image' ? 'completed' : 'pending', done.error);
            assert.equal(f.requests.length, 2);
            assert.equal(f.images.length + f.videos.length, 1);
            assert.equal(f.ledger(p.project.id), 1);
        }
        finally {
            restarted.close();
        }
    });
test('FRAME direct video keeps its saved prompt when the project Skill changes', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'frame-video');
    const task = await f.call<ProductionTask>(p.action, p.payload), done = await f.settled(task.id);
    assert.equal(done.status, 'pending', done.error);
    assert.equal(f.requests.length, 0);
    assert.match(done.prompt, /视频基础提示词/);
    assert.doesNotMatch(done.prompt, /主文件末尾/);
    await f.bind(p.project.id, '当前新Skill');
    assert.equal((await f.settled(task.id)).prompt, done.prompt);
    assert.equal(f.videos.length, 1);
    assert.equal(f.ledger(p.project.id), 1);
});
test('a burst of 32 identical FRAME video requests produces one submission and one reservation', async t => {
    const f=await fixture(t),p=await prepare(f,'frame-video',false);
    const submit=()=>f.call<ProductionTask>(p.action,p.payload);
    const burst=await Promise.allSettled(Array.from({length:32},submit));
    const accepted=burst.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);
    assert.ok(accepted.length>0);
    const id=accepted[0].id;
    assert.ok(accepted.every(task=>task.id===id));
    for(const result of burst)if(result.status==='rejected')assert.match(String(result.reason),/同一对象正在创建生成任务/);
    assert.equal((await f.settled(id)).status,'pending');
    assert.equal((await submit()).id,id);
    assert.equal(f.store.list<ProductionTask>('task').filter(task=>task.projectId===p.project.id&&task.kind==='video').length,1);
    assert.equal(f.videos.length,1);
    assert.equal(f.ledger(p.project.id),1);
});
test('图片暂停后更换Skill，继续读取当前规则且保留原基础输入', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'image');
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    f.setCompile(async (request) => { await blocked; return JSON.stringify({ prompt: request.output + (request.images.length > 1 ? ' @图片2 仅用于前段尾帧接续。' : '') }); });
    const task = await f.call<ProductionTask>(p.action, p.payload);
    await eventually(() => f.requests.length, count => count === 1);
    await f.call('tasks.pause', { id: task.id });
    release();
    await paused(f, task.id);
    await f.bind(p.project.id, '新版规则');
    f.setCompile(undefined);
    await f.call('tasks.resume', { id: task.id });
    assert.equal((await f.settled(task.id)).status, 'completed');
    assert.ok(f.requests[1].prompt.includes('主文件末尾_新版规则'));
    assert.ok(!f.requests[1].prompt.includes('主文件末尾_image'));
    assert.ok(f.requests[1].prompt.includes('原始制作提示词_image'));
    assert.equal(f.ledger(p.project.id), 1);
});
for (const knownRemote of [false, true])
    test(`FRAME提交后重启${knownRemote ? '继续原任务查询' : '保留结果不明'}，不能重新扣额度或重放`, async (t) => {
        const f = await fixture(t), p = await prepare(f, 'frame-video', false), created = await f.call<ProductionTask>(p.action, p.payload);
        const submitted = await f.settled(created.id);
        assert.equal(f.ledger(p.project.id), 1);
        f.service.close();
        await new Promise(resolve => setTimeout(resolve, 15));
        const durable = { ...submitted, status: 'running' as const, submissionState: 'submitting' as const };
        if (!knownRemote)
            delete durable.remoteId;
        f.store.put('task', created.id, durable);
        const restarted = await createProductionService(f.options);
        try {
            const recovered = f.store.get<ProductionTask>('task', created.id)!;
            assert.equal(recovered.status, knownRemote ? 'pending' : 'unknown');
            const same = await restarted.dispatch({ action: p.action, payload: p.payload }) as ProductionTask;
            assert.equal(same.id, created.id);
            assert.equal(f.videos.length, 1);
            assert.equal(f.ledger(p.project.id), 1);
            assert.equal(recovered.budgetReservation?.submission, 1);
        }
        finally {
            restarted.close();
        }
    });
test('远端已接收的视频暂停/继续只控制查询，不重新编译、提交或扣额度', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'frame-video'), task = await f.call<ProductionTask>(p.action, p.payload);
    await f.settled(task.id);
    await f.call('tasks.pause', { id: task.id });
    await f.call('tasks.resume', { id: task.id });
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(f.requests.length, 0);
    assert.equal(f.videos.length, 1);
    assert.equal(f.ledger(p.project.id), 1);
    assert.equal((await f.call<ProductionTask>(p.action, p.payload)).id, task.id);
});
test('手动截帧保存原视频的实际画面并作为下一段唯一的接续输入，支持按视频版本恢复自动', async t => {
  const f = await fixture(t, {ffmpeg:path.resolve('resources/runtime/bin/ffmpeg'),ffprobe:path.resolve('resources/runtime/bin/ffprobe')});
  const p = await prepare(f, 'frame-video', false);
  const project = f.store.get<ProductionProject>('project', p.project.id)!;
  const program = project.frame!.programs[0];
  program.segments.push({...program.segments[0], id:'second', title:'下一段', order:1});
  f.store.put('project', project.id, project);
  const first = await f.call<ProductionTask>(p.action,p.payload);
  const submitted = await f.settled(first.id);
  const root = f.service.projectRoot(project.id), movie = path.join(root,'source.mp4');
  await promisify(execFile)(f.options.ffmpeg, ['-v','error','-f','lavfi','-i','color=c=red:s=90x160:r=10:d=5','-f','lavfi','-i','color=c=blue:s=90x160:r=10:d=5','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0','-c:v','libx264','-pix_fmt','yuv420p',movie]);
  f.store.put('task',first.id,{...submitted,status:'completed',filePath:movie});
  const input = {projectId:project.id, segmentId:'segment', taskId:first.id, programId:program.id};
  await f.call('frame.video.adopt', {...input,inSeconds:5,outSeconds:9});
  const timeline = await f.call<{duration:number;seconds:number[]}>('frame.video.referenceTimeline',input);
  assert.equal(timeline.duration,10);
  assert.equal(timeline.seconds[25],2.5);
  const readProject = () => f.store.get<ProductionProject>('project', project.id)!;
  const capturedAssets = () => readProject().assets.filter(asset => asset.sourceKey?.startsWith('video-frame:'));
  assert.deepEqual(capturedAssets(), []);
  const capture = await f.call<{path:string;seconds:number;taskId:string}>('frame.video.captureReference',{...input,seconds:2.57});
  assert.equal(capture.seconds,2.5);
  assert.equal(capture.taskId,first.id);
  const png = await fs.readFile(path.join(root,capture.path));
  assert.ok((await sharp(png).stats()).channels[0].mean>200);
  const [red] = capturedAssets();
  assert.equal(red.sourceEpisodeId, project.id);
  assert.equal(red.purpose, 'atmosphere');
  assert.deepEqual(red.atmospherePanel, {assetId:red.id,revisionId:red.adoptedRevisionId,rect:{left:0,top:0,width:90,height:160}});
  assert.equal(red.revisions[0].imagePath, path.join(root, capture.path));
  assert.deepEqual(readProject().frame!.programs[0].segments[0].referenceAssetIds, program.segments[0].referenceAssetIds);

  const other = {...submitted,id:'other',status:'completed',filePath:movie};
  f.store.put('task',other.id,other);
  // Older projects persisted only the continuity selection. Reconfirming from either take must publish one reusable frame.
  const old = readProject();
  old.assets = old.assets.filter(asset => asset.id !== red.id);
  f.store.put('project', project.id, old);
  await Promise.all([first.id, other.id].map(taskId => f.call('frame.video.captureReference', {...input,taskId,seconds:2.57})));
  const [recovered] = capturedAssets();
  assert.equal(capturedAssets().length, 1);
  assert.equal(recovered.sourceKey, red.sourceKey);
  assert.ok(readProject().frame!.programs[0].segments[0].continuityFrames?.[other.id]);
  await f.call('frame.video.captureReference', {...input,seconds:2.57});
  assert.equal(capturedAssets()[0].id, recovered.id);
  await f.call('frame.video.captureReference',{...input,taskId:other.id,seconds:7});
  await f.call('frame.video.captureReference',{...input,taskId:other.id,seconds:null});
  assert.equal(capturedAssets().length, 2);
  const wrongProgram = {...other,id:'wrong-program',frame:{...submitted.frame,programId:'different'}};
  f.store.put('task',wrongProgram.id,wrongProgram);
  await assert.rejects(f.call('frame.video.captureReference',{...input,taskId:wrongProgram.id,seconds:1}), /不属于/);

  const second = await f.call<ProductionTask>(p.action,{...p.payload,segmentId:'second'});
  const done = await f.settled(second.id);
  assert.equal(done.status,'pending',done.error);
  assert.equal(done.frame?.previousReferenceFrame?.seconds,2.5);
  assert.equal(done.frame?.tailFrameTimeSec,2.5);
  assert.equal(f.videos[1].images.length,2);
  assert.deepEqual(await fs.readFile(f.videos[1].images[1]),png);
  assert.match(f.videos[1].prompt,/手动选取/);
  await f.call('frame.video.captureReference',{...input,seconds:null});
  assert.equal(f.store.get<ProductionProject>('project',project.id)!.frame!.programs[0].segments[0].continuityFrames?.[first.id],undefined);
  assert.deepEqual(await fs.readFile(f.videos[1].images[1]),png);
  assert.equal(capturedAssets().length, 2);
  assert.deepEqual(await fs.readFile(recovered.revisions[0].imagePath!),png);
});
test('接续片段暂停后换用上一段视频，恢复时仍截取排队时的尾帧且不重复附图', async (t) => {
    const f = await fixture(t, {
        ffmpeg: path.resolve('resources/runtime/bin/ffmpeg'),
        ffprobe: path.resolve('resources/runtime/bin/ffprobe'),
    }), p = await prepare(f, 'frame-video');
    const project = f.store.get<ProductionProject>('project', p.project.id)!;
    project.frame!.programs[0].segments.push({ ...project.frame!.programs[0].segments[0], id: 'second', title: '下一段', order: 1 });
    f.store.put('project', project.id, project);
    const first = await f.call<ProductionTask>(p.action, p.payload), submitted = await f.settled(first.id);
    const movie = path.join(f.service.projectRoot(project.id), 'prior.mp4');
    await promisify(execFile)(f.options.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=90x160:r=10:d=5', '-f', 'lavfi', '-i', 'color=c=blue:s=90x160:r=10:d=5', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', movie]);
    f.store.put('task', first.id, { ...submitted, status: 'completed', filePath: movie, remoteResolution: 'completed' });
    await f.call('frame.video.adopt', { projectId: project.id, segmentId: 'segment', taskId: first.id, inSeconds: 0, outSeconds: 4 });
    const original = fs.realpath;
    let release!: () => void, started!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { started = resolve; });
    fs.realpath = (async (...args: Parameters<typeof fs.realpath>) => { if (String(args[0]) === movie) {
        started();
        await blocked;
    } return original(...args); }) as typeof fs.realpath;
    t.after(() => { fs.realpath = original; release(); });
    const second = await f.call<ProductionTask>(p.action, { ...p.payload, segmentId: 'second' });
    await reached;
    await f.call('tasks.pause', { id: second.id });
    release();
    await paused(f, second.id);
    assert.equal(f.videos.length, 1);
    assert.equal(f.ledger(project.id), 1);
    assert.equal(second.frame?.previousPlayback?.outSeconds,4);
    const replacement = {...f.store.get<ProductionTask>('task', first.id)!,id:'replacement-prior'};
    f.store.put('task', replacement.id, replacement);
    await f.call('frame.video.adopt', { projectId: project.id, segmentId: 'segment', taskId: replacement.id, inSeconds: 0, outSeconds: 8 });
    assert.equal(f.store.get<ProductionProject>('project',project.id)?.frame?.programs[0].segments[0].adoptedTaskId,replacement.id);
    await f.call('tasks.resume', { id: second.id });
    const done = await f.settled(second.id);
    assert.equal(done.status, 'pending', done.error);
    assert.equal(done.frame?.previousTaskId,first.id);
    assert.equal(f.requests.length, 0);
    assert.equal(f.videos.length, 2);
    assert.equal(f.videos[1].images.length, 2);
    const channels=(await sharp(f.videos[1].images[1]).stats()).channels;
    assert.ok(channels[0].mean>200&&channels[2].mean<30,'the queued task keeps the red tail from its original playback range');
    assert.equal((f.videos[1].prompt.match(/【相邻片段接续】/g) || []).length, 1);
    assert.equal(f.videos.length, 2);
    assert.equal(f.ledger(project.id), 2);
});
test('历史FRAME提交按明确证据幂等补记，保留原累计并排除导入、恢复与无证据unknown', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'frame-video', false);
    const seed: ProductionTask = { id: 'base', projectId: p.project.id, kind: 'video', targetType: 'segment', targetId: 'segment', status: 'pending', prompt: 'fixture', inputRevisionIds: [], createdAt: '', updatedAt: '', frame: { programId: 'program', segmentId: 'segment', inputSignature: 'native-signature' } };
    const rows: ProductionTask[] = [
        { ...seed, id: 'remote', remoteId: 'existing-remote' },
        { ...seed, id: 'submitted', status: 'failed', submissionState: 'submitted' },
        { ...seed, id: 'complete', status: 'completed', filePath: '/historical/output.mp4' },
        { ...seed, id: 'unknown-remote', status: 'unknown', remoteId: 'remote-known' },
        { ...seed, id: 'unknown', status: 'unknown', submissionState: 'unknown' },
        { ...seed, id: 'local', status: 'running', submissionState: 'not-submitted' },
        { ...seed, id: 'imported', status: 'completed', remoteId: 'imported-remote', frame: { ...seed.frame!, inputSignature: 'imported:source' } },
        { ...seed, id: 'imported-take', status: 'completed', remoteId: 'existing-remote', submissionState: 'submitted', filePath: '/local/imported.mp4', frame: { ...seed.frame!, inputSignature: 'imported-video:sha', importSourceTaskId: 'remote' } },
        { ...seed, id: 'restored', status: 'completed', submissionState: 'confirmed-not-submitted', filePath: '/restored/output.mp4' },
        { ...seed, id: 'counted', remoteId: 'already-counted', budgetReservation: { submission: 7, reservedAt: 'before' } },
    ];
    for (const row of rows)
        f.store.put('task', row.id, row);
    f.store.put('submission-ledger', p.project.id, { count: 20 });
    backfillFrameSubmissions(f.store, 'now');
    assert.equal(f.ledger(p.project.id), 24);
    for (const id of ['remote', 'submitted', 'complete', 'unknown-remote'])
        assert.ok(f.store.get<ProductionTask>('task', id)!.budgetReservation);
    for (const id of ['unknown', 'local', 'imported', 'imported-take', 'restored'])
        assert.equal(f.store.get<ProductionTask>('task', id)!.budgetReservation, undefined);
    backfillFrameSubmissions(f.store, 'later');
    assert.equal(f.ledger(p.project.id), 24);
    assert.equal(f.store.get<ProductionTask>('task', 'counted')!.budgetReservation!.submission, 7);
});
test('历史FRAME结果不明任务在本次会话核对已提交后立即计入额度，不等重启', async (t) => {
    const f = await fixture(t), p = await prepare(f, 'frame-video', false);
    const project = f.store.get<ProductionProject>('project', p.project.id)!;
    project.automationPolicy = { mode: 'manual', maxSubmissions: 1, maxRetries: 1 };
    f.store.put('project', project.id, project);
    const old: ProductionTask = { id: 'historical-unknown', projectId: project.id, kind: 'video', targetType: 'segment', targetId: 'segment', status: 'unknown', submissionState: 'unknown', prompt: 'fixture', inputRevisionIds: [], createdAt: '', updatedAt: '', frame: { programId: 'program', segmentId: 'segment', inputSignature: 'native-signature' } };
    f.store.put('task', old.id, old);
    backfillFrameSubmissions(f.store, 'startup');
    assert.equal(f.ledger(project.id), 0);
    await f.call('tasks.confirm', { id: old.id, resolution: 'failed' });
    for (let attempt = 0; attempt < 2; attempt++) {
        const task = await f.call<ProductionTask>(p.action, p.payload), done = await f.settled(task.id);
        assert.equal(done.status, 'failed');
        assert.match(done.error!, /提交上限 1/);
        assert.equal(done.budgetReservation, undefined);
        assert.equal(f.videos.length, 0);
        assert.equal(f.ledger(project.id), 1);
    }
    assert.equal(f.store.get<ProductionTask>('task', old.id)!.budgetReservation?.submission, 1);
});
async function fixture(t: {
    after: (fn: () => Promise<void>) => void;
}, tools: Partial<Pick<ProductionOptions, 'ffmpeg' | 'ffprobe'>> = {}) {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'media-project-skill-')));
    const requests: Request[] = [], images: ImageGenerationInput[] = [], videos: VideoSubmissionInput[] = [];
    let compile: ((request: Request) => Promise<string>) | undefined;
    let failImage = false;
    let queryVideo: NonNullable<ProductionOptions['adapters']>['videoQuery'] = async remoteId => ({status:'pending',remoteId});
    let secret: string | undefined;
    const secrets = { get: async () => secret, set: async (value: string) => { secret = value; } };
    const options: ProductionOptions = {
        dataDir: directory, resourcesDir: path.resolve('resources'), ffmpeg: '/unused', ffprobe: '/unused', imageSecrets: secrets, wechatSecrets: secrets, emit() { },
        ...tools,
        core: {
            call: async () => { throw new Error('unexpected core call'); },
            runProduction: async () => { throw new Error('媒体 Skill 应使用内置 Codex'); },
            runFrame: async (_dir, prompt, _schema, run) => {
                const request = { prompt, images: [...(run?.images || [])], output: `融合后的具体制作提示词_${requests.length + 1}：@图片1 的女孩侧逆光，动作前先停顿。` };
                requests.push(request);
                return { text: compile ? await compile(request) : JSON.stringify({ prompt: request.output + (request.images.length > 1 ? ' @图片2 为补充画面参考。' : '') + (request.images.length > 2 ? ' @图片3 仅用于前段尾帧接续。' : '') }) };
            },
        },
        adapters: {
            imageGenerate: async (input) => {
                images.push(input);
                if (failImage)
                    throw new SubmissionRejectedError('fixture image rejected');
                const filename = path.join(input.outputDir, 'result.png');
                await sharp({ create: { width: 16, height: 16, channels: 3, background: '#abc' } }).png().toFile(filename);
                return filename;
            },
            videoSubmit: async (input) => { videos.push(input); return { status: 'pending', remoteId: `fixture-video-${videos.length}` }; },
            videoQuery: (...args) => queryVideo(...args), videoProbe: async () => ({ ready: true, detail: '' }),
            videoLogin: async () => ({ detail: '' }), videoLoginCheck: async () => ({ connected: true, detail: '' }),
        },
        createWechat: () => ({ login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }), checkLogin: async () => ({ connected: false, detail: '' }), start() { }, stop() { }, status: () => ({ connected: false, detail: '' }) }),
    };
    const service = await createProductionService(options), store = new Store(path.join(directory, 'production'));
    const call = async <T = unknown>(action: string, payload?: Record<string, unknown>): Promise<T> => {
        return service.dispatch({ action, payload }) as Promise<T>;
    };
    t.after(async () => { service.close(); await new Promise(resolve => setTimeout(resolve, 30)); store.close(); await fs.rm(directory, { recursive: true, force: true }); });
    await call('settings.save', { image: { provider: 'openai', baseUrl: 'https://fixture.test/v1', model: 'fixture-image', apiKey: 'fixture-key' }, video: { model: 'seedance2.5' } });
    const bind = async (projectId: string, marker: string) => {
        const project = store.get<ProductionProject>('project', projectId)!;
        const relative = `style-${marker}`, skillRoot = path.join(service.projectRoot(projectId), relative);
        await fs.mkdir(path.join(skillRoot, 'rules'), { recursive: true });
        await fs.writeFile(path.join(skillRoot, 'SKILL.md'), `# 项目规则 ${marker}\n${'完整规则正文。'.repeat(6000)}\n主文件末尾_${marker}`);
        await fs.writeFile(path.join(skillRoot, 'rules', 'unlinked.md'), `未链接的光影表演规则_${marker}：侧逆光，动作前先停顿。`);
        project.skillSnapshotPath = relative;
        project.skillHash = `hash-${marker}`;
        project.skillId = marker;
        project.skillVersion = '1';
        store.put('project', project.id, project);
    };
    const create = async (marker: string, settings: {
        bound?: boolean;
        single?: boolean;
        atmosphere?: boolean;
        edited?: boolean;
        legacy?: boolean;
    } = {}) => {
        const project = await call<ProductionProject>('projects.create', { title: marker, workflow: 'frame-v1', aspectRatio: '9:16' });
        const reference = path.join(service.projectRoot(project.id), 'reference.png');
        const original = path.join(service.projectRoot(project.id), 'original.png');
        await sharp({ create: { width: 16, height: 16, channels: 3, background: '#def' } }).png().toFile(reference);
        await sharp({ create: { width: 16, height: 16, channels: 3, background: '#a34' } }).png().toFile(original);
        project.script = `原稿_${marker}：女孩在窗边转身。`;
        project.styleGoal = `风格摘要_${marker}`;
        project.assets = [
            { id: 'reference', kind: 'character', name: '女孩', description: '短发蓝衣', prompt: '角色参考', adoptedRevisionId: 'reference-v1', revisions: [{ id: 'reference-v1', number: 1, imagePath: reference, prompt: '角色参考', changeRequest: '', createdAt: '' }] },
            { id: 'target', kind: 'scene', name: '窗边', description: '有窗的房间', prompt: `原始制作提示词_${marker}`, revisions: settings.edited ? [{ id: 'original-v1', number: 1, imagePath: original, prompt: '原图', changeRequest: '', createdAt: '' }] : [],
                ...(settings.edited ? { adoptedRevisionId: 'original-v1' } : {}), ...(settings.single ? { frameLayout: 'single' as const } : {}),
                ...(settings.atmosphere ? { purpose: 'atmosphere' as const, sourceEpisodeId: project.id, frameLayout: 'single' as const } : {}) },
        ];
        project.shots = [{ id: 'shot', order: 0, title: '转身', scriptSegment: project.script, duration: 10, prompt: `视频基础提示词_${marker}：@图片1 的女孩转身。`, assetIds: ['reference'], stale: false }];
        project.frame!.assetReferences = { target: { assetIds: ['reference'], notes: `参考用途_${marker}：保持角色身份` } };
        if (settings.legacy) {
            delete project.frame;
        }
        store.put('project', project.id, project);
        if (settings.bound !== false)
            await bind(project.id, marker);
        return { id: project.id, marker, reference, original };
    };
    const frameVideo = (projectId: string) => {
        const project = store.get<ProductionProject>('project', projectId)!;
        const program = { id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: '', segments: [{ id: 'segment', title: '转身', order: 0, duration: 10, prompt: project.shots[0].prompt, sourceShotIds: ['shot'], referenceAssetIds: ['reference'] }] };
        project.frame!.programs = [program];
        project.frame!.selectedProgramId = program.id;
        project.frame!.productionRoute = 'direct';
        store.put('project', project.id, project);
    };
    const settled = (id: string) => eventually(() => store.get<ProductionTask>('task', id)!, task => ['completed', 'pending', 'failed', 'cancelled', 'unknown'].includes(task.status));
    const ledger = (id: string) => store.get<{
        count: number;
    }>('submission-ledger', id)?.count || 0;
    return { directory, options, service, store, call, create, bind, frameVideo, settled, ledger, requests, images, videos, setVideoQuery: (value: typeof queryVideo) => { queryVideo = value; }, setCompile: (value: typeof compile) => { compile = value; }, setFailImage: (value: boolean) => { failImage = value; } };
}
