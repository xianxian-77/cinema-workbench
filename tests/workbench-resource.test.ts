import {test} from 'node:test';
import assert from 'node:assert/strict';
import {WorkbenchResource} from '../src/renderer/production/workbench-resource';
import type {ProductionProject, ProductionSettings, ProductionWorkbenchState} from '../src/shared/production-types';

const state = (id: string): ProductionWorkbenchState => ({projects: [], archivedProjects: [], selectedProjectId: id || null, selectedProject: id ? {id} as ProductionProject : null, tasks: [], batches: [], settings: {} as ProductionSettings, pendingProjectCleanup: 0});
const deferred = <T,>() => {let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => {resolve = yes; reject = no;}); return {promise, resolve, reject};};

test('分集加载保留当前正文，晚到旧响应不能覆盖最新选择，列表不伪造完整项目', async () => {
  const pending = new Map<string, ReturnType<typeof deferred<ProductionWorkbenchState>>>();
  const resource = new WorkbenchResource(id => {const request = deferred<ProductionWorkbenchState>(); pending.set(id, request); return request.promise;});
  const first = resource.select('first'); pending.get('first')!.resolve(state('first')); await first;
  const second = resource.select('second');
  assert.equal(resource.getSnapshot().value?.selectedProject?.id, 'first');
  assert.equal(resource.getSnapshot().loading, true);
  const third = resource.select('third'); pending.get('third')!.resolve(state('third')); await third;
  pending.get('second')!.resolve(state('second')); assert.equal(await second, undefined);
  assert.equal(resource.getSnapshot().value?.selectedProject?.id, 'third');
  const overview = resource.select(''); pending.get('')!.resolve(state('')); await overview;
  assert.equal(resource.getSnapshot().value?.selectedProject, null);
});

test('重复同集请求去重，失败保留旧正文并可重试，错误分集响应不可写入', async () => {
  let request = deferred<ProductionWorkbenchState>(); let calls = 0;
  const resource = new WorkbenchResource(() => {calls++; return request.promise;});
  const first = resource.select('one'); assert.equal(resource.select('one'), first); assert.equal(calls, 1);
  request.resolve(state('one')); await first;
  request = deferred<ProductionWorkbenchState>(); const failed = resource.select('two'); request.reject(new Error('offline'));
  await assert.rejects(failed, /offline/); assert.equal(resource.getSnapshot().value?.selectedProject?.id, 'one');
  request = deferred<ProductionWorkbenchState>(); const mismatch = resource.select('two'); request.resolve(state('wrong'));
  await assert.rejects(mismatch, /不匹配/); assert.equal(resource.getSnapshot().value?.selectedProject?.id, 'one');
  request = deferred<ProductionWorkbenchState>(); const retry = resource.select('two'); request.resolve(state('two')); await retry;
  assert.equal(resource.getSnapshot().value?.selectedProject?.id, 'two');
});

test('保存刷新等待当前请求后重新读取当前集，不保留历史完整详情缓存', async () => {
  const requests: Array<ReturnType<typeof deferred<ProductionWorkbenchState>>> = [];
  const resource = new WorkbenchResource(() => {const request = deferred<ProductionWorkbenchState>(); requests.push(request); return request.promise;});
  const initial = resource.select('one'); const refresh = resource.refresh(); assert.equal(requests.length, 1);
  requests[0].resolve(state('one')); await initial; await Promise.resolve();
  assert.equal(requests.length, 2); requests[1].resolve(state('one')); await refresh;
  assert.equal(resource.getSnapshot().value?.selectedProject?.id, 'one');
});

test('当前集已被归档或移除时丢弃完整正文，只保留可恢复的摘要和选择错误', async () => {
  let value = state('one');
  const resource = new WorkbenchResource(async () => value);
  await resource.select('one');
  value = {...state('one'), selectedProject: null, selectionError: '项目已在回收站，请先恢复'};
  await resource.refresh();
  assert.equal(resource.getSnapshot().value?.selectedProject, null);
  assert.equal(resource.getSnapshot().requestedId, '');
  assert.match(resource.getSnapshot().value?.selectionError || '', /回收站/);
});

