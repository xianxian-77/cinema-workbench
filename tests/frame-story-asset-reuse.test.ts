import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProductionProject } from '../src/shared/production-types';
import type { FrameAssetRequirement, FrameAssetTraits } from '../src/shared/frame-asset-library';
import type { FrameBreakdownEntity, FrameBreakdownOutput } from '../src/shared/frame-types';
import type { FrameStoryVersion } from '../src/shared/frame-story';
import { newFrameState, frameScriptSignature } from '../src/main/production/frame/state';
import { frameStoryFingerprint } from '../src/main/production/frame/story-source';
import { ensureFrameStory } from '../src/main/production/frame/story-versions';
import { inheritFrameStoryAssetMatch } from '../src/main/production/frame/story-asset-reuse';
import { createFrameAssetLibrary, frameAssetConfirmedMatch } from '../src/main/production/frame/asset-library';
import { parseProductionPayload } from '../src/shared/production-command-validation';
function fixture() {
    let counter = 0;
    const entity: FrameBreakdownEntity = { id: 'old-model-id', name: 'Visitor', description: 'A person with an established face.', source_ids: ['S001'], traits: {} };
    const output: FrameBreakdownOutput = { schema_version: '1.0', title: 'Story', logline: 'A visitor waits.', estimated_duration_sec: 5, characters: [entity], locations: [], props: [], scenes: [], shots: [], notes: [] };
    const project: ProductionProject = { id: 'p', title: 'Project', brief: '', styleGoal: '', script: 'The visitor waits.', scriptRevisions: [], references: [],
        assets: [{ id: 'chosen-person', kind: 'character', name: 'Human chosen name', description: 'Manually designed face', prompt: 'Manually edited prompt', revisions: [{ id: 'fixed-image', number: 1, imagePath: '/original.png', prompt: 'Original', changeRequest: '', createdAt: 'before' }], adoptedRevisionId: 'fixed-image', library: { role: 'subject', traits: {} } },
            { id: 'other-person', kind: 'character', name: 'Visitor', description: 'Different person', prompt: '', revisions: [], library: { role: 'subject', traits: {} } }],
        shots: [{ id: 'shot', order: 0, title: 'Wait', scriptSegment: 'The visitor waits.', duration: 5, assetIds: [], prompt: '', stale: false }], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', frame: newFrameState(), assetLibrary: { schemaVersion: 1, requirements: [], matches: [], operations: [] } };
    const story: FrameStoryVersion = { version: 1, id: 'old-story', projectId: 'p', createdAt: 'before', scriptText: project.script, scriptSignature: 'reviewed', sourceUnits: [{ id: 'S001', text: project.script }], shots: structuredClone(project.shots), breakdown: output, creative: { styleGoal: '' }, fingerprint: '', mappings: [], mappingRevision: 1 };
    story.fingerprint = frameStoryFingerprint(story);
    project.frame!.storyVersions = [story];
    project.frame!.selectedStoryId = story.id;
    const requirement: FrameAssetRequirement = { id: 'old-story:character:old-model-id', kind: 'character', name: entity.name, traits: {}, status: 'resolved', candidateSubjectIds: ['chosen-person'], evidence: { projectId: 'p', storyId: story.id, sourceIds: [entity.id, 'S001'], quote: story.scriptText, rationale: 'Quoted screenplay' } };
    project.assetLibrary!.requirements.push(requirement);
    project.assetLibrary!.matches.push({ id: 'human-choice', requirementId: requirement.id, subjectId: 'chosen-person', revisionId: 'fixed-image', source: 'human', confirmedAt: 'reviewed', createdAt: 'before', rationale: 'Chosen by the user' });
    const runtime = { uid: () => `generated-${++counter}`, timestamp: () => 'now' };
    const next = (change: Partial<FrameBreakdownEntity> = {}) => {
        const currentEntity = { ...structuredClone(entity), id: `model-${++counter}`, ...change };
        const nextStory: FrameStoryVersion = { ...structuredClone(story), id: `story-${++counter}`, basedOnStoryId: project.frame!.selectedStoryId, scriptText: 'The visitor leaves.', sourceUnits: [{ id: 'S001', text: 'The visitor leaves.' }], breakdown: { ...structuredClone(output), characters: [currentEntity] }, fingerprint: '' };
        nextStory.fingerprint = frameStoryFingerprint(nextStory);
        project.frame!.storyVersions!.push(nextStory);
        project.frame!.selectedStoryId = nextStory.id;
        const nextRequirement: FrameAssetRequirement = { ...structuredClone(requirement), id: `${nextStory.id}:character:${currentEntity.id}`, traits: currentEntity.traits || {}, status: 'pending', candidateSubjectIds: [], evidence: { ...requirement.evidence, storyId: nextStory.id, sourceIds: [currentEntity.id, 'S001'], quote: nextStory.scriptText } };
        project.assetLibrary!.requirements.push(nextRequirement);
        return { story: nextStory, entity: currentEntity, requirement: nextRequirement };
    };
    const inherit = (value: ReturnType<typeof next>) => inheritFrameStoryAssetMatch(project, value.story, value.entity, value.requirement, { id: runtime.uid(), createdAt: runtime.timestamp() });
    return { project, story, requirement, entity, runtime, next, inherit };
}
test('revised paragraphs and model IDs retain a unique human identity and its fixed image across successive stories', () => {
    const f = fixture(), before = structuredClone(f.project.assets), oldStory = structuredClone(f.story);
    const first = f.next({ name: 'The returning visitor', aliases: ['Visitor'] });
    f.inherit(first);
    const match = f.project.assetLibrary!.matches.at(-1)!;
    assert.equal(first.requirement.status, 'resolved');
    assert.equal(match.subjectId, 'chosen-person');
    assert.equal(match.revisionId, 'fixed-image');
    assert.equal(match.source, 'model');
    assert.equal(match.confirmedAt, undefined);
    assert.equal(match.inheritedFromMatchId, 'human-choice');
    const second = f.next();
    f.inherit(second);
    assert.equal(frameAssetConfirmedMatch(f.project.assetLibrary!, second.requirement.id)?.revisionId, 'fixed-image');
    assert.deepEqual(f.project.assets, before);
    assert.deepEqual(f.project.frame!.storyVersions![0], oldStory);
});
test('same names with different descriptions, unrecognised renames and ambiguous duplicates remain pending', () => {
    for (const change of [{ description: 'A distinctly different face.' }, { name: 'A wholly different name', aliases: [] }] satisfies Partial<FrameBreakdownEntity>[]) {
        const f = fixture(), value = f.next(change);
        f.inherit(value);
        assert.equal(value.requirement.status, 'pending');
        assert.equal(f.project.assetLibrary!.matches.length, 1);
        assert.equal(f.project.assets.length, 2);
    }
    const f = fixture(), value = f.next();
    value.story.breakdown!.characters.push({ ...value.entity, id: 'duplicate' });
    f.inherit(value);
    assert.equal(value.requirement.status, 'pending');
    assert.equal(f.project.assetLibrary!.matches.length, 1);
});
test('an ambiguous intervening identity prevents falling back to an older convenient match', () => {
    const f = fixture(), conflict = f.next({ description: 'Different face' });
    f.inherit(conflict);
    const next = f.next();
    f.inherit(next);
    assert.equal(next.requirement.status, 'pending');
    assert.equal(f.project.assetLibrary!.matches.length, 1);
});
test('changing or removing arbitrary state traits retains the person without inheriting the old state image', () => {
    for (const nextTraits of [{ 'material-response': ['opaque'] }, {}] as FrameAssetTraits[]) {
        const f = fixture();
        f.requirement.traits = { 'material-response': ['translucent'] };
        f.entity.traits = f.requirement.traits;
        f.story.fingerprint = frameStoryFingerprint(f.story);
        f.project.assets.push({ id: 'state', kind: 'character', name: 'User state', description: '', prompt: '', parentAssetId: 'chosen-person', library: { role: 'variant', subjectId: 'chosen-person', traits: f.requirement.traits }, revisions: [{ ...f.project.assets[0].revisions[0], id: 'state-image' }] });
        Object.assign(f.project.assetLibrary!.matches[0], { variantId: 'state', revisionId: 'state-image' });
        const value = f.next({ traits: nextTraits });
        f.inherit(value);
        const match = f.project.assetLibrary!.matches.at(-1)!;
        assert.equal(match.subjectId, 'chosen-person');
        assert.equal(match.variantId, undefined);
        assert.equal(match.revisionId, 'fixed-image');
        assert.equal(value.requirement.status, 'resolved');
    }
});
test('legacy variant selections fall back to the adopted mother image', () => {
    const f = fixture();
    f.requirement.traits = { performance: ['hesitation'] };
    f.entity.traits = f.requirement.traits;
    f.story.fingerprint = frameStoryFingerprint(f.story);
    f.project.assets.push({ id: 'state', kind: 'character', name: 'Performance', description: 'Human design', prompt: 'Human prompt', parentAssetId: 'chosen-person', library: { role: 'variant', subjectId: 'chosen-person', traits: f.requirement.traits }, revisions: [{ ...f.project.assets[0].revisions[0], id: 'state-image' }, { ...f.project.assets[0].revisions[0], id: 'new-adopted' }], adoptedRevisionId: 'new-adopted' });
    Object.assign(f.project.assetLibrary!.matches[0], { variantId: 'state', revisionId: 'state-image' });
    const value = f.next({ traits: f.requirement.traits });
    f.inherit(value);
    assert.equal(value.requirement.status, 'resolved');
    assert.equal(f.project.assetLibrary!.matches.at(-1)!.variantId, undefined);
    assert.equal(f.project.assetLibrary!.matches.at(-1)!.revisionId, 'fixed-image');
});
test('missing fixed revisions become image-pending and corrupt ancestry cannot supply identity', () => {
    const f = fixture();
    f.project.assets[0].revisions = [];
    const value = f.next();
    f.inherit(value);
    assert.equal(value.requirement.status, 'missing-media');
    assert.equal(f.project.assetLibrary!.matches.at(-1)!.revisionId, undefined);
    const corrupt = fixture();
    corrupt.story.scriptText = 'Untrusted change';
    const rejected = corrupt.next();
    corrupt.inherit(rejected);
    assert.equal(rejected.requirement.status, 'pending');
    assert.equal(corrupt.project.assetLibrary!.matches.length, 1);
});
test('model decisions cannot replace inherited human identities or select legacy variants', async () => {
    const f = fixture(), value = f.next({ traits: { expression: ['reserved'] } });
    f.inherit(value);
    const runtime = { readProject: () => structuredClone(f.project), saveProject: (project: ProductionProject) => { Object.assign(f.project, project); return project; }, ...f.runtime, captureBasis: async () => [] };
    const library = createFrameAssetLibrary(runtime), input = () => ({ projectId: 'p', expectedRevision: library.read({ projectId: 'p' }).expectedRevision, requirementId: value.requirement.id });
    library.match({ ...input(), subjectId: 'other-person', rationale: 'Same short name' }, 'model');
    assert.equal(f.project.assetLibrary!.matches.at(-1)!.subjectId, 'chosen-person');
    assert.equal(f.project.assetLibrary!.requirements.at(-1)!.status, 'needs-review');
    assert.throws(() => library.match(parseProductionPayload('frame.library.match', { ...input(), subjectId: 'chosen-person', variantId: 'legacy-state', rationale: 'Same identity, matching expression' }), 'model'), /只使用母图/);
    assert.equal(f.project.assetLibrary!.matches.at(-1)!.variantId, undefined);
    assert.equal(frameAssetConfirmedMatch(f.project.assetLibrary!, value.requirement.id)?.subjectId, 'chosen-person');
});
test('capturing a revised story creates current requirements once and leaves deleted assets and old stories intact', () => {
    const f = fixture(), value = f.next({ traits: { performance: ['hesitation'] } });
    f.project.frame!.storyVersions!.pop();
    f.project.frame!.selectedStoryId = f.story.id;
    f.project.assetLibrary!.requirements.pop();
    const before = structuredClone(f.project.assets);
    f.project.script = value.story.scriptText;
    f.project.shots[0].scriptSegment = f.project.script;
    const signature = frameScriptSignature(f.project);
    f.project.frame!.breakdownCandidates = [{ id: 'new-breakdown', title: 'New', createdAt: 'now', scriptSignature: signature, sourceText: f.project.script, settings: { count: 1, targetDurationSec: 5, density: 'balanced', pacing: { stage_weights: [1] } }, output: value.story.breakdown! }];
    f.project.frame!.selectedBreakdownId = 'new-breakdown';
    const story = ensureFrameStory(f.runtime, f.project), requirement = f.project.assetLibrary!.requirements.at(-1)!;
    assert.equal(story.basedOnStoryId, 'old-story');
    assert.deepEqual(requirement.traits, {});
    assert.equal(requirement.status, 'resolved');
    const counts = [f.project.assetLibrary!.requirements.length, f.project.assetLibrary!.matches.length, f.project.frame!.storyVersions!.length];
    assert.equal(ensureFrameStory(f.runtime, f.project).id, story.id);
    assert.deepEqual([f.project.assetLibrary!.requirements.length, f.project.assetLibrary!.matches.length, f.project.frame!.storyVersions!.length], counts);
    assert.deepEqual(f.project.assets, before);
});
