import test from 'node:test';
import assert from 'node:assert/strict';
import {checkMacPrevisGraphics, MacPrevisRenderGuard, PrevisProcessExit} from '../src/main/production/previs-macos-graphics';
import type {runManagedProcess} from '../src/main/process-lifecycle';

const signal = new AbortController().signal;
const blender = '/test/Blender';
function deferred() {
  let resolve!: () => void, reject!: (reason: Error) => void;
  const promise = new Promise<void>((ok, fail) => {resolve = ok;reject = fail;});
  return {promise, resolve, reject};
}
function probe(stdout: string): typeof runManagedProcess {
  return async (command, args) => {
    assert.equal(command, '/usr/bin/osascript');
    assert.equal(args[0], '-l');
    return {stdout, code: 0, signal: null, tail: stdout, stderr: ''};
  };
}
test('查不到 Quartz 会话、Metal 设备或系统探针结果时拦下渲染', async () => {
  await checkMacPrevisGraphics(signal, probe('{"session":true,"metal":true}'));
  await assert.rejects(checkMacPrevisGraphics(signal, probe('{"session":false,"metal":true}')), /图形会话/);
  await assert.rejects(checkMacPrevisGraphics(signal, probe('{"session":true,"metal":false}')), /Metal/);
  await assert.rejects(checkMacPrevisGraphics(signal, probe('{}')), /无法检查/);
  await assert.rejects(checkMacPrevisGraphics(signal, probe('invalid')), /无法检查/);
  await assert.rejects(checkMacPrevisGraphics(signal, async () => {throw new Error('timeout');}), /无法检查/);
});

test('启动时的原生崩溃阻止正在排队的项目和之后的同一 Blender 重试', async () => {
  const guard = new MacPrevisRenderGuard();
  const task = deferred();
  const starting = guard.launch(blender, signal, () => task.promise);
  let launches = 0;
  const retry = () => guard.launch(blender, signal, async () => {launches++;});
  const queued = retry();
  task.reject(new PrevisProcessExit('SIGABRT', null, ''));
  await Promise.all([assert.rejects(starting, /SIGABRT/), assert.rejects(queued, /SIGABRT/)]);
  await assert.rejects(retry(), /已暂停/);
  assert.equal(launches, 0);
  await guard.launch('/test/another-build', signal, async () => {launches++;});
  assert.equal(launches, 1);
});

test('普通失败可重试，同一 Blender 首帧渲染成功后并发继续', async () => {
  const guard = new MacPrevisRenderGuard();
  await assert.rejects(guard.launch(blender, signal, async () => {throw new PrevisProcessExit(null, 1, 'script failed');}), /script failed/);
  const firstFrame = deferred();
  const finish = deferred();
  const first = guard.launch(blender, signal, async ready => {await firstFrame.promise;ready();await finish.promise;});
  const cancel = new AbortController();
  const waiting = guard.launch(blender, cancel.signal, async () => assert.fail('已取消的工作不应启动'));
  cancel.abort(new Error('停止等待'));
  await assert.rejects(waiting, /停止等待/);
  const other = guard.launch(blender, signal, async () => 'next');
  firstFrame.resolve();
  assert.equal(await other, 'next');
  finish.resolve();
  await first;
});
