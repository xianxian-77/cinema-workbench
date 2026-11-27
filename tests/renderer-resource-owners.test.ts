import test from 'node:test';
import assert from 'node:assert/strict';
import {MediaUrlResource} from '../src/renderer/production/media-url-resource';
import {DirtyRegistry, ProductionActionCoordinator} from '../src/renderer/production/workspace-owners';
import {ResourceCache} from '../src/renderer/app/task-cache';
import {frameResource, releaseFrameResource} from '../src/renderer/production/read-resources';

test('media capabilities coalesce acquisition and stale failures cannot evict a replacement', async () => {
  let calls = 0;
  const resource = new MediaUrlResource(async (project, file) => `${project}/${file}?token=${++calls}`);
  const first = resource.acquire('one', 'frame');
  assert.equal(resource.acquire('one', 'frame'), first);
  const old = await first;
  const replacement = await resource.reacquire('one', 'frame', old);
  assert.notEqual(replacement, old);
  assert.equal(await resource.reacquire('one', 'frame', old), replacement);
  assert.equal(calls, 2);
  assert.notEqual(await resource.acquire('two', 'frame'), replacement);
});

test('failed media acquisition remains retryable and cache retention is bounded', async () => {
  let fail = true;
  const resource = new MediaUrlResource(async (_project, file) => {if (fail) throw new Error('offline'); return file;}, 2);
  await assert.rejects(resource.acquire('p', 'one'), /offline/);
  fail = false;
  await resource.acquire('p', 'one'); await resource.acquire('p', 'two'); await resource.acquire('p', 'three');
  assert.equal(resource.peek('p', 'one'), undefined);
  assert.equal(resource.peek('p', 'three'), 'three');
});

test('dirty owner restores discarded edits after failed navigation and clears rollback on successful navigation', () => {
  const owner = new DirtyRegistry();
  owner.set('素材-one', true);
  assert.equal(owner.hasUnsavedScope('素材-'), true);
  const epoch = owner.getSnapshot();
  owner.discard(); assert.equal(owner.hasUnsaved(), false); assert.ok(owner.getSnapshot() > epoch);
  owner.rollback(); assert.equal(owner.hasUnsaved(), true);
  owner.discard(); owner.commit(); owner.rollback(); assert.equal(owner.hasUnsaved(), false);
});

test('action owner isolates asset scopes and blocks global work until every lease finishes', () => {
  const owner = new ProductionActionCoordinator();
  const one = owner.begin('frame.asset.generate', {projectId: 'p', assetId: 'one'})!;
  assert.equal(owner.begin('frame.asset.generate', {projectId: 'p', assetId: 'one'}), undefined);
  const two = owner.begin('frame.asset.generate', {projectId: 'p', assetId: 'two'})!;
  assert.equal(owner.begin('projects.archive', {projectId: 'p'}), undefined);
  one.fail('offline'); one.finish();
  assert.equal(owner.actionError('frame.asset.generate', {projectId: 'p', assetId: 'one'}), 'offline');
  assert.equal(owner.hasPending(), true); two.finish();
  const global = owner.begin('projects.archive', {projectId: 'p'})!;
  assert.equal(global.foreground, true);
  assert.equal(owner.begin('frame.asset.generate', {projectId: 'p', assetId: 'one'}), undefined);
  global.finish(); assert.equal(owner.hasPending(), false);
});

test('an authoritative mutation result cannot be overwritten by an older in-flight read', async () => {
  let resolve!: (value: string) => void;
  const cache = new ResourceCache(() => new Promise<string>(done => {resolve = done;}));
  const read = cache.refresh();
  cache.setValue('confirmed');
  resolve('old'); await read;
  assert.equal(cache.getSnapshot().value, 'confirmed');
  assert.equal(cache.getSnapshot().loading, false);
});

test('frame resources retain shared consumers and evict only idle entries beyond the bound', () => {
  const active = frameResource('retained-frame');
  const first = active.subscribe(() => undefined);
  const second = active.subscribe(() => undefined);
  const idle = frameResource('idle-frame');
  first();
  releaseFrameResource('retained-frame', active);
  for (let index = 0; index < 12; index++) frameResource(`other-frame-${index}`);
  assert.equal(frameResource('retained-frame'), active);
  assert.notEqual(frameResource('idle-frame'), idle);
  second();
  releaseFrameResource('retained-frame', active);
  for (let index = 12; index < 24; index++) frameResource(`other-frame-${index}`);
  assert.notEqual(frameResource('retained-frame'), active);
});

test('mutation frame reads follow an old request, retry failed old reads and preserve authoritative results', async () => {
  const pending: Array<{resolve(value: string): void; reject(error: Error): void}> = [];
  const cache = new ResourceCache(() => new Promise<string>((resolve, reject) => pending.push({resolve, reject})));
  const old = cache.refresh();
  const fresh = cache.refreshAfterMutation();
  pending[0].resolve('before mutation'); await old;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 2); pending[1].resolve('after mutation'); await fresh;
  assert.equal(cache.getSnapshot().value, 'after mutation');
  const failed = cache.refresh();
  const retry = cache.refreshAfterMutation();
  pending[2].reject(new Error('old read failed')); await assert.rejects(failed);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 4);
  cache.setValue('authoritative mutation');
  pending[3].resolve('stale retry'); await retry;
  assert.equal(cache.getSnapshot().value, 'authoritative mutation');
});
