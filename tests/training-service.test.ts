import test from 'node:test';
import assert from 'node:assert/strict';
import {TrainingService, type TrainingServiceDependencies} from '../src/main/core/training-service';
import type {Runner} from '../src/main/core/model';
import type {SkillRecord, TrainingJob} from '../src/shared/types';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {resolve = done;});
  return {promise, resolve};
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const request: TrainingJob['request'] = {title: 'Fixture', slug: 'fixture', goal: 'Fixture goal', template: 'general', sources: [], tests: [], maxRounds: 1, videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}};
function job(id: string, status: TrainingJob['status'] = 'queued'): TrainingJob {
  return {id, title: id, status, stage: 'Fixture', round: 0, maxRounds: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01', request: structuredClone(request), logs: [], reports: [], sources: []};
}
function fixture(records: TrainingJob[], overrides: Partial<TrainingServiceDependencies> = {}) {
  const saved = new Map(records.map(record => [record.id, structuredClone(record)]));
  const timers = new Set<() => void>();
  const executions: string[] = [];
  const saves: Array<{id: string; status: TrainingJob['status']}> = [];
  let drained = 0;
  const service = new TrainingService({
    jobs: {
      get: id => structuredClone(saved.get(id)),
      list: () => [...saved.values()].map(record => structuredClone(record)),
      save: record => {assert.equal(drained, 0, 'No writes after storage drain'); saved.set(record.id, structuredClone(record)); saves.push({id: record.id, status: record.status});},
      append: () => {assert.equal(drained, 0, 'No log writes after storage drain');},
    },
    emit: () => {},
    runner: async () => async () => ({text: '{}', usageTokens: 0}),
    execute: async record => {executions.push(record.id); record.status = 'review';},
    skill: () => {throw new Error('No skill lookup expected');},
    verifySupplement: async () => {throw new Error('No supplement expected');},
    secret: async () => undefined,
    onDrained: () => {drained++;},
    timing: {now: () => Date.parse('2026-01-01'), schedule: callback => {timers.add(callback); return () => {timers.delete(callback);};}},
    ...overrides,
  });
  return {service, saved, timers, executions, saves, drained: () => drained};
}

test('training owner recovers interrupted jobs once and only schedules persisted transient retries', async () => {
  const retry = {...job('retry'), retry: {attempts: 1, retryAt: '2025-12-31', reason: 'network' as const, lastError: 'Fixture'}};
  const f = fixture([job('interrupted', 'running'), job('unqueued'), retry, job('manual', 'stopped')]);
  f.service.initialize(); f.service.initialize();
  assert.equal(f.service.get('interrupted').status, 'stopped');
  assert.equal(f.service.get('unqueued').status, 'stopped');
  assert.equal(f.service.get('manual').status, 'stopped');
  assert.equal(f.service.get('retry').status, 'queued');
  assert.equal(f.timers.size, 1); assert.deepEqual(f.executions, []);
  const callback = [...f.timers][0]; callback(); await turn();
  assert.deepEqual(f.executions, ['retry']); assert.equal(f.service.get('retry').status, 'review');
  f.service.close(); f.service.close();
  assert.equal(f.drained(), 1);
});

test('training shutdown persists stopped before abort and drains storage only after actual execution settles', async () => {
  const started = deferred<void>(), release = deferred<void>();
  let abortStatus: TrainingJob['status'] | undefined;
  const f = fixture([job('active'), job('waiting')], {concurrency: 1, execute: async (record, _run, signal) => {
    signal.addEventListener('abort', () => {abortStatus = f.saved.get(record.id)?.status;}, {once: true});
    started.resolve(); await release.promise; signal.throwIfAborted();
  }});
  f.service.start('active'); f.service.start('waiting'); await started.promise;
  f.service.close();
  assert.equal(abortStatus, 'stopped');
  assert.equal(f.service.get('active').stage, '应用退出，已保留检查点');
  assert.equal(f.drained(), 0); assert.equal(f.service.isActive('active'), true);
  release.resolve(); await turn();
  assert.equal(f.drained(), 1); assert.equal(f.service.isActive('active'), false);
  assert.equal(f.saved.get('active')?.stage, '应用退出，已保留检查点');
  assert.equal(f.saved.get('waiting')?.status, 'queued');
  f.service.start('waiting'); await turn(); assert.equal(f.drained(), 1);
  await assert.rejects(f.service.resume('waiting', true), /应用正在退出/);
});

test('closing during runner preparation cannot launch source or model work afterward', async () => {
  const preparing = deferred<void>(), runner = deferred<Runner>();
  let calls = 0;
  const f = fixture([job('preparing')], {runner: async () => {preparing.resolve(); return runner.promise;}, execute: async () => {calls++;}});
  f.service.start('preparing'); await preparing.promise;
  f.service.close(); assert.equal(f.drained(), 0);
  runner.resolve(async () => ({text: '{}', usageTokens: 0})); await turn();
  assert.equal(calls, 0); assert.equal(f.drained(), 1); assert.equal(f.saved.get('preparing')?.status, 'stopped');
});

test('shutdown seals entrypoints before synchronous stopped notifications can reenter the owner', async () => {
  const started = deferred<void>(), release = deferred<void>();
  let reentered = false, resume: Promise<TrainingJob> | undefined;
  const f = fixture([job('active'), job('waiting')], {
    emit: event => {
      if (reentered || event.type !== 'job' || f.saved.get('active')?.status !== 'stopped') return;
      reentered = true; f.service.close(); f.service.start('waiting'); resume = f.service.resume('waiting', true);
      void resume.catch(() => {});
    },
    execute: async (_record, _run, signal) => {started.resolve(); await release.promise; signal.throwIfAborted();},
  });
  f.service.start('active'); await started.promise; f.service.close();
  assert.equal(reentered, true); await assert.rejects(resume!, /应用正在退出/);
  release.resolve(); await turn(); assert.equal(f.drained(), 1);
  assert.equal(f.saved.get('waiting')?.status, 'queued');
});

test('active stop retains ownership until the worker settles and blocks premature resume', async () => {
  const started = deferred<void>(), release = deferred<void>();
  let aborted = false;
  const f = fixture([job('active')], {execute: async (_record, _run, signal) => {
    signal.addEventListener('abort', () => {aborted = true;}, {once: true});
    started.resolve(); await release.promise; signal.throwIfAborted();
  }});
  f.service.start('active'); await started.promise;
  assert.equal(f.service.stop('active').status, 'running'); assert.equal(aborted, true);
  await assert.rejects(f.service.resume('active', true), /仍在执行或停止中/);
  release.resolve(); await turn();
  assert.equal(f.service.get('active').status, 'stopped'); assert.equal(f.service.isActive('active'), false);
  f.service.close();
});

test('stop wins over an in-flight supplement resume check and concurrent resume cannot duplicate execution', async () => {
  const checking = deferred<void>(), release = deferred<SkillRecord>();
  const base = {id: 'skill', version: '0.1.0', root: '/fixture'} as SkillRecord;
  const value = {...job('supplement', 'failed'), skillId: base.id}; value.request.supplement = true;
  const f = fixture([value], {
    skill: () => base,
    verifySupplement: async () => {checking.resolve(); return release.promise;},
  });
  const resume = f.service.resume('supplement', true); await checking.promise;
  await assert.rejects(f.service.resume('supplement', true), /正在检查继续条件/);
  f.service.stop('supplement'); release.resolve(base);
  await assert.rejects(resume, /检查期间已停止或变化/); await turn();
  assert.deepEqual(f.executions, []); assert.equal(f.service.get('supplement').status, 'stopped');
  f.service.close();
});

test('shutdown waits for cancelled resume verification to finish reading its storage before draining', async () => {
  const checking = deferred<void>(), release = deferred<void>();
  const base = {id: 'skill', version: '0.1.0', root: '/fixture'} as SkillRecord;
  const value = {...job('supplement', 'failed'), skillId: base.id}; value.request.supplement = true;
  let verificationRead = false;
  const f = fixture([value], {
    skill: () => base,
    verifySupplement: async () => {
      checking.resolve(); await release.promise;
      assert.equal(f.drained(), 0); assert.equal(f.service.get('supplement').status, 'stopped');
      verificationRead = true; return base;
    },
  });
  const resume = f.service.resume('supplement', true); await checking.promise;
  f.service.stop('supplement'); f.service.close();
  assert.equal(f.drained(), 0);
  release.resolve(); await assert.rejects(resume, /应用正在退出/);
  assert.equal(verificationRead, true); assert.equal(f.drained(), 1); assert.deepEqual(f.executions, []);
});

test('stop removes queued work and a captured late retry callback cannot restart the stopped job', async () => {
  const f = fixture([{...job('retry'), retry: {attempts: 1, retryAt: '2026-01-02', reason: 'network', lastError: 'Fixture'}}]);
  f.service.initialize(); const callback = [...f.timers][0];
  assert.equal(f.service.stop('retry').status, 'stopped'); assert.equal(f.timers.size, 0);
  callback(); await turn();
  assert.deepEqual(f.executions, []); assert.equal(f.service.get('retry').status, 'stopped');
  f.service.close();
});

test('a cancelled retry callback cannot remove its replacement timer after explicit resume', async () => {
  const f = fixture([{...job('retry'), retry: {attempts: 1, retryAt: '2026-01-02', reason: 'network', lastError: 'Fixture'}}]);
  f.service.initialize(); const oldCallback = [...f.timers][0];
  f.service.stop('retry'); await f.service.resume('retry', true); await turn();
  assert.equal(f.timers.size, 1); const replacement = [...f.timers][0];
  oldCallback(); await turn();
  assert.equal(f.timers.size, 1); assert.equal([...f.timers][0], replacement); assert.deepEqual(f.executions, []);
  f.service.stop('retry'); assert.equal(f.timers.size, 0); f.service.close();
});

test('service retries classify only model operations, redact errors and keep the persisted five-attempt budget', async () => {
  let calls = 0;
  const f = fixture([{...job('model'), retry: {attempts: 4, retryAt: '2025-12-31', reason: 'network', lastError: 'Fixture'}}], {
    runner: async () => async () => {calls++; throw new Error('429 rate limit fixture-secret');},
    execute: async (record, run) => {await run({directory: '/fixture', prompt: ''}); record.status = 'review';},
    secret: async () => 'fixture-secret',
  });
  f.service.start('model'); await turn();
  const current = f.service.get('model');
  assert.equal(calls, 1); assert.equal(current.status, 'failed'); assert.equal(current.retry?.attempts, 5);
  assert.doesNotMatch(JSON.stringify(current), /fixture-secret/); assert.equal(f.timers.size, 0);
  await assert.rejects(f.service.resume('model', undefined), /5 次上限/);
  f.service.close();
});
