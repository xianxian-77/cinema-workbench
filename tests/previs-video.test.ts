import { frameProgramInputSignature } from '../src/main/production/frame/state';
import { createMediaExecutionPort } from '../src/main/production/media-execution-host';
import { executeMediaTask } from '../src/main/production/media-task-execution';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createProductionAdapters } from '../src/main/production/adapters';
import { promptFingerprint, promptHash, assertPromptFidelity, assertPromptImageReferences } from '../src/main/production/prompt-compilation';
import { validatePrevisVideo, validateMotionAliases } from '../src/main/production/frame/previs-video';
import type { ProductionSettings, VideoReferenceInput, ProductionProject } from '../src/shared/production-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
async function folder(t: any) { const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'previs-video-'))); t.after(() => fs.rm(directory, { recursive: true, force: true })); return directory; }
const reference = (filename: string, bytes: Buffer): VideoReferenceInput => ({ path: filename, hash: promptHash(bytes), duration: 6, fps: 24, frameStart: 1, frameEnd: 144, purpose: 'motion-camera', taskId: 'previs-1', revision: 1 });
async function adapterFixture(t: any, videoSupport = true) {
    const dir = await folder(t), record = path.join(dir, 'arguments.json'), cli = path.join(dir, 'dreamina'), input = path.join(dir, 'input.mp4'), image = path.join(dir, 'reference.png'), bytes = Buffer.alloc(40, 3);
    await fs.writeFile(input, bytes);
    await fs.writeFile(image, 'reference');
    await fs.writeFile(cli, `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path'),args=process.argv.slice(2);
if(args.includes('-h')){console.log('seedance2.5 seedance2.0_vip ${videoSupport ? '--video FILE' : ''} --image FILE');process.exit(0);}
fs.writeFileSync(${JSON.stringify(record)},JSON.stringify(args));
if(args[0]==='query_result'){
 const dir=args[args.indexOf('--download_dir')+1];
 if(fs.existsSync(path.join(path.dirname(dir),'allow-download'))){const output=path.join(dir,'generated.mp4');fs.writeFileSync(output,Buffer.alloc(40,8));console.log(JSON.stringify({gen_status:'success',data:{videos:[{path:output}]}}));}
 else console.log(JSON.stringify({gen_status:'success',data:{videos:[{path:${JSON.stringify(input)}}]}}));
}else console.log(JSON.stringify({submit_id:'remote-1',gen_status:'success',videos:[{path:${JSON.stringify(input)}}]}));
`, { mode: 0o700 });
    const settings = { video: { cliPath: cli, model: 'seedance2.5', resolution: '720p', ratio: '16:9' } } as ProductionSettings;
    const adapter = createProductionAdapters({ dataDir: dir, getSettings: () => settings, getImageKey: async () => undefined });
    return { dir, record, settings, adapter, image, video: reference(input, bytes) };
}
test('video reference uses actual --video, independent image aliases, and cannot count input MP4 as output', async (t) => {
    const f = await adapterFixture(t);
    const image = path.join(f.dir, 'image.png');
    await fs.writeFile(image, 'image');
    const result = await f.adapter.videoSubmit({ prompt: '@图片1 定外观，@视频1 定动作。', images: [image], videos: [f.video], duration: 6, outputDir: f.dir });
    assert.equal(result.status, 'pending');
    assert.equal(result.remoteId, 'remote-1');
    assert.equal(result.filePath, undefined);
    const args = JSON.parse(await fs.readFile(f.record, 'utf8'));
    assert.equal(args[0], 'multimodal2video');
    assert.equal(args[args.indexOf('--video') + 1], f.video.path);
    assert.equal(args[args.indexOf('--image') + 1], image);
    assert.equal((await f.adapter.videoQuery(result.remoteId, f.dir)).status, 'pending');
    await fs.writeFile(path.join(f.dir, 'allow-download'), 'yes');
    const downloaded = await f.adapter.videoQuery(result.remoteId, f.dir);
    assert.equal(downloaded.status, 'completed');
    assert.equal(downloaded.filePath, path.join(f.dir, 'outputs', 'generated.mp4'));
});
test('provider CLI receives the submitted prompt verbatim for unrelated genres and reference routes', async (t) => {
    const f = await adapterFixture(t), image = path.join(f.dir, 'reference.png');
    await fs.writeFile(image, 'fixture');
    for (const [prompt, videos] of [
        ['植物纪录：@图片1 定叶片结构，雨滴离开叶尖。\n原对白：观察员：「开始记录。」', []],
        ['抽象图形：@图片1 定配色；@视频1 定遮挡顺序。两个色面重合后停驻，无人声。', [f.video]],
    ] as const) {
        await f.adapter.videoSubmit({ prompt, images: [image], videos: [...videos], duration: 6, outputDir: f.dir });
        const args: string[] = JSON.parse(await fs.readFile(f.record, 'utf8'));
        assert.equal(args[args.indexOf('--prompt') + 1], prompt);
        assert.equal(args.includes('--video'), videos.length > 0);
    }
});
test('CLI without actual --video capability rejects before submission', async (t) => {
    const f = await adapterFixture(t, false);
    await assert.rejects(f.adapter.videoSubmit({ prompt: '@视频1', images: [f.image], videos: [f.video], duration: 6, outputDir: f.dir }), /未提供视频参考上传/);
    await assert.rejects(fs.access(f.record));
});
test('changed frozen videos and reference budgets fail before submission', async (t) => {
    const f = await adapterFixture(t), submit = () => f.adapter.videoSubmit({ prompt: '@视频1', images: [f.image], videos: [f.video], duration: 6, outputDir: f.dir });
    await fs.appendFile(f.video.path, 'changed');
    await assert.rejects(submit(), /已变化/);
    await assert.rejects(fs.access(f.record));
    f.video.hash = promptHash(await fs.readFile(f.video.path));
    f.video.duration = 31;
    await assert.rejects(submit(), /时长/);
    f.video.duration = 16;
    f.settings.video.model = 'seedance2.0_vip';
    await assert.rejects(submit(), /时长/);
});
test('input cannot be put in the dedicated output directory', async (t) => {
    const f = await adapterFixture(t);
    await fs.mkdir(path.join(f.dir, 'outputs'));
    const dest = path.join(f.dir, 'outputs', 'input.mp4');
    await fs.copyFile(f.video.path, dest);
    f.video.path = dest;
    await assert.rejects(f.adapter.videoSubmit({ prompt: '@视频1', images: [f.image], videos: [f.video], duration: 6, outputDir: f.dir }), /输入视频与输出目录重叠/);
    await assert.rejects(fs.access(f.record));
});
test('prompt fidelity validates actual video aliases independently and keeps image-only cache compatible', async (t) => {
    const dir = await folder(t), file = path.join(dir, 'motion.mp4'), bytes = Buffer.from('first motion');
    await fs.writeFile(file, bytes);
    const video = reference(file, bytes);
    assertPromptFidelity('@图片1 外观 @视频1 动作', '@视频1 动作 @图片1 外观', 1, 1);
    assert.throws(() => assertPromptFidelity('@视频1 动作', '只有文字', 1, 1), /遗漏/);
    assert.throws(() => assertPromptFidelity('@图片1 身份', '@图片10 场景', 10), /遗漏素材编号 @图片1/);
    assert.throws(() => assertPromptFidelity('@视频1 动作', '@视频10 动作', 0, 10), /遗漏素材编号 @视频1/);
    assert.throws(() => assertPromptFidelity('文本', '@视频2', 10, 1), /未提供/);
    assert.doesNotThrow(() => assertPromptFidelity('片段「冲向蛋糕」镜头1「厨房台面」', '冲向蛋糕，厨房台面', 0));
    assert.throws(() => assertPromptFidelity('女孩说：「别碰杯子。」', '女孩转身。', 0), /对白/);
    assert.throws(() => assertPromptFidelity('镜1｜0–3秒｜人物靠近', '人物在前三秒靠近', 0), /时间轴/);
    assert.doesNotThrow(() => assertPromptFidelity('镜1｜0–3秒｜人物靠近', '人物在前三秒靠近', 0, 0, { preserveTimeline: false }), '静态图片允许把时间区间改写成动作次序');
    assert.doesNotThrow(() => assertPromptImageReferences('片1作为同角色参考。', 1));
    assert.throws(() => assertPromptImageReferences('片1作为同角色参考。', 0), /没有发送参考图/);
    assert.throws(() => assertPromptImageReferences('@图片2用于背景。', 1), /只发送了 1 张/);
    assert.doesNotThrow(() => assertPromptImageReferences('不使用参考图，按文字描述生成。', 0));
    assert.throws(() => validateMotionAliases('@视频1', 1, []), /未提供/);
    assert.throws(() => validateMotionAliases('@图片1', 1, [video]), /缺少实际视频/);
    const project = { script: '角色推动杯子', aspectRatio: '16:9' } as ProductionProject;
    const old = await promptFingerprint(project, '完整规则', '提示词', [], 'video', undefined, 6);
    assert.equal(old, await promptFingerprint(project, '完整规则', '提示词', [], 'video', undefined, 6, '', []));
    const before = await promptFingerprint(project, '完整规则', '提示词', [], 'video', undefined, 6, '', [video]);
    assert.notEqual(before, old);
    assert.notEqual(before, await promptFingerprint(project, '完整规则', '提示词', [], 'video', undefined, 6, '', [{ ...video, revision: 2 }]));
    await fs.writeFile(file, 'new motion');
    assert.notEqual(before, await promptFingerprint(project, '完整规则', '提示词', [], 'video', undefined, 6, '', [video]));
});
test('actual clip metadata must match adopted frames, FPS and content', async (t) => {
    const directory = await folder(t), ffmpeg = (await import('ffmpeg-static')).default as unknown as string, ffprobe = path.resolve('resources/runtime/bin/ffprobe');
    const filename = path.join(directory, 'clip.mp4');
    await promisify(execFile)(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=160x90:r=24:d=2', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', filename]);
    const video = { ...reference(filename, await fs.readFile(filename)), duration: 2, frameEnd: 48 };
    const runtime = { options: { ffprobe }, resolveAsset: async (_id: string, file: string) => ({ filename: await fs.realpath(file), root: directory }) } as ProductionRuntime;
    assert.equal(await validatePrevisVideo(runtime, 'p', video, 2), filename);
    await assert.rejects(validatePrevisVideo(runtime, 'p', { ...video, fps: 30, frameEnd: 60 }, 2), /实际时长、帧率/);
    await assert.rejects(validatePrevisVideo(runtime, 'p', { ...video, frameEnd: 30 }, 2), /帧区间/);
    await assert.rejects(validatePrevisVideo(runtime, 'p', { ...video, hash: 'stale' }, 2), /内容已变化/);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(validatePrevisVideo(runtime, 'p', video, 2, controller.signal), /aborted/);
});
import { randomUUID } from 'node:crypto';
import { Store } from '../src/main/core/store';
import { generateFrameVideo as submitFrameVideo, executeFrameVideoTask } from '../src/main/production/frame/video';
import { newFrameState, getFrameProgram } from '../src/main/production/frame/state';
import { framePrevisSourceSignature } from '../src/main/production/frame/previs-state';
import { ProductionQueue } from '../src/main/production/queue';
import type { ProductionTask } from '../src/shared/production-types';
async function generateFrameVideo(runtime: ProductionRuntime, input: Record<string, unknown>) {
    return submitFrameVideo(runtime, input);
}
async function taskFixture(t: any) {
    const root = await folder(t), store = new Store(path.join(root, 'db'));
    t.after(() => store.close());
    const image = path.join(root, 'image.png'), filename = path.join(root, 'motion.mp4'), ffmpeg = path.resolve('resources/runtime/bin/ffmpeg'), ffprobe = path.resolve('resources/runtime/bin/ffprobe');
    await fs.writeFile(image, 'reference');
    await promisify(execFile)(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=160x90:r=24:d=6', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', filename]);
    const project = { id: 'p', title: '片段', script: '人物向桌子迈步', styleGoal: '写实', brief: '', aspectRatio: '16:9', assets: [{ id: 'a', name: '人物', kind: 'character', prompt: '人物', description: '人物', adoptedRevisionId: 'r', revisions: [{ id: 'r', imagePath: image }] }], shots: [{ id: 's', order: 0, scriptSegment: '人物向桌子迈步', assetIds: ['a'], duration: 6 }], frame: newFrameState() } as ProductionProject;
    const program = { id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: '', route: 'previs' as const, segments: [{ id: 'segment', title: '向前', order: 0, duration: 6, prompt: '@图片1 人物向前迈步。@视频1 仅定空间和动作。', sourceShotIds: ['s'], referenceAssetIds: ['a'], route: 'previs' as const }] };
    project.frame!.programs = [program];
    project.frame!.selectedProgramId = program.id;
    const segment = program.segments[0] as import('../src/shared/frame-types').FrameVideoSegment;
    segment.previs = { taskId: 'previs', revision: 1, videoPath: filename, videoHash: promptHash(await fs.readFile(filename)), blendPath: path.join(root, 'scene.blend'), fps: 24, duration: 6, frameStart: 1, frameEnd: 144, purpose: 'motion-camera', originalPrompt: segment.prompt, promptHash: promptHash(segment.prompt), sourceSignature: framePrevisSourceSignature(project, program, segment) };
    store.put('project', 'p', project);
    let launch: (() => Promise<void>) | undefined;
    const submitted: any[] = [];
    const runtime = { store, root, options: { dataDir: root, resourcesDir: path.resolve('resources'), ffmpeg, ffprobe, emit() { }, core: {} }, settings: { image: {}, video: { model: 'seedance2.5', ratio: '16:9', resolution: '720p' } }, active: new Map(), busyProjects: new Set(), uid: randomUUID, timestamp: () => new Date().toISOString(), projectRoot: () => root,
        getProject: () => store.get<ProductionProject>('project', 'p')!, saveProject: (p: ProductionProject) => { store.put('project', 'p', p); return p; }, getTask: (id: string) => store.get<ProductionTask>('task', id)!, saveTask: (task: ProductionTask) => { store.put('task', task.id, task); return task; },
        resolveAsset: async (_id: string, file: string) => { const filename = await fs.realpath(file); assert(filename.startsWith(root + path.sep)); return { filename, root }; }, withSubmissionLock: async (_key: string, fn: () => Promise<unknown>) => fn(),
        recordTaskEvent: (id: string) => store.get<ProductionTask>('task', id)!, launchTask: async (task: ProductionTask, work: (s: AbortSignal) => Promise<void>) => { task.status = 'running'; runtime.saveTask(task); launch = () => work(new AbortController().signal); }, adapters: { videoSubmit: async (input: any) => { submitted.push(input); return { status: 'pending', remoteId: 'same-remote' }; } }, isClosed: () => false } as unknown as ProductionRuntime;
    runtime.queue = new ProductionQueue(runtime, (task, signal) => executeMediaTask(createMediaExecutionPort(runtime), task, signal));
    t.after(() => runtime.queue.close());
    return { runtime, root, filename, submitted, run: () => launch!(), project: () => runtime.getProject('p') };
}
test('previs input is frozen before launch; resume submits the same clip once and unresolved task is reused', async (t) => {
    const f = await taskFixture(t), task = await generateFrameVideo(f.runtime, { projectId: 'p', segmentId: 'segment' });
    assert.equal(f.submitted.length, 0);
    assert.equal(task.submissionState, 'not-submitted');
    assert.equal(task.inputVideos?.length, 1);
    assert.notEqual(task.inputVideos![0].path, f.filename);
    assert(task.inputVideos![0].path.includes('/inputs/'));
    assert.equal(task.inputVideos![0].hash, promptHash(await fs.readFile(task.inputVideos![0].path)));
    assert.equal((await generateFrameVideo(f.runtime, { projectId: 'p', segmentId: 'segment' })).id, task.id);
    await f.run();
    assert.equal(f.submitted.length, 1);
    assert.equal(f.submitted[0].videos[0].path, task.inputVideos![0].path);
    assert(f.submitted[0].prompt.includes('@视频1'));
    assert.equal((await generateFrameVideo(f.runtime, { projectId: 'p', segmentId: 'segment', regenerate: true })).id, task.id);
    assert.equal(f.submitted.length, 1);
    await assert.rejects(executeFrameVideoTask(createMediaExecutionPort(f.runtime), f.runtime.getTask(task.id), new AbortController().signal), /不能重复提交/);
});
for (const route of ['previs', 'direct'] as const) {
    test(`explicit legacy action and expression bindings are accepted only by the white-model route (${route})`, async (t) => {
        const f = await taskFixture(t), project = f.project(), program = getFrameProgram(project)!, segment = program.segments[0];
        for (const purpose of ['expression', 'action'] as const) {
            const sheet = structuredClone(project.assets[0]), rev = sheet.revisions[0];
            sheet.id = purpose;
            sheet.name = purpose;
            sheet.purpose = purpose;
            sheet.parentAssetId = 'a';
            rev.id = purpose + '-r1';
            rev.sourceRevisionIds = ['r'];
            rev.imagePath = path.join(f.root, purpose + '.png');
            await fs.writeFile(rev.imagePath, purpose);
            sheet.adoptedRevisionId = rev.id;
            project.assets.push(sheet);
        }
        segment.referenceAssetIds = ['expression', 'action'];
        segment.prompt = '@图片1 表情，@图片2 步态。';
        program.route = segment.route = project.frame!.productionRoute = route;
        if (route === 'previs')
            segment.prompt += '@视频1 仅参考动作空间。';
        program.inputSignature = frameProgramInputSignature(project);
        if (route === 'previs') {
            const binding = segment.previs!;
            binding.originalPrompt = segment.prompt;
            binding.promptHash = promptHash(segment.prompt);
            binding.sourceSignature = framePrevisSourceSignature(project, program, segment);
        }
        else
            delete segment.previs;
        f.runtime.saveProject(project);
        const run = () => generateFrameVideo(f.runtime, { projectId: 'p', segmentId: 'segment' });
        if (route === 'direct') {
            await assert.rejects(run(), /参考图「expression」的所选版本不可用.*参考图「action」的所选版本不可用/);
            assert.equal(f.submitted.length, 0);
            return;
        }
        const task = await run();
        await f.run();
        assert.equal(f.submitted.length, 1);
        assert.deepEqual(task.inputRevisionIds, ['expression-r1', 'action-r1']);
        assert.deepEqual(await Promise.all(f.submitted[0].images.map((filename: string) => fs.readFile(filename, 'utf8'))), ['expression', 'action']);
        assert.equal(f.submitted[0].videos.length, 1);
    });
}
test('stale binding, altered original or missing frozen clip cannot submit', async (t) => {
    for (const kind of ['binding', 'source', 'frozen'] as const) {
        const f = await taskFixture(t);
        if (kind === 'binding') {
            const project = f.project();
            getFrameProgram(project)!.segments[0].previs!.promptHash = 'stale';
            f.runtime.saveProject(project);
            await assert.rejects(generateFrameVideo(f.runtime, { projectId: 'p', segmentId: 'segment' }), /白模|提示词/);
        }
        else {
            const task = await generateFrameVideo(f.runtime, { projectId: 'p', segmentId: 'segment' });
            if (kind === 'source')
                await fs.appendFile(f.filename, 'changed');
            else
                await fs.rm(task.inputVideos![0].path);
            await assert.rejects(f.run());
            assert.equal(f.runtime.getTask(task.id).submissionState, 'not-submitted');
        }
        assert.equal(f.submitted.length, 0);
    }
});
test('an adopted white model checks the original appearance at queue time and the frozen copy at submission', async (t) => {
    const f = await taskFixture(t);
    const image = f.project().assets[0].revisions[0].imagePath;
    const original = await fs.readFile(image), replacement = Buffer.from('changed appearance');
    const request = { projectId: 'p', segmentId: 'segment' };
    f.runtime.store.put('frame-previs-task', 'previs', { projectId: 'p', images: [{ id: 'a', revisionId: 'r', sourceHash: promptHash(original) }] });
    await fs.writeFile(image, replacement);
    await assert.rejects(generateFrameVideo(f.runtime, request), /正式参考图内容已变化/);
    assert.equal(f.runtime.store.list('task').length, 0);
    await fs.writeFile(image, original);
    const task = await generateFrameVideo(f.runtime, request);
    await fs.writeFile(image, replacement);
    await fs.writeFile(task.inputImagePaths![0], replacement);
    await assert.rejects(f.run(), /冻结的参考图内容已变化/);
    assert.equal(f.runtime.getTask(task.id).submissionState, 'not-submitted');
    assert.equal(f.submitted.length, 0);
    await fs.writeFile(task.inputImagePaths![0], original);
    await f.run();
    assert.equal(f.submitted.length, 1);
    assert.deepEqual(await fs.readFile(f.submitted[0].images[0]), original);
});
