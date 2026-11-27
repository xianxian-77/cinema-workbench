import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {createCore, type CoreOptions, type SecretStore} from '../src/main/core/index';
import {providerProbe, type Runner} from '../src/main/core/model';
import type {NewJob, TrainingJob} from '../src/shared/types';
import {createTrainingScheduler} from '../src/main/core/training-scheduler';

const runtime = {codex: '', python: '/usr/bin/python3', ffmpeg: '', ffprobe: '', ytdlp: ''};
const request: NewJob = {title: '恢复测试', slug: 'retry-skill', template: 'general', goal: '检查恢复', sources: [{kind: 'text', value: '原始证据'}], tests: ['任务一', '任务二'], maxRounds: 1, videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}};
function clock() {
  let time = Date.now();
  const timers = new Set<{callback: () => void; at: number}>();
  return {
    now: () => time,
    schedule: (callback: () => void, delay: number) => {const timer = {callback, at: time + delay}; timers.add(timer); return () => {timers.delete(timer);};},
    advance: (milliseconds: number) => {time += milliseconds; for (const timer of [...timers]) if (timer.at <= time) {timers.delete(timer); timer.callback();}},
    size: () => timers.size,
    pendingCallbacks: () => [...timers].map(timer => timer.callback),
  };
}
type Core = Awaited<ReturnType<typeof createCore>>;
async function until(core: Core, id: string, predicate: (job: TrainingJob) => boolean) {
  for (let count = 0; count < 500; count++) {
    const job = await core.call('jobs.get', {id}) as TrainingJob;
    if (predicate(job)) return job;
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  throw new Error('任务状态未在测试期限内出现');
}
async function setup(run: Runner, extra: Partial<CoreOptions> = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'training-backoff-'));
  const timing = clock();
  let sourceCalls = 0;
  const secrets: SecretStore = {get: async () => 'test-key', set: async () => 'session'};
  const options: CoreOptions = {dataDir: path.join(directory, 'data'), resourcesDir: directory, runtime, emit: () => {}, secrets, runnerFactory: () => run, retryTiming: timing, prepareSources: async (_input, root) => {
    sourceCalls++;
    await fs.mkdir(path.join(root, 'input'), {recursive: true});
    const textPath = path.join(root, 'input/source.md');
    await fs.writeFile(textPath, '原始证据');
    return [{id: 'S001', name: '证据', kind: 'text', original: '原始证据', textPath, status: 'ready', detail: '原始证据已保留', frames: [], visualOnly: false}];
  }, ...extra};
  const core = await createCore(options);
  await core.call('settings.save', {workspacePath: path.join(directory, 'workspace'), provider: {baseUrl: 'https://models.example/v1', model: 'test-model'}});
  return {core, options, timing, directory, sourceCalls: () => sourceCalls};
}
const successful: Runner = async input => {
  if (input.schema) return {text: JSON.stringify({summary: '实际结果已检查', cases: ['用户用例 1', '用户用例 2'].map(name => ({name, passed: true, detail: '文件结果有效'}))}), usageTokens: 1};
  if (input.prompt.includes('正式输出目录')) {
    const root = path.join(input.directory, 'output/retry-skill');
    await fs.mkdir(root, {recursive: true});
    await fs.writeFile(path.join(root, 'SKILL.md'), '---\nname: retry-skill\ndescription: 真实恢复测试技能\n---\n\n先检查输入，再生成有依据的清单；缺少输入必须说明。');
  } else await fs.writeFile(path.join(input.directory, 'result.md'), '实际完成用户任务，保留证据与缺口。');
  return {text: '已写入实际文件', usageTokens: 1};
};

test('重试到达旧执行释放边界时保留一次后续执行，同任务不重叠且停止可撤销等待', async () => {
  const scheduler = createTrainingScheduler(2);
  const events: string[] = [];
  let release!: () => void;
  const first = new Promise<void>(resolve => {release = resolve;});
  scheduler.enqueue('job', async () => {events.push('first-start'); await first; events.push('first-end');});
  await Promise.resolve();
  scheduler.enqueue('job', async () => {events.push('retry');});
  scheduler.enqueue('job', async () => {events.push('duplicate');});
  scheduler.enqueue('other', async () => {events.push('other');});
  await Promise.resolve();
  assert.deepEqual(events, ['first-start', 'other']);
  release();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['first-start', 'other', 'first-end', 'retry']);
  let end!: () => void;
  const held = new Promise<void>(resolve => {end = resolve;});
  scheduler.enqueue('stopped', () => held);
  await Promise.resolve();
  scheduler.enqueue('stopped', async () => {events.push('must-not-run');});
  scheduler.cancel('stopped');
  end();
  await new Promise<void>(resolve => setImmediate(resolve));
  let finish!: () => void;
  const closing = new Promise<void>(resolve => {finish = resolve;});
  scheduler.enqueue('closing', () => closing);
  await Promise.resolve();
  scheduler.enqueue('closing', async () => {events.push('must-not-run');});
  scheduler.close();
  finish();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(events.includes('must-not-run'), false);
});

