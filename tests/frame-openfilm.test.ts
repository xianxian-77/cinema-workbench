import { frameProgramInputSignature } from '../src/main/production/frame/state';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { filmHtml, readFilmFile } from 'openfilm/film-doc';
import { Store } from '../src/main/core/store';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject, ProductionTask } from '../src/shared/production-types';
import type { FrameVideoSegment } from '../src/shared/frame-types';
import { frameSegmentSignature, getFrameProgram, newFrameState } from '../src/main/production/frame/state';
import { currentOpenFilmSignature, openFilmPath, openFilmRoot, prepareOpenFilm, readOpenFilm, saveOpenFilm, type OpenFilmMap } from '../src/main/production/openfilm';
import {handleMediaAction} from '../src/main/production/handlers/media';
import {handleOpenFilmAction} from '../src/main/production/handlers/openfilm';
import {withFrameAutomationContext} from '../src/main/production/frame/automation-context';
import {frameVideoTaskMatches} from '../src/main/production/frame/state';
import {handleFrameAction} from '../src/main/production/handlers/frame';
import {invalidateWorkflowAfter} from '../src/main/production/workflow-compatibility';
import type {FrameState} from '../src/shared/frame-types';
const run = promisify(execFile);
const ffmpeg = path.resolve('resources/runtime/bin/ffmpeg');
const ffprobe = path.resolve('resources/runtime/bin/ffprobe');
async function fixture(t: {
    after: (fn: () => Promise<void>) => void;
}) {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'frame-openfilm-')));
    const store = new Store(path.join(directory, 'db'));
    const root = path.join(directory, 'project');
    await fs.mkdir(root);
    t.after(async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); });
    const project: ProductionProject = {
        id: 'project', title: '整集片段剪辑', brief: '', styleGoal: '自然光', script: '女孩走向门口，停下，然后退回房内。',
        scriptRevisions: [], references: [], aspectRatio: '16:9',
        assets: [{ id: 'person', kind: 'character', name: '女孩', description: '角色参考', prompt: '女孩',
                revisions: [{ id: 'ref1', number: 1, imagePath: path.join(root, 'reference.png'), prompt: '', changeRequest: '', createdAt: '' }], adoptedRevisionId: 'ref1' }],
        shots: [{ id: 'narrative-shot', order: 0, title: '门口', scriptSegment: '女孩走向门口，退回房内。', duration: 20, prompt: '叙事镜头', assetIds: ['person'], stale: false }],
        timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', frame: newFrameState(),
    };
    const segments: FrameVideoSegment[] = [0, 1].map(order => ({ id: `seg${order + 1}`, order, title: `第 ${order + 1} 片段`, duration: 10, prompt: `@图片1 女孩完成第 ${order + 1} 段动作。`, sourceShotIds: ['narrative-shot'], referenceAssetIds: ['person'] }));
    project.frame!.programs = [{ id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: '', segments }];
    project.frame!.selectedProgramId = 'program';
    const runtime = {
        store, options: { ffmpeg, ffprobe }, projectRoot: () => root,
        getProject: () => project, timestamp: () => new Date().toISOString(),
        resolveAsset: async (_id: string, filename: string) => ({ filename: path.resolve(root, filename) }),
    } as unknown as ProductionRuntime;
    const confirm = () => { store.put('project', project.id, project); };
    const adopt = async (index: number, color?: string) => {
        const program = getFrameProgram(project)!, segment = program.segments[index];
        const old = segment.adoptedTaskId ? store.get<ProductionTask>('task', segment.adoptedTaskId)! : undefined;
        const id = `${segment.id}-v${store.list<ProductionTask>('task').filter(task => task.targetId === segment.id).length + 1}`;
        const filename = path.join(root, `${id}.mp4`);
        if (color)
            await run(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=4`, '-t', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', filename]);
        else
            await fs.copyFile(old!.filePath!, filename);
        const task = { id, projectId: project.id, targetId: segment.id, targetType: 'segment', kind: 'video', status: 'completed', filePath: filename, createdAt: '',
            frame: { programId: program.id, segmentId: segment.id, inputSignature: frameSegmentSignature(project, program, segment), previousTaskId: program.segments[index - 1]?.adoptedTaskId, previousSegmentId: program.segments[index - 1]?.id, ...(index>0?{tailFramePath:'frozen-tail.png'}:{}) } } as ProductionTask;
        store.put('task', id, task);
        segment.adoptedTaskId = id;
        confirm();
        return task;
    };
    const mapping = async () => JSON.parse(await fs.readFile(path.join(openFilmRoot(runtime, project), 'project-map.json'), 'utf8')) as OpenFilmMap;
    await adopt(0, 'red');
    await adopt(1, 'blue');
    return { project, runtime, adopt, mapping, confirm };
}
test('FRAME prepares and synchronizes actual segment media independently of narrative shots and preserves manual edits', async (t) => {
    const f = await fixture(t);
    getFrameProgram(f.project)!.segments[1].continuityMode = 'independent';
    await f.adopt(1, 'blue');
    const initial = await prepareOpenFilm(f.runtime, f.project);
    assert.equal(f.project.shots.length, 1);
    assert.equal(initial.clips.length, 2);
    assert.equal(initial.duration, 20);
    assert.equal(initial.videoGatePassed, true);
    assert.deepEqual(initial.issues, []);
    assert.deepEqual(initial.clips.map(clip => [clip.sourceType, clip.sourceId, clip.shotId]), [['segment', 'seg1', undefined], ['segment', 'seg2', undefined]]);
    assert.deepEqual((await f.mapping()).clips.map(clip => clip.sourceShotIds), [['narrative-shot'], ['narrative-shot']]);
    const filename = openFilmPath(f.runtime, f.project);
    const html = await fs.readFile(filename, 'utf8'), doc = readFilmFile(html).doc!;
    assert.equal(doc.tracks[0].clips[0].attrs?.['data-segment-id'], 'seg1');
    assert.equal(doc.tracks[0].clips[0].attrs?.['data-shot-id'], undefined);
    doc.tracks[0].clips[0].attrs = { ...doc.tracks[0].clips[0].attrs, title: '人工标题' };
    await fs.writeFile(filename, filmHtml(doc, html));
    const read = await readOpenFilm(f.runtime, f.project);
    const trimmed = await saveOpenFilm(f.runtime, f.project, read.hash!, [{ type: 'trim', clipId: read.clips[0].id, inSeconds: 1, outSeconds: 6 }, { type: 'volume', clipId: read.clips[0].id, volume: 0.35 }]);
    assert.equal(trimmed.clips[1].at, 5);
    getFrameProgram(f.project)!.segments.push({ id: 'seg3', order: 2, title: '停稳', duration: 10, prompt: '@图片1 女孩停稳。', sourceShotIds: ['narrative-shot'], referenceAssetIds: ['person'] });
    await f.adopt(2, 'green');
    const pending = await readOpenFilm(f.runtime, f.project);
    assert(pending.issues.some(issue => issue.severity === 'warning'), 'newly adopted FRAME segment is available for explicit sync without blocking an existing shorter film');
    assert(pending.issues.every(issue=>issue.severity!=='error'));
    const synced = await saveOpenFilm(f.runtime, f.project, trimmed.hash!, [{ type: 'sync-sources' }]);
    assert.equal(synced.clips.length, 3);
    assert.deepEqual(synced.clips.map(clip => clip.at), [0, 5, 15]);
    assert.equal(synced.clips[0].inSeconds, 1);
    assert.equal(synced.clips[0].outSeconds, 6);
    assert.equal(synced.clips[0].volume, 0.35);
    assert.equal(synced.clips[0].src, initial.clips[0].src);
    assert.equal(readFilmFile(await fs.readFile(filename, 'utf8')).doc!.tracks[0].clips[0].attrs?.title, '人工标题');
    assert.deepEqual(synced.issues, []);
    assert.deepEqual((await readOpenFilm(f.runtime, f.project)).issues, []);
    // Removing an already-synced segment is an intentional edit, unlike failing
    // to sync a new source. The map preserves the distinction.
    const edited = readFilmFile(await fs.readFile(filename, 'utf8')).doc!;
    edited.tracks[0].clips.pop();
    await fs.writeFile(filename, filmHtml(edited));
    const shortened = await readOpenFilm(f.runtime, f.project);
    assert.equal(shortened.clips.length, 2);
    assert.deepEqual(shortened.issues, []);
});
test('FRAME adoption of a new task with identical video bytes updates OpenFilm provenance without replacing edited media', async (t) => {
    const f = await fixture(t), initial = await prepareOpenFilm(f.runtime, f.project);
    const trimmed = await saveOpenFilm(f.runtime, f.project, initial.hash!, [{ type: 'trim', clipId: initial.clips[1].id, inSeconds: 2, outSeconds: 8 }]);
    const oldMap = await f.mapping();
    const replacement = await f.adopt(1);
    const stale = await readOpenFilm(f.runtime, f.project);
    assert.equal(stale.clips[0].stale, false);
    assert.equal(stale.clips[1].stale, true);
    const synced = await saveOpenFilm(f.runtime, f.project, stale.hash!, [{ type: 'sync-sources' }]);
    const nextMap = await f.mapping();
    assert.equal(nextMap.clips[1].sourceTaskId, replacement.id);
    assert.equal(nextMap.clips[1].sourcePath, replacement.filePath);
    assert.equal(nextMap.clips[1].sourceHash, oldMap.clips[1].sourceHash);
    assert.equal(synced.clips[1].src, trimmed.clips[1].src);
    assert.equal(synced.clips[1].inSeconds, 2);
    assert.equal(synced.clips[1].outSeconds, 8);
    assert.notEqual(currentOpenFilmSignature(synced), currentOpenFilmSignature(trimmed));
    assert.deepEqual(synced.issues, []);
    assert.deepEqual((await readOpenFilm(f.runtime, f.project)).issues, []);
});
test('FRAME syncs a replaced predecessor without discarding a downstream video with a frozen tail', async (t) => {
    const f = await fixture(t), initial = await prepareOpenFilm(f.runtime, f.project);
    await f.adopt(0, 'yellow');
    const stale = await readOpenFilm(f.runtime, f.project);
    assert.deepEqual(stale.clips.map(clip => clip.stale), [true, false]);
    const synced = await saveOpenFilm(f.runtime, f.project, stale.hash!, [{ type: 'sync-sources' }]);
    assert.notEqual(synced.clips[0].src, initial.clips[0].src);
    assert.equal(synced.clips[1].src, initial.clips[1].src);
    assert.deepEqual(synced.issues, []);
    assert.equal(synced.videoGatePassed, true);
});
test('FRAME manual editor accepts its current timeline while a sibling has no adopted result',async t=>{
    const f=await fixture(t),program=getFrameProgram(f.project)!;
    delete program.segments[1].adoptedTaskId;
    f.confirm();
    const film=await prepareOpenFilm(f.runtime,f.project);
    assert.deepEqual(film.clips.map(clip=>clip.sourceId),[program.segments[0].id]);
    assert.equal(film.videoGatePassed,true);
    assert.equal(film.issues.length,0);
    f.project.openFilm={projectPath:'edit/openfilm',filmPath:'edit/openfilm/film.html',hash:film.hash!,aspectRatio:film.aspectRatio,updatedAt:''};
    f.project.lastExportTaskId='partial-export';
    const output=path.join(f.runtime.projectRoot(f.project.id),'partial-export.mp4');
    await fs.copyFile(f.runtime.store.get<ProductionTask>('task',program.segments[0].adoptedTaskId!)!.filePath!,output);
    f.runtime.store.put('task','partial-export',{id:'partial-export',projectId:f.project.id,kind:'export',status:'completed',filePath:output,exportSignature:currentOpenFilmSignature(film)});
    f.runtime.getTask=id=>f.runtime.store.get<ProductionTask>('task',String(id))!;
    const readState=async()=>await handleFrameAction('frame.state',{projectId:f.project.id},f.runtime) as FrameState;
    const ready=await readState();
    assert.equal(ready.ready!.video,false);
    assert.equal(ready.ready!.edit,true);
    await f.adopt(1,'green');
    invalidateWorkflowAfter(f.project,'video');
    assert.equal(f.project.lastExportTaskId,'partial-export');
    assert.equal((await readState()).ready!.edit,true);
    const unsynced=await readOpenFilm(f.runtime,f.project);
    assert.equal(unsynced.videoGatePassed,true);
    assert.deepEqual(unsynced.issues.map(issue=>issue.severity),['warning']);
    delete program.segments[0].adoptedTaskId;
    f.confirm();
    const invalid=await readOpenFilm(f.runtime,f.project);
    assert.equal(invalid.videoGatePassed,false);
    assert.ok(invalid.issues.some(issue=>issue.severity==='error'));
    assert.equal((await readState()).ready!.edit,false);
});
test('FRAME background sync replaces only videos already on the timeline and preserves the manual cut', async t=>{
    const f=await fixture(t),program=getFrameProgram(f.project)!;
    f.runtime.saveProject=project=>{Object.assign(f.project,project);f.confirm();return f.project;};
    f.runtime.resetStages=()=>{};
    delete program.segments[1].adoptedTaskId;
    const initial=await prepareOpenFilm(f.runtime,f.project);
    const cut=await saveOpenFilm(f.runtime,f.project,initial.hash!,[{type:'trim',clipId:initial.clips[0].id,inSeconds:1,outSeconds:7},{type:'volume',clipId:initial.clips[0].id,volume:.4}]);
    await f.adopt(0,'yellow');
    await f.adopt(1,'green');
    await withFrameAutomationContext(f.project.id,()=>handleOpenFilmAction('edits.save',{
        projectId:f.project.id,expectedHash:cut.hash,operations:[{type:'sync-sources'}],
    },f.runtime),'run');
    const synced=await readOpenFilm(f.runtime,f.project);
    assert.notEqual(synced.clips[0].src,cut.clips[0].src);
    assert.deepEqual(synced.clips.map(clip=>[clip.sourceId,clip.at,clip.inSeconds,clip.outSeconds,clip.volume]),[['seg1',0,1,7,.4]]);
    assert.deepEqual(synced.issues.map(issue=>issue.severity),['warning']);
    assert.equal((await f.mapping()).clips.some(clip=>clip.sourceId==='seg2'),false);
    const explicit=await saveOpenFilm(f.runtime,f.project,synced.hash!,[{type:'sync-sources'}]);
    assert.deepEqual(explicit.clips.map(clip=>clip.sourceId),['seg1','seg2']);
});
test('importing a recovered video uses its original task even when another current segment is unfinished', async (t) => {
    const {project,runtime}=await fixture(t);
    const original=getFrameProgram(project)!,segment=original.segments[0];
    const previous=runtime.store.get<ProductionTask>('task',segment.adoptedTaskId!)!;
    const failed={...previous,id:'original-failure',status:'failed',prompt:'原任务提示词',inputRevisionIds:['old-image']};
    runtime.store.put('task',failed.id,failed);
    const current=structuredClone(original);current.id='current';current.revision=2;current.segments[0].prompt='新方案提示词';current.segments[1].prompt='';
    project.frame!.programs.push(current);project.frame!.selectedProgramId=current.id;
    runtime.uid=()=> 'imported-task';
    runtime.newTask=(owner,kind,targetId,prompt,inputRevisionIds)=>({id:runtime.uid(),projectId:owner.id,kind,targetId,prompt,inputRevisionIds,status:'queued',createdAt:'',updatedAt:''});
    runtime.getTask=id=>runtime.store.get<ProductionTask>('task',String(id))!;
    runtime.saveTask=task=>{runtime.store.put('task',task.id,task);return task;};
    runtime.recordTaskEvent=id=>runtime.getTask(id);
    const imported=await handleMediaAction('tasks.importVideo',{projectId:project.id,segmentId:segment.id,taskId:failed.id,path:previous.filePath},runtime) as ProductionTask;
    assert.equal(imported.frame?.programId,original.id);
    assert.equal(imported.frame?.importSourceTaskId,failed.id);
    assert.equal(imported.prompt,failed.prompt);
    assert.deepEqual(imported.inputRevisionIds,failed.inputRevisionIds);
    assert.equal(frameVideoTaskMatches(project,current,current.segments[0],imported),false);
    assert.notEqual(current.segments[0].adoptedTaskId,imported.id);
    const unknown={...failed,id:'unknown-source',status:'unknown',submissionState:'unknown',remoteId:'same-remote',remoteResolution:undefined};
    runtime.store.put('task',unknown.id,unknown);
    runtime.active=new Map();runtime.queryControllers=new Map();
    runtime.uid=()=> 'resolved-import';
    const payload={projectId:project.id,segmentId:segment.id,taskId:unknown.id,path:previous.filePath};
    await assert.rejects(handleMediaAction('tasks.importVideo',{...payload,remoteId:'different-remote'},runtime),/标识与原任务不一致/);
    await handleMediaAction('tasks.importVideo',payload,runtime);
    assert.equal(runtime.getTask(unknown.id).status,'unknown');
    runtime.uid=()=> 'verified-import';
    await handleMediaAction('tasks.importVideo',{...payload,remoteId:'same-remote'},runtime);
    assert.equal(runtime.getTask(unknown.id).remoteResolution,'completed');
    assert.equal(runtime.getTask(unknown.id).status,'cancelled');
});
