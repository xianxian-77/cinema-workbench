import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProductionProject, ProductionAsset } from '../src/shared/production-types';
import type { FrameStoryVersion } from '../src/shared/frame-story';
import { frameDefaultPlanningReferenceIds, framePlanningReferenceRevision, frameStoryPlanningReferences } from '../src/shared/frame-asset-state';
import { frameAtmosphereReferenceAssetIds } from '../src/shared/frame-atmosphere-references';
import { frameProductionContext } from '../src/main/production/frame/production-context';
import { frameStageSignatures } from '../src/main/production/frame/state';
const asset = (id: string): ProductionAsset => ({ id, kind: 'character', name: id, description: '', prompt: '', library: { role: 'subject', traits: {} }, adoptedRevisionId: id + '-new', revisions: ['old', 'new'].map((version, index) => ({ id: id + '-' + version, number: index + 1, imagePath: '/' + id + '-' + version + '.png', prompt: '', changeRequest: '', createdAt: '' })) });
function fixture(): ProductionProject {
    const shots = [{ id: 'shot', sourceBreakdownShotId: 'B1', order: 0, title: 'First', duration: 5, scriptSegment: 'A moves.', prompt: '', assetIds: [], stale: false }];
    const story: FrameStoryVersion = { version: 1, id: 'story', projectId: 'p', createdAt: '', scriptText: 'A moves.', scriptSignature: '', sourceUnits: [{ id: 'U1', text: 'A moves.' }], shots: structuredClone(shots), creative: { styleGoal: '' }, fingerprint: '', mappings: [], mappingRevision: 1,
        breakdown: { schema_version: '1.0', title: '', logline: '', estimated_duration_sec: 5, characters: [{ id: 'C1', name: 'A', description: 'A', source_ids: ['U1'] }, { id: 'C2', name: 'unused', description: 'unused', source_ids: ['U1'] }], locations: [], props: [], scenes: [{ id: 'SC1', heading: '', source_ids: ['U1'], location_id: null, character_ids: ['C1', 'C2'], prop_ids: [], action: '', dialogue: [], sound: [] }], shots: [{ id: 'B1', scene_id: 'SC1', source_ids: ['U1'], duration_sec: 5, visual: '', dialogue: [], sound: [], continuity: '', character_ids: ['C1'], location_id: null, prop_ids: [] }], notes: [] } };
    return { id: 'p', title: '', brief: '', styleGoal: '', script: 'A moves.', scriptRevisions: [], references: [], assets: [asset('a'), asset('unrelated')], shots, timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', frame: { version: 1, programs: [], storyVersions: [story], selectedStoryId: story.id }, assetLibrary: { schemaVersion: 1, requirements: [{ id: 'need', kind: 'character', name: 'A', traits: {}, evidence: { projectId: 'p', storyId: 'story', sourceIds: ['C1', 'U1'], quote: 'A moves.', rationale: '' }, status: 'resolved', candidateSubjectIds: [] }, { id: 'unused', kind: 'character', name: 'unused', traits: {}, evidence: { projectId: 'p', storyId: 'story', sourceIds: ['C2', 'U1'], quote: 'A moves.', rationale: '' }, status: 'pending', candidateSubjectIds: [] }], matches: [{ id: 'match', requirementId: 'need', subjectId: 'a', revisionId: 'a-old', source: 'human', confirmedAt: 'yes', createdAt: '', rationale: '' }], operations: [] } };
}
test('modern planning uses only current shot requirements and their fixed image revisions', () => {
    const project = fixture();
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), ['a']);
    assert.equal(framePlanningReferenceRevision(project, project.assets[0])?.id, 'a-old');
    assert.deepEqual(frameProductionContext(project).approved_shots[0].asset_ids, ['a']);
    assert.deepEqual(project.shots[0].assetIds, [], 'story usage does not rewrite shot snapshots');
    project.assetLibrary!.requirements.push({ ...structuredClone(project.assetLibrary!.requirements[0]), id: 'historic', evidence: { ...project.assetLibrary!.requirements[0].evidence, storyId: 'older' } });
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), ['a']);
    project.script = 'A pauses.';
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), ['a'], 'script edits do not expire the adopted breakdown story inputs');
});
test('asset branch has a current signature before breakdown and does not depend on shot order', () => {
    const project = fixture();
    project.shots = [];
    const before = frameStageSignatures(project).assets;
    project.assets[0].description = '同一角色更新服装文字';
    const after = frameStageSignatures(project).assets;
    assert.ok(before);
    assert.ok(after);
    assert.notEqual(after, before);
});
test('atmosphere falls back to current story matches when the shot snapshot is stale', () => {
    const project = fixture();
    project.shots[0].prompt = 'changed after snapshot';
    assert.deepEqual(frameStoryPlanningReferences(project), []);
    assert.deepEqual([...frameAtmosphereReferenceAssetIds(project)], ['a']);
});
test('atmosphere uses a unique in-scene character alias without overriding an explicit link', () => {
    const project = fixture();
    project.assetLibrary!.matches = [];
    project.assets[0].name = 'Lead';
    project.assets[0].aliases = ['Ａ'];
    project.assets[1].name = 'unused';
    assert.deepEqual([...frameAtmosphereReferenceAssetIds(project)], ['a']);

    project.assets.push({...asset('alternate'),aliases:['A']});
    assert.deepEqual([...frameAtmosphereReferenceAssetIds(project)], []);
    project.shots[0].assetIds = ['alternate'];
    assert.deepEqual([...frameAtmosphereReferenceAssetIds(project)], ['alternate']);
});
test('adding empty source frame references during media setup does not stale the story snapshot', () => {
    const project = fixture();
    project.shots[0].sourceFrameIds = [];
    assert.deepEqual(frameStoryPlanningReferences(project), [{ assetId: 'a', revisionId: 'a-old' }]);
});
test('reordering shot fields keeps the story current while editing an actual shot does not', () => {
    const project = fixture();
    const { id, prompt, ...details } = project.shots[0];
    project.shots[0] = { prompt, id, ...details };
    assert.deepEqual(frameStoryPlanningReferences(project), [{ assetId: 'a', revisionId: 'a-old' }]);
    project.shots[0].prompt = 'A turns at the door.';
});
test('known missing fixed revision never falls back to a newer adopted image', () => {
    const project = fixture();
    project.assets[0].revisions = project.assets[0].revisions.filter(item => item.id !== 'a-old');
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), ['a']);
    assert.equal(framePlanningReferenceRevision(project, project.assets[0]), undefined);
});
test('modern defaults preserve character references across shot media changes without adding atmosphere sheets', () => {
    const project = fixture(), mood = asset('mood'), foreign = asset('foreign'), stale = asset('stale');
    mood.purpose = foreign.purpose = stale.purpose = 'atmosphere';
    mood.sourceEpisodeId = stale.sourceEpisodeId = project.id;
    foreign.sourceEpisodeId = 'other';
    stale.adoptedRevisionId = undefined;
    project.assets.push(mood, foreign, stale);
    project.shots[0].adoptedTaskId = 'render';
    project.shots[0].videoPath = '/movie.mp4';
    project.shots[0].stale = true;
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), ['a']);
    project.shots[0].sourceBreakdownShotId = 'different';
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), [], 'actual shot provenance changes invalidate story usage and atmosphere defaults');
});
test('migrated stories without parsed requirements retain their explicit legacy shot bindings', () => {
    const project = fixture();
    delete project.frame!.storyVersions![0].breakdown;
    project.assetLibrary!.requirements = [];
    project.assetLibrary!.matches = [];
    project.shots[0].assetIds = ['a'];
    project.frame!.storyVersions![0].shots = structuredClone(project.shots);
    const mood = asset('mood');
    mood.purpose = 'atmosphere';
    mood.sourceEpisodeId = project.id;
    project.assets.push(mood);
    assert.equal(frameStoryPlanningReferences(project), undefined);
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), ['a']);
    assert.deepEqual(frameProductionContext(project).approved_shots[0].asset_ids, ['a']);
    project.shots[0].prompt = 'Manually approved legacy description';
});
test('character story states reuse the character mother image instead of requiring a variant', () => {
    const project = fixture(), requirement = project.assetLibrary!.requirements[0];
    requirement.traits = { performance: ['raised-arm'] };
    assert.deepEqual(frameStoryPlanningReferences(project), [{ assetId: 'a', revisionId: 'a-old' }]);
});
test('scene and prop requirements never become character asset planning references', () => {
    const project = fixture(), requirement = project.assetLibrary!.requirements[0];
    requirement.kind = 'prop';
    requirement.traits = { performance: ['raised-arm'] };
    project.assets[0].kind = 'prop';
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), []);
    assert.deepEqual(frameStoryPlanningReferences(project), []);
    requirement.status = 'needs-review';
    assert.deepEqual(frameDefaultPlanningReferenceIds(project), []);
});
test('conflicting fixed versions of the same asset require selection instead of picking the latest', () => {
    const project = fixture(), library = project.assetLibrary!;
    library.requirements.push({ ...structuredClone(library.requirements[0]), id: 'second-use' });
    library.matches.push({ ...library.matches[0], id: 'match2', requirementId: 'second-use', revisionId: 'a-new' });
    assert.equal(framePlanningReferenceRevision(project, project.assets[0]), undefined);
});
