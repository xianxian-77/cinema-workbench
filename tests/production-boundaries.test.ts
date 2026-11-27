import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createModelGateway } from '../src/main/model-gateway';
import type { RunRequest } from '../src/main/core/model';
import { measureModel } from '../src/main/core/model-metrics';
import { readSkillRuleResource } from '../src/main/core/skill-rules';
import { projectSkillInstructionResource } from '../src/main/production/skill-context';
import { invalidateWorkflowAfter, normalizeProductionProject, restoreWorkflowCompatibility } from '../src/main/production/workflow-compatibility';
import { type ProductionProject, type ProductionTask, type ProductionVersionSnapshot } from '../src/shared/production-types';
import type { ModelCallMetric } from '../src/shared/model-metrics';
import { Store } from '../src/main/core/store';
import { workspaceGenerationTasksAsync, workspaceTaskSummariesAsync } from '../src/main/production/workspace-projection';
import { parseProductionResult } from '../src/shared/production-command-validation';
const project = (): ProductionProject => ({ id: 'project', title: 'Project', brief: '', styleGoal: '', script: 'Original script', assets: [], shots: [], references: [], timeline: [], musicVolume: 1, scriptRevisions: [], createdAt: 'now', updatedAt: 'now' });
test('script and asset changes preserve FRAME export history while timeline invalidation clears legacy pointers', () => {
    const value = project();
    value.lastExportTaskId = 'export';
    value.draftExportTaskId = 'draft-export';
    value.frame = { version: 1, programs: [] };
    invalidateWorkflowAfter(value, 'assets');
    assert.equal(value.lastExportTaskId, 'export');
    assert.equal(value.draftExportTaskId, 'draft-export');
    invalidateWorkflowAfter(value, 'edit');
    assert.equal(value.lastExportTaskId, undefined);
    assert.equal(value.draftExportTaskId, undefined);
    assert.equal(value.script, 'Original script');
});
test('retired historical asset acceptance fields are removed while the image revision remains intact', () => {
    const value = project();
    value.assets = [{ id: 'asset', kind: 'character', name: '角色', description: '', prompt: '提示词', adoptedRevisionId: 'revision', revisions: [{ id: 'revision', number: 1, imagePath: 'image.png', prompt: '旧提示词', changeRequest: '', createdAt: 'now', historicalAcceptance: { acceptedAt: 'now', currentSignature: 'old', fromRevisionId: 'revision' } } as any] }];
    const normalized = normalizeProductionProject(value);
    const revision = normalized.assets[0].revisions[0] as any;
    assert.equal('historicalAcceptance' in revision, false);
    assert.equal(revision.imagePath, 'image.png');
    assert.equal(normalized.assets[0].adoptedRevisionId, 'revision');
    assert.doesNotThrow(() => parseProductionResult('workbench.state', {
        projects: [], archivedProjects: [], selectedProjectId: 'project', selectedProject: normalized, tasks: [], batches: [], pendingProjectCleanup: 0,
        settings: { image: { baseUrl: '', model: '', hasKey: false, quality: 'auto', size: 'auto' }, video: { cliPath: '', model: '', resolution: '480p', ratio: '16:9' }, wechat: { enabled: false, baseUrl: '', connected: false }, movieSearchUrl: '' },
    }));
});
test('snapshot restore retains only proven export approval and clones FRAME state before clearing transient approvals', () => {
    const target = { lastExportTaskId: 'export', timelineSignature: 'timeline', frame: { version: 1, programs: [], promptTaskId: 'prompt', automation: { status: 'running' } } } as unknown as ProductionVersionSnapshot;
    const original = structuredClone(target);
    const valid = { id: 'export', kind: 'export', status: 'completed', filePath: 'out.mp4', exportSignature: 'timeline' } as ProductionTask;
    const restored = project();
    restored.draftReadyStages = ['script'];
    restoreWorkflowCompatibility(restored, target, valid);
    assert.equal(restored.lastExportTaskId, 'export');
    assert.equal(restored.draftReadyStages, undefined);
    assert.equal(restored.frame?.promptTaskId, undefined);
    assert.equal(restored.frame?.automation, undefined);
    assert.deepEqual(target, original);
    for (const task of [undefined, { ...valid, exportSignature: 'old' }, { ...valid, status: 'failed' } as ProductionTask]) {
        const invalid = project();
        restoreWorkflowCompatibility(invalid, target, task);
        assert.equal(invalid.lastExportTaskId, undefined);
    }
});
test('full rule resources detect actual byte changes despite equal length and restored modification time', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-rule-resource-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const source = path.join(root, 'SKILL.md');
    await fs.writeFile(source, '# Style\nKeep warm light.');
    const first = await readSkillRuleResource(root);
    const repeated = await readSkillRuleResource(root);
    assert.equal(first.cacheHit, false);
    assert.equal(repeated.cacheHit, true);
    assert.equal(first.contentHash, repeated.contentHash);
    const stat = await fs.stat(source);
    await fs.writeFile(source, '# Style\nKeep cool light.');
    await fs.utimes(source, stat.atime, stat.mtime);
    const changed = await readSkillRuleResource(root);
    assert.equal(changed.cacheHit, false);
    assert.notEqual(changed.contentHash, first.contentHash);
    assert.match(changed.text, /Keep cool light/);
    assert.doesNotMatch(changed.text, /Keep warm light/);
    assert.equal(changed.bytes, Buffer.byteLength(changed.text));
    assert.equal(changed.documents, 1);
    const value = { ...project(), skillSnapshotPath: path.basename(root) };
    const runtime = { projectRoot: () => path.dirname(root) };
    const plain = await projectSkillInstructionResource(runtime, value);
    value.projectFramework = { methodVersion: 1, version: 1, compiledAt: 'now', facts: [{ topic: 'Setting', value: 'Night', source: 'user' }], openQuestions: [], workingAssumptions: [] };
    const framed = await projectSkillInstructionResource(runtime, value);
    assert.equal(framed.cacheHit, true);
    assert.notEqual(framed.contentHash, plain.contentHash);
    assert.match(framed.text, /Night/);
    assert.match(framed.text, /Keep cool light/);
});
test('gateway owns mode configuration and preserves explicit identity, continuation, schema and tool policies', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-model-gateway-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const requests: RunRequest[] = [];
    const gateway = createModelGateway({ dataDir: root, resourcesDir: root, isClosed: () => false, runner: async () => async (request) => { requests.push(request); return { text: '{}', usageTokens: 1 }; }, connection: async () => ({ profile: { baseUrl: 'https://fixture.invalid', model: 'fixture', hasKey: false }, key: undefined }) });
    const schema = { type: 'object' };
    const executionContext = { projectId: 'project', sessionId: 'session', stage: 'Planner', identity: 'turn-1' };
    await gateway.runFrame(path.join(root, 'frame'), 'Complete rules', schema, { executionContext, restartConversation: false, continuationPrompt: 'Continue', conversationVersion: 'v1' });
    await gateway.runProduction(path.join(root, 'production'), 'Create', schema, { executionContext });
    const workbenchTools = [{ name: 'read', description: 'Read only', input: {} }];
    await gateway.runConversation(path.join(root, 'conversation'), 'Plan', schema, { executionContext, workbenchTools, workbenchGuide: 'Guide', restartConversation: false, conversationVersion: 'v2' });
    for (const [index, mode] of ['frame', 'production', 'assistant'].entries()) {
        assert.equal(requests[index].readOnly, true);
        assert.equal(requests[index].conversationConfigDirectory, path.join(root, `${mode}-runtime`, 'codex'));
        assert.deepEqual(requests[index].executionContext, executionContext);
    }
    assert.match(requests[0].prompt, /Complete rules/);
    assert.match(requests[0].prompt, /输出结构/);
    assert.equal(requests[0].schema, undefined);
    assert.equal(requests[0].restartConversation, false);
    assert.equal(requests[0].continuationPrompt, 'Continue');
    assert.equal(requests[0].conversationVersion, 'v1');
    assert.deepEqual(requests[0].frameRequestLimits, { timeoutMinutes: 20, maxImages: 48, maxImageMiB: 48 });
    assert.equal(requests[1].schema, schema);
    assert.equal(requests[1].restartConversation, true);
    assert.equal(requests[2].workbenchTools, workbenchTools);
    assert.equal(requests[2].workbenchGuide, 'Guide');
    assert.equal(requests[2].conversationVersion, 'v2');
    assert.equal(requests[2].restartConversation, false);
});
test('closed or cancelled gateway calls create no directory and production cancellation reaches the live runner', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-model-cancel-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let closed = false, calls = 0;
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const gateway = createModelGateway({ dataDir: root, resourcesDir: root, isClosed: () => closed, connection: async () => { throw new Error('No connection expected'); }, runner: async () => async (request) => {
            calls++;
            started();
            return await new Promise((_resolve, reject) => { request.signal!.addEventListener('abort', () => reject(request.signal!.reason), { once: true }); });
        } });
    const controller = new AbortController();
    controller.abort(new Error('Already cancelled'));
    await assert.rejects(gateway.runProduction(path.join(root, 'cancelled'), '', {}, { signal: controller.signal }), /Already cancelled/);
    closed = true;
    await assert.rejects(gateway.runFrame(path.join(root, 'closed'), '', {}), /应用正在退出/);
    assert.equal(calls, 0);
    for (const name of ['closed', 'cancelled'])
        await assert.rejects(fs.stat(path.join(root, name)), { code: 'ENOENT' });
    closed = false;
    const active = new AbortController();
    const running = gateway.runProduction(path.join(root, 'live'), '', {}, { signal: active.signal });
    await ready;
    active.abort(new Error('Stop live generation'));
    await assert.rejects(running, /Stop live generation/);
    assert.equal(calls, 1);
});
test('model observations record static identity and size without retaining full prompt text', async () => {
    const metrics: ModelCallMetric[] = [];
    const staticContext = { contentHash: 'full-rule-content', bytes: 1234, documents: 3, cacheHit: true };
    await measureModel({ directory: '/fixture', prompt: 'Private complete rule text', executionContext: { stage: 'Planner', projectId: 'project', staticContext } }, async () => ({ text: '{}' }), metric => metrics.push(metric));
    assert.deepEqual(metrics[0].staticContext, staticContext);
    assert.equal(metrics[0].stage, 'Planner');
    assert.equal(metrics[0].projectId, 'project');
    assert.equal(JSON.stringify(metrics).includes('Private complete rule text'), false);
});
test('SQL workspace projections omit missing optional values and retain actual paused booleans', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-workspace-projection-'));
    const store = new Store(root);
    t.after(async () => { store.close(); await fs.rm(root, { recursive: true, force: true }); });
    store.put('project', 'project', project());
    for (const [id, queuePaused] of [['legacy', undefined], ['paused', true], ['unpaused', false]] as const) {
        store.put('task', id, { id, projectId: 'project', kind: 'image', targetId: 'unknown-asset', status: 'queued', createdAt: 'now', updatedAt: 'now', queuePaused });
    }
    const summaries = await workspaceTaskSummariesAsync(store);
    const activity = await workspaceGenerationTasksAsync(store);
    assert.equal(summaries.length, 3);
    assert.equal(parseProductionResult('workbench.activity', activity), activity);
    for (const rows of [summaries, activity]) {
        const legacy = rows.find(row => row.id === 'legacy')!;
        for (const field of ['targetName', 'remoteId', 'submissionState', 'remoteResolution', 'queuePaused'])
            assert.equal(Object.hasOwn(legacy, field), false, field);
        assert.equal(rows.find(row => row.id === 'paused')!.queuePaused, true);
        assert.equal(rows.find(row => row.id === 'unpaused')!.queuePaused, false);
    }
});
