import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProductionProject } from '../src/shared/production-types';
import type { FrameStoryVersion } from '../src/shared/frame-story';
import type { FrameAssetTraits, FrameAssetRequirement } from '../src/shared/frame-asset-library';
import type { ProductionRuntime } from '../src/main/production/contracts';
import { frameStoryFingerprint } from '../src/main/production/frame/story-source';
import { handleMediaAction } from '../src/main/production/handlers/media';
import { frameDefaultPlanningReferenceIds, framePlanningReferenceRevision, frameAssetSelectionSignature } from '../src/shared/frame-asset-state';
function fixture(state = false) {
    let counter = 0, saves = 0;
    const shot = { id: 'shot', sourceBreakdownShotId: 'B1', order: 0, title: 'Wait', scriptSegment: 'The visitor waits.', duration: 5, assetIds: [], prompt: '', stale: false };
    const story: FrameStoryVersion = { version: 1, id: 'current', projectId: 'p', createdAt: 'before', scriptText: shot.scriptSegment, scriptSignature: 'reviewed', sourceUnits: [{ id: 'U1', text: shot.scriptSegment }], shots: [shot], creative: { styleGoal: '' }, fingerprint: '', mappings: [], mappingRevision: 1,
        breakdown: { schema_version: '1.0', title: 'Wait', logline: 'Wait', estimated_duration_sec: 5, characters: [{ id: 'C1', name: 'Visitor', description: 'Established person', source_ids: ['U1'] }], locations: [], props: [], scenes: [{ id: 'SC1', heading: '', source_ids: ['U1'], location_id: null, character_ids: ['C1'], prop_ids: [], action: '', dialogue: [], sound: [] }], shots: [{ id: 'B1', scene_id: 'SC1', source_ids: ['U1'], duration_sec: 5, visual: '', dialogue: [], sound: [], continuity: '', character_ids: ['C1'] }], notes: [] } };
    story.fingerprint = frameStoryFingerprint(story);
    const previous = { ...structuredClone(story), id: 'previous' };
    previous.fingerprint = frameStoryFingerprint(previous);
    const images = ['old', 'new'].map((id, index) => ({ id, number: index + 1, imagePath: `/${id}.png`, prompt: 'Manual prompt', changeRequest: '', createdAt: 'before' }));
    const selectedId = state ? 'variant' : 'person';
    const requirements: FrameAssetRequirement[] = ['previous', 'current'].map(storyId => ({ id: storyId + '-need', kind: 'character', name: 'Visitor', traits: state ? { performance: ['hesitant'] } as FrameAssetTraits : {}, status: 'resolved', candidateSubjectIds: ['person'], evidence: { projectId: 'p', storyId, sourceIds: ['C1', 'U1'], quote: shot.scriptSegment, rationale: 'Reviewed screenplay' } }));
    let project: ProductionProject = { id: 'p', title: 'Project', brief: '', styleGoal: '', script: shot.scriptSegment, scriptRevisions: [], references: [], assets: [{ id: 'person', kind: 'character', name: 'Visitor', description: 'Manual design', prompt: 'Manual prompt', revisions: structuredClone(images), adoptedRevisionId: 'old', library: { role: 'subject', traits: {} } }, ...(state ? [{ id: 'variant', kind: 'character' as const, name: 'Hesitant', description: 'Manual performance', prompt: 'Manual state prompt', parentAssetId: 'person', revisions: structuredClone(images), adoptedRevisionId: 'old', library: { role: 'variant' as const, subjectId: 'person', traits: { performance: ['hesitant'] } } }] : [])], shots: [structuredClone(shot)], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', frame: { version: 1, selectedStoryId: 'current', storyVersions: [previous, story], programs: [{ id: 'old-program', revision: 1, inputSignature: '', scriptText: story.scriptText, notes: '', createdAt: 'before', storySnapshot: structuredClone(previous), segments: [{ id: 'segment', order: 0, title: 'Old', duration: 5, prompt: 'Frozen', sourceShotIds: ['shot'], referenceAssetIds: [selectedId], referenceBindings: [{ assetId: selectedId, revisionId: 'old', imagePath: '/old.png', imageHash: 'original', name: 'Visitor', description: 'Old description', prompt: 'Frozen' }] }] }] }, assetLibrary: { schemaVersion: 1, requirements, matches: ['previous', 'current'].map(storyId => ({ id: storyId + '-match', requirementId: storyId + '-need', subjectId: 'person', ...(state ? { variantId: 'variant' } : {}), revisionId: 'old', source: 'human', confirmedAt: 'reviewed', createdAt: 'before', rationale: 'Human identity choice' })), operations: [] } };
    const runtime = { getProject: () => structuredClone(project), assetOf: (value: ProductionProject, id: unknown) => value.assets.find(item => item.id === id)!, saveProject: (value: ProductionProject) => { saves++; project = structuredClone(value); return value; }, resolveAsset: async (_id: string, filename: string) => ({ filename, root: '/' }), uid: () => `new-${++counter}`, timestamp: () => 'now', resetStages: () => { }, busyScopes: new Set() } as unknown as ProductionRuntime;
    const select = (revisionId = 'new', useSelectedVersion = true) => handleMediaAction('assets.adopt', { projectId: 'p', assetId: selectedId, revisionId, ...(useSelectedVersion ? { useSelectedVersion: true } : {}) }, runtime);
    return { get project() { return project; }, get saves() { return saves; }, selectedId, runtime, select };
}
test('explicit mother-image choice updates only current confirmed usage atomically and preserves old plans', async () => {
    const f = fixture(), original = f.project, previous = structuredClone(original.assetLibrary!.matches[0]), oldStory = structuredClone(original.frame!.storyVersions![0]), program = structuredClone(original.frame!.programs[0]);
    assert.equal(framePlanningReferenceRevision(original, original.assets[0])!.id, 'old');
    await f.select();
    assert.equal(f.saves, 1);
    assert.deepEqual(frameDefaultPlanningReferenceIds(f.project), ['person']);
    assert.equal(framePlanningReferenceRevision(f.project, f.project.assets[0])!.id, 'new');
    const match = f.project.assetLibrary!.matches.at(-1)!;
    assert.equal(match.requirementId, 'current-need');
    assert.equal(match.revisionId, 'new');
    assert.equal(match.source, 'human');
    assert.equal(match.subjectId, 'person');
    assert.equal(match.variantId, undefined);
    assert.deepEqual(f.project.assetLibrary!.matches[0], previous);
    assert.deepEqual(f.project.frame!.storyVersions![0], oldStory);
    assert.deepEqual(f.project.frame!.programs[0], program);
    assert.equal(f.project.assets[0].prompt, 'Manual prompt');
    await f.select();
    assert.equal(f.saves, 1, 'clicking the same image again does not append duplicate usage or save');
});
test('adopting a legacy state image never rewrites the confirmed mother-image usage', async () => {
    const f = fixture(true), before = structuredClone(f.project.assetLibrary);
    await f.select();
    assert.equal(f.saves, 1);
    assert.deepEqual(frameDefaultPlanningReferenceIds(f.project), ['person']);
    assert.deepEqual(f.project.assetLibrary, before);
    assert.equal(f.project.assets.find(asset => asset.id === 'person')!.adoptedRevisionId, 'old');
});
test('explicit selection repairs an old fixed usage even when the asset already adopted that image', async () => {
    const f = fixture(), asset = f.project.assets[0];
    asset.adoptedRevisionId = 'new';
    asset.referenceRevisionId = 'new';
    asset.selectedImageSource = { revisionId: 'new', signature: frameAssetSelectionSignature(f.project, asset) };
    await f.select();
    assert.equal(f.project.assetLibrary!.matches.at(-1)!.revisionId, 'new');
    assert.equal(f.saves, 1);
});
test('selecting an image never confirms unresolved identities, wrong states or an old story awaiting new breakdown', async () => {
    for (const change of ['pending', 'needs-review', 'wrong-state', 'model-identity', 'changed-script', 'different-asset'] as const) {
        const f = fixture(true), requirement = f.project.assetLibrary!.requirements[1], match = f.project.assetLibrary!.matches[1];
        if (change === 'pending' || change === 'needs-review')
            requirement.status = change;
        if (change === 'wrong-state')
            requirement.traits = { performance: ['confident'] };
        if (change === 'model-identity') {
            match.source = 'model';
            delete match.confirmedAt;
        }
        if (change === 'changed-script')
            f.project.script = 'A revised screenplay awaiting breakdown.';
        if (change === 'different-asset')
            delete match.variantId;
        const before = structuredClone(f.project.assetLibrary);
        await f.select();
        assert.deepEqual(f.project.assetLibrary, before, change);
        assert.equal(f.project.assets.find(item => item.id === f.selectedId)!.adoptedRevisionId, 'new');
    }
});
test('ordinary automatic adoption retains its existing behavior and cannot rewrite current story selections', async () => {
    const f = fixture(), before = structuredClone(f.project.assetLibrary);
    await f.select('new', false);
    assert.deepEqual(f.project.assetLibrary, before);
    assert.equal(f.project.assets[0].adoptedRevisionId, 'new');
});
test('a replaced selected image during path resolution cannot be adopted or update story usage', async () => {
    const f = fixture();
    f.runtime.resolveAsset = async (_id, filename) => { f.project.assets[0].revisions[1].imagePath = '/replaced.png'; return { filename, root: '/' }; };
    await assert.rejects(f.select(), /图片来源已变化/);
    assert.equal(f.saves, 0);
    assert.equal(f.project.assetLibrary!.matches.at(-1)!.revisionId, 'old');
    assert.equal(f.project.assets[0].adoptedRevisionId, 'old');
});
