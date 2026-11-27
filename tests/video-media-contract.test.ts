import { frameProgramInputSignature } from '../src/main/production/frame/state';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { inspectVideoMedia, videoDisplaySize, videoStreamDuration, videoRequiresAudio } from '../src/main/production/media-validation';
import { completeFrameVideo, adoptFrameVideo, validateFrameVideoMedia } from '../src/main/production/frame/video';
import { extractVideoTailFrame } from '../src/main/production/frame/video-tail-frame';
import { frameContinuityVideo, frameProgramDependencySignature, frameSegmentSignature, frameSegmentVideo, frameVideoSources } from '../src/main/production/frame/state';
import { captureFrameStory } from '../src/main/production/frame/story-versions';
import { assistantToolByName, fieldsObject } from '../src/main/production/assistant-tool-definitions';
import { validateTimeline } from '../src/main/production/timeline-validation';
import { inspectProject } from '../src/main/production/assistant-audit';
import type { ProductionProject, ProductionTask } from '../src/shared/production-types';
import type { FrameVideoProgram } from '../src/shared/frame-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
import { Store } from '../src/main/core/store';
const run = promisify(execFile), ffmpeg = path.resolve('resources/runtime/bin/ffmpeg'), ffprobe = path.resolve('resources/runtime/bin/ffprobe');
async function fixture(t: {
    after: (fn: () => Promise<void>) => void;
}) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'video-contract-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const make = async (name: string, duration = 2, audio = false, size = '160x90') => {
        const filename = path.join(root, name + '.mp4');
        await run(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=red:s=${size}:r=10:d=${duration}`, ...(audio ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${duration}`, '-c:a', 'aac'] : []), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', filename]);
        return filename;
    };
    const inspect = (filename: string, options: Partial<Parameters<typeof inspectVideoMedia>[0]> = {}) => inspectVideoMedia({ ffmpeg, ffprobe, filename, ...options });
    return { root, make, inspect };
}
async function host(filename: string, t: {
    after: (fn: () => Promise<void>) => void;
}) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'video-contract-store-'));
    const store = new Store(directory);
    t.after(async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); });
    const project = { id: 'p', script: '甲走向门口。乙转身。', styleGoal: '', aspectRatio: '16:9', assets: [{ id: 'a', kind: 'character', name: '甲', description: '', prompt: '', adoptedRevisionId: 'r', revisions: [{ id: 'r', imagePath: '/reference.png' }] }], shots: [{ id: 's', title: '门口', duration: 2, scriptSegment: '甲走向门口。', assetIds: ['a'] }], frame: { version: 1, selectedProgramId: 'program', programs: [] }, timeline: [] } as unknown as ProductionProject;
    const program: FrameVideoProgram = { id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: '', segments: [{ id: 'one', title: '甲', order: 0, duration: 2, prompt: '甲走向门口', sourceShotIds: ['s'], referenceAssetIds: ['a'] }, { id: 'two', title: '乙', order: 1, duration: 2, prompt: '乙转身', sourceShotIds: ['s'], referenceAssetIds: ['a'] }] };
    program.dependencySignature = frameProgramDependencySignature(project, program);
    project.frame!.programs = [program];
    const tasks = { get: (id: string) => store.get<ProductionTask>('task', id), values: () => store.list<ProductionTask>('task').values(), set: (id: string, task: ProductionTask) => store.put('task', id, task) };
    const makeTask = (id: string, index = 0) => { const segment = program.segments[index]; const task = { id, projectId: 'p', kind: 'video', targetType: 'segment', targetId: segment.id, status: 'pending', sourceDuration: 2, sourceAspectRatio: '16:9', filePath: filename, prompt: '', inputRevisionIds: [], frame: { programId: 'program', segmentId: segment.id, inputSignature: frameSegmentSignature(project, program, segment) } } as unknown as ProductionTask; tasks.set(id, task); return task; };
    const runtime = { options: { ffmpeg, ffprobe }, isClosed: () => false, getProject: () => project, getTask: (id: string) => tasks.get(id)!, saveTask: (task: ProductionTask) => { tasks.set(task.id, task); return task; }, saveProject: () => project, resolveAsset: async (_id: string, file: string) => ({ filename: file }), timestamp: () => 'now', store } as unknown as ProductionRuntime;
    return { project, program, tasks, makeTask, runtime };
}
test('FRAME completion retains the originating program after the user switches programs', async (t) => {
    const f = await fixture(t), filename = await f.make('program-switch'), h = await host(filename, t), task = h.makeTask('old-program');
    h.project.frame!.programs.push({ ...h.program, id: 'other', segments: [] });
    h.project.frame!.selectedProgramId = 'other';
    assert.equal((await completeFrameVideo(h.runtime, task, { status: 'completed', remoteId: 'original', filePath: filename }))?.status, 'completed');
    assert.equal(h.project.frame!.selectedProgramId, 'other');
});
test('candidate audit excludes stale adopted video and samples only its current playback range', async (t) => {
    const f = await fixture(t), filename = await f.make('candidate', 6), h = await host(filename, t), task = h.makeTask('candidate');
    h.program.segments.splice(1);
    h.program.segments[0].adoptedTaskId = 'old';
    h.program.dependencySignature = frameProgramDependencySignature(h.project, h.program);
    task.frame!.inputSignature = frameSegmentSignature(h.project, h.program, h.program.segments[0]);
    task.status = 'completed';
    h.runtime.saveTask(task);
    Object.assign(h.runtime, { projectRoot: () => f.root, timestamp: () => 'now' });
    const audit = await inspectProject(h.runtime, h.project, 'video', 'one', { taskId: task.id, expectedOutput: true });
    assert.deepEqual(audit.value.issues, []);
    const previews = audit.value.previews as Array<{
        seconds: number;
    }>;
    assert.equal(previews.length, 3);
    assert.ok(previews.every(preview => preview.seconds >= 0 && preview.seconds < 2));
    h.program.segments[0].adoptedTaskId = task.id;
    h.program.segments[0].adoptedPlayback = { inSeconds: 3, outSeconds: 5, mediaHash: 'fixture' };
    const adopted = await inspectProject(h.runtime, h.project, 'video', 'one');
    assert.ok((adopted.value.previews as Array<{
        seconds: number;
    }>).every(preview => preview.seconds >= 3 && preview.seconds < 5));
});
test('assistant video audit agrees with rotated and anamorphic display dimensions', async (t) => {
    const f = await fixture(t), source = await f.make('audit-landscape'), rotated = path.join(f.root, 'audit-rotated.mp4');
    await run(ffmpeg, ['-v', 'error', '-y', '-i', source, '-c', 'copy', '-metadata:s:v:0', 'rotate=90', rotated]);
    const anamorphic = path.join(f.root, 'audit-sar.mp4');
    await run(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=90x90:r=10:d=2', '-vf', 'setsar=16/9', '-c:v', 'libx264', anamorphic]);
    for (const [filename, ratio] of [[rotated, '9:16'], [anamorphic, '16:9']] as const) {
        const h = await host(filename, t);
        h.program.segments.splice(1);
        h.project.aspectRatio = ratio;
        const task = h.makeTask('audit-display');
        task.status = 'completed';
        h.runtime.saveTask(task);
        h.program.segments[0].adoptedTaskId = task.id;
        Object.assign(h.runtime, { projectRoot: () => f.root, timestamp: () => 'now' });
        const audit = await inspectProject(h.runtime, h.project, 'video', 'one');
        assert.equal(audit.value.issues.some(issue => issue.message.includes('画幅')), false, JSON.stringify(audit.value.issues));
        assert.equal(audit.images.length, 3);
    }
});
test('media acceptance rejects a regular non-video file and a video shorter than the planned range', async (t) => {
    const f = await fixture(t), text = path.join(f.root, 'not-a-video.mp4');
    await fs.writeFile(text, 'this is not a media file');
    await assert.rejects(f.inspect(text));
    const short = await f.make('short', 1);
    await assert.rejects(f.inspect(short, { expectedDuration: 2 }), /实际.*时长|出点/);
    const h = await host(text, t), task = h.makeTask('invalid');
    const result = await completeFrameVideo(h.runtime, task, { status: 'completed', remoteId: 'remote', filePath: text });
    assert.equal(result?.status, 'failed');
    assert.match(result!.error!, /媒体验收/);
    assert.equal(result!.remoteResolution, 'completed');
});
test('a readable media header is insufficient when real video decoding fails', async (t) => {
    const f = await fixture(t), filename = path.join(f.root, 'broken.mp4'), fakeProbe = path.join(f.root, 'header-probe');
    await fs.writeFile(filename, 'a truncated media payload with a reportedly valid header');
    await fs.writeFile(fakeProbe, '#!/bin/sh\nprintf \'%s\' \'{"streams":[{"codec_type":"video","width":160,"height":90,"duration":"2","avg_frame_rate":"10/1"}],"format":{"duration":"2"}}\'\n');
    await fs.chmod(fakeProbe, 0o755);
    await assert.rejects(f.inspect(filename, { ffprobe: fakeProbe, expectedDuration: 2 }), /解码失败/);
});
test('long audio cannot make a short video track pass a longer visual range', async (t) => {
    const f = await fixture(t), filename = path.join(f.root, 'audio-longer.mp4');
    await run(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=10:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-c:a', 'aac', filename]);
    await assert.rejects(f.inspect(filename, { expectedDuration: 2 }), /视频轨实际时长/);
    assert.equal(videoStreamDuration({ streams: [{ codec_type: 'video', duration: '1' }, { codec_type: 'audio', duration: '3' }], format: { duration: '3' } }), 1);
});
test('aspect and required audio are checked while intentionally silent clips remain usable', async (t) => {
    const f = await fixture(t), silent = await f.make('silent');
    await assert.rejects(f.inspect(silent, { aspectRatio: '9:16' }), /画幅/);
    await assert.rejects(f.inspect(silent, { requireAudio: true }), /音轨/);
    assert.equal((await f.inspect(silent, { expectedDuration: 2, aspectRatio: '16:9' })).hasAudio, false);
    const sound = await f.make('sound', 2, true), validated = await f.inspect(sound, { requireAudio: true, expectedDuration: 2 });
    assert.equal(validated.hasAudio, true);
    assert.ok(validated.audioDuration! >= 1.9);
    const h = await host(silent, t);
    h.project.shots[0].dialogue = '请等一下。';
    assert.equal(videoRequiresAudio(h.project, ['s']), true);
    const task = h.makeTask('silent-dialogue');
    assert.equal((await completeFrameVideo(h.runtime, task, { status: 'completed', remoteId: 'remote', filePath: silent }))?.status, 'failed');
});
test('media acceptance uses rotated display dimensions for both clockwise and counterclockwise video', async (t) => {
    const f = await fixture(t), source = await f.make('landscape');
    for (const rotation of [90, -90]) {
        const filename = path.join(f.root, `rotated-${rotation}.mp4`);
        await run(ffmpeg, ['-v', 'error', '-y', '-i', source, '-c', 'copy', '-metadata:s:v:0', `rotate=${rotation}`, filename]);
        const validation = await f.inspect(filename, { aspectRatio: '9:16', expectedDuration: 2 });
        assert.equal(validation.width, 90);
        assert.equal(validation.height, 160);
        assert.equal(validation.encodedWidth, 160);
        assert.equal(validation.encodedHeight, 90);
        assert.ok(validation.rotation === 90 || validation.rotation === 270);
        await assert.rejects(f.inspect(filename, { aspectRatio: '16:9' }), /画幅/);
    }
});
test('media acceptance expands non-square pixels before checking display aspect', async (t) => {
    const f = await fixture(t), filename = path.join(f.root, 'anamorphic.mp4');
    await run(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=90x90:r=10:d=2', '-vf', 'setsar=16/9', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', filename]);
    const validation = await f.inspect(filename, { aspectRatio: '16:9', expectedDuration: 2 });
    assert.equal(validation.width, 160);
    assert.equal(validation.height, 90);
    assert.equal(validation.encodedWidth, 90);
    await assert.rejects(f.inspect(filename, { aspectRatio: '1:1' }), /画幅/);
    assert.deepEqual(videoDisplaySize({ streams: [{ codec_type: 'video', width: 90, height: 90, display_aspect_ratio: '16:9' }] }), { width: 160, height: 90, encodedWidth: 90, encodedHeight: 90, rotation: 0 });
});
test('late audio cannot pass full-range sound acceptance but remains usable inside its actual interval', async (t) => {
    const f = await fixture(t), filename = path.join(f.root, 'late-sound.mp4');
    await run(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=10:d=2', '-itsoffset', '1.5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', filename]);
    const validation = await f.inspect(filename, { expectedDuration: 2 });
    assert.ok(validation.audioDuration! < .7);
    assert.ok(validation.audioStart! > 1.3);
    assert.ok(validation.audioEnd! >= 1.9 && validation.audioEnd! < 2.2);
    await assert.rejects(f.inspect(filename, { requireAudio: true, playback: { inSeconds: 0, outSeconds: 2 } }), /音轨未覆盖/);
    assert.equal((await f.inspect(filename, { requireAudio: true, playback: { inSeconds: 1.6, outSeconds: 1.9 } })).hasAudio, true);
});
test('audio coverage is relative to the first video frame when both streams use nonzero timestamps', async (t) => {
    const f = await fixture(t), source = await f.make('sound-origin', 2, true), filename = path.join(f.root, 'offset-origin.mp4');
    await run(ffmpeg, ['-v', 'error', '-y', '-i', source, '-c', 'copy', '-output_ts_offset', '5', filename]);
    const validation = await f.inspect(filename, { expectedDuration: 2, requireAudio: true });
    assert.ok(validation.videoStart! >= 4.9);
    assert.ok(Math.abs(validation.audioStart!) < .1);
    assert.ok(validation.audioEnd! >= 1.9);
    assert.ok(validation.videoDuration >= 1.9 && validation.videoDuration < 2.2);
});
test('completion, adoption and video confirmation all recheck actual bytes without accepting a changed file', async (t) => {
    const f = await fixture(t), filename = await f.make('valid'), h = await host(filename, t), task = h.makeTask('task');
    await completeFrameVideo(h.runtime, task, { status: 'completed', remoteId: 'remote', filePath: filename });
    await adoptFrameVideo(h.runtime, { projectId: 'p', segmentId: 'one', taskId: 'task' });
    assert.equal(h.program.segments[0].adoptedPlayback?.outSeconds, 2);
    const bytes = await fs.readFile(filename);
    await fs.appendFile(filename, 'changed bytes');
    await assert.rejects(adoptFrameVideo(h.runtime, { projectId: 'p', segmentId: 'one', taskId: 'task' }), /内容已变化/);
    await assert.rejects(validateFrameVideoMedia(h.runtime, h.project, h.program.segments[0], h.tasks.get('task')!), /内容已变化/);
    h.program.segments.splice(1);
    await fs.writeFile(filename, bytes);
    assert.equal((await validateFrameVideoMedia(h.runtime, h.project, h.program.segments[0], h.tasks.get('task')!)).decoded, true);
});
test('a retimed prompt can still adopt a historical video with its recorded duration', async (t) => {
    const f = await fixture(t), filename = await f.make('edited-prompt'), h = await host(filename, t), task = h.makeTask('checked');
    await completeFrameVideo(h.runtime, task, { status: 'completed', remoteId: 'remote', filePath: filename });
    h.program.segments[0].prompt = '甲走向门口，停稳后回头。';
    h.program.segments[0].duration = 5;
    h.program.dependencySignature = frameProgramDependencySignature(h.project, h.program);
    await adoptFrameVideo(h.runtime, { projectId: 'p', segmentId: 'one', taskId: 'checked', acceptHistorical: true });
    assert.equal(h.program.segments[0].adoptedTaskId, 'checked');
    assert.equal(h.program.segments[0].adoptedPlayback?.outSeconds, 2);
    assert.equal(h.program.segments[0].adoptedHistorical?.taskInputSignature, task.frame?.inputSignature);
    await adoptFrameVideo(h.runtime,{projectId:'p',segmentId:'one',taskId:'checked',acceptHistorical:true,inSeconds:.25,outSeconds:1.25});
    const legacy=h.runtime.getTask(task.id);
    delete legacy.sourceDuration;
    h.runtime.saveTask(legacy);
    const validation=await validateFrameVideoMedia(h.runtime,h.project,h.program.segments[0],legacy);
    assert.deepEqual(validation.playback,{inSeconds:.25,outSeconds:1.25});
    assert.equal(validation.videoDuration,2);
    await adoptFrameVideo(h.runtime,{projectId:'p',segmentId:'one',taskId:'checked',acceptHistorical:true,inSeconds:.5});
    assert.equal(h.program.segments[0].adoptedPlayback?.outSeconds,2);
});
test('a completed direct video can be adopted immediately without a second prompt approval', async (t) => {
    const f = await fixture(t), filename = await f.make('direct-video'), h = await host(filename, t), task = h.makeTask('direct');
    await completeFrameVideo(h.runtime, task, { status: 'completed', remoteId: 'fixture', filePath: filename });
    await adoptFrameVideo(h.runtime, { projectId: 'p', segmentId: 'one', taskId: task.id });
    assert.equal(frameVideoSources(h.project, [...h.tasks.values()])[0].task?.id, task.id);
});
test('video adoption merges unrelated segment edits but preserves concurrent changes to the target', async (t) => {
    const f = await fixture(t), filename = await f.make('concurrent-adoption');
    for(const edit of ['sibling prompt','target prompt','target take'] as const)await t.test(edit,async t=>{
        const h=await host(filename,t), task=h.makeTask('candidate');
        await completeFrameVideo(h.runtime,task,{status:'completed',remoteId:'fixture',filePath:filename});
        let saves=0,current=h.project;
        h.runtime.getProject=()=>structuredClone(current);
        h.runtime.saveProject=project=>{saves++;current=project;return project;};
        const resolve=h.runtime.resolveAsset;
        h.runtime.resolveAsset=async (...args)=>{
            if(edit==='target take')h.program.segments[0].adoptedTaskId='other-take';
            else{
                h.program.segments[edit==='sibling prompt'?1:0].prompt='并行保存的提示词';
                h.program.revision++;
            }
            return resolve(...args);
        };
        const adopt=adoptFrameVideo(h.runtime,{projectId:'p',programId:h.program.id,expectedRevision:1,segmentId:'one',taskId:task.id});
        if(edit==='sibling prompt'){
            const adopted=await adopt,program=adopted.frame!.programs[0];
            assert.equal(program.revision,2);
            assert.equal(program.segments[1].prompt,'并行保存的提示词');
            assert.equal(frameVideoSources(adopted,[...h.tasks.values()])[0].task?.id,task.id);
            assert.equal(saves,1);
        }else{
            await assert.rejects(adopt,/采用期间.*已变化/);
            assert.equal(saves,0);
            if(edit==='target take')assert.equal(current.frame!.programs[0].segments[0].adoptedTaskId,'other-take');
        }
    });
});
test('frozen video continuity uses the story format when the working project changes aspect ratio', async (t) => {
    const f = await fixture(t), filename = await f.make('frozen-continuity'), h = await host(filename, t);
    h.program.storySnapshot = captureFrameStory(h.project, { id: 'frozen-story', createdAt: 'now' });
    h.program.dependencySignature = frameProgramDependencySignature(h.project, h.program);
    const first = h.makeTask('first');
    await completeFrameVideo(h.runtime, first, { status: 'completed', remoteId: 'first-fixture', filePath: filename });
    await adoptFrameVideo(h.runtime, { projectId: 'p', segmentId: 'one', taskId: first.id });
    const second = h.makeTask('second', 1);
    await completeFrameVideo(h.runtime, second, { status: 'completed', remoteId: 'second-fixture', filePath: filename });
    h.project.aspectRatio = '9:16';
    assert.equal(frameSegmentSignature(h.project, h.program, h.program.segments[1]), second.frame!.inputSignature);
    await adoptFrameVideo(h.runtime, { projectId: 'p', segmentId: 'two', taskId: second.id });
    assert.equal(frameVideoSources(h.project, [...h.tasks.values()])[1].task?.id, second.id);
    const firstRecord = h.tasks.get(first.id)!;
    assert.equal(frameContinuityVideo(h.project, h.program.segments[0], [{ ...firstRecord, sourceAspectRatio: '1:1' }]), undefined);
});
test('adopted range drives editor duration and changing its endpoint invalidates an existing continuous successor', async (t) => {
    const f = await fixture(t), filename = await f.make('long', 3), h = await host(filename, t), first = h.makeTask('first');
    await completeFrameVideo(h.runtime, first, { status: 'completed', remoteId: 'remote', filePath: filename });
    await adoptFrameVideo(h.runtime, { projectId: 'p', segmentId: 'one', taskId: 'first' });
    const second = h.makeTask('second', 1);
    second.status = 'completed';
    h.runtime.saveTask(second);
    h.program.segments[1].adoptedTaskId = second.id;
    assert.ok(frameSegmentVideo(h.project, h.program.segments[1], [...h.tasks.values()]));
    await adoptFrameVideo(h.runtime, { projectId: 'p', segmentId: 'one', taskId: 'first', inSeconds: .2, outSeconds: 2.7 });
    assert.equal(frameSegmentVideo(h.project, h.program.segments[1], [...h.tasks.values()]), undefined);
    const source = frameVideoSources(h.project, [...h.tasks.values()])[0];
    assert.equal(source.inSeconds, .2);
    assert.equal(source.outSeconds, 2.7);
    assert.equal(source.duration, 2.5);
    const definition = assistantToolByName.get('frame.video.adopt')!;
    const input = fieldsObject(definition.fields)({ segmentId: 'one', taskId: 'first', inSeconds: .2, outSeconds: 2.7 }) as Record<string, unknown>;
    assert.equal(input.outSeconds, 2.7);
});
test('tail extraction stops at the adopted out point instead of the unused longer file ending', async (t) => {
    const f = await fixture(t), filename = path.join(f.root, 'colors.mp4'), output = path.join(f.root, 'tail.png');
    await run(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=10:d=2', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=10:d=1', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', filename]);
    const captured = await extractVideoTailFrame({ ffmpeg, ffprobe, filename, output, signal: new AbortController().signal, playback: { inSeconds: 0, outSeconds: 2 } });
    const channels = (await sharp(output).stats()).channels;
    assert.ok(captured.seconds < 2);
    assert.ok(channels[0].mean > 200 && channels[2].mean < 30);
});
test('legacy timeline rechecks hashes and video range while respecting an explicitly muted clip', async (t) => {
    const f = await fixture(t), filename = await f.make('legacy'), h = await host(filename, t), task = h.makeTask('legacy-task');
    task.status = 'completed';
    task.mediaValidation = await f.inspect(filename);
    h.project.shots[0].videoPath = filename;
    h.project.shots[0].adoptedTaskId = task.id;
    h.project.shots[0].dialogue = '请等一下。';
    h.runtime.saveTask(task);
    h.project.timeline = [{ id: 'clip', shotId: 's', videoPath: filename, inSeconds: 0, outSeconds: 2, volume: 0 }];
    assert.equal((await validateTimeline(h.runtime, h.project)).valid, true, 'the editor explicitly muted the original sound');
    h.project.timeline[0].volume = 1;
    assert.match((await validateTimeline(h.runtime, h.project)).issues[0].message, /音轨/);
    h.project.timeline[0].volume = 0;
    await fs.appendFile(filename, 'changed');
    assert.match((await validateTimeline(h.runtime, h.project)).issues[0].message, /内容已变化/);
});
