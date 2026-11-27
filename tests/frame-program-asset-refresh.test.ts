import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ProductionProject } from '../src/shared/production-types';
import type { FrameStoryVersion } from '../src/shared/frame-story';
import { frameStoryFingerprint } from '../src/main/production/frame/story-source';
import { framePreparationFixture } from './helpers/frame-preparation';
import { handleMediaAction } from '../src/main/production/handlers/media';
import { frameProgramInputSemanticSignature } from '../src/main/production/frame/program-inputs';
import { frameSegmentSignature } from '../src/main/production/frame/state';
import { invalidateWorkflowAfter } from '../src/main/production/workflow-compatibility';
import { captureFrameReferenceBindings } from '../src/main/production/frame/reference-bindings';
import { saveFrameSegment } from '../src/main/production/frame/workspace';
async function fixture(context: TestContext) {
    const f = await framePreparationFixture(context), { runtime } = f, project = runtime.getProject('p');
    runtime.assetOf = (value, id) => { const asset = value.assets.find(item => item.id === id); assert.ok(asset); return asset; };
    runtime.resetStages = (value, stage) => invalidateWorkflowAfter(value, stage);
    runtime.busyScopes = new Set();
    runtime.busyProjects = new Set();
    const filename = path.join(f.root, 'a-new.png');
    await fs.copyFile(project.assets[1].revisions[0].imagePath, filename);
    project.assets[0].revisions.push({ ...project.assets[0].revisions[0], id: 'a-r2', number: 2, imagePath: filename });
    runtime.saveProject(project);
    const select = (revisionId = 'a-r2') => handleMediaAction('assets.adopt', { projectId: 'p', assetId: 'a', revisionId, useSelectedVersion: true }, runtime) as Promise<ProductionProject>;
    return { ...f, select };
}
test('human image choice creates one recoverable revision and preserves manual prompts and independent reviews', async (context) => {
    const f = await fixture(context), project = f.runtime.getProject('p'), source = project.frame!.programs[0];
    const first = source.segments[0], second = source.segments[1];
    first.prompt += ' Manually directed action.';
    first.promptAuthorship = 'manual';
    first.adoptedTaskId = 'old-video-a';
    second.adoptedTaskId = 'old-video-b';
    const dependent = { ...structuredClone(second), id: 'dependent', continuityMode: 'previous' as const, order: 1, adoptedTaskId: 'old-dependent' };
    second.order = 2;
    source.segments = [first, dependent, second];
    const independentSignature = frameSegmentSignature(project, source, second), original = structuredClone(source);
    f.runtime.store.put('task', 'in-flight', { id: 'in-flight', status: 'submitted', frame: { programId: source.id, inputSignature: frameSegmentSignature(project, source, first) }, inputRevisionIds: ['a-r1'], prompt: first.prompt });
    const task = f.runtime.store.get('task', 'in-flight');
    f.runtime.saveProject(project);
    const next = await f.select(), program = next.frame!.programs.at(-1)!;
    assert.equal(next.frame!.programs.length, 1);
    assert.equal(next.frame!.selectedProgramId, program.id);
    assert.equal(program.id, original.id);
    assert.equal(program.versionNumber,original.versionNumber??original.revision);
    assert.equal(program.segments[0].prompt, first.prompt);
    assert.equal(program.segments[0].promptAuthorship, 'manual');
    assert.equal(program.segments[0].referenceBindings![0].revisionId, 'a-r2');
    assert.equal(program.segments[0].referenceBindings![0].selectionMode, 'follow');
    assert.equal(program.segments[0].adoptedTaskId, undefined);
    assert.equal(program.segments[1].adoptedTaskId, undefined);
    assert.equal(program.segments[2].adoptedTaskId, 'old-video-b');
    assert.equal(frameSegmentSignature(next, program, program.segments[2]), independentSignature);
    assert.deepEqual(f.runtime.store.get('task', 'in-flight'), task);
    assert.equal(f.tasks(), 1);
    assert.equal(f.compilations(), 0);
    assert.equal(f.submitted.length, 0);
    const again = await f.select();
    assert.equal(again.frame!.programs.length, 1, 'same image is idempotent');
});
test('explicit historical bindings stay fixed and compatible unmarked defaults follow only the previous adopted revision', async (context) => {
    for (const mode of ['fixed', 'old-unmarked', 'current-unmarked', 'follow'] as const) {
        const f = await fixture(context), project = f.runtime.getProject('p'), program = project.frame!.programs[0], binding = program.segments[0].referenceBindings![0];
        program.planningReferenceAssetIds = [];
        program.planningReferenceBindings = [];
        if (mode === 'fixed')
            binding.selectionMode = 'fixed';
        if (mode === 'follow')
            binding.selectionMode = 'follow';
        if (mode.includes('unmarked'))
            delete binding.selectionMode;
        if (mode === 'old-unmarked') {
            project.assets[0].revisions.push({ ...project.assets[0].revisions[0], id: 'a-r0' });
            binding.revisionId = 'a-r0';
        }
        f.runtime.saveProject(project);
        const next = await f.select(), selected = next.frame!.programs.at(-1)!;
        const follows = mode === 'current-unmarked' || mode === 'follow';
        assert.equal(next.frame!.programs.length, 1, mode);
        assert.equal(selected.segments[0].referenceBindings![0].revisionId, follows ? 'a-r2' : binding.revisionId, mode);
    }
});
test('only selected current story program follows image changes; parent selection never replaces a state asset', async (context) => {
    const f = await fixture(context), project = f.runtime.getProject('p'), program = project.frame!.programs[0];
    const other = structuredClone(program);
    other.id = 'other';
    project.frame!.programs.unshift(other);
    const variant = { ...structuredClone(project.assets[0]), id: 'state', parentAssetId: 'a' };
    project.assets.push(variant);
    program.segments[0].referenceAssetIds = ['state'];
    program.segments[0].referenceBindings = await captureFrameReferenceBindings(f.runtime, project, ['state']);
    program.planningReferenceAssetIds = ['state'];
    program.planningReferenceBindings = structuredClone(program.segments[0].referenceBindings);
    f.runtime.saveProject(project);
    const next = await f.select();
    assert.equal(next.frame!.programs.length, 2);
    assert.deepEqual(next.frame!.programs, [other, program]);
    const revised = f.runtime.getProject('p');
    revised.frame!.programs.at(-1)!.scriptText = 'Historical story';
    f.runtime.saveProject(revised);
    const result = await f.select('a-r1');
    assert.equal(result.frame!.programs.length, 2);
});
test('current breakdown follows selections even after a manuscript edit, while a historical snapshot remains fixed', async (context) => {
    for (const state of ['current', 'historical', 'changed-story'] as const) {
        const f = await fixture(context), project = f.runtime.getProject('p');
        const story: FrameStoryVersion = { version: 1, id: 'current', projectId: 'p', createdAt: 'reviewed', scriptText: project.script, scriptSignature: 'reviewed', sourceUnits: [], shots: structuredClone(project.shots), creative: { styleGoal: project.styleGoal }, fingerprint: '', mappings: [], mappingRevision: 1 };
        story.fingerprint = frameStoryFingerprint(story);
        project.frame!.storyVersions = [story];
        project.frame!.selectedStoryId = story.id;
        const program = project.frame!.programs[0];
        program.storySnapshot = structuredClone(story);
        if (state === 'historical') {
            program.storySnapshot.id = 'historical';
            program.storySnapshot.fingerprint = frameStoryFingerprint(program.storySnapshot);
        }
        if (state === 'changed-story')
            project.script += ' A revised story waiting for review.';
        const original = structuredClone(program);
        f.runtime.saveProject(project);
        const result = await f.select();
        assert.equal(result.frame!.programs.length, 1, state);
        assert.equal(result.frame!.programs[0].id,original.id);
        assert.equal(result.frame!.programs[0].segments[0].referenceBindings![0].revisionId,state==='historical'?'a-r1':'a-r2');
    }
});
test('legacy multi-image segments freeze other adopted images while replacing the selected one', async (context) => {
    const f = await fixture(context), project = f.runtime.getProject('p'), program = project.frame!.programs[0];
    program.segments[0].referenceAssetIds = ['a', 'b'];
    delete program.segments[0].referenceBindings;
    delete program.planningReferenceBindings;
    f.runtime.saveProject(project);
    const result = await f.select(), next = result.frame!.programs.at(-1)!;
    assert.deepEqual(next.segments[0].referenceBindings!.map(binding => [binding.assetId, binding.revisionId]).sort(), [['a', 'a-r2'], ['b', 'b-r1']]);
    assert.equal(result.frame!.programs.length, 1);
});
test('image selection keeps an unselected generation completed during reference preparation', async (context) => {
    const f = await fixture(context), resolve = f.runtime.resolveAsset;
    const generatedPath = path.join(f.root, 'a-generated.png');
    await fs.copyFile(f.runtime.getProject('p').assets[0].revisions[0].imagePath, generatedPath);
    let reads = 0;
    f.runtime.resolveAsset = async (...args) => {
        const result = await resolve(...args);
        if (++reads === 2) {
            const latest = f.runtime.getProject('p'), asset = latest.assets[0];
            asset.revisions.push({ ...asset.revisions[0], id: 'a-r3', number: 3, imagePath: generatedPath });
            f.runtime.saveProject(latest);
        }
        return result;
    };
    const saved = await f.select(), asset = saved.assets[0];
    assert.equal(asset.adoptedRevisionId, 'a-r2');
    assert.deepEqual(asset.revisions.map(revision => revision.id), ['a-r1', 'a-r2', 'a-r3']);
    assert.equal(saved.frame!.programs.at(-1)!.segments[0].referenceBindings![0].revisionId, 'a-r2');
});
test('missing new files and concurrent prompt edits never overwrite the current program or adopt a false binding', async (context) => {
    for (const mutation of ['missing', 'prompt', 'switch'] as const) {
        const f = await fixture(context), initial = f.runtime.getProject('p');
        if (mutation === 'missing')
            await fs.unlink(initial.assets[0].revisions[1].imagePath);
        else {
            const resolve = f.runtime.resolveAsset;
            let count = 0;
            f.runtime.resolveAsset = async (...args) => { const value = await resolve(...args); if (++count === 2) {
                const changed = f.runtime.getProject('p');
                if (mutation === 'prompt')
                    changed.frame!.programs[0].segments[0].prompt = 'Concurrent manual edit';
                else
                    delete changed.frame!.selectedProgramId;
                f.runtime.saveProject(changed);
            } return value; };
        }
        await assert.rejects(f.select(), mutation === 'missing' ? /ENOENT/ : /选图期间方案或资产已变化/);
        const result = f.runtime.getProject('p');
        assert.equal(result.assets[0].adoptedRevisionId, 'a-r1');
        assert.equal(result.frame!.programs.length, 1);
        if (mutation === 'prompt')
            assert.equal(result.frame!.programs[0].segments[0].prompt, 'Concurrent manual edit');
        if (mutation === 'switch')
            assert.equal(result.frame!.selectedProgramId, undefined);
    }
});
test('manual upload adopts a valid image and updates the scheme without model calls', async (context) => {
    const f = await fixture(context), original = f.runtime.getProject('p').frame!.programs[0];
    const result = await handleMediaAction('assets.upload', { projectId: 'p', assetId: 'a', path: path.join(f.root, 'b.png') }, f.runtime) as ProductionProject;
    const asset = result.assets[0], program = result.frame!.programs.at(-1)!;
    assert.equal(program.segments[0].referenceBindings![0].revisionId, asset.adoptedRevisionId);
    assert.equal(program.segments[0].prompt, original.segments[0].prompt);
    assert.equal(program.id,original.id);
    assert.equal(result.frame!.programs.length, 1);
    assert.equal(f.compilations(), 0);
});
test('adopting the first available image fills an unfinished reference without changing the prompt', async (context) => {
    const f = await fixture(context), project = f.runtime.getProject('p'), original = project.frame!.programs[0];
    delete project.assets[0].adoptedRevisionId;
    original.segments[0].referenceBindings = [];
    original.planningReferenceBindings = [];
    const prompt = original.segments[0].prompt, previous = structuredClone(original);
    f.runtime.saveProject(project);
    const result = await f.select(), program = result.frame!.programs.at(-1)!;
    assert.equal(result.frame!.programs.length, 1);
    assert.equal(program.id,previous.id);
    assert.equal(program.segments[0].referenceBindings![0].revisionId, 'a-r2');
    assert.equal(program.planningReferenceBindings![0].revisionId, 'a-r2');
    assert.equal(program.segments[0].referenceBindings![0].selectionMode, 'follow');
    assert.equal(program.segments[0].prompt, prompt);
    assert.equal(f.compilations(), 0);
    assert.equal(f.submitted.length, 0);
});
test('upload refuses stale adoption when a person edits the scheme while copied files are verified', async (context) => {
    const f = await fixture(context), resolve = f.runtime.resolveAsset;
    f.runtime.resolveAsset = async (...args) => { const value = await resolve(...args); const latest = f.runtime.getProject('p'); latest.frame!.programs[0].segments[0].prompt = 'New manual instruction'; f.runtime.saveProject(latest); return value; };
    await assert.rejects(handleMediaAction('assets.upload', { projectId: 'p', assetId: 'a', path: path.join(f.root, 'b.png') }, f.runtime), /上传期间方案或资产已变化/);
    const project = f.runtime.getProject('p');
    assert.equal(project.assets[0].revisions.length, 2);
    assert.equal(project.assets[0].adoptedRevisionId, 'a-r1');
    assert.equal(project.frame!.programs[0].segments[0].prompt, 'New manual instruction');
});
test('partial explicit selection records fixed history and normal segment edits preserve follow intent', async (context) => {
    const f = await fixture(context), project = f.runtime.getProject('p'), program = project.frame!.programs[0];
    project.assets[0].adoptedRevisionId = 'a-r2';
    f.runtime.saveProject(project);
    const saved = await saveFrameSegment(f.runtime, { projectId: 'p', programId: program.id, expectedRevision: program.revision, segmentId: program.segments[0].id, patch: { title: 'Manual title' }, referenceRevisionIds: { a: 'a-r1' } });
    const fixed = saved.frame!.programs.at(-1)!;
    assert.equal(fixed.segments[0].referenceBindings![0].selectionMode, 'fixed');
    const ordinary = await saveFrameSegment(f.runtime, { projectId: 'p', programId: fixed.id, expectedRevision: fixed.revision, segmentId: fixed.segments[1].id, patch: { title: 'Another title' } });
    assert.equal(ordinary.frame!.programs.at(-1)!.segments[1].referenceBindings![0].selectionMode, 'follow');
});
test('planning input semantics ignore unused assets and image selections while retaining narrative identity and wording', async (context) => {
    const f = await fixture(context), project = f.runtime.getProject('p'), signature = frameProgramInputSemanticSignature(project, ['a']);
    project.assets[1].description = 'Unrelated new design';
    project.assets[1].adoptedRevisionId = 'another';
    project.assets[0].adoptedRevisionId = 'a-r2';
    project.assets[0].referenceRevisionId = 'a-r2';
    assert.equal(frameProgramInputSemanticSignature(project, ['a']), signature);
    for (const change of ['script', 'shot', 'identity', 'prompt', 'style'] as const) {
        const changed = structuredClone(project);
        if (change === 'script')
            changed.script += ' Revised action.';
        if (change === 'shot')
            changed.shots[0].action = 'Another action';
        if (change === 'identity')
            changed.assets[0].name = 'A different person';
        if (change === 'prompt')
            changed.assets[0].prompt = 'Different established appearance';
        if (change === 'style')
            changed.styleGoal = 'Different cinematography';
        assert.notEqual(frameProgramInputSemanticSignature(changed, ['a']), signature, change);
    }
});
