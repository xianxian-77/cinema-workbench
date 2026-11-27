import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { AssetRevision, ProductionAsset, ProductionProject } from '../src/shared/production-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
import { frameAssetAdoptedUsable, frameAssetTreeCurrent, frameAvailableAssets, frameDefaultPlanningReferenceIds } from '../src/shared/frame-asset-state';
import { frameCreativeReferenceSnapshots, frameEffectiveCreativeReferenceIds, frameInheritedCreativeReferenceIds, frameNormalizeReferenceScopes, frameProjectCreativeReferences, frameUnboundProjectReferenceIds } from '../src/shared/frame-references';
import { frameScriptSignature, frameStageSignatures } from '../src/main/production/frame/state';
import { handleFrameReferenceAction, inheritProjectCreativeReferences, prepareFrameInputReferences } from '../src/main/production/frame/reference-inputs';
import { frameAssetPromptContext } from '../src/main/production/frame/asset-prompt-context';
import { frameStoryFingerprint } from '../src/main/production/frame/story-source';
import { summarizeFrameProjection, frameWorkbenchSummaries } from '../src/main/production/frame/summary';
import { Store } from '../src/main/core/store';
import { handleFrameContentAction } from '../src/main/production/frame/content';
import { frameSourceUnits } from '../src/shared/frame-source';
import type { FrameBreakdownCandidate } from '../src/shared/frame-types';
import type { FrameStoryVersion } from '../src/shared/frame-story';
const revision = (id: string, sourceRevisionIds?: string[]): AssetRevision => ({ id, number: 1, imagePath: `/fixture/${id}.png`, prompt: '', changeRequest: '', createdAt: '', ...(sourceRevisionIds ? { sourceRevisionIds } : {}) });
const asset = (id: string, revisionId = id + '1', sources?: string[], parentAssetId?: string): ProductionAsset => ({ id, name: id, kind: 'prop', description: id, prompt: id, revisions: [revision(revisionId, sources)], adoptedRevisionId: revisionId, ...(parentAssetId ? { parentAssetId } : {}) });
function projectFixture(): ProductionProject {
    return { id: 'p', title: '测试', brief: '', styleGoal: '', script: '女孩在门口停下，抬头观察窗外的雨。', scriptRevisions: [], assets: [], shots: [], timeline: [], references: [], musicVolume: .2, createdAt: '', updatedAt: '', frame: { version: 1, programs: [] } };
}
test('automatic asset dependencies follow the full current graph while explicit fixed revisions remain stable', () => {
    const project = projectFixture();
    const upstream = asset('C', 'c2'), middle = asset('B', 'b1', ['c1'], 'C'), downstream = asset('A', 'a1', ['b1']);
    project.assets = [upstream, middle, downstream];
    project.frame!.assetReferences = { A: { assetIds: ['B'], notes: '' } };
    assert.equal(frameAssetTreeCurrent(project, middle), false);
    assert.equal(frameAssetAdoptedUsable(project, downstream), false);
    assert.deepEqual(frameAvailableAssets(project).map(item => item.id), ['C']);
    project.frame!.assetReferences.A.assetRevisionIds = { B: 'b1' };
    assert.equal(frameAssetAdoptedUsable(project, downstream), true, 'the explicit frozen image remains usable even if its original source later changes');
    middle.revisions.push(revision('b2', ['c2']));
    middle.adoptedRevisionId = 'b2';
    assert.equal(frameAssetAdoptedUsable(project, downstream), true, 'adopting a newer B image must not change the meaning of the fixed B1 choice');
    delete project.frame!.assetReferences.A.assetRevisionIds;
    assert.equal(frameAssetAdoptedUsable(project, downstream), false);
    middle.adoptedRevisionId = 'b1';
    middle.parentAssetId = undefined;
    project.frame!.assetReferences.B = { assetIds: ['A'], notes: '' };
    assert.equal(frameAssetAdoptedUsable(project, downstream), false, 'automatic cycles terminate as unavailable');
});
test('new video plans use adopted characters without reviving historical props or atmosphere sheets', () => {
    const project = projectFixture(), room = asset('room'), sink = asset('sink', 'sink1', undefined, 'room'), old = asset('old'), mood = { ...asset('mood'), purpose: 'atmosphere' as const, sourceEpisodeId: project.id };
    const hero = { ...asset('hero', 'hero1', ['room0']), kind: 'character' as const };
    const oldLook = { ...asset('look', 'look1', undefined, hero.id), kind: 'character' as const };
    project.assets = [room, sink, old, mood, hero, oldLook];
    project.frame!.assetReferences = { hero: { assetIds: [room.id], notes: '' } };
    project.shots = [{ id: 'shot', order: 1, title: '水槽旁', duration: 5, prompt: '', scriptSegment: '', assetIds: ['sink', 'look', 'mood'], stale: false }];
    assert.equal(frameAssetTreeCurrent(project, hero), false, 'the original design reference no longer matches');
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), ['hero']);
    project.shots[0].assetIds = [];
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), [], 'unbound shots must not revive old adopted assets');
});
test('reference scopes preserve explicit project choices and never promote detached legacy asset references', () => {
    const project = projectFixture();
    project.frame!.creativeReferences = ['global', 'legacy-asset', 'explicit-global', 'explicit-asset'].map(id => ({ id, name: id, type: 'form', note: id, imagePath: `/${id}.png`, ...(id === 'explicit-global' ? { scope: 'project' as const } : id === 'explicit-asset' ? { scope: 'asset' as const } : {}) }));
    project.frame!.assetReferences = { hero: { assetIds: [], notes: '', creativeReferenceIds: ['legacy-asset', 'explicit-global'] } };
    assert.deepEqual(frameProjectCreativeReferences(project).map(item => item.id), ['global', 'explicit-global']);
    frameNormalizeReferenceScopes(project);
    project.frame!.assetReferences.hero.creativeReferenceIds = [];
    assert.deepEqual(frameProjectCreativeReferences(project).map(item => item.id), ['global', 'explicit-global']);
});
test('screenplay uploads inherit into matching asset kinds without crossing identity categories', () => {
    const project = projectFixture();
    project.frame!.creativeReferences = [
        { id: 'hero', name: '角色', type: 'character', note: '身份', imagePath: '/hero.png', scope: 'project' },
        { id: 'room', name: '场景', type: 'scene', note: '空间', imagePath: '/room.png', scope: 'project' },
        { id: 'form', name: '形体', type: 'form', note: '比例', imagePath: '/form.png', scope: 'project' },
    ];
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'character'), ['hero', 'form']);
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'scene'), ['room', 'form']);
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'prop'), ['form']);
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'atmosphere'), ['hero', 'room', 'form']);
});
test('project character references follow their named identity instead of attaching every character to every asset', () => {
    const project = projectFixture(), red: ProductionAsset = { id: 'red', name: '红虫', kind: 'character', description: '', prompt: '', revisions: [] }, gray: ProductionAsset = { id: 'gray', name: '灰壳米虫', kind: 'character', description: '', prompt: '', revisions: [] };
    project.assets = [red, gray];
    project.frame!.creativeReferences = [
        { id: 'red-reference', name: '红色蠕虫', type: 'character', note: '红虫身份', imagePath: '/red.png', scope: 'project' },
        { id: 'gray-reference', name: '灰壳米虫新版.png', type: 'character', note: '米虫身份', imagePath: '/gray.png', scope: 'project' },
        { id: 'ambiguous-character', name: '角色参考', type: 'character', note: '身份', imagePath: '/generic.png', scope: 'project' },
        { id: 'form', name: '形体参考', type: 'form', note: '比例', imagePath: '/form.png', scope: 'project' },
    ];
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'character', red), ['red-reference', 'form']);
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'character', gray), ['gray-reference', 'form']);
    assert.deepEqual(frameUnboundProjectReferenceIds(project, 'character', red), ['gray-reference', 'ambiguous-character']);
    project.frame!.assetReferences = { red: { assetIds: [], notes: '', creativeReferenceIds: ['red-reference', 'gray-reference', 'ambiguous-character', 'form'] } };
    assert.equal(inheritProjectCreativeReferences(project, red), true);
    assert.deepEqual(project.frame!.assetReferences.red.creativeReferenceIds, ['red-reference', 'gray-reference', 'ambiguous-character', 'form'], 'explicit saved selections stay visible until the user changes them');
    project.frame!.assetReferences.red.creativeReferenceIds = ['red-reference', 'gray-reference', 'ambiguous-character', 'form'];
    assert.equal(inheritProjectCreativeReferences(project, red), false);
    assert.deepEqual(project.frame!.assetReferences.red.creativeReferenceIds, ['red-reference', 'gray-reference', 'ambiguous-character', 'form'], 'reviewed selections survive automatic matching');
    assert.deepEqual(frameUnboundProjectReferenceIds(project, 'character', red), []);
    project.frame!.creativeReferences.push({ id: 'new', name: '新角色参考', type: 'character', note: '身份', imagePath: '/new.png', scope: 'project' });
    assert.deepEqual(frameUnboundProjectReferenceIds(project, 'character', red), ['new']);
});
test('a reference naming multiple character identities stays unassigned instead of choosing the longest name', () => {
    const project = projectFixture(), red: ProductionAsset = { id: 'red', name: '红虫', kind: 'character', description: '', prompt: '', revisions: [] }, gray: ProductionAsset = { id: 'gray', name: '灰壳米虫', kind: 'character', description: '', prompt: '', revisions: [] };
    project.assets = [red, gray];
    project.frame!.creativeReferences = [{ id: 'shared', name: '角色参考', type: 'character', note: '红虫和灰壳米虫争抢米饭时使用', imagePath: '/shared.png', scope: 'project' }];
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'character', red), []);
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'character', gray), []);
    assert.deepEqual(frameUnboundProjectReferenceIds(project, 'character', red), ['shared']);
});
test('saving an empty reference choice excludes all current project uploads even if later identity edits change matching', async () => {
    let project = projectFixture();
    const hero = { ...asset('hero'), name: 'Alice', kind: 'character' as const }, other = { ...asset('other'), name: 'Beatrice', kind: 'character' as const };
    project.assets = [hero, other];
    project.frame!.creativeReferences = [{ id: 'other-ref', name: 'Beatrice', type: 'character', note: 'Beatrice face', imagePath: '/other.png', scope: 'project' }];
    const runtime = { busyProjects: new Set(), busyScopes: new Set(), getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => { project = value; return value; }, assetOf: (value: ProductionProject, id: string) => value.assets.find(item => item.id === id)! } as unknown as ProductionRuntime;
    await handleFrameContentAction('frame.asset.updateReferences', { projectId: 'p', assetId: 'hero', referenceAssetIds: [], creativeReferenceIds: [] }, runtime);
    assert.deepEqual(project.frame!.assetReferences!.hero.excludedProjectCreativeReferenceIds, ['other-ref']);
    project.assets = project.assets.filter(item => item.id === 'hero');
    assert.deepEqual(frameEffectiveCreativeReferenceIds(project, project.assets[0]), []);
    project.assets.push({ ...other, id: 'new-identity', name: 'Someone else' });
    assert.deepEqual(frameEffectiveCreativeReferenceIds(project, project.assets[0]), []);
});
test('a project form reference follows a uniquely named asset across kinds and otherwise stays unassigned', () => {
    const project = projectFixture();
    const room = { ...asset('room'), kind: 'scene' as const, name: '厨房' };
    const sink = { ...asset('sink'), kind: 'prop' as const, name: '洗碗池' };
    project.assets = [room, sink];
    project.frame!.creativeReferences = [
        { id: 'sink-edge', type: 'form', name: '洗碗池边材质', note: '只参考池边', imagePath: '/sink.png', scope: 'project' },
        { id: 'generic', type: 'form', name: '构图参考', note: '整体构图', imagePath: '/generic.png', scope: 'project' },
    ];
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'scene', room), ['sink-edge', 'generic']);
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'prop', sink), ['sink-edge', 'generic']);
    assert.deepEqual(frameUnboundProjectReferenceIds(project, 'scene', room), []);
    assert.deepEqual(frameUnboundProjectReferenceIds(project, 'prop', sink), []);
});
test('a scene reference note can match a subject with a descriptive location suffix', () => {
    const project = projectFixture();
    project.assets = [
        { ...asset('sink'), id: 'sink', kind: 'scene', name: '洗碗池' },
        { ...asset('trash'), id: 'trash', kind: 'scene', name: '垃圾桶内部' },
    ];
    project.frame!.creativeReferences = [
        { id: 'sink-reference', name: '布景参考 1', type: 'scene', note: '洗碗池', imagePath: '/sink.png', scope: 'project' },
        { id: 'trash-reference', name: '布景参考 2', type: 'scene', note: '垃圾桶', imagePath: '/trash.png', scope: 'project' },
    ];
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'scene', project.assets[1]), ['trash-reference']);
    assert.deepEqual(frameUnboundProjectReferenceIds(project, 'scene', project.assets[1]), ['sink-reference']);
});
test('removing an inherited project reference remains effective on the next asset plan', async () => {
    let project = projectFixture();
    const hero = asset('hero');
    project.assets = [hero];
    project.frame!.creativeReferences = [{ id: 'old', name: '形体参考', type: 'form', note: '构图', imagePath: '/old.png', scope: 'project' }];
    project.frame!.assetReferences = { hero: { assetIds: [], notes: '', assetRevisionIds: { background: 'v2' } } };
    assert.equal(inheritProjectCreativeReferences(project, hero), true);
    assert.deepEqual(project.frame!.assetReferences.hero.creativeReferenceIds, ['old']);
    assert.deepEqual(project.frame!.assetReferences.hero.assetRevisionIds, { background: 'v2' });
    const runtime = { busyProjects: new Set(), busyScopes: new Set(), getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => { project = value; return value; }, assetOf: (value: ProductionProject, id: string) => value.assets.find(item => item.id === id)! } as unknown as ProductionRuntime;
    await handleFrameContentAction('frame.asset.updateReferences', { projectId: project.id, assetId: 'hero', referenceAssetIds: [], creativeReferenceIds: [], notes: '' }, runtime);
    assert.deepEqual(project.frame!.assetReferences.hero.excludedProjectCreativeReferenceIds, ['old']);
    assert.equal(inheritProjectCreativeReferences(project, project.assets[0]), false);
    assert.deepEqual(project.frame!.assetReferences.hero.creativeReferenceIds, []);
    project.frame!.creativeReferences!.push({ id: 'new', name: '新形体参考', type: 'form', note: '新增', imagePath: '/new.png', scope: 'project' });
    assert.equal(inheritProjectCreativeReferences(project, project.assets[0]), true);
    assert.deepEqual(project.frame!.assetReferences.hero.creativeReferenceIds, ['new']);
    project.frame!.assetReferences.hero.notes = '保留用途';
    await handleFrameContentAction('frame.asset.updateReferences', { projectId: project.id, assetId: 'hero', referenceAssetIds: [], creativeReferenceIds: ['new'] }, runtime);
    assert.equal(project.frame!.assetReferences.hero.notes, '保留用途', 'omitting notes preserves the previous value');
});
test('the effective selection includes a newly matching image while keeping an excluded image out', () => {
    const project = projectFixture(), sink = { ...asset('sink'), name: '洗碗池' };
    project.assets = [sink];
    project.frame!.creativeReferences = [
        { id: 'old', name: '旧洗碗池参考', type: 'form', note: '', imagePath: '/old.png', scope: 'project' },
        { id: 'new', name: '新洗碗池参考', type: 'form', note: '', imagePath: '/new.png', scope: 'project' },
    ];
    project.frame!.assetReferences = { sink: { assetIds: [], notes: '', creativeReferenceIds: ['old'], excludedProjectCreativeReferenceIds: ['old'] } };
    assert.deepEqual(frameEffectiveCreativeReferenceIds(project, sink), ['new'], 'an exclusion also filters a stale retained selection');
    project.frame!.assetReferences.sink.creativeReferenceIds = [];
    assert.deepEqual(frameEffectiveCreativeReferenceIds(project, sink), ['new']);
    assert.equal(inheritProjectCreativeReferences(project, sink), true);
    assert.deepEqual(project.frame!.assetReferences.sink.creativeReferenceIds, ['new']);
});
test('removing a legacy asset-only reference records its owner for later reuse', async () => {
    let project = projectFixture();
    project.assets = [asset('hero')];
    project.frame!.creativeReferences = [{ id: 'private', name: '本资产参考', type: 'form', note: '外观', imagePath: '/private.png', scope: 'asset' }];
    project.frame!.assetReferences = { hero: { assetIds: [], notes: '', creativeReferenceIds: ['private'] } };
    const runtime = { busyScopes: new Set(), getProject: () => project, saveProject: (value: ProductionProject) => { project = value; return value; }, assetOf: (value: ProductionProject, id: string) => value.assets.find(item => item.id === id)! } as unknown as ProductionRuntime;
    await handleFrameContentAction('frame.asset.updateReferences', { projectId: project.id, assetId: 'hero', referenceAssetIds: [], creativeReferenceIds: [], notes: '' }, runtime);
    assert.equal(project.frame!.creativeReferences![0].ownerAssetId, 'hero');
    assert.deepEqual(project.frame!.assetReferences!.hero.creativeReferenceIds, []);
});
test('asset-only image collections beyond twelve do not leak into screenplay or fail on unrelated missing files', async () => {
    const project = projectFixture();
    project.frame!.creativeReferences = Array.from({ length: 15 }, (_, index) => ({ id: `asset-${index}`, name: '资产参考', type: 'form', note: '仅本资产', imagePath: '/missing.png', scope: 'asset' }));
    const runtime = { resolveAsset: async () => { throw new Error('unrelated files must not be loaded'); } } as unknown as ProductionRuntime;
    const prepared = await prepareFrameInputReferences(runtime, project);
    assert.deepEqual(prepared, { images: [], visualReferences: [] });
});
test('unreadable selected project references identify the exact input and recover after restoring it', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-recovery-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const project = projectFixture(), image = path.join(root, 'selected.png'), original = project.script;
    project.frame!.creativeReferences = [{ id: 'chosen-room', name: '门口光线', type: 'scene', note: '保留右侧光源', imagePath: image, scope: 'project' }];
    const runtime = { resolveAsset: async (_id: string, filename: string) => ({ filename, root }) } as unknown as ProductionRuntime;
    for (const corrupt of [false, true]) {
        if (corrupt)
            await fs.writeFile(image, 'invalid image bytes');
        await assert.rejects(prepareFrameInputReferences(runtime, project), error => {
            assert(error instanceof Error);
            assert.match(error.message, /门口光线.*chosen-room.*恢复图片或移除/);
            assert.ok(error.cause);
            return true;
        });
        assert.equal(project.script, original);
    }
    await sharp({ create: { width: 16, height: 16, channels: 3, background: 'white' } }).png().toFile(image);
    const prepared = await prepareFrameInputReferences(runtime, project);
    assert.deepEqual(prepared.images, [image]);
    assert.equal(prepared.visualReferences[0].note, '保留右侧光源');
});
test('asset uploads have independent budgets, copied provenance and no public-story reference scope', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-integrity-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let project = projectFixture();
    project.assets = [asset('hero')];
    project.frame!.creativeReferences = Array.from({ length: 12 }, (_, index) => ({ id: `other-${index}`, name: '其他资产', type: 'form', note: '仅其他资产', imagePath: '/missing.png', scope: 'asset' }));
    const runtime = { uid: randomUUID, timestamp: () => '', active: new Map(), busyProjects: new Set(), busyScopes: new Set(), isClosed: () => false, closeStoreWhenIdle() { }, getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => project = value, projectRoot: () => root, assetOf: (value: ProductionProject, id: string) => value.assets.find(item => item.id === id)! } as unknown as ProductionRuntime;
    const source = path.join(root, 'input.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } }).png().toFile(source);
    const result = await handleFrameReferenceAction('frame.asset.reference.upload', { projectId: project.id, assetId: 'hero', path: source, note: '只参考身份' }, runtime) as {
        referenceId: string;
    };
    const stored = project.frame!.creativeReferences!.find(item => item.id === result.referenceId)!;
    assert.equal(project.frame!.creativeReferences!.length, 13);
    assert.equal(stored.scope, 'asset');
    assert.notEqual(stored.imagePath, source);
    assert.match(stored.contentHash!, /^[a-f0-9]{64}$/);
    assert.deepEqual(frameProjectCreativeReferences(project), []);
    await handleFrameReferenceAction('frame.references.upload', { projectId: project.id, path: source }, runtime);
    assert.equal(frameProjectCreativeReferences(project).length, 1, 'an explicit project upload can reuse the same bytes with a distinct scope');
});
test('removing and re-adding the same image restores its remembered asset without relying on the new note', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-reuse-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let project = projectFixture();
    project.assets = [
        { id: 'red', name: '红虫', kind: 'character', description: '', prompt: '', revisions: [] },
        { id: 'gray', name: '灰壳米虫', kind: 'character', description: '', prompt: '', revisions: [] },
    ];
    const runtime = {
        uid: randomUUID, timestamp: () => new Date().toISOString(), active: new Map(), busyProjects: new Set(), busyScopes: new Set(), isClosed: () => false, closeStoreWhenIdle() { },
        getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => project = value, projectRoot: () => root,
        assetOf: (value: ProductionProject, id: string) => value.assets.find(item => item.id === id)!,
    } as unknown as ProductionRuntime;
    const source = path.join(root, 'red-worm.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#c33' } }).png().toFile(source);
    await handleFrameReferenceAction('frame.references.upload', { projectId: project.id, path: source, name: '角色参考 1', note: '红虫身份', type: 'character' }, runtime);
    const first = project.frame!.creativeReferences![0];
    project.frame!.assetReferences = { red: { assetIds: [], notes: '', creativeReferenceIds: [first.id] } };
    await handleFrameReferenceAction('frame.references.remove', { projectId: project.id, id: first.id }, runtime);
    assert.equal(project.frame!.referenceAssetHistory?.[`character:${first.contentHash}`]?.assetIds[0], 'red');
    await handleFrameReferenceAction('frame.references.upload', { projectId: project.id, path: source, name: '角色参考 1', type: 'character' }, runtime);
    const restored = project.frame!.creativeReferences![0];
    assert.notEqual(restored.id, first.id);
    assert.match(restored.note, /参考画面构图与视觉关系/);
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'character', project.assets[0]), [restored.id]);
    assert.deepEqual(frameInheritedCreativeReferenceIds(project, 'character', project.assets[1]), []);
    assert.equal(inheritProjectCreativeReferences(project, project.assets[0]), true);
    assert.deepEqual(project.frame!.assetReferences!.red.creativeReferenceIds, [restored.id]);
});
test('reference purpose edits retain the old provenance and invalidate only the affected image and source signatures', async () => {
    let project = projectFixture();
    const hero = asset('hero');
    project.assets = [hero];
    project.shots = [{ id: 's', order: 1, title: '门口', duration: 8, prompt: '观察', scriptSegment: project.script, assetIds: ['hero'], stale: false }];
    project.frame!.creativeReferences = [{ id: 'ref', name: '身份参考', type: 'character', note: '保留身份', imagePath: '/fixture/ref.png', contentHash: 'old', scope: 'asset' }];
    project.frame!.assetReferences = { hero: { assetIds: [], creativeReferenceIds: ['ref'], notes: '' } };
    Object.assign(hero.revisions[0], { sourceAssetReferenceIds: [], sourceCreativeReferenceIds: ['ref'], sourceCreativeReferencePoolIds: ['ref'], sourceReferenceNotes: '' });
    const beforeScript = frameScriptSignature(project), beforeAssets = frameStageSignatures(project).assets;
    const runtime = { busyProjects: new Set(), busyScopes: new Set(), getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => project = value } as unknown as ProductionRuntime;
    await handleFrameReferenceAction('frame.references.update', { projectId: project.id, id: 'ref', name: '色彩参考', type: 'form', note: '仅参考颜色，不参考身份' }, runtime);
    assert.equal(project.assets[0].revisions[0].sourceCreativeReferenceSnapshots?.[0].note, '保留身份', 'legacy provenance is captured before changing its meaning');
    assert.equal(frameAssetAdoptedUsable(project, project.assets[0]), false);
    assert.equal(frameScriptSignature(project), beforeScript, 'asset-only edits do not invalidate the authored story');
    assert.notEqual(frameStageSignatures(project).assets, beforeAssets);
    project.frame!.creativeReferences![0].scope = 'project';
    assert.notEqual(frameScriptSignature(project), beforeScript, 'an out-of-band legacy scope mutation has no recorded completed-input basis');
});
test('reference design mode survives editing and invalidates dependent assets without changing the image identity', async () => {
    let project = projectFixture();
    const hero = asset('hero');
    project.assets = [hero];
    project.frame!.creativeReferences = [{ id: 'ref', name: '身份参考', type: 'form', designMode: 'adapt', note: '保留身份', imagePath: '/fixture/ref.png', contentHash: 'stable', scope: 'project' }];
    project.frame!.assetReferences = { hero: { assetIds: [], creativeReferenceIds: ['ref'], notes: '' } };
    const runtime = { busyProjects: new Set(), busyScopes: new Set(), getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => { project = value; return value; }, uid: randomUUID } as unknown as ProductionRuntime;
    await handleFrameReferenceAction('frame.references.update', { projectId: project.id, id: 'ref', type: 'prop', designMode: 'preserve' }, runtime);
    assert.equal(project.frame!.creativeReferences![0].type, 'prop');
    assert.equal(project.frame!.creativeReferences![0].designMode, 'preserve');
    assert.equal(project.frame!.creativeReferences![0].imagePath, '/fixture/ref.png');
    assert.equal(project.frame!.creativeReferences![0].contentHash, 'stable');
    assert.equal(frameCreativeReferenceSnapshots(project, ['ref'])[0].designMode, 'preserve');
});
test('asset reference snapshots track content and metadata and the ready summary agrees with usable assets', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-summary-'));
    const store = new Store(root);
    t.after(async () => { store.close(); await fs.rm(root, { recursive: true, force: true }); });
    const project = projectFixture(), upstream = asset('C', 'c2'), middle = asset('B', 'b1', ['c1'], 'C'), downstream = asset('A', 'a1', ['b1']);
    project.assets = [upstream, middle, downstream];
    project.frame!.assetReferences = { A: { assetIds: ['B'], assetRevisionIds: { B: 'b1' }, creativeReferenceIds: ['r'], notes: '' } };
    project.frame!.creativeReferences = [{ id: 'r', name: '结构', type: 'form', note: '采用结构', imagePath: '/fixture/r.png', contentHash: 'old', scope: 'asset' }];
    Object.assign(downstream.revisions[0], { sourceAssetReferenceIds: ['B'], sourceCreativeReferencePoolIds: ['r'], sourceCreativeReferenceSnapshots: frameCreativeReferenceSnapshots(project, ['r']) });
    project.shots = [{ id: 's', order: 1, title: '观察', duration: 8, prompt: '观察', scriptSegment: project.script, assetIds: ['A'], stale: false }];
    store.put('project', project.id, project);
    const expected = summarizeFrameProjection(structuredClone(project), [], root, project.id);
    assert.deepEqual(expected.readyAssetIds, ['C', 'A']);
    assert.deepEqual(frameWorkbenchSummaries(store, root).get(project.id), expected);
    project.frame!.creativeReferences![0].contentHash = 'new';
    assert.equal(frameAssetTreeCurrent(project, downstream), false);
    store.put('project', project.id, project);
    assert.deepEqual(frameWorkbenchSummaries(store, root).get(project.id)?.readyAssetIds, ['C']);
    middle.revisions.push(revision('b2'));
    middle.adoptedRevisionId = 'b2';
    project.frame!.creativeReferences![0].contentHash = 'old';
    store.put('project', project.id, project);
    assert.deepEqual(frameWorkbenchSummaries(store, root).get(project.id)?.readyAssetIds, ['C', 'B', 'A'], 'the lightweight query retains pinned historical images');
});
test('asset design includes later story states and complete source/action/utterance details', () => {
    const project = projectFixture(), hero = asset('hero');
    project.assets = [hero];
    const long = '描述'.repeat(900) + '末尾关键结构';
    project.script = long + '完整剧本末尾';
    project.brief = long + '完整创意末尾';
    hero.description = long;
    hero.prompt = long;
    hero.breakdownDescription = long;
    project.shots = Array.from({ length: 13 }, (_, index) => ({ id: `s${index}`, order: index, title: '场次', duration: 5, prompt: `动作${index}${long}`, scriptSegment: `原文${index}${long}`, action: `动作${index}${long}`, dialogue: `对白${index}${long}`, continuity: `承接${index}`, assetIds: ['hero'], stale: false }));
    const context = frameAssetPromptContext(project, hero, 'script', []);
    assert.equal(context.source.excerpts.length, 13);
    assert.ok(context.source.excerpts[12].source_text.endsWith('末尾关键结构'));
    assert.ok(context.source.excerpts[12].action.endsWith('末尾关键结构'));
    assert.ok(context.source.excerpts[12].dialogue.endsWith('末尾关键结构'));
    assert.equal(context.asset.description, long);
    assert.equal('current_prompt' in context.asset ? context.asset.current_prompt : undefined, long);
    assert.equal(context.asset.story_description, long);
    assert.equal(context.source.source_script, project.script);
    assert.equal(context.source.project_brief, project.brief);
});
test('scene prompts follow adopted location evidence even before the asset is directly bound to shots', () => {
    const project = projectFixture(), rack = { ...asset('rack'), kind: 'scene' as const, frameLayout: 'single' as const };
    project.script = '沥水架上餐盘高耸，冷色硬侧光下水珠悬在盘沿。\n水珠坠落，将虫子冲进下方水池。';
    const units = frameSourceUnits(project.script);
    const evidence = { projectId: project.id, storyId: 'story', sourceIds: ['L001', units[0].id], quote: units[0].text, rationale: '来自分场' };
    project.assets = [{ ...rack, library: { role: 'subject', traits: {}, evidence } }];
    const actions = ['水珠悬在盘沿', '水流冲下金属架', '水池只有涟漪'];
    project.shots = actions.map((action, index) => ({ id: `shot-${index}`, sourceBreakdownShotId: `SH00${index + 1}`, order: index + 1, title: '分场', scene: '沥水架至水池', scriptSegment: units[index === 0 ? 0 : 1].text, duration: 5, prompt: action, action, assetIds: [], stale: false }));
    const story: FrameStoryVersion = { version: 1, id: 'story', projectId: project.id, createdAt: '', scriptText: project.script, scriptSignature: 'sig', breakdownCandidateId: 'adopted', sourceUnits: units, shots: structuredClone(project.shots), creative: { styleGoal: '' }, fingerprint: '', mappings: [], mappingRevision: 1, breakdown: {
            schema_version: '1.0', title: '厨房', logline: '', estimated_duration_sec: 15, characters: [], props: [], notes: [],
            locations: [{ id: 'L001', name: '沥水架', description: '高于水池的金属架', source_ids: [units[0].id] }, { id: 'L002', name: '水池', description: '池面', source_ids: [units[1].id] }],
            scenes: [{ id: 'SC001', heading: '沥水架至水池', source_ids: units.map(unit => unit.id), location_id: 'L001', character_ids: [], prop_ids: [], action: '水滴坠落', dialogue: [], sound: [] }],
            shots: project.shots.map((shot, index) => ({ id: shot.sourceBreakdownShotId!, scene_id: 'SC001', ...(index === 2 ? { location_id: 'L002' } : {}), source_ids: [units[index === 0 ? 0 : 1].id], duration_sec: 5, visual: shot.action!, start_state: actions[index], end_state: actions[Math.min(index + 1, 2)], continuity: '', dialogue: [], sound: [] })),
        } };
    story.fingerprint = frameStoryFingerprint(story);
    const refreshedStory = { ...story, id: 'refreshed-story' };
    Object.assign(project.frame!, { selectedStoryId: refreshedStory.id, selectedBreakdownId: 'adopted', storyVersions: [story, refreshedStory] });
    const context = frameAssetPromptContext(project, project.assets[0], 'script', []);
    assert.deepEqual(context.source.excerpts.map(shot => shot.action), actions.slice(0, 2));
    assert.deepEqual(context.source.scene_breakdown?.locations.map(location => location.name), ['沥水架']);
    assert.equal(context.source.scene_breakdown?.shots[0].start_state, '水珠悬在盘沿');
    assert.equal(context.source.scene_breakdown?.locations[0].source[0].text, units[0].text);
    assert.equal(context.asset.layout, 'single');
    project.script = '已采用新稿，地点改为别处。';
    const updated = frameAssetPromptContext(project, project.assets[0], 'new-script', []);
    assert.deepEqual(updated.source.excerpts, []);
    assert.equal(updated.source.scene_breakdown, undefined);
});
test('asset authoring preserves long descriptions, prompt notes and all extracted aliases', async () => {
    let project = projectFixture();
    const runtime = { busyProjects: new Set(), busyScopes: new Set(), getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => project = value, uid: randomUUID, timestamp: () => new Date().toISOString(), assetOf: (value: ProductionProject, id: string) => value.assets.find(item => item.id === id)! } as unknown as ProductionRuntime;
    const description = '  ' + '完整外观'.repeat(3000) + '描述末尾  ', prompt = '  ' + '完整造型'.repeat(5000) + '提示末尾  ', notes = '  ' + '保留细节'.repeat(1000) + '要求末尾  ';
    await handleFrameContentAction('frame.asset.create', { projectId: project.id, kind: 'character', name: '女孩', description, prompt }, runtime);
    const hero = project.assets[0];
    assert.equal(hero.description, description);
    assert.equal(hero.prompt, prompt);
    await handleFrameContentAction('frame.asset.updateReferences', { projectId: project.id, assetId: hero.id, referenceAssetIds: [], notes }, runtime);
    assert.equal(project.frame!.assetReferences![hero.id].notes, notes);
    const before = structuredClone(project);
    await assert.rejects(handleFrameContentAction('frame.asset.create', { projectId: project.id, kind: 'character', name: '过长', description: '字'.repeat(100001) }, runtime), /原内容未修改/);
    assert.deepEqual(project, before);
    const aliases = Array.from({ length: 35 }, (_, index) => `别称${index}`), units = frameSourceUnits(project.script);
    project.frame!.breakdownCandidates = [{ id: 'aliases', sourceText: project.script, scriptSignature: frameScriptSignature(project), settings: { count: 1, targetDurationSec: 15, density: 'balanced', pacing: { stage_weights: [15, 20, 25, 25, 15] } }, output: { characters: [{ id: 'C001', name: '女孩', aliases, description }], locations: [{ id: 'L001', name: '门口', description: '门口' }], props: [], scenes: [{ id: 'SC001', heading: '门口', character_ids: ['C001'], prop_ids: [] }], shots: [{ id: 'SH001', scene_id: 'SC001', source_ids: units.map(unit => unit.id), duration_sec: 15, visual: '女孩在门口', dialogue: [], location_id: 'L001', character_ids: ['C001'], prop_ids: [] }], notes: [] } } as unknown as FrameBreakdownCandidate];
    await handleFrameContentAction('frame.script.breakdown.select', { projectId: project.id, candidateId: 'aliases' }, runtime);
    assert.deepEqual(project.assets.find(item => item.id === hero.id)!.aliases, aliases);
});
test('adopting revised story refreshes extracted descriptions while preserving manual identity design and image history', async () => {
    const project = projectFixture(), extracted = asset('hero'), manual = asset('room');
    Object.assign(extracted, { kind: 'character', name: '女孩', sourceKey: 'frame:character:C001', description: '红色外套', prompt: '红色外套', breakdownDescription: '红色外套' });
    Object.assign(manual, { kind: 'character', name: '朋友', sourceKey: 'frame:character:C002', description: '用户手写朋友', prompt: '用户手写朋友形象', breakdownDescription: '旧朋友' });
    project.assets = [extracted, manual];
    const units = frameSourceUnits(project.script);
    project.frame!.breakdownCandidates = [{ id: 'next', sourceText: project.script, scriptSignature: frameScriptSignature(project), settings: { count: 1, targetDurationSec: 15, density: 'balanced', pacing: { stage_weights: [15, 20, 25, 25, 15] } }, output: { characters: [{ id: 'C001', name: '女孩', description: '蓝色外套' }, { id: 'C002', name: '朋友', description: '短发' }], locations: [{ id: 'L001', name: '门口', description: '敞开的门口' }], props: [], scenes: [{ id: 'SC001', heading: '门口', character_ids: ['C001', 'C002'], prop_ids: [] }], shots: [{ id: 'SH001', scene_id: 'SC001', source_ids: units.map(unit => unit.id), duration_sec: 15, visual: '蓝衣女孩和朋友停在敞开的门口', dialogue: [], location_id: 'L001', character_ids: ['C001', 'C002'], prop_ids: [] }], notes: [] } } as unknown as FrameBreakdownCandidate];
    const runtime = { busyProjects: new Set(), getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => value, uid: randomUUID, timestamp: () => new Date().toISOString() } as unknown as ProductionRuntime;
    const result = await handleFrameContentAction('frame.script.breakdown.select', { projectId: project.id, candidateId: 'next' }, runtime) as ProductionProject;
    assert.equal(result.assets[0].description, '蓝色外套');
    assert.equal(result.assets[0].prompt, '蓝色外套');
    assert.deepEqual(result.assets[0].revisions, extracted.revisions);
    assert.equal(result.assets[0].adoptedRevisionId, extracted.adoptedRevisionId);
    assert.equal(result.assets[1].description, '用户手写朋友');
    assert.equal(result.assets[1].prompt, '用户手写朋友形象');
    assert.equal(result.assets[1].breakdownDescriptionReview?.current, '短发');
});
