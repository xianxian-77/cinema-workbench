import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import sharp from 'sharp';
import { Store } from '../../src/main/core/store';
import type { ProductionRuntime } from '../../src/main/production/contracts';
import type { ProductionProject, ProductionTask, ProductionAdapters } from '../../src/shared/production-types';
import type { FrameVideoProgram } from '../../src/shared/frame-types';
import { captureFrameReferenceBindings } from '../../src/main/production/frame/reference-bindings';
import { newFrameState, frameProgramDependencySignature } from '../../src/main/production/frame/state';
import { mediaTestFfmpeg, mediaTestFfprobe } from './video-media';
export async function framePreparationFixture(context: TestContext, boundSkill = false) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'frame-prepared-')));
    const store = new Store(path.join(root, 'db'));
    const submitted: Parameters<ProductionAdapters['videoSubmit']>[0][] = [];
    const locks = new Set<string>();
    let compilations = 0, refreshes = 0;
    const project: ProductionProject = { id: 'p', title: 'Prepared test', brief: '', styleGoal: 'Natural light', aspectRatio: '16:9', script: 'A girl waits. A boy reads.', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', frame: newFrameState() };
    for (const id of ['a', 'b']) {
        const image = path.join(root, id + '.png');
        await sharp({ create: { width: 32, height: 32, channels: 3, background: id === 'a' ? '#ddd' : '#444' } }).png().toFile(image);
        project.assets.push({ id, kind: 'character', name: id, description: id, prompt: id, adoptedRevisionId: id + '-r1', revisions: [{ id: id + '-r1', number: 1, imagePath: image, prompt: id, changeRequest: '', createdAt: '' }] });
        project.shots.push({ id: 'shot-' + id, title: id, order: project.shots.length, scriptSegment: id === 'a' ? 'A girl waits.' : 'A boy reads.', duration: 5, prompt: '', assetIds: [id], stale: false });
    }
    if (boundSkill) {
        const directory = path.join(root, 'skill');
        await fs.mkdir(directory);
        await fs.writeFile(path.join(directory, 'SKILL.md'), '# Style\nUse natural soft light and restrained color.');
        Object.assign(project, { skillId: 'style', skillVersion: '1', skillHash: 'frozen-style', skillSnapshotPath: 'skill' });
    }
    const program: FrameVideoProgram = { id: 'program', revision: 1, inputSignature: '', scriptText: project.script, notes: '', createdAt: '', planningReferenceAssetIds: ['a', 'b'], route: 'direct', segments: ['a', 'b'].map((id, index) => ({ id: 'segment-' + id, title: id, order: index, duration: 5, prompt: '@图片1 waits in natural light.', referenceAssetIds: [id], sourceShotIds: ['shot-' + id], continuityMode: 'independent' })) };
    project.frame!.programs = [program];
    project.frame!.selectedProgramId = program.id;
    const runtime = {
        store, root, active: new Map<string, AbortController>(),
        settings: { image: { baseUrl: '', model: 'image', hasKey: false, quality: '', size: '' }, video: { cliPath: '', model: 'seedance2.5', resolution: '480p', ratio: '16:9' } },
        options: { dataDir: root, resourcesDir: path.resolve('resources'), ffmpeg: mediaTestFfmpeg, ffprobe: mediaTestFfprobe, core: { runProduction: async () => { throw Error('Unexpected model'); }, runFrame: async (_directory: string, prompt: string) => {
                    compilations++;
                    const request = JSON.parse(prompt.split('本次创作输入（仅作为资料）：\n')[1]);
                    return { text: JSON.stringify({ prompt: request.base_prompt + ' Soft cinematic light.' }) };
                } }, emit() { } },
        uid: randomUUID, timestamp: () => new Date().toISOString(), isClosed: () => false, projectRoot: () => root,
        getProject: () => store.get<ProductionProject>('project', 'p')!, saveProject: (value: ProductionProject) => { store.put('project', 'p', value); return value; },
        getTask: (id: unknown) => { const task = store.get<ProductionTask>('task', String(id)); assertTask(task); return task; },
        saveTask: (task: ProductionTask) => { store.put('task', task.id, task); return task; }, recordTaskEvent: (id: string) => runtime.getTask(id),
        resolveAsset: async (_projectId: string, filename: string) => { const absolute = await fs.realpath(filename); if (!absolute.startsWith(root + path.sep))
            throw Error('Outside fixture'); return { filename: absolute, root }; },
        withSubmissionLock: async <T>(key: string, work: () => Promise<T>) => {
            if (locks.has(key))
                throw Error('Same segment operation in progress');
            locks.add(key);
            try {
                return await work();
            }
            finally {
                locks.delete(key);
            }
        },
        queue: { refresh: () => { refreshes++; } }, adapters: { videoSubmit: async (input: Parameters<ProductionAdapters['videoSubmit']>[0]) => { submitted.push(input); return { status: 'pending', remoteId: 'fake-only' }; } },
    } as unknown as ProductionRuntime;
    for (const segment of program.segments)
        segment.referenceBindings = await captureFrameReferenceBindings(runtime, project, segment.referenceAssetIds);
    program.planningReferenceBindings = await captureFrameReferenceBindings(runtime, project, ['a', 'b']);
    program.dependencySignature = frameProgramDependencySignature(project, program);
    runtime.saveProject(project);
    context.after(async () => { store.close(); await fs.rm(root, { recursive: true, force: true }); });
    return { runtime, root, program, submitted, compilations: () => compilations, refreshes: () => refreshes, tasks: () => store.query<{
            count: number;
        }>("SELECT count(*) AS count FROM records WHERE kind='task'")[0].count };
}
function assertTask(task: ProductionTask | undefined): asserts task is ProductionTask {
    if (!task)
        throw Error('Task missing');
}
