import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../src/main/core/store';
import {createAssistantExecutionLifecycle} from '../src/main/production/assistant-execution-lifecycle';
import {createAssistantSessions} from '../src/main/production/assistant-sessions';
import {createAssistantToolExecutor} from '../src/main/production/assistant-tool-execution';
import {createAssistantToolResults} from '../src/main/production/assistant-tool-results';
import type {AssistantToolResult} from '../src/main/production/assistant-tools';
import type {Session} from '../src/main/production/assistant-types';
import {sessionId} from '../src/main/production/assistant-protocol';
import type {WechatReply} from '../src/shared/production-types';

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(done => {resolve = done;});
  return {promise, resolve};
}

function session(): Session {
  return {
    id: sessionId('owner'), senderId: 'owner', epoch: 1, projectId: 'old-project',
    status: 'running', goal: 'original goal', history: [], steps: 0, failures: {},
    auditedErrors: [], auditFindings: {}, auditRefusals: 0,
    dirtyProjects: [], dirtySkills: [], dirtyTrials: [], images: [], uncertain: [],
    outbox: [], updatedAt: '2026-11-10T00:00:00.000Z',
  };
}

test('drain is busy before synchronous run can reenter shutdown and remains busy until actual settlement', async () => {
  const value = session();
  const pending = deferred<WechatReply>();
  let calls = 0;
  let databaseClosed = false;
  let lifecycle!: ReturnType<typeof createAssistantExecutionLifecycle>;
  lifecycle = createAssistantExecutionLifecycle({
    get: () => value, current: () => value, save: value => value,
    reply: (_session, text) => ({text}), bridge: () => ({}),
    settled: () => {if (lifecycle.isClosed() && !lifecycle.isBusy()) databaseClosed = true;},
    run: () => {
      calls++;
      assert.equal(lifecycle.isBusy(), true);
      lifecycle.close();
      assert.equal(databaseClosed, false);
      return pending.promise;
    },
  });
  const controller = new AbortController();
  lifecycle.attach('owner', controller);
  const work = lifecycle.drain('owner', false);
  const duplicate = lifecycle.drain('owner', false);
  assert.equal(controller.signal.aborted, true);
  assert.equal(lifecycle.isBusy(), true);
  assert.equal(databaseClosed, false);
  pending.resolve({text: 'settled'});
  await Promise.all([work, duplicate]);
  assert.equal(calls, 1);
  assert.equal(lifecycle.isBusy(), false);
  assert.equal(databaseClosed, true);
});

test('shutdown waits for late mutation settlement and preserves its old workspace across database reopen', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'assistant-effects-'));
  const store = new Store(directory);
  let databaseClosed = false;
  t.after(async () => {if (!databaseClosed) store.close(); await rm(directory, {recursive: true, force: true});});
  let lifecycle!: ReturnType<typeof createAssistantExecutionLifecycle>;
  const sessions = createAssistantSessions({
    store, getProject: () => {throw new Error('No project reads needed');},
    timestamp: () => '2026-11-10T00:00:00.000Z', emit() {},
    isClosed: () => Boolean(lifecycle?.isClosed()),
  });
  const value = session();
  sessions.save(value);
  const effect = deferred<AssistantToolResult>();
  let effects = 0;
  let presentations = 0;
  const tools = {isMutation: () => true, execute: async () => {effects++; return effect.promise;}};
  const results = createAssistantToolResults({
    dataDir: directory, uid: () => 'receipt', timestamp: () => value.updatedAt,
    sessions, tools, getProject: () => {throw new Error('No project reads needed');},
    getTask: () => {throw new Error('No task reads needed');}, promptTask: () => undefined,
    researchFingerprint: () => '',
  });
  const executor = createAssistantToolExecutor({
    sessions, tools, current: sessions.current, uid: () => 'effect', timestamp: () => value.updatedAt,
    withRecovery: call => call, exportDocument: async () => assert.fail('No export'),
    rememberResult: async () => assert.fail('A stale effect must not enter the current goal'),
    rememberPresentation: async () => {presentations++;}, markDirty: results.markDirty,
  });
  lifecycle = createAssistantExecutionLifecycle({
    get: sessions.get, current: sessions.current, save: sessions.save,
    reply: (_session, text) => ({text}), bridge: () => ({}),
    run: async () => {
      await executor.invoke(value, {action: 'assets.update', input: {projectId: 'old-project', assetId: 'character'}});
      return {text: 'actual effect persisted'};
    },
    settled: () => {
      if (lifecycle.isClosed() && !lifecycle.isBusy() && !databaseClosed) {store.close(); databaseClosed = true;}
    },
  });
  const controller = new AbortController();
  lifecycle.attach('owner', controller);
  const work = lifecycle.drain('owner', true);
  assert.equal(effects, 1);
  const fresh = sessions.get('owner')!;
  sessions.switchWorkspace(fresh, 'new-project');
  fresh.epoch++;
  fresh.goal = 'new goal';
  fresh.status = 'paused';
  sessions.save(fresh);
  lifecycle.close();
  assert.equal(controller.signal.aborted, true);
  assert.equal(databaseClosed, false);
  assert.ok(sessions.get('owner')?.inFlight);
  effect.resolve({projectId: 'old-project', value: {id: 'result'}, waitFor: [{kind: 'task', id: 'original-task'}]});
  await work;
  assert.equal(databaseClosed, true);
  assert.equal(presentations, 0);
  assert.equal(effects, 1);
  const reopened = new Store(directory);
  try {
    const current = reopened.get<Session>('assistant-session', value.id)!;
    assert.equal(current.projectId, 'new-project');
    assert.equal(current.goal, 'new goal');
    assert.equal(current.status, 'paused');
    assert.equal(current.inFlight, undefined);
    assert.deepEqual(current.dirtyProjects, []);
    const old = reopened.get<Session>('assistant-workspace', `${value.id}:old-project`)!;
    assert.equal(old.goal, 'original goal');
    assert.deepEqual(old.waits, [{kind: 'task', id: 'original-task'}]);
    assert.deepEqual(old.dirtyProjects, [{id: 'old-project', scope: 'assets', targetId: 'character', expectedOutput: false}]);
    assert.ok(old.history.some(item => item.role === 'tool' && item.text.includes('priorGoal')));
  } finally {reopened.close();}
});

test('durable outbox stays busy through shutdown until an accepted delivery is persisted', async () => {
  const value = session();
  value.outbox.push({text: 'reply', deliveryId: 'original-delivery'});
  const delivery = deferred<void>();
  let sent = 0;
  let saved = 0;
  let closed = false;
  const lifecycle = createAssistantExecutionLifecycle({
    get: () => value, current: () => value, save: value => {saved++; return value;},
    reply: (_session, text) => ({text}), run: async () => ({text: 'unused'}),
    bridge: () => ({sendTo: async (_owner, message) => {sent++; assert.equal(message.deliveryId, 'original-delivery'); await delivery.promise;}}),
    settled: () => {if (lifecycle.isClosed() && !lifecycle.isBusy()) closed = true;},
  });
  const work = lifecycle.flush('owner');
  assert.equal(sent, 1);
  lifecycle.close();
  assert.equal(lifecycle.isBusy(), true);
  assert.equal(closed, false);
  assert.equal(value.outbox.length, 1);
  delivery.resolve();
  await work;
  assert.equal(saved, 1);
  assert.equal(value.outbox.length, 0);
  assert.equal(lifecycle.isBusy(), false);
  assert.equal(closed, true);
});
