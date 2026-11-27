import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProductionService} from '../src/main/production/service';
import {call, createProductionAction, type ProductionActionInvoker} from '../src/renderer/app/production-client';
import {parseProductionPayload, parseProductionResult} from '../src/shared/production-command-validation';
import type {ProductionAction, ProductionArguments, ProductionResult} from '../src/shared/production-commands';
import type {ProductionProject, ProductionTask} from '../src/shared/production-types';
import {Store} from '../src/main/core/store';
import {TASKS_PER_PAGE} from '../src/shared/task-center-state';

function compileContract(action: ProductionActionInvoker) {
  void call('settings.get');
  void call('tasks.pause', {id: 'task'});
  // @ts-expect-error Commands must be registered.
  void call('tasks.nonexistent', {});
  // @ts-expect-error Required arguments cannot be omitted.
  void call('tasks.pause');
  // @ts-expect-error IDs are strings.
  void call('tasks.pause', {id: 42});
  // @ts-expect-error A different command's payload cannot widen the action.
  void call('tasks.pause', {projectId: 'project'});
  // @ts-expect-error Callers cannot override the result type with a generic.
  void call<ProductionTask>('settings.get');
  // @ts-expect-error A settings read cannot be treated as a project result.
  const wrongResult: Promise<ProductionProject> = call('settings.get');
  void wrongResult;
  // @ts-expect-error Action adapters preserve required payload fields.
  void action('frame.asset.generate', {projectId: 'project'});
  // @ts-expect-error Action adapters cannot accept arbitrary result generics.
  void action<ProductionProject>('settings.get');
}
void compileContract;

test('production transport validates declared fields and retains additional compatibility fields', () => {
  const imageRoute={projectId:'p',route:'direct',legacyHint:{preserved:true}};
  assert.equal(parseProductionPayload('frame.route.set',imageRoute),imageRoute);
  assert.throws(()=>parseProductionPayload('frame.route.set',{...imageRoute,route:'invented'}),/payload.route/);
  assert.throws(()=>parseProductionPayload('frame.route.set',{...imageRoute,route:'text'}),/payload.route/);
  assert.throws(()=>parseProductionPayload('frame.video.prepare' as ProductionAction,{projectId:'p',segmentId:'s',programId:'g',expectedRevision:1}),/不支持/);
  assert.throws(()=>parseProductionPayload('frame.video.prepared' as ProductionAction,{projectId:'p',preparedId:'old'}),/不支持/);
  assert.throws(() => parseProductionPayload('frame.asset.updateReferences', {projectId: 'p', assetId: 'a', referenceAssetIds: ['b'], assetRevisionIds: {b: 3}}), /payload.assetRevisionIds/);
  assert.throws(() => parseProductionPayload('timelines.save', {projectId: 'p', clips: [{id: 'clip'}]}), /payload.clips\[0\]/);
  assert.throws(() => parseProductionPayload('settings.save', {video: {ratio: 3}}), /payload.video/);
  assert.throws(() => parseProductionPayload('__proto__' as ProductionAction, {}), /不支持/);
  const task: ProductionTask = {id: 'task', projectId: 'p', kind: 'image', targetId: 'asset', status: 'pending', prompt: '', inputRevisionIds: [], createdAt: 'now', updatedAt: 'now'};
  assert.equal(parseProductionResult('assets.generate', task), task);
  assert.throws(() => parseProductionResult('assets.generate', {...task, status: 'invented'}), /result.status/);
  assert.throws(() => parseProductionResult('tasks.list', {items: [{key: 'bad'}]}), /result/);
  assert.throws(() => parseProductionResult('assets.generate', {...task, inputRevisionIds: [false]}), /result.inputRevisionIds\[0\]/);
});

test('renderer parses unknown IPC results and rejects malformed input before invoking IPC', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let calls = 0;
  Object.defineProperty(globalThis, 'window', {configurable: true, value: {studio: {call: async () => {calls++; return [{id: 'missing-project-title'}];}}}});
  t.after(() => {if (previous) Object.defineProperty(globalThis, 'window', previous); else Reflect.deleteProperty(globalThis, 'window');});
  await assert.rejects(call('projects.options'), /制作结果格式无效.*result\[0\]/);
  assert.equal(calls, 1);
  const invalid = parseProductionPayload.bind(null, 'tasks.pause');
  assert.throws(() => invalid({id: 1}), /payload.id/);
  await assert.rejects(call('tasks.pause', {id: 1} as never), /payload.id/);
  assert.equal(calls, 1);
  const act = createProductionAction(async (_action, _payload, invoke) => invoke());
  await assert.rejects(act('projects.options'), /制作结果格式无效/);
  assert.equal(calls, 2);
});

