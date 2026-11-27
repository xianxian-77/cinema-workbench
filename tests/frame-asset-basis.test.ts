import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { ProductionProject, ProductionTask } from '../src/shared/production-types';
import type { MediaExecutionPort } from '../src/main/production/media-execution-port';
import { captureFrameAssetBasis } from '../src/main/production/frame/asset-basis';
import { executeMediaTask } from '../src/main/production/media-task-execution';
test('queued legacy variant rejects basis bytes changed during prompt compilation before reserving any paid submission', async (context) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'frame-basis-queue-'));
    context.after(() => fs.rm(directory, { recursive: true, force: true }));
    const filename = path.join(directory, 'basis.png');
    await fs.writeFile(filename, 'initial immutable image bytes');
    const project: ProductionProject = { id: 'project', title: 'Basis queue', brief: '', styleGoal: '', script: '', references: [], scriptRevisions: [], shots: [], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', frame: { version: 1, programs: [] }, assets: [
            { id: 'subject', kind: 'character', name: 'Subject', description: '', prompt: '', revisions: [{ id: 'basis-v1', number: 1, imagePath: filename, prompt: '', changeRequest: '', createdAt: '' }], adoptedRevisionId: 'basis-v1' },
            { id: 'variant', parentAssetId: 'subject', kind: 'character', name: 'Alternate material', description: '', prompt: '', revisions: [], library: { role: 'variant', subjectId: 'subject', traits: { material: ['crystal'] } } },
        ] };
    const resolveAsset = async () => ({ filename, root: directory });
    project.assets[1].library!.basis = await captureFrameAssetBasis({ resolveAsset }, project, [{ assetId: 'subject', revisionId: 'basis-v1' }]);
    const task: ProductionTask = { id: 'task', projectId: project.id, targetId: 'variant', kind: 'image', status: 'queued', prompt: 'Frozen design', inputImagePaths: [filename], inputRevisionIds: ['basis-v1'], createdAt: '', updatedAt: '' };
    let reserved = 0, submitted = 0;
    const port: MediaExecutionPort = {
        ffmpeg: 'unused', ffprobe: 'unused', projectRoot: () => directory, getProject: () => project, getTask: () => task, saveTask: value => value, projectTasks: () => [task], resolveAsset,
        applySkill: async () => { await fs.writeFile(filename, 'replacement bytes with the exact same path'); },
        assertSkillCurrent() { }, reserveSubmission() { reserved++; }, recordTaskEvent: () => task,
        submitImage: async () => { submitted++; throw Error('must never submit'); }, submitVideo: async () => { throw Error('must never submit video'); },
        completeImage: async () => task, completeVideo: async () => task, validatePrevis: async () => { throw Error('unexpected previs'); }, isClosed: () => false,
    };
    await assert.rejects(executeMediaTask(port, task, new AbortController().signal), /固定基准图片内容已变化/);
    assert.equal(reserved, 0);
    assert.equal(submitted, 0);
});