test('模型故障持久冷却跨重启恢复，暂停与手动继续不能绕过冷却', async () => {
  let calls = 0;
  const fixture = await setup(async () => {calls++; throw new Error('HTTP 503');});
  let core = fixture.core;
  try {
    const created = await core.call('jobs.create', request) as TrainingJob;
    const waiting = await until(core, created.id, job => job.status === 'queued' && job.retry?.attempts === 1);
    assert.equal(waiting.retry?.reason, 'server');
    assert.equal(fixture.sourceCalls(), 1);
    assert.equal(fixture.timing.size(), 1);
    core.close();
    assert.equal(fixture.timing.size(), 0);
    core = await createCore(fixture.options);
    assert.equal((await core.call('jobs.get', {id: created.id}) as TrainingJob).status, 'queued');
    assert.equal(fixture.timing.size(), 1);
    const lateRetry = fixture.timing.pendingCallbacks()[0];
    await core.call('jobs.stop', {id: created.id});
    assert.equal(fixture.timing.size(), 0);
    lateRetry();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal((await core.call('jobs.get', {id: created.id}) as TrainingJob).status, 'stopped');
    assert.equal(calls, 1);
    await core.call('jobs.resume', {id: created.id});
    assert.equal(calls, 1);
    fixture.timing.advance(Date.parse(waiting.retry!.retryAt) - fixture.timing.now() - 1);
    assert.equal(calls, 1);
    fixture.timing.advance(1);
    const retried = await until(core, created.id, job => job.status === 'queued' && job.retry?.attempts === 2);
    assert.equal(calls, 2);
    assert.deepEqual(retried.sources, waiting.sources);
    assert.equal(fixture.sourceCalls(), 1);
    assert.equal((await core.call('bootstrap') as {jobs: TrainingJob[]}).jobs.length, 1);
  } finally {core.close(); await fs.rm(fixture.directory, {recursive: true, force: true});}
});

test('累计五次模型失败停止，自动恢复不能重置预算，明确手动继续仍尊重冷却', async () => {
  let calls = 0;
  const fixture = await setup(async () => {calls++; throw Object.assign(new Error('rate limited'), {status: 429});});
  try {
    const created = await fixture.core.call('jobs.create', request) as TrainingJob;
    let job = await until(fixture.core, created.id, value => value.retry?.attempts === 1);
    for (let attempt = 2; attempt <= 5; attempt++) {
      fixture.timing.advance(Date.parse(job.retry!.retryAt) - fixture.timing.now());
      job = await until(fixture.core, created.id, value => value.retry?.attempts === attempt && value.status !== 'running');
    }
    assert.equal(job.status, 'failed');
    assert.match(job.error!, /5 次/);
    assert.equal(fixture.timing.size(), 0);
    assert.equal(calls, 5);
    await assert.rejects(fixture.core.call('jobs.resume', {id: created.id}), /达到 5 次上限/);
    await fixture.core.call('jobs.resume', {id: created.id, restartRetry: true});
    assert.equal(calls, 5);
    fixture.timing.advance(Date.parse(job.retry!.retryAt) - fixture.timing.now());
    await until(fixture.core, created.id, value => value.retry?.attempts === 1 && value.status === 'queued');
    assert.equal(calls, 6);
  } finally {fixture.core.close(); await fs.rm(fixture.directory, {recursive: true, force: true});}
});

test('模型评估恢复复用实际生成检查点和来源，不伪造报告或人工复核', async () => {
  let generations = 0; let failures = 0;
  const fixture = await setup(async input => {
    if (input.prompt.includes('正式输出目录')) generations++;
    else if (failures++ === 0) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    return successful(input);
  });
  let core = fixture.core;
  try {
    const created = await core.call('jobs.create', request) as TrainingJob;
    const waiting = await until(core, created.id, job => job.status === 'queued' && Boolean(job.retry));
    assert.equal(waiting.retry?.reason, 'network');
    assert.deepEqual(waiting.reports, []);
    core.close();
    core = await createCore(fixture.options);
    fixture.timing.advance(Date.parse(waiting.retry!.retryAt) - fixture.timing.now());
    const result = await until(core, created.id, job => job.status === 'review');
    assert.equal(generations, 1);
    assert.equal(fixture.sourceCalls(), 1);
    assert.equal(result.retry, undefined);
    assert.equal(result.reports.length, 1);
    assert.match(result.stage, /人工/);
  } finally {core.close(); await fs.rm(fixture.directory, {recursive: true, force: true});}
});

