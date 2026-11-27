import { frameProgramInputSignature } from '../src/main/production/frame/state';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import nodeFs, { promises as fs } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { Store } from '../src/main/core/store';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import { frameHash, getFrameProgram, newFrameState } from '../src/main/production/frame/state';
import { cancelFrameProgram, resumeFrameProgram } from '../src/main/production/frame/prompts';
import { promptFingerprint, promptGuidanceHash, promptHash, readPromptMediaSnapshot } from '../src/main/production/prompt-compilation';
import { projectSkillApplicationInstructions, projectSkillBinding } from '../src/main/production/skill-context';
import { withOriginalityBoundary } from '../src/main/production/asset-method';
type Json = Record<string, any>;
const delay = () => new Promise(resolve => setTimeout(resolve, 5));
const segmentPrompt = (index:number, ids:string[]) => `Prompt ${index} ${ids.map((_,position)=>'@图片'+(position+1)).join(' ')}`;
async function fixture(context: TestContext, subsets: string[][] = [['a', 'b'], ['c', 'a'], ['b']], sharedFile = false) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'frame-finalization-')));
    const store = new Store(path.join(root, 'db')), resourcesDir = path.join(root, 'resources'), projectRoot = path.join(root, 'p');
    await fs.mkdir(path.join(resourcesDir, 'frame'), { recursive: true });
    await fs.mkdir(path.join(projectRoot, 'skill'), { recursive: true });
    await fs.writeFile(path.join(projectRoot, 'skill', 'SKILL.md'), '# Test style\nPreserve the source.\n');
    await fs.symlink(path.resolve('resources/frame/vendor'), path.join(resourcesDir, 'frame', 'vendor'));
    await fs.writeFile(path.join(resourcesDir, 'frame', 'video-director.mjs'), `export const videoDirectorInput=value=>({...value,source_units:[]});
export const normalizeVideoProgramPlan=value=>value;
export const videoProgramSourceMetadata=()=>({});
export const assembleProgram=(outline,segments)=>({valid:true,output:{overview:'complete',segments}});`);
    await fs.writeFile(path.join(resourcesDir, 'frame', 'video-program-quality.mjs'), 'export const videoProgramQuality=()=>[];');
    const files = await Promise.all(['a', 'b', 'c'].map(async (id, index) => {
        const filename = path.join(projectRoot, id + '.bin');
        await fs.writeFile(filename, Buffer.alloc(2 * 1024 * 1024, index + 1));
        return filename;
    }));
    if (sharedFile)
        files[2] = files[0];
    const project: ProductionProject = { id: 'p', title: 'Finalization', brief: '', styleGoal: '', script: 'Source', scriptRevisions: [], references: [],
        assets: files.map((filename, index) => ({ id: ['a', 'b', 'c'][index], kind: 'character', name: ['a', 'b', 'c'][index], description: 'source', prompt: 'source', adoptedRevisionId: 'r', revisions: [{ id: 'r', number: 1, imagePath: filename, prompt: 'source', changeRequest: '', createdAt: '' }] })),
        shots: [{ id: 'shot', order: 0, title: 'source', scriptSegment: 'Source', duration: 10, prompt: 'source', assetIds: ['a', 'b', 'c'], stale: false }], timeline: [], musicVolume: 1, aspectRatio: '16:9', skillSnapshotPath: 'skill', createdAt: '', updatedAt: '', frame: newFrameState() };
    project.frame!.promptTaskId = 'prompt-task';
    let finalizing = false, referenceVisits = 0;
    const runtime = { store, options: { resourcesDir, core: {}, emit() { } }, active: new Map(), busyProjects: new Set(),
        projectRoot: () => projectRoot, getProject: () => store.get<ProductionProject>('project', 'p')!,
        saveProject: (value: ProductionProject) => { store.put('project', 'p', value); return value; },
        timestamp: () => new Date().toISOString(), uid: randomUUID, isClosed: () => false, closeStoreWhenIdle() { },
        withSubmissionLock: async (_key: string, work: () => Promise<unknown>) => work(),
        resolveAsset: async (_id: string, filename: string) => {
            if (finalizing && files.includes(filename))
                await fixtureState.onReference?.(++referenceVisits, filename);
            return { filename: await fs.realpath(filename), root };
        },
    } as unknown as ProductionRuntime;
    const fixtureState: {
        onReference?: (visit: number, filename: string) => Promise<void>;
        finalizeDuration?: number;
    } = {};
    store.put('project', 'p', project);
    const images = await Promise.all(files.map(async (filename, index) => {
        const bytes = await fs.readFile(filename), frozen = path.join(projectRoot, `frozen-${index}.bin`);
        await fs.writeFile(frozen, bytes);
        return { id: ['a', 'b', 'c'][index], path: frozen, hash: frameHash(bytes.toString('base64')), rawHash: promptHash(bytes) };
    }));
    const projectSkill = await projectSkillApplicationInstructions(runtime, project, 'video');
    const guidanceHash = await promptGuidanceHash(resourcesDir, 'video');
    const segments = subsets.map((ids, index) => ({ title: `Segment ${index}`, duration_sec: 10, reference_ids: ids, source_unit_ids: [], output: { prompt: segmentPrompt(index, ids), candidate_notes: [] } }));
    store.put('frame-prompt-task', 'prompt-task', { id: 'prompt-task', projectId: 'p', status: 'interrupted', phase: 'segment', segmentIndex: segments.length - 1,
        inputSignature: frameProgramInputSignature(project), route: 'direct', notes: '', createdAt: '', updatedAt: '', completedSegments: segments.length,
        request: { source_script: { text: 'Source' }, source_units: [], dialogue_authority: 'codex' }, projectSkill, skillBinding: projectSkillBinding(project), guidanceHash, images,
        outline: { segments: segments.map(() => ({})) }, segments });
    const originalPut = store.put.bind(store);
    context.mock.method(store, 'put', ((...args: Parameters<Store['put']>) => {
        const value = args[2] as Json;
        if (args[0] === 'frame-prompt-task') {
            finalizing = value.timing?.active?.some((span: Json) => span.phase === 'finalize') || false;
            const completed = value.timing?.recent?.findLast((span: Json) => span.phase === 'finalize');
            if (completed)
                fixtureState.finalizeDuration = completed.monotonicDurationMs;
        }
        return originalPut(...args);
    }) as Store['put']);
    context.after(async () => {
        for (const controller of runtime.active.values())
            controller.abort();
        while (runtime.active.size)
            await delay();
        context.mock.restoreAll();
        syncBuiltinESMExports();
        store.close();
        await fs.rm(root, { recursive: true, force: true });
    });
    const streams: string[] = [], reads: string[] = [];
    const originalStream = nodeFs.createReadStream, originalRead = fs.readFile.bind(fs);
    context.mock.method(nodeFs, 'createReadStream', ((...args: Parameters<typeof nodeFs.createReadStream>) => {
        if (finalizing && files.includes(String(args[0])))
            streams.push(String(args[0]));
        return originalStream(...args);
    }) as typeof nodeFs.createReadStream);
    syncBuiltinESMExports();
    context.mock.method(fs, 'readFile', ((...args: Parameters<typeof fs.readFile>) => {
        if (finalizing && files.includes(String(args[0])))
            reads.push(String(args[0]));
        return originalRead(...args);
    }) as typeof fs.readFile);
    return { runtime, files, images, projectSkill, guidanceHash, fixtureState, streams, reads,
        project: () => runtime.getProject('p'), task: () => store.get<Json>('frame-prompt-task', 'prompt-task')!,
        async run() {
            await resumeFrameProgram(runtime, { projectId: 'p', id: 'prompt-task' });
            for (let index = 0; index < 2000 && runtime.active.size; index++)
                await delay();
            assert.equal(runtime.active.size, 0, 'finalization must settle');
            return this.task();
        } };
}
test('finalization reuses each unique reference snapshot across ordered subsets and retains full final content checks', async (context) => {
    const subsets = Array.from({ length: 100 }, (_, index) => index % 2 ? ['c', 'a'] : ['a', 'b', 'c']);
    const fixtureState = await fixture(context, subsets), expectedProject = fixtureState.project();
    const expected = await Promise.all(subsets.map((ids, index) => promptFingerprint(expectedProject, fixtureState.projectSkill, withOriginalityBoundary(segmentPrompt(index, ids), 'video'), ids.map(id => fixtureState.files[['a', 'b', 'c'].indexOf(id)]), 'video', undefined, 10)));
    const task = await fixtureState.run();
    assert.equal(task.status, 'completed', task.error);
    const program = getFrameProgram(fixtureState.project())!;
    assert.deepEqual(program.segments.map(segment => segment.promptCompilation?.fingerprint), expected);
    assert.deepEqual(fixtureState.streams.sort(), fixtureState.files.slice().sort());
    assert.deepEqual(fixtureState.reads.sort(), fixtureState.files.slice().sort());
    context.diagnostic(JSON.stringify({ segments: 100, referenceBytes: 3 * 2 * 1024 * 1024, finalizeMs: fixtureState.fixtureState.finalizeDuration, snapshotReads: fixtureState.streams.length, finalContentReads: fixtureState.reads.length }));
});
test('snapshot fingerprints match independent reads with ordering, duplicate paths and multiple subsets', async (context) => {
    const fixtureState = await fixture(context), project = fixtureState.project(), files = fixtureState.files;
    const snapshot = await readPromptMediaSnapshot([files[2], files[0], files[0], files[1]]);
    for (const subset of [[files[1]], [files[0], files[2]], [files[2], files[0], files[2]], []]) {
        const args = [project, fixtureState.projectSkill, 'prompt', subset, 'video', undefined, 10] as const;
        assert.equal(await promptFingerprint(...args, '', [], snapshot), await promptFingerprint(...args));
    }
});
test('distinct asset IDs sharing one source file each match their recorded hash with one read per verification phase', async (context) => {
    const fixtureState = await fixture(context, [['c', 'a'], ['b', 'a']], true);
    const task = await fixtureState.run();
    assert.equal(task.status, 'completed', task.error);
    assert.equal(getFrameProgram(fixtureState.project())!.segments.length, 2);
    assert.equal(fixtureState.streams.length, 2);
    assert.equal(fixtureState.reads.length, 2);
    assert.deepEqual(new Set(fixtureState.streams), new Set(fixtureState.files));
    assert.deepEqual(new Set(fixtureState.reads), new Set(fixtureState.files));
});
for (const phase of ['before snapshot', 'after snapshot'] as const) {
    test(`same-size same-mtime reference replacement ${phase} rejects finalization without saving a program`, async (context) => {
        const fixtureState = await fixture(context);
        fixtureState.fixtureState.onReference = async (visit, filename) => {
            if (visit !== (phase === 'before snapshot' ? 1 : 4))
                return;
            const stat = await fs.stat(filename), bytes = await fs.readFile(filename);
            bytes[0] ^= 255;
            await fs.writeFile(filename, bytes);
            await fs.utimes(filename, stat.atime, stat.mtime);
            assert.equal((await fs.stat(filename)).size, stat.size);
        };
        const task = await fixtureState.run();
        assert.equal(task.status, 'failed');
        assert.match(task.error, /图片内容已变化/);
        assert.equal(getFrameProgram(fixtureState.project()), undefined);
        assert.equal(fixtureState.project().frame!.programs.length, 0);
    });
}
test('a missing reference during finalization preserves the task and saves no program', async (context) => {
    const fixtureState = await fixture(context);
    fixtureState.fixtureState.onReference = async (visit, filename) => { if (visit === 1)
        await fs.unlink(filename); };
    const task = await fixtureState.run();
    assert.equal(task.status, 'failed');
    assert.match(task.error, /ENOENT/);
    assert.equal(fixtureState.project().frame!.programs.length, 0);
    assert.equal(task.segments.length, 3);
});
test('cancellation while resolving finalization references stops before hashing or saving a program', async (context) => {
    const fixtureState = await fixture(context);
    fixtureState.fixtureState.onReference = async (visit) => { if (visit === 1)
        cancelFrameProgram(fixtureState.runtime, { projectId: 'p', id: 'prompt-task' }); };
    const task = await fixtureState.run();
    assert.equal(task.status, 'cancelled');
    assert.equal(fixtureState.streams.length, 0);
    assert.equal(fixtureState.project().frame!.programs.length, 0);
});
test('cancellation during the first snapshot stream prevents reading later references or saving a program', async (context) => {
    const fixtureState = await fixture(context), originalStream = nodeFs.createReadStream;
    context.mock.method(nodeFs, 'createReadStream', ((...args: Parameters<typeof nodeFs.createReadStream>) => {
        const stream = originalStream(...args);
        if (args[1] && typeof args[1] === 'object' && args[1].signal)
            cancelFrameProgram(fixtureState.runtime, { projectId: 'p', id: 'prompt-task' });
        return stream;
    }) as typeof nodeFs.createReadStream);
    syncBuiltinESMExports();
    const task = await fixtureState.run();
    assert.equal(task.status, 'cancelled');
    assert.equal(fixtureState.streams.length, 1);
    assert.equal(fixtureState.reads.length, 0);
    assert.equal(fixtureState.project().frame!.programs.length, 0);
});
test('finalization saves against the latest project after asynchronous reference verification', async (context) => {
    const fixtureState = await fixture(context);
    fixtureState.fixtureState.onReference = async (visit) => {
        if (visit !== 4)
            return;
        const project = fixtureState.project();
        project.title = 'Concurrent title';
        fixtureState.runtime.saveProject(project);
    };
    const task = await fixtureState.run();
    assert.equal(task.status, 'completed', task.error);
    assert.equal(fixtureState.project().title, 'Concurrent title');
    assert.equal(fixtureState.project().frame!.programs.length, 1);
});
