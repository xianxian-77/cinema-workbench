import test from 'node:test';
import assert from 'node:assert/strict';
import { handleFrameContentAction } from '../src/main/production/frame/content';
import { frameScriptSignature } from '../src/main/production/frame/state';
import { frameProductionContext } from '../src/main/production/frame/production-context';
import { frameSourceUnits, normalizeFrameContentSettings } from '../src/main/production/frame/content-validation';
import { frameAssetReferenceCurrent, frameAssetReferenceRevision, frameAssetReferenceUsable, frameAssetTreeCurrent } from '../src/shared/frame-asset-state';
import type { ProductionProject } from '../src/shared/production-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { FrameBreakdownOutput } from '../src/shared/frame-types';
function adoptionFixture() {
    let next = 0;
    const project = { id: 'p', title: '测试', script: '老人走进车站，手里握着怀表。', brief: '', styleGoal: '', scriptRevisions: [], assets: [], shots: [], timeline: [], references: [], frame: { version: 1, programs: [] } } as unknown as ProductionProject;
    const output = { schema_version: '1.0', title: '新拆解', logline: '老人进入车站', estimated_duration_sec: 6, notes: [], characters: [{ id: 'C001', name: '老人', description: '白发老人', source_ids: ['S001'] }], locations: [{ id: 'L001', name: '车站', description: '车站', source_ids: ['S001'] }], props: [{ id: 'P001', name: '怀表', description: '怀表', source_ids: ['S001'] }], scenes: [{ id: 'SC001', heading: '车站', source_ids: ['S001'], location_id: 'L001', character_ids: ['C001'], prop_ids: ['P001'], dialogue: [], sound: [], action: '老人走入车站' }], shots: [{ id: 'SH001', scene_id: 'SC001', source_ids: ['S001'], duration_sec: 6, visual: '老人握着怀表走入车站', dialogue: [], sound: ['钟响三声'], shot_size: '特写', camera_angle: '俯视', continuity: '入场', stage: 2 }] } as FrameBreakdownOutput;
    const signature = frameScriptSignature(project);
    project.frame!.breakdownCandidates = [{ id: 'b', title: '新拆解', createdAt: '', sourceText: project.script, sourceUnits: frameSourceUnits(project.script), scriptSignature: signature, settings: normalizeFrameContentSettings({}, 'breakdown'), output }];
    const runtime = { getProject: () => project, saveProject: (value: ProductionProject) => value, uid: () => `new-${++next}`, timestamp: () => new Date().toISOString(), busyProjects: new Set() } as unknown as ProductionRuntime;
    return { project, output, runtime, adopt: () => handleFrameContentAction('frame.script.breakdown.select', { projectId: 'p', candidateId: 'b' }, runtime) };
}
test('breakdown adoption creates character assets only while keeping scene and prop context in the shot', async () => {
    const f = adoptionFixture();
    for (const [kind, name, key] of [['character', '女孩', 'C001'], ['scene', '教室', 'L001'], ['prop', '背包', 'P001']] as const)
        f.project.assets.push({ id: 'old-' + kind, kind, name, description: name, prompt: name, sourceKey: `frame:${kind}:${key}`, adoptedRevisionId: 'old-image-' + kind, revisions: [{ id: 'old-image-' + kind, number: 1, imagePath: '/fixture/' + kind, prompt: '', changeRequest: '', createdAt: '' }] });
    const before = structuredClone(f.project.assets);
    await f.adopt();
    assert.deepEqual(f.project.assets.slice(0, 3), before);
    assert.equal(f.project.assets.length, 4);
    const created = f.project.assets.filter(asset => asset.id.startsWith('new-'));
    assert.deepEqual(created.map(asset => [asset.kind, asset.name]), [['character', '老人']]);
    assert.match(created[0].sourceKey!, /^frame:character:C001(?::new-\d+)?$/);
    assert.equal(created[0].adoptedRevisionId, undefined);
    assert.deepEqual(f.project.shots[0].assetIds, [created[0].id]);
    assert.equal(f.project.shots[0].scene, '车站');
    assert.match(f.project.shots[0].scriptSegment, /怀表/);
    assert.match(f.project.shots[0].action || '', /怀表/);
});
test('adopted production fields and narrative stage follow stable source identity after reordering', async () => {
    const f = adoptionFixture();
    f.output.shots.push({ ...structuredClone(f.output.shots[0]), id: 'SH002', visual: '老人放下怀表', stage: 4, sound: ['怀表轻落木桌'], shot_size: '全景', camera_angle: '平视' });
    await f.adopt();
    f.project.shots.reverse();
    const context = frameProductionContext(f.project);
    assert.equal(f.project.shots[0].sourceBreakdownShotId, 'SH002');
    assert.deepEqual(context.approved_shots.map(shot => [shot.stage, shot.shot_size, shot.camera_angle, shot.sound]), [[4, '全景', '平视', ['怀表轻落木桌']], [2, '特写', '俯视', ['钟响三声']]]);
    for (const shot of f.project.shots) {
        delete shot.sound;
        delete shot.shotSize;
        delete shot.cameraAngle;
        delete shot.narrativeStage;
    }
    assert.deepEqual(frameProductionContext(f.project).approved_shots.map(shot => [shot.stage, shot.sound]), [[4, ['怀表轻落木桌']], [2, ['钟响三声']]], 'legacy records recover by stable source rather than position');
});
test('historical formal-reference lookup remains separate from adopted downstream availability', () => {
    const revision = (id: string, parent: string) => ({ id, number: 1, imagePath: '/fixture/' + id, prompt: '', changeRequest: '', createdAt: '', sourceAssetReferenceIds: ['parent'], sourceRevisionIds: [parent] });
    const parent = { id: 'parent', kind: 'character', name: '母图', description: '', prompt: '', adoptedRevisionId: 'pv2', revisions: [{ id: 'pv2', number: 1, imagePath: '/fixture/pv2', prompt: '', changeRequest: '', createdAt: '' }] } as ProductionProject['assets'][number];
    const child = { id: 'child', kind: 'character', name: '子图', description: '', prompt: '', parentAssetId: 'parent', adoptedRevisionId: 'cv2', referenceRevisionId: 'cv1', revisions: [revision('cv1', 'pv1'), revision('cv2', 'pv2')] } as ProductionProject['assets'][number];
    const project = { assets: [parent, child], frame: { assetReferences: {} } } as unknown as ProductionProject;
    assert.equal(frameAssetReferenceCurrent(project, child), true);
    assert.equal(frameAssetReferenceRevision(child)?.id, 'cv1');
    assert.equal(frameAssetReferenceUsable(project, child), false);
    assert.equal(frameAssetTreeCurrent(project, child), true);
    child.adoptedRevisionId = 'cv1';
    child.referenceRevisionId = 'cv2';
    assert.equal(frameAssetReferenceCurrent(project, child), false);
    assert.equal(frameAssetReferenceUsable(project, child), true);
    assert.equal(frameAssetTreeCurrent(project, child), false);
});
