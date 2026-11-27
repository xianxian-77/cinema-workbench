import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProductionAsset, ProductionProject } from '../src/shared/production-types';
import type { FrameAssetRequirement, FrameAssetTraits } from '../src/shared/frame-asset-library';
import type { FrameStoryVersion } from '../src/shared/frame-story';
import { newFrameState } from '../src/main/production/frame/state';
import { frameStoryFingerprint } from '../src/main/production/frame/story-source';
import { createFrameAssetLibrary, frameAssetCanonicalSubject, migrateFrameAssetLibrary } from '../src/main/production/frame/asset-library';
import { frameEffectiveCreativeReferenceIds, frameUnboundProjectReferenceIds } from '../src/shared/frame-references';
import { parseProductionPayload } from '../src/shared/production-command-validation';
function fixture(script = 'Mara waits by the window. The visitor wears a red hood.') {
    let counter = 0;
    const image = { id: 'image-a', number: 1, imagePath: '/fixture/original.png', prompt: 'original', changeRequest: '', createdAt: 'before' };
    const assets: ProductionAsset[] = [
        { id: 'a', kind: 'character', name: 'Mara', description: 'Confirmed face', prompt: 'Manual prompt', aliases: ['The visitor'], revisions: [image], adoptedRevisionId: image.id },
        { id: 'b', kind: 'character', name: 'Second person', description: 'Different face', prompt: 'Different prompt', revisions: [] },
        { id: 'room', kind: 'scene', name: 'Room', description: '', prompt: '', revisions: [] },
        { id: 'legacy', kind: 'character', name: 'Unclassified old child', description: '', prompt: '', revisions: [], parentAssetId: 'a', purpose: 'look' },
    ];
    const project: ProductionProject = { id: 'p', title: 'Project', brief: '', styleGoal: '', script, scriptRevisions: [], references: [], assets, shots: [{ id: 'shot', order: 0, title: 'Shot', scriptSegment: script, duration: 5, assetIds: ['a'], prompt: '', stale: false }], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', frame: newFrameState() };
    const story: FrameStoryVersion = { version: 1, id: 'story', projectId: 'p', createdAt: '', scriptText: script, scriptSignature: 'reviewed', sourceUnits: [{ id: 'unit', text: script }], shots: structuredClone(project.shots), creative: { styleGoal: '' }, fingerprint: '', mappings: [], mappingRevision: 1 };
    story.fingerprint = frameStoryFingerprint(story);
    project.frame!.storyVersions = [story];
    project.frame!.selectedStoryId = story.id;
    project.frame!.programs = [{ id: 'old-plan', revision: 1, inputSignature: '', scriptText: script, notes: '', createdAt: '', segments: [{ id: 'segment', order: 0, title: '', duration: 5, prompt: 'Use original', sourceShotIds: ['shot'], referenceAssetIds: ['a'], referenceBindings: [{ assetId: 'a', revisionId: 'image-a', imagePath: image.imagePath, imageHash: 'fixed-original', name: 'Mara', description: 'Confirmed face', prompt: 'Manual prompt' }] }] }];
    const stored = new Map<string, ProductionProject>([['p', project], ['other', { ...structuredClone(project), id: 'other' }]]);
    const runtime = {
        readProject(id: string) { const value = stored.get(id); assert.ok(value); return structuredClone(value); },
        saveProject(value: ProductionProject) { stored.set(value.id, structuredClone(value)); return structuredClone(value); },
        uid: () => 'new-' + ++counter,
        timestamp: () => '2026-11-17T00:00:00Z',
        captureBasis: async (_project: ProductionProject, references: {
            assetId: string;
            revisionId: string;
        }[]) => references,
    };
    const service = createFrameAssetLibrary(runtime);
    const expected = () => service.read({ projectId: 'p' }).expectedRevision;
    const input = () => ({ projectId: 'p', expectedRevision: expected() });
    const evidence = () => ({ projectId: 'p', storyId: 'story', sourceIds: ['unit'], quote: script, rationale: 'Established by the quoted passage' });
    const requirement = (id: string, traits: FrameAssetTraits = {}): Omit<FrameAssetRequirement, 'status'> => ({ id, kind: 'character', name: 'A differently phrased character', traits, evidence: evidence(), candidateSubjectIds: ['a', 'b'] });
    return { runtime, service, stored, input, evidence, requirement };
}
test('library summaries preserve legacy data and load image history only through targeted details', () => {
    const { service, stored } = fixture();
    const before = structuredClone(stored.get('p'));
    const page = service.read({ projectId: 'p', offset: 1, limit: 1 });
    assert.equal(page.total, 4);
    assert.equal(page.entries.length, 1);
    assert.equal('revisions' in page.entries[0], false);
    assert.deepEqual(stored.get('p'), before);
    assert.equal(service.detail({ projectId: 'p', assetId: 'a' }).asset.revisions[0].id, 'image-a');
    assert.equal(service.detail({ projectId: 'p', assetId: 'legacy' }).needsReview, true);
    assert.deepEqual(service.read({ projectId: 'p', subjectId: 'a' }).entries.map(item => item.id), ['a', 'legacy']);
});
test('creating a subject from a story requirement saves identity and usage atomically without claiming an image exists', () => {
    const { service, input, requirement, stored, evidence } = fixture();
    stored.get('p')!.assets = [];
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [{ ...requirement('need'), candidateSubjectIds: [] }] });
    const before = structuredClone(stored.get('p')!);
    const request = { ...input(), requirementId: 'need', kind: 'character' as const, name: 'A newly chosen name', description: 'Extracted description', prompt: '', aliases: ['Visitor'] };
    const result = service.saveSubject(request);
    const after = stored.get('p')!;
    assert.equal(after.assets.length, 1);
    assert.equal(after.assets[0].id, result.createdAssetId);
    assert.deepEqual(after.assets[0].library!.evidence, evidence());
    assert.equal(after.assets[0].library!.settingConfirmedAt, undefined);
    assert.equal(after.assets[0].revisions.length, 0);
    assert.equal(after.assetLibrary!.matches[0].subjectId, result.createdAssetId);
    assert.equal(after.assetLibrary!.matches[0].source, 'human');
    assert.equal(after.assetLibrary!.requirements[0].status, 'missing-media');
    assert.deepEqual(after.shots, before.shots);
    assert.deepEqual(after.frame!.programs, before.frame!.programs);
    assert.throws(() => service.saveSubject(request), /资产库已变化/);
    assert.throws(() => service.saveSubject({ ...request, ...input() }), /已有对应资产/);
    assert.equal(stored.get('p')!.assets.length, 1);
});
test('invalid requirement creation leaves no orphan subject or match and cannot forge human decisions', () => {
    const { service, input, requirement, stored, evidence } = fixture();
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [requirement('need')] });
    const before = structuredClone(stored.get('p')!);
    const request = { ...input(), requirementId: 'need', kind: 'character' as const, name: 'New', description: '', prompt: '', aliases: [], evidence: evidence() };
    assert.throws(() => service.saveSubject({ ...request, requirementId: 'unknown' }), /找不到/);
    assert.throws(() => service.saveSubject({ ...request, kind: 'scene' }), /只建立角色资产/);
    assert.throws(() => service.saveSubject(request, 'model'), /由人工/);
    assert.throws(() => service.saveSubject({ ...request, assetId: 'a' }), /已有资产请使用匹配/);
    assert.deepEqual(stored.get('p'), before);
    stored.get('p')!.frame!.selectedStoryId = 'newer-story';
    assert.throws(() => service.saveSubject({ ...request, ...input() }), /当前分场已变化/);
    assert.equal(stored.get('p')!.assets.length, before.assets.length);
});
test('an orphaned latest match does not restore a superseded subject or prevent recreating a deleted asset', () => {
    const { service, input, requirement, stored } = fixture();
    service.saveRequirements({ ...input(),storyId:'story',requirements:[requirement('need')] });
    service.match({ ...input(),requirementId:'need',subjectId:'a',rationale:'Original choice' },'human');
    service.match({ ...input(),requirementId:'need',subjectId:'b',rationale:'Replacement choice' },'human');
    const project=stored.get('p')!;
    project.assets=project.assets.filter(asset=>asset.id!=='b');
    const read=service.read({projectId:'p'});
    assert.equal(read.requirements[0].status,'pending');
    assert.deepEqual(read.requirements[0].candidateSubjectIds,['a']);
    assert.deepEqual(read.matches,[]);
    assert.equal(project.assetLibrary!.matches.length,2,'reading a legacy project must not write');
    const saved=service.saveSubject({...input(),requirementId:'need',kind:'character',name:'Replacement',description:'',prompt:'',aliases:[]});
    assert.equal(saved.matches[0].subjectId,saved.createdAssetId);
    assert.ok(stored.get('p')!.assets.some(asset=>asset.id==='a'));
});
test('subject creation saves exact uploaded choices atomically and rejects invalid reference IDs without orphan cards', () => {
    const { service, input, requirement, stored } = fixture();
    const project = stored.get('p')!;
    project.frame!.creativeReferences = [{ id: 'identity', name: 'Identity', type: 'character', note: 'Face', imagePath: '/identity.png', scope: 'project' }, { id: 'acting', name: 'Acting', type: 'form', note: 'Gesture', imagePath: '/acting.png', scope: 'project' }];
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [requirement('need')] });
    const before = structuredClone(stored.get('p'));
    const request = { ...input(), requirementId: 'need', kind: 'character' as const, name: 'New', description: '', prompt: '', aliases: [], creativeReferenceIds: ['unknown'] };
    assert.throws(() => service.saveSubject(request), /找不到上传参考/);
    assert.deepEqual(stored.get('p'), before);
    const saved = service.saveSubject({ ...request, creativeReferenceIds: ['identity'] });
    const current = stored.get('p')!, asset = current.assets.find(item => item.id === saved.createdAssetId)!;
    assert.deepEqual(current.frame!.assetReferences![asset.id].creativeReferenceIds, ['identity']);
    assert.deepEqual(current.frame!.assetReferences![asset.id].excludedProjectCreativeReferenceIds, ['acting']);
    assert.deepEqual(frameEffectiveCreativeReferenceIds(current, asset), ['identity']);
    assert.deepEqual(frameUnboundProjectReferenceIds(current, 'character', asset), []);
});
test('character requirements discard legacy state traits', () => {
    const { service, input, requirement, stored } = fixture();
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [{ ...requirement('need', { expression: ['hesitant'] }), kind: 'character', candidateSubjectIds: ['a'] }] });
    assert.deepEqual(stored.get('p')!.assetLibrary!.requirements[0].traits, {});
});
test('mother-image matching does not invoke legacy variant basis capture', async () => {
    const { service, input, runtime, stored, requirement } = fixture();
    let captured = false;
    runtime.captureBasis = async (_project, references) => { captured = true; return references; };
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [requirement('need')] });
    service.match({ ...input(), requirementId: 'need', subjectId: 'a', revisionId: 'image-a', rationale: 'Mother image reviewed' }, 'human');
    assert.equal(captured, false);
    assert.equal(stored.get('p')!.assetLibrary!.matches.at(-1)!.variantId, undefined);
});
test('model matching cannot introduce a legacy state variant', () => {
    const { service, input, requirement, stored } = fixture();
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [{ ...requirement('need'), kind: 'character', candidateSubjectIds: ['a'] }] });
    service.match({ ...input(), requirementId: 'need', subjectId: 'a', revisionId: 'image-a', rationale: 'Use the mother image' }, 'human');
    assert.throws(() => service.match(parseProductionPayload('frame.library.match', { ...input(), requirementId: 'need', subjectId: 'a', variantId: 'legacy-state', rationale: 'Try a state' }), 'model'), /只使用母图/);
    assert.equal(stored.get('p')!.assetLibrary!.matches.at(-1)!.subjectId, 'a');
    assert.equal(stored.get('p')!.assetLibrary!.matches.at(-1)!.variantId, undefined);
    assert.equal(stored.get('p')!.assetLibrary!.requirements[0].status, 'resolved');
});
test('ambiguous extraction never creates a formal subject and model updates preserve human identity choices', () => {
    const { service, input, requirement, stored } = fixture();
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [requirement('need')] });
    service.match({ ...input(), requirementId: 'need', candidateSubjectIds: ['a', 'b'], rationale: 'No reveal yet' }, 'model');
    assert.equal(stored.get('p')!.assets.length, 4);
    assert.equal(stored.get('p')!.assets[0].description, 'Confirmed face');
    service.match({ ...input(), requirementId: 'need', subjectId: 'a', revisionId: 'image-a', rationale: 'Human verified reveal' }, 'human');
    service.match({ ...input(), requirementId: 'need', subjectId: 'b', rationale: 'Contradictory new evidence', conflict: true }, 'model');
    const state = service.read({ projectId: 'p' });
    assert.equal(state.requirements[0].status, 'needs-review');
    assert.deepEqual(state.matches.map(item => [item.subjectId, item.source]), [['a', 'human']]);
});
test('subject pagination counts canonical cards before slicing and large-library creation returns the exact new ID', async () => {
    const { service, input, stored } = fixture();
    const project = stored.get('p')!;
    project.assets.push({ id: 'mood', kind: 'scene', purpose: 'atmosphere', name: 'Mood board', description: '', prompt: '', revisions: [] });
    for (let index = 0; index < 45; index++)
        project.assets.push({ id: 'subject-' + index, kind: 'character', name: 'Subject ' + index, description: '', prompt: '', revisions: [], library: { role: 'subject', traits: {} } });
    project.assets.push({ id: 'room-state', kind: 'scene', name: 'Legacy room state', description: '', prompt: '', parentAssetId: 'room', revisions: [], library: { role: 'variant', subjectId: 'room', traits: { material: ['glass'] } } });
    const first = service.read({ projectId: 'p', kind: 'character', subjectsOnly: true, limit: 40 });
    const last = service.read({ projectId: 'p', kind: 'character', subjectsOnly: true, offset: 40, limit: 40 });
    assert.equal(first.total, 47);
    assert.equal(first.entries.length, 40);
    assert.equal(last.entries.length, 7);
    assert.equal(first.entries.some(entry => entry.id === 'room-state'), false);
    assert.equal(service.read({ projectId: 'p', subjectsOnly: true }).total, 48, 'atmosphere remains outside the project subject index');
    const created = service.saveSubject({ ...input(), kind: 'character', name: 'Newly uploaded subject', description: '', prompt: '', aliases: [] });
    assert.ok(created.createdAssetId);
    assert.equal(created.entries.some(entry => entry.id === created.createdAssetId), false, 'default first-page response never pretends to contain the final newly created subject');
    assert.equal(service.detail({ projectId: 'p', assetId: created.createdAssetId! }).asset.name, 'Newly uploaded subject');
    service.merge({ ...input(), sourceIds: ['a'], targetId: 'b', rationale: 'Confirmed common identity' });
    assert.equal(service.read({ projectId: 'p', kind: 'character', subjectsOnly: true }).total, 47);
    const family = service.read({ projectId: 'p', subjectId: 'b', limit: 1 });
    assert.ok(family.total >= 2);
    assert.equal(family.entries.length, 1);
});
test('source ownership, actual story evidence and mother-image ownership are validated before writes', () => {
    const { service, input, evidence, requirement, stored } = fixture();
    const before = structuredClone(stored.get('p'));
    assert.throws(() => service.saveRequirements({ ...input(), storyId: 'story', requirements: [{ ...requirement('foreign'), evidence: { ...evidence(), projectId: 'other' } }] }), /不属于同一项目/);
    assert.throws(() => service.saveRequirements({ ...input(), storyId: 'story', requirements: [{ ...requirement('madeup'), evidence: { ...evidence(), sourceIds: ['invented'] } }] }), /原文位置/);
    assert.throws(() => service.saveRequirements({ ...input(), storyId: 'story', requirements: [{ ...requirement('quote'), evidence: { ...evidence(), quote: 'Not in this screenplay' } }] }), /可核对的原文/);
    assert.deepEqual(stored.get('p'), before);
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [requirement('need')] });
    assert.throws(() => service.match(parseProductionPayload('frame.library.match', { ...input(), requirementId: 'need', subjectId: 'a', variantId: 'legacy-state', rationale: 'Try a variant' }), 'human'), /只使用母图/);
    assert.throws(() => service.match({ ...input(), requirementId: 'need', subjectId: 'room', rationale: 'Wrong category' }, 'model'), /类别不一致/);
    assert.throws(() => service.match({ ...input(), requirementId: 'need', subjectId: 'b', revisionId: 'image-a', rationale: 'Wrong image' }, 'human'), /图片版本不属于/);
});
test('regular asset edits conflict with pending library writes and model cannot overwrite manual settings', () => {
    const { service, input, stored, evidence } = fixture();
    const stale = input();
    stored.get('p')!.assets[0].prompt += ' New manual edit.';
    assert.throws(() => service.saveSubject({ ...stale, assetId: 'a', kind: 'character', name: 'Mara', description: '', prompt: '', aliases: [] }), /资产库已变化/);
    assert.throws(() => service.saveSubject({ ...input(), assetId: 'a', kind: 'character', name: 'Changed', description: '', prompt: '', aliases: [], evidence: evidence() }, 'model'), /不能覆盖/);
    assert.throws(() => service.saveSubject({ ...input(), kind: 'character', name: 'New', description: '', prompt: '', aliases: [], confirmed: true, evidence: evidence() }, 'model'), /不能确认/);
    assert.equal(stored.get('p')!.assets[0].name, 'Mara');
});
test('human merge retains historical IDs and original images while new resolutions use the canonical subject', () => {
    const { service, input, stored } = fixture();
    const oldProgram = structuredClone(stored.get('p')!.frame!.programs[0]);
    const oldImage = structuredClone(stored.get('p')!.assets[0].revisions[0]);
    service.merge({ ...input(), sourceIds: ['a'], targetId: 'b', rationale: 'Human confirms identity reveal' });
    const project = stored.get('p')!;
    assert.equal(frameAssetCanonicalSubject(project, 'a').id, 'b');
    assert.equal(project.assets.find(item => item.id === 'a')!.revisions[0].id, oldImage.id);
    assert.deepEqual(project.frame!.programs[0], oldProgram);
    assert.ok(project.assets.find(item => item.id === 'b')!.aliases!.includes('Mara'));
    assert.throws(() => service.merge({ ...input(), sourceIds: ['b'], targetId: 'a', rationale: 'Would create cycle' }), /统一主体/);
    assert.equal(service.read({ projectId: 'p' }).operations[0].affectedProgramIds[0], 'old-plan');
});
test('split creates explicit image provenance without moving historic files or rewriting frozen plans', async () => {
    const { service, input, stored, requirement } = fixture();
    stored.get('p')!.assets.push({ id: 'legacy-pose', kind: 'character', name: 'Pose', description: '', prompt: '', parentAssetId: 'a', revisions: [], library: { role: 'variant', subjectId: 'a', traits: { pose: ['seated'] } } });
    const variantId = 'legacy-pose';
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [{ ...requirement('need'), kind: 'character', candidateSubjectIds: ['a'] }] });
    service.match({ ...input(), requirementId: 'need', subjectId: 'a', revisionId: 'image-a', rationale: 'Original selection' }, 'human');
    const oldProgram = structuredClone(stored.get('p')!.frame!.programs[0]);
    service.split({ ...input(), sourceId: 'a', name: 'Different person', description: 'Human supplied identity', prompt: 'Human prompt', variantIds: [variantId], revisionIds: ['image-a'], requirementIds: ['need'], rationale: 'Human corrects previous mistaken identity' });
    const project = stored.get('p')!, operation = project.assetLibrary!.operations.at(-1)!;
    const target = project.assets.find(item => item.id === operation.targetId)!;
    assert.equal(frameAssetCanonicalSubject(project, variantId).id, target.id);
    assert.equal(target.revisions[0].imagePath, '/fixture/original.png');
    assert.notEqual(target.revisions[0].id, 'image-a');
    assert.ok(target.revisions[0].sourceRevisionIds!.includes('image-a'));
    assert.deepEqual(project.frame!.programs[0], oldProgram);
    assert.equal(project.assets[0].revisions[0].id, 'image-a');
    assert.equal(project.assetLibrary!.requirements[0].status, 'needs-review');
    assert.equal(project.assetLibrary!.matches.at(-1)!.subjectId, target.id);
});
test('character state text no longer invalidates the confirmed mother-image match', () => {
    const { service, input, requirement, stored } = fixture();
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [requirement('need')] });
    service.match({ ...input(), requirementId: 'need', subjectId: 'a', revisionId: 'image-a', rationale: 'Reviewed original' }, 'human');
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [requirement('need', { gesture: ['waving'] })] });
    assert.equal(stored.get('p')!.assetLibrary!.requirements[0].status, 'resolved');
    assert.equal(stored.get('p')!.assetLibrary!.matches[0].revisionId, 'image-a');
    assert.equal(stored.get('p')!.assets[0].library!.settingConfirmedAt, undefined);
});
test('legacy migration is repeatable for project and recovery snapshots without inventing state or approvals', () => {
    const { stored } = fixture(), project = stored.get('p')!;
    project.versionSnapshots = [{ ...structuredClone(project), id: 'before', projectId: project.id, label: 'Before', reason: 'Recovery', timelineSignature: '', summary: { assets: project.assets.length, shots: project.shots.length, clips: 0 } }];
    const originalImage = structuredClone(project.assets[0].revisions[0]);
    migrateFrameAssetLibrary(project);
    const migrated = structuredClone(project);
    migrateFrameAssetLibrary(project);
    assert.deepEqual(project, migrated);
    assert.equal(project.assetLibrary!.schemaVersion, 1);
    assert.equal(project.versionSnapshots[0].assetLibrary!.schemaVersion, 1);
    assert.equal(project.assets.find(item => item.id === 'legacy')!.library!.role, 'legacy');
    assert.deepEqual(project.assets[0].library!.traits, {});
    assert.equal(project.assets[0].library!.settingConfirmedAt, undefined);
    assert.deepEqual(project.assets[0].revisions[0], originalImage);
    assert.deepEqual(project.versionSnapshots[0].assets[0].library, project.assets[0].library);
});
test('split follows the current usage choice rather than any obsolete historical match', () => {
    const { service, input, requirement, stored } = fixture();
    service.saveRequirements({ ...input(), storyId: 'story', requirements: [requirement('need')] });
    service.match({ ...input(), requirementId: 'need', subjectId: 'a', rationale: 'Old choice' }, 'human');
    service.match({ ...input(), requirementId: 'need', subjectId: 'b', rationale: 'Corrected identity' }, 'human');
    const before = structuredClone(stored.get('p'));
    assert.throws(() => service.split({ ...input(), sourceId: 'a', name: 'Split', description: '', prompt: '', variantIds: [], revisionIds: [], requirementIds: ['need'], rationale: 'Must not alter corrected choice' }), /不属于来源主体/);
    assert.deepEqual(stored.get('p'), before);
});
