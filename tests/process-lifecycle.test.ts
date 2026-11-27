import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, access, writeFile, chmod} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {getEventListeners} from 'node:events';
import {runManagedProcess, ProcessStoppedError} from '../src/main/process-lifecycle';
import {runMediaProcess} from '../src/main/media';
import {runPrevisProcess} from '../src/main/production/previs-renderer';
import {dependencyStatuses, type RuntimePaths} from '../src/main/runtime';

test('managed process waits for pipe close after leader exit and decodes split UTF-8 without losing output', async () => {
  const result = await runManagedProcess(process.execPath, ['-e', `
    const {spawn}=require('node:child_process');
    const child=spawn(process.execPath,['-e',"const text=Buffer.from('最后画面'); process.stdout.write(text.subarray(0,2)); setTimeout(()=>{process.stdout.write(text.subarray(2));process.stderr.write('closed');},80);"],{stdio:['ignore',1,2]});
    child.unref();
  `], {timeoutMs: 5000});
  assert.equal(result.code, 0);
  assert.equal(result.stdout, '最后画面');
  assert.equal(result.stderr, 'closed');
});

test('managed process abort escalates for a child ignoring SIGTERM and settles after close', async () => {
  const controller = new AbortController();
  const started = Date.now();
  await assert.rejects(runManagedProcess(process.execPath, ['-e', "process.on('SIGTERM',()=>{}); console.log('ready'); setInterval(()=>{},1000);"], {
    signal: controller.signal, timeoutMs: 5000, killGraceMs: 30,
    onLine: line => {if (line === 'ready') controller.abort();},
  }), error => error instanceof ProcessStoppedError && error.kind === 'aborted');
  assert.ok(Date.now() - started < 3000);
});

test('timeout also terminates inherited-pipe descendants after their leader has exited', async () => {
  await assert.rejects(runManagedProcess(process.execPath, ['-e', `
    const child=require('node:child_process').spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:['ignore',1,2]});child.unref();
  `], {timeoutMs: 300, killGraceMs: 30}), error => error instanceof ProcessStoppedError && error.kind === 'timeout');
});

test('pre-aborted calls do not start a child and output limits stop execution without unbounded capture', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-process-boundary-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const marker = path.join(directory, 'started');
  const controller = new AbortController();
  controller.abort(new Error('before spawn'));
  await assert.rejects(runManagedProcess(process.execPath, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)},'started')`], {signal: controller.signal, timeoutMs: 1000}), /before spawn/);
  await assert.rejects(access(marker));
  await assert.rejects(runManagedProcess(process.execPath, ['-e', "process.stdout.write('x'.repeat(10000));setInterval(()=>{},1000)"], {timeoutMs: 1000, stdoutLimit: 100, stdoutOverflow: 'error', killGraceMs: 20}), error => error instanceof ProcessStoppedError && error.kind === 'output-limit');
  const tail = await runManagedProcess(process.execPath, ['-e', "process.stdout.write('x'.repeat(10000)+'end');process.stderr.write('error-tail');process.exitCode=2;"], {timeoutMs: 1000, stdoutLimit: 100, stderrLimit: 4});
  assert.equal(tail.code, 2);
  assert.equal(tail.stdout.length, 100);
  assert.ok(tail.stdout.endsWith('end'));
  assert.equal(tail.stderr, 'tail');
});

test('media and previs callers keep their domain errors and bounded progress while using the shared lifecycle', async () => {
  await assert.rejects(runMediaProcess(process.execPath, ['-e', "process.stderr.write('fixture failure');process.exitCode=3"], new AbortController().signal), /fixture failure/);
  await assert.rejects(runMediaProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], new AbortController().signal, 100), /视频处理超时/);
  const lines: string[] = [];
  const output = await runPrevisProcess(process.execPath, ['-e', "console.log('frame 1');process.stderr.write('frame 2')"], {cwd: os.tmpdir(), signal: new AbortController().signal, onLine: line => lines.push(line)});
  assert.match(output, /frame 1/);
  assert.deepEqual(lines, ['frame 1', 'frame 2']);
  await assert.rejects(runPrevisProcess(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {cwd: os.tmpdir(), signal: new AbortController().signal, timeoutMs: 100}), /白模执行超时/);
});

test('large simultaneous output keeps character tails and removes abort listeners on every settlement', async () => {
  const controller = new AbortController();
  const execute = (script: string, onLine?: (line: string) => void) => runManagedProcess(process.execPath, ['-e', script], {signal: controller.signal, timeoutMs: 1000, stdoutLimit: 101, stderrLimit: 203, onLine});
  const output = await execute("process.stdout.write('中'.repeat(200000)+'stdout-end');process.stderr.write('文'.repeat(200000)+'stderr-end');");
  assert.equal(output.stdout.length, 101);
  assert.equal(output.stderr.length, 203);
  assert.ok(output.stdout.endsWith('stdout-end'));
  assert.ok(output.stderr.endsWith('stderr-end'));
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  await assert.rejects(execute("console.log('ready');setInterval(()=>{},1000)", () => {throw new Error('progress failed');}), /progress failed/);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  await assert.rejects(runManagedProcess('/missing/studio-process-fixture', [], {signal: controller.signal, timeoutMs: 1000}), {code: 'ENOENT'});
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('runtime version probe retains final pipe output and caller pre-aborts preserve their reason', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-probe-boundary-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const executable = path.join(directory, 'ffmpeg');
  await writeFile(executable, `#!${process.execPath}\nconst child=require('node:child_process').spawn(process.execPath,['-e',"setTimeout(()=>console.log('fixture version'),50)"],{stdio:['ignore',1,2]});child.unref();\n`);
  await chmod(executable, 0o700);
  const [status] = await dependencyStatuses({ffmpeg: executable} as RuntimePaths);
  assert.equal(status.ready, true, status.detail);
  assert.equal(status.detail, 'fixture version');
  const controller = new AbortController();
  controller.abort(new Error('domain pre-abort'));
  await assert.rejects(runMediaProcess(process.execPath, [], controller.signal), /domain pre-abort/);
  await assert.rejects(runPrevisProcess(process.execPath, [], {cwd: directory, signal: controller.signal}), /domain pre-abort/);
});