test('concurrent refresh triggers share one follow-up instead of duplicating rich workbench reads', async () => {
  const requests: Array<ReturnType<typeof deferred<ProductionWorkbenchState>>> = [];
  const resource = new WorkbenchResource(() => {const pending = deferred<ProductionWorkbenchState>(); requests.push(pending); return pending.promise;});
  const select = resource.select('one');
  const first = resource.refresh();
  assert.equal(resource.refresh(), first);
  requests[0].resolve(state('one')); await select; await Promise.resolve();
  assert.equal(requests.length, 2);
  requests[1].resolve(state('one')); await first;
  assert.equal(requests.length, 2);
});

test('mutation invalidation during a refresh waits for one fresh read and coalesces concurrent demands', async () => {
  const requests: Array<ReturnType<typeof deferred<ProductionWorkbenchState>>> = [];
  const resource = new WorkbenchResource(() => {const request = deferred<ProductionWorkbenchState>(); requests.push(request); return request.promise;});
  const initial = resource.select('one'); requests[0].resolve(state('one')); await initial;
  const refresh = resource.refresh();
  assert.equal(resource.refresh(true), refresh);
  assert.equal(resource.refresh(true), refresh);
  requests[1].resolve({...state('one'), selectedProject: {id: 'one', title: 'before mutation'} as ProductionProject});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 3);
  requests[2].resolve({...state('one'), selectedProject: {id: 'one', title: 'after mutation'} as ProductionProject});
  await refresh;
  assert.equal(resource.getSnapshot().value?.selectedProject?.title, 'after mutation');
  assert.equal(requests.length, 3);
});

test('a failed invalidated read still follows the latest demand and switching selection wins', async () => {
  const requests: Array<ReturnType<typeof deferred<ProductionWorkbenchState>>> = [];
  const resource = new WorkbenchResource(() => {const request = deferred<ProductionWorkbenchState>(); requests.push(request); return request.promise;});
  const initial = resource.select('one'); requests[0].resolve(state('one')); await initial;
  const refresh = resource.refresh(); resource.invalidate(); requests[1].reject(new Error('old request failed'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 3);
  const selected = resource.select('two'); requests[3].resolve(state('two')); await selected;
  requests[2].resolve(state('one')); await refresh;
  assert.equal(resource.getSnapshot().value?.selectedProject?.id, 'two');
});

test('active stage polling refreshes tasks only and keeps the cached project body until a full refresh', async () => {
  let fullReads=0,activityReads=0;
  const task={id:'task',projectId:'one',kind:'image' as const,targetId:'asset',status:'completed' as const,prompt:'',inputRevisionIds:[],createdAt:'2026-01-01',updatedAt:'2026-01-01'};
  const resource=new WorkbenchResource(async()=>{
    fullReads++;
    return {...state('one'),selectedProject:{id:'one',title:`full-${fullReads}`} as ProductionProject};
  },async()=>{
    activityReads++;
    return {tasks:[task],batches:[]};
  });
  await resource.select('one');
  await resource.refresh();
  assert.equal(fullReads,1);
  assert.equal(activityReads,1);
  assert.equal(resource.getSnapshot().value?.selectedProject?.title,'full-1');
  assert.deepEqual(resource.getSnapshot().value?.tasks.map(task=>task.id),['task']);
  await resource.refresh(true);
  assert.equal(fullReads,2);
  assert.equal(activityReads,1);
  assert.equal(resource.getSnapshot().value?.selectedProject?.title,'full-2');
});

test('activity polling only notifies the workspace when task or batch content changed', async () => {
  const task={id:'task',projectId:'one',kind:'video' as const,targetId:'segment',status:'pending' as const,prompt:'',inputRevisionIds:[],createdAt:'2026-01-01',updatedAt:'2026-01-01'};
  let activity:{tasks:ProductionWorkbenchState['tasks'];batches:ProductionWorkbenchState['batches']}={tasks:[task],batches:[]};
  const resource=new WorkbenchResource(async()=>state('one'),async()=>structuredClone(activity));
  await resource.select('one');
  await resource.refresh();
  let notifications=0;const unsubscribe=resource.subscribe(()=>notifications++);
  await resource.refresh();
  assert.equal(notifications,0);
  assert.deepEqual(resource.getSnapshot().value?.tasks,[task]);
  activity={tasks:[{...task,status:'completed',filePath:'video.mp4',updatedAt:'2026-01-01T00:00:01Z'}],batches:[]};
  await resource.refresh();
  assert.equal(notifications,1);
  assert.equal(resource.getSnapshot().value?.tasks[0].status,'completed');
  unsubscribe();
});
