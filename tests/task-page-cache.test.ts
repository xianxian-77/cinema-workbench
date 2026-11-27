import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskPageCache, type TaskPageQuery } from '../src/renderer/app/task-page-cache';
import type { TaskCenterPage } from '../src/shared/task-center-types';

const query = (filter: TaskPageQuery['filter'] = 'all', project = '', page = 1, cleared = false): TaskPageQuery => ({filter, scopeProjectId: project, page, cleared});
const result = (total: number, page = 1): TaskCenterPage => ({items: [], projects: [], counts: {all: total, active: 0, attention: 0, done: total}, total, page, pageCount: 1, offset: 0, clearableKeys: ['media:done'], clearedKeys: []});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}

test('任务分页缓存合并同查询请求，返回已读筛选无新请求，并缓存后台缩页后的真实页码', async () => {
  let calls = 0;
  const pending = deferred<TaskCenterPage>();
  const cache = new TaskPageCache(async () => {calls++; return pending.promise;});
  const first = cache.ensure(query('all', 'one', 9));
  assert.equal(cache.ensure(query('all', 'one', 9)), first);
  pending.resolve(result(3, 1));
  await first;
  const version = cache.getSnapshot();
  await cache.ensure(query('all', 'one', 1));
  assert.equal(calls, 1);
  assert.equal(cache.getSnapshot(), version);
  assert.equal(cache.get(query('all', 'one', 1))?.loading, false);
  assert.equal(cache.get(query('all', 'two', 1)), undefined);
  assert.equal(cache.get(query('done', 'one', 1)), undefined);
  assert.equal(cache.get(query('all', 'one', 1, true)), undefined);
});

test('快速切换的晚响应只填充自身查询缓存，计数按项目隔离且较旧响应不覆盖较新计数', async () => {
  const requests = new Map<string, ReturnType<typeof deferred<TaskCenterPage>>>();
  const cache = new TaskPageCache(q => {const pending = deferred<TaskCenterPage>(); requests.set(q.scopeProjectId + q.filter, pending); return pending.promise;});
  const older = cache.ensure(query('active', 'one'));
  const newer = cache.ensure(query('all', 'one'));
  const other = cache.ensure(query('all', 'two'));
  assert.equal(cache.summary('one'), undefined);
  requests.get('oneall')!.resolve(result(12)); await newer;
  requests.get('twoall')!.resolve(result(2)); await other;
  requests.get('oneactive')!.resolve(result(11)); await older;
  assert.equal(cache.get(query('all', 'one'))?.value?.total, 12);
  assert.equal(cache.get(query('active', 'one'))?.value?.total, 11);
  assert.equal(cache.summary('one')?.counts.all, 12);
  assert.equal(cache.summary('two')?.counts.all, 2);
  assert.equal(cache.summary('unknown'), undefined);
});

test('事件刷新保留原查询内容，清理丢弃所有页且失效前的晚响应不能复活任务', async () => {
  const requests: Array<ReturnType<typeof deferred<TaskCenterPage>>> = [];
  const cache = new TaskPageCache(() => {const pending = deferred<TaskCenterPage>(); requests.push(pending); return pending.promise;});
  const first = cache.ensure(query()); requests[0].resolve(result(11)); await first;
  cache.invalidate();
  assert.equal(cache.get(query())?.value?.total, 11);
  assert.equal(cache.fresh(query()), false);
  const oldRefresh = cache.ensure(query());
  cache.invalidate(true);
  assert.equal(cache.get(query()), undefined);
  const afterClear = cache.ensure(query()); requests[2].resolve(result(2)); await afterClear;
  requests[1].resolve(result(11));
  assert.equal(await oldRefresh, undefined);
  assert.equal(cache.get(query())?.value?.total, 2);
  assert.equal(cache.summary('')?.counts.all, 2);
});

test('分页失败保留同查询数据和错误，不自动重试，后续请求可恢复', async () => {
  let calls = 0;
  const cache = new TaskPageCache(async () => {calls++; if (calls === 2) throw new Error('Disconnected'); return result(calls);});
  await cache.ensure(query()); cache.invalidate();
  await assert.rejects(cache.ensure(query()), /Disconnected/);
  assert.equal(cache.get(query())?.value?.total, 1);
  assert.equal(cache.get(query())?.loading, false);
  assert.equal(cache.get(query())?.error, 'Disconnected');
  assert.equal(calls, 2);
  await cache.ensure(query());
  assert.equal(cache.get(query())?.value?.total, 3);
  assert.equal(cache.get(query())?.error, '');
});

test('sustained invalidations coalesce pending reads and publish progress before following up', async () => {
  const requests: Array<ReturnType<typeof deferred<TaskCenterPage>>> = [];
  const cache = new TaskPageCache(() => {const pending = deferred<TaskCenterPage>(); requests.push(pending); return pending.promise;});
  const stop = cache.subscribe(() => undefined);
  const first = cache.ensure(query());
  for (let index = 0; index < 20; index++) {cache.invalidate(); assert.equal(cache.ensure(query()), first);}
  requests[0].resolve(result(5)); await first;
  assert.equal(cache.get(query())?.value?.total, 5);
  assert.equal(requests.length, 2);
  requests[1].resolve(result(6)); await cache.ensure(query());
  assert.equal(cache.get(query())?.value?.total, 6);
  stop();
});
