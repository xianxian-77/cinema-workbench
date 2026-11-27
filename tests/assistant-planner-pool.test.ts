import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAssistantPlannerPool} from '../src/main/production/assistant-planner-pool';
import {assistantLimits} from '../src/shared/assistant-limits';

async function bounded<T>(work: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('取消或阻塞必须有限返回')), 250);
    })]);
  } finally {clearTimeout(timeout);}
}

test('规划排队可独立取消，未结束的真实模型仍占用原配额', async () => {
  const pool = createAssistantPlannerPool();
  const controllers = Array.from({length: assistantLimits.plannerConcurrency + 1}, () => new AbortController());
  const releases: Array<() => void> = [];
  let starts = 0;
  const running = controllers.map(controller => pool.run(() => {
    starts++;
    return new Promise<void>(resolve => {releases.push(resolve);});
  }, controller.signal));
  const settled = running.map(work => work.then(value => ({value}), error => ({error})));
  try {
    await Promise.resolve();
    assert.equal(starts, assistantLimits.plannerConcurrency);
    controllers.at(-1)!.abort(new Error('队列已暂停'));
    const queued = await bounded(settled.at(-1)!);
    assert.ok('error' in queued);
    assert.match(String(queued.error), /队列已暂停/);
    assert.equal(starts, assistantLimits.plannerConcurrency);
  } finally {
    for (const controller of controllers) controller.abort();
    for (const release of releases) release();
    await Promise.all(settled);
  }
});

test('已排队时活动模型全部取消但忽略signal，立即报告容量阻塞并在真实退出后恢复', async () => {
  const pool = createAssistantPlannerPool();
  const controllers = Array.from({length: assistantLimits.plannerConcurrency + 1}, () => new AbortController());
  const releases: Array<() => void> = [];
  let starts = 0;
  const running = controllers.map(controller => pool.run(() => {
    starts++;
    return new Promise<void>(resolve => {releases.push(resolve);});
  }, controller.signal));
  const settled = running.map(work => work.then(value => ({value}), error => ({error})));
  try {
    await Promise.resolve();
    assert.equal(starts, assistantLimits.plannerConcurrency);
    for (const controller of controllers.slice(0, -1)) controller.abort();
    const queued = await bounded(settled.at(-1)!);
    assert.ok('error' in queued);
    assert.equal(queued.error.code, 'PLANNER_CAPACITY_STALLED');
    assert.equal(starts, assistantLimits.plannerConcurrency);
    releases[0]();
    await new Promise(resolve => setImmediate(resolve));
    const value = await bounded(pool.run(async () => {starts++; return '已恢复';}, new AbortController().signal));
    assert.equal(value, '已恢复');
    assert.equal(starts, assistantLimits.plannerConcurrency + 1);
  } finally {
    for (const controller of controllers) controller.abort();
    for (const release of releases) release();
    await Promise.all(settled);
  }
});
