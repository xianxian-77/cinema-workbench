import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { handleFrameReferenceAction, prepareFrameInputReferences } from '../src/main/production/frame/reference-inputs';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import { frameReferenceDefaultName, frameReferenceDisplayName, frameReferenceNameIsAutomatic, frameReferenceNameNeedsRepair } from '../src/shared/frame-references';
test('opaque legacy reference names become stable human-readable names without overriding manual names', () => {
    const opaque = 'e40b9e6a4f0fb2a02c11979b2e023b14';
    const references = [
        { id: 'r1', type: 'character' as const, name: opaque, note: '参考角色', imagePath: '/r1.png' },
        { id: 'r2', type: 'character' as const, name: '红虫', note: '保留身份', imagePath: '/r2.png' },
        { id: 'r3', type: 'scene' as const, name: '场景参考 1', note: '参考场景', imagePath: '/r3.png' },
    ];
    assert.equal(frameReferenceNameNeedsRepair(references[0]), true);
    assert.equal(frameReferenceNameNeedsRepair(references[1]), false);
    assert.equal(frameReferenceDisplayName(references[0], references, 0), '角色参考 1');
    assert.equal(frameReferenceDisplayName(references[1], references, 1), '红虫');
    assert.equal(frameReferenceNameIsAutomatic('参考图 3'), true);
    assert.equal(frameReferenceNameIsAutomatic('角色参考 3'), true);
    assert.equal(frameReferenceNameIsAutomatic('红虫角色参考'), false);
    assert.equal(frameReferenceDefaultName(references, 2, 'scene'), '场景参考 1');
});
test('creative references persist real copied images and explicit purposes without changing the script', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'frame-reference-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let project = { id: 'p', script: '原稿保持不变', frame: { version: 1, programs: [] } } as unknown as ProductionProject;
    const runtime = { uid: randomUUID, active: new Map(), isClosed: () => false, closeStoreWhenIdle() { }, busyProjects: new Set(), getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => project = value, projectRoot: () => root,
        resolveAsset: async (_id: string, filename: string) => { const resolved = await fs.realpath(filename); assert(resolved.startsWith(root + path.sep)); return { root, filename: resolved }; } } as unknown as ProductionRuntime;
    const input = path.join(root, 'upload.png');
    await sharp({ create: { width: 24, height: 24, channels: 3, background: '#abc' } }).png().toFile(input);
    await handleFrameReferenceAction('frame.references.upload', { projectId: 'p', path: input }, runtime);
    const references = (project.frame as any).creativeReferences;
    assert.notEqual(references[0].imagePath, input);
    assert.deepEqual(await fs.readFile(references[0].imagePath), await fs.readFile(input));
    assert.match(references[0].contentHash, /^[a-f0-9]{64}$/);
    assert.equal(references[0].name, '构图参考 1');
    await handleFrameReferenceAction('frame.references.upload', { projectId: 'p', path: input }, runtime);
    assert.equal((project.frame as any).creativeReferences.length, 1, '同一内容不要重复复制和建立参考记录');
    await handleFrameReferenceAction('frame.references.update', { projectId: 'p', id: references[0].id, name: '室内', type: 'scene', note: '仅采用窗光方向，不采用人物。' }, runtime);
    const prepared = await prepareFrameInputReferences(runtime, project);
    assert.equal(prepared.images.length, 1);
    assert.equal(prepared.visualReferences[0].note, '仅采用窗光方向，不采用人物。');
    assert.equal(project.script, '原稿保持不变');
    await handleFrameReferenceAction('frame.references.update', { projectId: 'p', id: references[0].id, name: '室内', type: 'scene', note: '' }, runtime);
    const inferred = await prepareFrameInputReferences(runtime, project);
    assert.match(inferred.visualReferences[0].note, /请 Codex 观察「室内」/);
    runtime.busyProjects.add('p');
    const concurrent = path.join(root, 'concurrent.png');
    await sharp({ create: { width: 24, height: 24, channels: 3, background: '#123' } }).png().toFile(concurrent);
    await handleFrameReferenceAction('frame.references.upload', { projectId: 'p', path: concurrent, type: 'scene' }, runtime);
    const newReference=project.frame!.creativeReferences!.at(-1)!;
    await handleFrameReferenceAction('frame.references.update', { projectId: 'p', id: newReference.id, note: '可在文字生成期间修改' }, runtime);
    assert.equal(project.frame!.creativeReferences!.at(-1)!.note, '可在文字生成期间修改');
    await handleFrameReferenceAction('frame.references.remove', { projectId: 'p', id: newReference.id }, runtime);
    project.frame!.assetReferences = { hero: { assetIds: [], notes: '保留用途', creativeReferenceIds: [references[0].id] }, other: { assetIds: [], notes: '其他资产', creativeReferenceIds: [references[0].id] } };
    await handleFrameReferenceAction('frame.references.remove', { projectId: 'p', id: references[0].id }, runtime);
    assert.deepEqual(project.frame!.assetReferences.hero.creativeReferenceIds, []);
    assert.deepEqual(project.frame!.assetReferences.other.creativeReferenceIds, []);
    assert.equal(project.frame!.assetReferences.hero.notes, '保留用途');
    assert.equal((await prepareFrameInputReferences(runtime, project)).images.length, 0);
    assert.equal(runtime.busyProjects.has('p'), true);
    await fs.access(references[0].imagePath);
    const before = await fs.readdir(path.join(root, 'frame', 'references'));
    runtime.isClosed = () => { assert.equal(runtime.active.size, 1); return true; };
    await assert.rejects(handleFrameReferenceAction('frame.references.upload', { projectId: 'p', path: input }, runtime), /应用已关闭/);
    assert.equal(runtime.active.size, 0);
    assert.deepEqual(await fs.readdir(path.join(root, 'frame', 'references')), before);
});