test('冷却后的明确永久错误清除自动恢复状态', async () => {
  let calls = 0;
  const fixture = await setup(async () => {throw new Error(++calls === 1 ? 'HTTP 503' : 'HTTP 401 unauthorized');});
  try {
    const created = await fixture.core.call('jobs.create', request) as TrainingJob;
    const waiting = await until(fixture.core, created.id, job => job.status === 'queued' && Boolean(job.retry));
    fixture.timing.advance(Date.parse(waiting.retry!.retryAt) - fixture.timing.now());
    const failed = await until(fixture.core, created.id, job => job.status === 'failed');
    assert.equal(failed.retry, undefined);
    assert.match(failed.error!, /401/);
    assert.equal(fixture.timing.size(), 0);
  } finally {fixture.core.close(); await fs.rm(fixture.directory, {recursive: true, force: true});}
});

test('采样网络错误、模型权限、配额与结构错误均不会自动重试', async () => {
  for (const scenario of ['sampling', 'HTTP 401', 'insufficient_quota', 'invalid schema']) {
    const fixture = await setup(async () => {throw new Error(scenario);}, scenario === 'sampling' ? {prepareSources: async () => {throw new Error('network timeout');}} : {});
    try {
      const created = await fixture.core.call('jobs.create', request) as TrainingJob;
      const failed = await until(fixture.core, created.id, job => job.status === 'failed');
      assert.equal(failed.retry, undefined, scenario);
      assert.equal(fixture.timing.size(), 0, scenario);
    } finally {fixture.core.close(); await fs.rm(fixture.directory, {recursive: true, force: true});}
  }
});

test('图片能力检查准确显示阶段且超时可恢复，取消探测不计入模型失败', async () => {
  let phase = ''; let probeCalls = 0;
  const fixture = await setup(successful, {probe: async (_kind, _profile, _key, _runtime, _root, options) => {
    probeCalls++;
    if (probeCalls === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    await new Promise<void>(resolve => options!.signal!.addEventListener('abort', () => resolve(), {once: true}));
    options!.signal!.throwIfAborted();
    return {kind: 'vision', passed: true, detail: '测试成功'};
  }, emit: event => {if (event.type === 'job') phase = event.id || '';}});
  try {
    const created = await fixture.core.call('jobs.create', {...request, template: 'film'}) as TrainingJob;
    const waiting = await until(fixture.core, created.id, job => job.status === 'queued' && Boolean(job.retry));
    assert.equal(phase, created.id);
    assert.equal(waiting.retry?.attempts, 1);
    fixture.timing.advance(Date.parse(waiting.retry!.retryAt) - fixture.timing.now());
    const probing = await until(fixture.core, created.id, job => job.stage === '检查模型图片能力' && job.status === 'running');
    assert.equal(probing.sources.length, 1);
    await fixture.core.call('jobs.stop', {id: created.id});
    const stopped = await until(fixture.core, created.id, job => job.status === 'stopped');
    assert.equal(stopped.retry?.attempts, 1);
    assert.equal(fixture.timing.size(), 0);
    assert.equal(fixture.sourceCalls(), 1);
  } finally {fixture.core.close(); await fs.rm(fixture.directory, {recursive: true, force: true});}
});

test('实际图片能力探测保留服务端状态和冷却提示，外部取消能停止请求', async () => {
  const server = createServer((_request, response) => {response.writeHead(503, {'retry-after': '37'}); response.end('temporarily unavailable');});
  server.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address() as {port: number};
  try {
    const profile = {baseUrl: `http://127.0.0.1:${address.port}`, model: 'test', hasKey: true};
    await assert.rejects(providerProbe('vision', profile, 'key', runtime, '', {throwOnFailure: true}), error => {
      assert.equal((error as {status: number}).status, 503);
      assert.equal((error as {headers: Headers}).headers.get('retry-after'), '37');
      return true;
    });
    const controller = new AbortController(); controller.abort();
    await assert.rejects(providerProbe('vision', profile, 'key', runtime, '', {throwOnFailure: true, signal: controller.signal}), /abort/i);
    const failure = await providerProbe('vision', profile, 'key', runtime, '');
    assert.equal(failure.passed, false);
    assert.match(failure.detail, /503/);
  } finally {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));}
});
