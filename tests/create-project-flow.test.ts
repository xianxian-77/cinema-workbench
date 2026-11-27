import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectWithContent } from '../src/renderer/create-project/creation-flow';
import type { CreateProjectDraft } from '../src/renderer/create-project/types';
import { defaultFrameCreativeSettings } from '../src/shared/frame-screenplay';
import type { ProductionProject } from '../src/shared/production-types';
import type { Action } from '../src/renderer/production/shared';
function fixture() {
    const draft: CreateProjectDraft = { title: '一封来信', brief: '一封信改变女孩的决定。', styleGoal: '自然表演', skillId: 'approved-style', aspectRatio: '9:16', workflow: 'frame-v1', frameConfig: {
            settings: { count: 3, targetDurationSec: 90, density: 'brisk', pacing: { stage_weights: [6, 15, 25, 39, 15] } },
            creative: defaultFrameCreativeSettings(), notes: '保留结尾停顿', references: [{ path: '/selected/street.png', name: '雨后街道', type: 'scene', note: '采用雨后光线，排除路牌文字' }],
        } };
    const project = { id: 'saved-project', title: draft.title, brief: draft.brief, script: '', frame: { version: 1, programs: [], scriptSettings: draft.frameConfig!.settings, creativeSettings: draft.frameConfig!.creative, scriptNotes: draft.frameConfig!.notes } } as unknown as ProductionProject;
    const calls: Array<{
        action: string;
        payload: Record<string, unknown>;
    }> = [];
    const act = (async <T>(action: string, payload: Record<string, unknown> = {}) => { calls.push({ action, payload }); return project as T; }) as Action;
    return { draft, project, calls, act };
}
test('creation saves all inputs before the script draft and keeps the uploaded text unchanged', async () => {
    const f = fixture();
    f.project.frame!.scriptSettings = { ...f.draft.frameConfig!.settings, targetDurationSec: 120 };
    const result = await createProjectWithContent(f.draft, 'import', undefined, f.act, async (project) => { assert.equal(project.id, 'saved-project'); assert.equal(f.calls.length, 1); return true; });
    assert.ok(result);
    assert.equal(result.project.id, 'saved-project');
    assert.deepEqual(f.calls.map(item => item.action), ['projects.create', 'frame.script.draft']);
    assert.deepEqual(f.calls[0].payload.frameConfig, f.draft.frameConfig);
    assert.deepEqual(f.calls[0].payload.automationPolicy, { mode: 'manual', maxSubmissions: 500, maxRetries: 0 });
    assert.equal(f.calls[0].payload.skillId, 'approved-style');
    assert.equal(f.calls[0].payload.aspectRatio, '9:16');
    assert.deepEqual(f.calls[1].payload, { projectId: 'saved-project', text: f.draft.brief });
    assert.equal(result.updated!.script, '');
});
test('import retains full original through the import action and never generates a replacement', async () => {
    const f = fixture();
    await createProjectWithContent(f.draft, 'import', '/selected/original.docx', f.act, async () => true);
    assert.deepEqual(f.calls.map(item => item.action), ['projects.create', 'frame.script.import']);
    assert.deepEqual(f.calls[1].payload, { projectId: 'saved-project', path: '/selected/original.docx' });
});
test('failed model or navigation retains the committed project and does not create another one', async () => {
    const f = fixture();
    const act = (async <T>(action: string, payload: Record<string, unknown> = {}) => { f.calls.push({ action, payload }); return (action === 'projects.create' ? f.project : undefined) as T | undefined; }) as Action;
    const result = await createProjectWithContent(f.draft, 'import', undefined, act, async () => false);
    assert.ok(result);
    assert.equal(result.opened, false);
    assert.equal(result.project.id, 'saved-project');
    assert.equal(result.updated, undefined);
    assert.equal(f.calls.filter(item => item.action === 'projects.create').length, 1);
    assert.equal(f.calls[1].payload.projectId, result.project.id);
});
test('failed creation cannot navigate or request a model', async () => {
    const f = fixture();
    let navigated = false;
    const act = (async (action: string) => { f.calls.push({ action, payload: {} }); return undefined; }) as Action;
    assert.equal(await createProjectWithContent(f.draft, 'import', undefined, act, async () => { navigated = true; return true; }), false);
    assert.equal(navigated, false);
    assert.deepEqual(f.calls.map(item => item.action), ['projects.create']);
});
test('new project creation ignores legacy draft markers and always uses the Codex-led FRAME flow', async () => {
    const f = fixture();
    (f.draft as any).workflow = 'legacy';
    f.draft.automationPolicy = { mode: 'draft-auto', maxSubmissions: 20, maxRetries: 1 };
    await createProjectWithContent(f.draft, 'import', undefined, f.act, async () => true);
    assert.deepEqual(f.calls.map(item => item.action), ['projects.create', 'frame.script.draft']);
    assert.equal(f.calls[0].payload.workflow, 'frame-v1');
    assert.ok('frameConfig' in f.calls[0].payload);
});
test('selected Skills bind as one composition before the new project opens', async () => {
    const f = fixture();
    f.draft.skillBindings = [{ id: 'a', version: '1', role: 'project-style' }, { id: 'b', version: '2', role: 'asset-method' }];
    const result = await createProjectWithContent(f.draft, 'import', undefined, f.act, async () => { assert.deepEqual(f.calls.map(item => item.action), ['projects.create', 'skills.bindMany']); return true; }, true);
    assert.ok(result && result.opened);
    assert.deepEqual(f.calls[1].payload, { projectId: 'saved-project', skills: f.draft.skillBindings });
});
test('a failed Skill composition still opens the saved project and never submits generation', async () => {
    const f = fixture();
    f.draft.skillBindings = [{ id: 'a', version: '1', role: 'project-style' }];
    let opened = false;
    const act = (async <T>(action: string, payload = {}) => { f.calls.push({ action, payload }); return (action === 'projects.create' ? f.project : undefined) as T; }) as Action;
    const result = await createProjectWithContent(f.draft, 'import', undefined, act, async () => { opened = true; return true; });
    assert.ok(result && result.bindingIssue);
    assert.equal(opened, true);
    assert.deepEqual(f.calls.map(item => item.action), ['projects.create', 'skills.bindMany']);
});
