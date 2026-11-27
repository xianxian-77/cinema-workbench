import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProductionProject, ProductionAsset } from '../src/shared/production-types';
import type { FrameState } from '../src/shared/frame-types';
import { assetCompletion, captureAssetSelections } from '../src/renderer/production/frame/asset-completion';
const asset = (patch: Partial<ProductionAsset> = {}): ProductionAsset => ({ id: 'room', name: '候车室', kind: 'scene', description: '', prompt: '', revisions: [{ id: 'r1', number: 1, imagePath: 'room.png', prompt: '', changeRequest: '', createdAt: '2026-11-07' }], ...patch });
const project = (assets: ProductionAsset[]) => ({ id: 'project', script: '她推门后停住。', assets, shots: [{ id: 'shot', assetIds: ['room'] }] } as ProductionProject);
const state: Pick<FrameState, 'ready' | 'signatures'> = { ready: { script: true, shots: true, assets: false, prompts: false, video: false, edit: false }, signatures: { script: 's', shots: 'c', assets: 'a' } };
test('asset handoff defaults a missing adoption to the displayed image without mutating the project', () => {
    const p = project([asset()]);
    const result = assetCompletion(p, state);
    assert.equal(result.reason, '');
    assert.deepEqual(captureAssetSelections(p, {}), { room: 'r1' });
    assert.equal(p.assets[0].adoptedRevisionId, undefined);
    p.assets[0].adoptedRevisionId = 'deleted';
    assert.equal(assetCompletion(p, state).missing.length, 1);
    p.assets[0].adoptedRevisionId = 'r1';
    assert.equal(assetCompletion(p, state).reason, '');
});
test('optional atmosphere and expression boards do not block handoff, and an adopted atmosphere image can be selected as a partial reference', () => {
    const atmosphere = asset({ id: 'mood', purpose: 'atmosphere', sourceEpisodeId: 'project', revisions: [] });
    const expression = asset({ id: 'smile', parentAssetId: 'person', purpose: 'expression', revisions: [] });
    assert.equal(assetCompletion(project([asset({ adoptedRevisionId: 'r1' }), atmosphere, expression]), state).reason, '');
    assert.match(assetCompletion(project([atmosphere]), state).reason, /可用图片/);
    atmosphere.revisions = asset().revisions;
    atmosphere.adoptedRevisionId = 'r1';
    assert.equal(assetCompletion(project([atmosphere]), state).reason, '');
});
test('asset handoff reports missing current content and accepts a readable upstream state', () => {
    const p = project([asset({ adoptedRevisionId: 'r1' })]);
    assert.match(assetCompletion(p, undefined).reason, /读取/);
    assert.match(assetCompletion(p, { ...state, ready: { ...state.ready!, shots: false } }).reason, /镜头/);
    assert.match(assetCompletion(p, { ...state, signatures: { script: 's', shots: 'c' } }).reason, /状态/);
    assert.equal(assetCompletion(p, state).reason, '');
});
test('outdated look images remain invalid references without blocking other current images', async () => {
    const { frameAssetTreeCurrent } = await import('../src/shared/frame-asset-state');
    const hero = asset({ id: 'hero', name: '角色', adoptedRevisionId: 'r2', revisions: [{ ...asset().revisions[0], id: 'r2' }] });
    const coat = asset({ id: 'coat', name: '雨衣', parentAssetId: 'hero', purpose: 'look', adoptedRevisionId: 'r1', revisions: [{ ...asset().revisions[0], sourceRevisionIds: ['r0'] }] });
    const nested = asset({ id: 'nested', name: '雨衣动作', parentAssetId: 'coat', purpose: 'look', adoptedRevisionId: 'r1', revisions: [{ ...asset().revisions[0], sourceRevisionIds: ['r1'] }] });
    const p = { ...project([hero, coat, nested]), script: '故事', frame: { version: 1, programs: [] } } as ProductionProject;
    const result = assetCompletion(p, state);
    assert.deepEqual(result.missing.map(a => a.id), ['coat', 'nested']);
    assert.equal(result.reason, '');
    assert.equal(frameAssetTreeCurrent(p, nested), false);
    coat.revisions[0].sourceRevisionIds = ['r2'];
    assert.equal(assetCompletion(p, state).reason, '');
    hero.parentAssetId = 'nested';
    assert.match(assetCompletion(p, state).reason, /可用图片/);
    assert.equal(frameAssetTreeCurrent(p, nested), false, 'cyclic dependencies fail closed without recursion overflow');
});
test('one adopted image permits continuation with ungenerated, failed and unadopted asset slots', () => {
    const p = project([asset({ adoptedRevisionId: 'r1' }), asset({ id: 'hero', kind: 'character', revisions: [] }), asset({ id: 'cup', kind: 'prop' }), asset({ id: 'optional', purpose: 'atmosphere', sourceEpisodeId: 'project', revisions: [] })]);
    const result = assetCompletion(p, state);
    assert.equal(result.reason, '');
    assert.deepEqual(result.missing.map(a => a.id), ['hero', 'cup']);
});
