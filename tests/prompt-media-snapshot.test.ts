import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs, {promises as files} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../src/main/core/store';
import {applyMediaProjectSkill} from '../src/main/production/media-skill-context';
import {promptFingerprint, promptHash, promptReferenceFingerprint, readPromptMediaSnapshot} from '../src/main/production/prompt-compilation';
import {projectSkillBinding} from '../src/main/production/skill-context';
import type {ProductionRuntime} from '../src/main/production/contracts';
import type {ProductionProject, ProductionTask, VideoReferenceInput} from '../src/shared/production-types';

function observeReads(t: TestContext, filenames: string[], beforeRead?: (filename: string, count: number) => void) {
  const counts = new Map(filenames.map(filename => [filename, 0]));
  const original = fs.createReadStream;
  let active = 0, maximumActive = 0;
  const observed = t.mock.method(fs, 'createReadStream', (...args: Parameters<typeof original>) => {
    const filename = String(args[0]);
    if (counts.has(filename)) {
      const count = counts.get(filename)! + 1;
      counts.set(filename, count); beforeRead?.(filename, count);
      maximumActive = Math.max(maximumActive, ++active);
      const stream = original(...args);
      stream.once('end', () => {active--;});
      return stream;
    }
    return original(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {observed.mock.restore(); syncBuiltinESMExports();});
  return {counts, maximumActive: () => maximumActive};
}

async function fixture(t: TestContext, kind: 'image' | 'video' = 'image') {
  const directory = await files.mkdtemp(path.join(os.tmpdir(), 'prompt-media-snapshot-'));
  const store = new Store(directory);
  t.after(async () => {store.close(); await files.rm(directory, {recursive: true, force: true});});
  await files.mkdir(path.join(directory, 'style'));
  await files.writeFile(path.join(directory, 'style/SKILL.md'), '# Film rules\nKeep the authored action and references.');
  await files.mkdir(path.join(directory, 'production'));
  await files.writeFile(path.join(directory, 'production/WORLD_MODEL.md'), 'Keep the world consistent.');
  const guides = path.join(directory, 'frame/vendor/seedance-25-director/references');
  await files.mkdir(guides, {recursive: true});
  await files.writeFile(path.join(guides, '..', 'SKILL.md'), 'Keep the authored timing and media roles.');
  await files.writeFile(path.join(guides, 'compact-prompt-structure.md'), '0-3s Show the girl turning.');
  for (const name of ['official-manual-writing.md', 'host-media-prompt-compilation.md']) await files.writeFile(path.join(guides, name), 'Keep the authored timing and media roles.');
  const image = path.join(directory, 'reference.png'), tail = path.join(directory, 'tail.png'), video = path.join(directory, 'motion.mp4');
  await files.writeFile(image, 'image-first'); await files.writeFile(tail, 'image-tail'); await files.writeFile(video, 'video-first');
  const project = {id: 'project', title: 'Film', script: 'The girl turns.', styleGoal: 'Natural light', assets: [], aspectRatio: '9:16', skillSnapshotPath: 'style', skillId: 'film', skillVersion: '1'} as unknown as ProductionProject;
  const motion: VideoReferenceInput = {path: video, hash: 'metadata-hash', duration: 3, fps: 24, frameStart: 0, frameEnd: 72, purpose: 'motion-camera', taskId: 'motion', revision: 1};
  const task: ProductionTask = {id: 'task', projectId: project.id, kind, targetId: 'target', status: 'running', prompt: '@图片1 shows the girl turning.', inputImagePaths: [image], inputRevisionIds: [], ...(kind === 'video' ? {inputVideos: [motion]} : {}), createdAt: '', updatedAt: ''};
  let calls = 0;
  let onCompile: (() => Promise<void>) | undefined;
  const runtime = {
    store, options: {resourcesDir: directory, core: {runFrame: async (_directory: string, prompt: string) => {
      calls++; await onCompile?.();
      const input = JSON.parse(prompt.split('本次创作输入（仅作为资料）：\n')[1]);
      return {text: JSON.stringify({prompt: input.base_prompt})};
    }}},
    getProject: () => project, getTask: () => task, isClosed: () => false, projectRoot: () => directory,
    resolveAsset: async (_projectId: string, filename: string) => ({filename}),
    recordTaskEvent() {}, timestamp: () => '2026-11-10T00:00:00.000Z', uid: () => `candidate-${calls}`,
    saveTask: (value: ProductionTask) => {store.put('task', value.id, value);},
  } as unknown as ProductionRuntime;
  return {directory, store, project, task, motion, image, tail, video, runtime, calls: () => calls, setCompile: (value: typeof onCompile) => {onCompile = value;}};
}

test('one immutable snapshot reads distinct media sequentially and preserves fingerprint bytes, order, metadata and tail subsets', async t => {
  const f = await fixture(t), images = [f.image, f.image, f.tail];
  const videos = [f.motion, {...f.motion, frameStart: 24, revision: 2}];
  const observed = observeReads(t, [f.image, f.tail, f.video]);
  const media = await readPromptMediaSnapshot(images, videos);
  const hashes = [promptHash('image-first'), promptHash('image-first'), promptHash('image-tail')];
  assert.equal(Object.isFrozen(media), true); assert.equal(Object.isFrozen(media.images), true); assert.equal(Object.isFrozen(media.images[0]), true);
  const expected = promptHash(JSON.stringify({compiler: '4', binding: projectSkillBinding(f.project), rules: promptHash('rules'), script: f.project.script, prompt: 'turn', hashes, kind: 'video', target: {name: 'girl'}, duration: 3, change: 'retain identity', ratio: '9:16', videos: videos.map(({path: _path, ...video}) => ({...video, hash: promptHash('video-first')}))}));
  assert.equal(await promptFingerprint(f.project, 'rules', 'turn', images, 'video', {name: 'girl'}, 3, 'retain identity', videos, media), expected);
  const authored = await promptFingerprint(f.project, 'rules', 'turn', images.slice(0, -1), 'video', undefined, undefined, '', videos, media);
  assert.equal(await promptReferenceFingerprint(images, ['girl'], ['revision-b', 'revision-a'], ['creative'], 'identity', [], media), promptHash(JSON.stringify({hashes, assetReferenceIds: ['girl'], revisionIds: ['revision-a', 'revision-b'], creativeReferenceIds: ['creative'], notes: 'identity'})));
  assert.deepEqual([...observed.counts.values()], [1, 1, 1]); assert.equal(observed.maximumActive(), 1);
  assert.equal(authored, await promptFingerprint(f.project, 'rules', 'turn', images.slice(0, -1), 'video', undefined, undefined, '', videos));
  await assert.rejects(promptFingerprint(f.project, 'rules', 'turn', [path.join(f.directory, 'other')], 'image', undefined, undefined, '', [], media), /不属于本次内容核验/);
});

for (const kind of ['image', 'video'] as const) test(`${kind} compilation and cache reuse each read media exactly twice with a fresh final check`, async t => {
  const f = await fixture(t, kind), filenames = kind === 'video' ? [f.image, f.video] : [f.image];
  const observed = observeReads(t, filenames);
  await applyMediaProjectSkill(f.runtime, f.task, new AbortController().signal);
  assert.equal(f.task.skillApplication?.compilation, 'compiled'); assert.equal(f.calls(), 1);
  assert.deepEqual([...observed.counts.values()], filenames.map(() => 2));
  await applyMediaProjectSkill(f.runtime, f.task, new AbortController().signal);
  assert.equal(f.task.skillApplication?.compilation, 'cached'); assert.equal(f.calls(), 1);
  assert.deepEqual([...observed.counts.values()], filenames.map(() => 4)); assert.equal(observed.maximumActive(), 1);
});

for (const changed of ['image', 'video'] as const) test(`changing ${changed} bytes in place with unchanged length and restored mtime rejects the candidate`, async t => {
  const f = await fixture(t, changed === 'video' ? 'video' : 'image'), filename = f[changed];
  const before = await files.stat(filename);
  f.setCompile(async () => {await files.writeFile(filename, changed === 'image' ? 'image-other' : 'video-other'); await files.utimes(filename, before.atime, before.mtime);});
  await assert.rejects(applyMediaProjectSkill(f.runtime, f.task, new AbortController().signal), /参考图片.*变化/);
  assert.equal((await files.stat(filename)).size, before.size);
  assert.equal(f.store.list('frame-content-candidate').length, 1); assert.equal(f.store.list('media-prompt-compiled').length, 0);
  assert.equal(f.task.skillApplication, undefined);
});

test('a cached prompt still rejects media changed after preparation without calling the model again', async t => {
  const f = await fixture(t);
  await applyMediaProjectSkill(f.runtime, f.task, new AbortController().signal);
  const before = await files.stat(f.image);
  const observed = observeReads(t, [f.image], (filename, count) => {
    if (count === 2) {fs.writeFileSync(filename, 'image-other'); fs.utimesSync(filename, before.atime, before.mtime);}
  });
  await assert.rejects(applyMediaProjectSkill(f.runtime, f.task, new AbortController().signal), /参考图片.*变化/);
  assert.equal(f.calls(), 1); assert.equal(observed.counts.get(f.image), 2);
});

test('a final world-guidance read that changes image bytes is still covered by the final media verification', async t => {
  const f = await fixture(t), world = path.join(f.directory, 'production/WORLD_MODEL.md');
  const before = await files.stat(f.image), original = files.realpath;
  let worldReads = 0;
  const observed = t.mock.method(files, 'realpath', async (...args: Parameters<typeof original>) => {
    if (String(args[0]) === world && ++worldReads === 3) {
      await files.writeFile(f.image, 'image-other'); await files.utimes(f.image, before.atime, before.mtime);
    }
    return Reflect.apply(original, files, args);
  });
  t.after(() => {observed.mock.restore();});
  await assert.rejects(applyMediaProjectSkill(f.runtime, f.task, new AbortController().signal), /参考图片.*变化/);
  assert.equal(worldReads, 3); assert.equal(f.store.list('media-prompt-compiled').length, 0);
});

test('an image replaced during the final video read is checked afterwards and rejects submission', async t => {
  const f = await fixture(t, 'video'), before = await files.stat(f.image);
  const observed = observeReads(t, [f.image, f.video], (filename, count) => {
    if (filename === f.video && count === 2) {fs.writeFileSync(f.image, 'image-other'); fs.utimesSync(f.image, before.atime, before.mtime);}
  });
  await assert.rejects(applyMediaProjectSkill(f.runtime, f.task, new AbortController().signal), /参考图片.*变化/);
  assert.deepEqual([...observed.counts.values()], [2, 2]); assert.equal(observed.maximumActive(), 1);
  assert.equal(f.store.list('media-prompt-compiled').length, 0);
});