test('declared results accept real isolated service outputs across reads, local mutations and FRAME state', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-command-contract-'));
  const secret = {get: async () => undefined, set: async () => undefined};
  const service = await createProductionService({
    dataDir: directory, ffmpeg: '/unused-ffmpeg', ffprobe: '/unused-ffprobe', imageSecrets: secret, wechatSecrets: secret,
    core: {call: async action => {if (action === 'jobs.taskIndex') return {jobs: [], skills: []}; throw new Error(`Unexpected core call: ${action}`);}, runProduction: async () => {throw new Error('Models must not run in contract tests');}},
    emit() {},
    createWechat: () => ({login: async () => ({url: '', qrCode: '', imageDataUrl: ''}), checkLogin: async () => ({connected: false, detail: ''}), start() {}, stop() {}, status: () => ({connected: false, detail: ''})}),
  });
  t.after(async () => {service.close(); await rm(directory, {recursive: true, force: true});});
  async function dispatch<Action extends ProductionAction>(...args: ProductionArguments<Action>): Promise<ProductionResult<Action>> {
    const [action, payload = {}] = args;
    const result: unknown = await service.dispatch({action, payload: {...payload}});
    return parseProductionResult(action, result);
  }
  const project = await dispatch('projects.create', {title: 'Contract fixture', workflow: 'legacy'});
  assert.equal(project.creation.scriptPrepared, false);
  await dispatch('projects.update', {id: project.id, patch: {brief: 'Local contract fixture'}});
  const scope = {projectId: project.id};
  await dispatch('settings.get');
  await dispatch('settings.save', {video: {model: 'fixture-model'}});
  await dispatch('settings.save', {movieSearchUrl: 'https://example.test/'});
  await dispatch('state');
  await dispatch('workbench.state', {selectedProjectId: project.id});
  await dispatch('workbench.activity');
  await dispatch('workbench.frameActivity');
  await dispatch('projects.options');
  await dispatch('tasks.list', {scopeProjectId: project.id, page: 1, pageSize: 20});
  await dispatch('taskHistory.list');
  await dispatch('taskHistory.archive', {keys: []});
  await dispatch('taskHistory.restore', {keys: []});
  await dispatch('diagnostics.recent');
  await dispatch('training.images.list');
  await dispatch('assistant.status');
  await dispatch('assistant.status', {senderId: 'missing'});
  await dispatch('wechat.status');
  const chat = await dispatch('conversations.create', scope);
  await dispatch('conversations.get', {id: chat.id, metadataOnly: true});
  await dispatch('conversations.get', {id: chat.id});
  await dispatch('conversations.list', scope);
  await dispatch('conversations.page', scope);
  await dispatch('conversations.rename', {id: chat.id, title: 'Local chat'});
  await dispatch('conversations.archive', {id: chat.id});
  await dispatch('frame.enable', scope);
  await dispatch('frame.state', scope);
  await dispatch('frame.script.draft', {...scope, text: 'A person opens a letter.'});
  const savedFrameScript = await dispatch('scripts.save', {...scope, text: 'A person closes a letter.'});
  assert.equal(savedFrameScript.script, 'A person closes a letter.');
  assert.deepEqual(savedFrameScript.scriptRevisions, []);
  const assetProject = await dispatch('frame.asset.create', {...scope, kind: 'character', name: 'Reader'});
  const assetId = assetProject.assets[0].id;
  await dispatch('frame.asset.updateReferences', {...scope, assetId, referenceAssetIds: [], notes: ''});
  await dispatch('episodes.assetUsage', {...scope, assetId});
  await dispatch('episodes.list', scope);
  const episode = await dispatch('episodes.create', {...scope, title: 'Second episode'});
  await dispatch('episodes.update', {projectId: episode.id, title: 'Revised episode'});
  await dispatch('workbench.state', {selectedProjectId: episode.id});
  const brain = await dispatch('production.brain.read', scope);
  await dispatch('production.brain.save', {...scope, expectedRevision: brain.revision, goal: 'Local test', activeIntent: 'Verify local behavior'});
  const snapshot = await dispatch('projects.snapshot.create', scope);
  await dispatch('projects.snapshots', scope);
  await dispatch('projects.snapshot.restore', {...scope, snapshotId: snapshot.id});
  const history = new Store(path.join(directory, 'production'));
  try {
    history.transaction(() => {
      for (let index = 0; index < 10_000; index++) {
        const id = `history-${index}`;
        history.put('task', id, {id, projectId: project.id, kind: 'image', targetId: assetId, status: 'completed', prompt: 'PRIVATE_LARGE_PROMPT'.repeat(100), inputRevisionIds: [], createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z'} satisfies ProductionTask);
      }
    });
  } finally {history.close();}
  const rawOverview = await service.dispatch({action: 'workbench.state', payload: {}});
  const started = performance.now();
  const overview = parseProductionResult('workbench.state', rawOverview);
  const duration = performance.now() - started;
  assert.equal(overview.tasks.length, 0);
  assert.equal(overview.selectedProject, null);
  assert.equal(overview.workspaceTasks?.length, 0);
  assert.deepEqual(overview.workspaceTaskCounts,{attention:0,processing:0,completed:10_000});
  assert.equal(JSON.stringify(overview).includes('PRIVATE_LARGE_PROMPT'), false);
  const page = await dispatch('tasks.list', {scopeProjectId: project.id, filter: 'done'});
  assert.equal(page.total, 10_000);
  assert.ok(page.items.length <= TASKS_PER_PAGE);
  const historyPage=await dispatch('workbench.tasks',{filter:'completed',limit:20});
  assert.equal(historyPage.total,10_000);assert.equal(historyPage.items.length,20);assert.equal(historyPage.hasMore,true);
  assert.ok(JSON.stringify(overview).length<100_000);
  t.diagnostic(`10,000 completed tasks remain in aggregate counts; overview validation ${duration.toFixed(1)} ms without history rows or events. Both history endpoints are page bounded.`);
});
