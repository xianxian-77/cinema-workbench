import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import AdmZip from 'adm-zip';
import {createCore} from '../src/main/core/index';
import {captureSkillContent, assertSkillApprovedContent} from '../src/main/core/skill-approval';
import {createPackage, extractPackage, sha256} from '../src/main/core/files';
import {extractDocument, createSourcePreparer, MAX_TEXT_SOURCE_BYTES} from '../src/main/media';
import {TrainingRepository} from '../src/main/core/training-repository';
import {Store} from '../src/main/core/store';
import {Library} from '../src/main/core/library';
import type {Settings, SkillRecord, TrainingJob} from '../src/shared/types';

const content = '---\nname: audit-fixture\ndescription: Verify real content identities\n---\nRead actual evidence and distinguish observation from inference.\n';
const runtime = {codex: '', python: '', ffmpeg: '', ffprobe: '', ytdlp: '', dreamina: '', dreaminaCanvas: ''};
async function temp() {return fs.mkdtemp(path.join(os.tmpdir(), 'studio-boundary-'));}
function gate() {let release!: () => void; const wait = new Promise<void>(resolve => {release = resolve;}); return {wait, release};}
async function until(check: () => boolean) {for (let index = 0; index < 300; index++) {if (check()) return; await new Promise(resolve => setTimeout(resolve, 5));} throw new Error('Fixture did not settle');}

test('review identity rejects external changes and legacy approval, while explicit re-review restores use', async t => {
  const directory = await temp();
  await fs.writeFile(path.join(directory, 'SKILL.md'), content);
  const core = await createCore({dataDir: path.join(directory, 'data'), resourcesDir: directory, runtime, secrets: {get: async () => undefined, set: async () => 'session'}, emit() {}, prepareSources: async () => []});
  t.after(async () => {core.close(); await fs.rm(directory, {recursive: true, force: true});});
  const imported = await core.call('skills.import', {path: directory}) as SkillRecord;
  const approved = await core.call('skills.review', {id: imported.id, approved: true}) as SkillRecord;
  await assertSkillApprovedContent(approved);
  await assert.rejects(assertSkillApprovedContent({...approved, review: {...approved.review!, contentHash: undefined}}), /历史人工复核/);
  await fs.appendFile(path.join(approved.root, 'SKILL.md'), '\nA newly edited rule.');
  await assert.rejects(assertSkillApprovedContent(approved), /复核后已有修改/);
  const rereviewed = await core.call('skills.review', {id: imported.id, approved: true}) as SkillRecord;
  assert.notEqual(rereviewed.review?.contentHash, approved.review?.contentHash);
  await assertSkillApprovedContent(rereviewed);
});

test('package manifest requires exact file set; missing manifest alone remains supported', async t => {
  const directory = await temp(); t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const archive = new AdmZip();
  archive.addFile('audit-fixture/SKILL.md', Buffer.from(content));
  archive.addFile('audit-fixture/unlisted.txt', Buffer.from('unexpected'));
  archive.addFile('audit-fixture/studio-package.json', Buffer.from(JSON.stringify({schema: 1, files: {'SKILL.md': {bytes: Buffer.byteLength(content), sha256: sha256(content)}, 'missing.txt': {bytes: 1, sha256: sha256('x')}}})));
  const filename = path.join(directory, 'invalid.zip'); archive.writeZip(filename);
  await assert.rejects(extractPackage(filename, path.join(directory, 'invalid')), /清单不符/);
  archive.deleteFile('audit-fixture/studio-package.json');
  archive.writeZip(path.join(directory, 'legacy.zip'));
  const legacy = await extractPackage(path.join(directory, 'legacy.zip'), path.join(directory, 'legacy'));
  assert.equal(await fs.readFile(path.join(legacy, 'unlisted.txt'), 'utf8'), 'unexpected');
});

test('large ZIP compression keeps the event loop responsive and cancellation preserves existing outputs', async t => {
  const directory = await temp(); t.after(() => fs.rm(directory, {recursive: true, force: true}));
  await fs.writeFile(path.join(directory, 'SKILL.md'), content);
  await fs.writeFile(path.join(directory, 'blob.bin'), randomBytes(12 * 1024 * 1024));
  let ticks = 0;
  const heartbeat = setInterval(() => ticks++, 5);
  try {
    const approved = await captureSkillContent({root: directory, version: '1.0.0'});
    const packaged = await createPackage(directory, path.join(directory, 'result.zip'));
    assert.equal(packaged.contentHash, approved.hash, 'the archive identity must describe the bytes actually supplied to ZIP');
    const unpacked = await extractPackage(path.join(directory, 'result.zip'), path.join(directory, 'unpacked'));
    assert.equal((await captureSkillContent({root: unpacked, version: '1.0.0'})).hash, packaged.contentHash);
    await fs.rm(path.join(directory, 'unpacked'), {recursive: true});
    assert.ok(ticks > 3, 'compression must allow main-loop timers to run');
    const controller = new AbortController();
    const interrupted = createPackage(directory, path.join(directory, 'cancelled.zip'), undefined, controller.signal);
    setTimeout(() => controller.abort(new Error('fixture cancellation')), 15);
    await assert.rejects(interrupted, /fixture cancellation/);
    await assert.rejects(fs.access(path.join(directory, 'cancelled.zip')), {code: 'ENOENT'});
    assert.ok(!(await fs.readdir(directory)).some(name => name.endsWith('.tmp')));
    const before = await fs.readFile(path.join(directory, 'result.zip'));
    await assert.rejects(createPackage(directory, path.join(directory, 'result.zip')), {code: 'EEXIST'});
    assert.deepEqual(await fs.readFile(path.join(directory, 'result.zip')), before);
  } finally {clearInterval(heartbeat);}
});

test('text budgets reject oversized files before copying and truncate multibyte input as limited', async t => {
  const directory = await temp(); t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const large = path.join(directory, 'large.txt'), handle = await fs.open(large, 'w');
  await handle.truncate(MAX_TEXT_SOURCE_BYTES + 1); await handle.close();
  const sources = await createSourcePreparer(runtime)([{kind: 'file', value: large}], path.join(directory, 'job'), {startSeconds: 0, intervalSeconds: 30, maxFrames: 1, continuous: false}, new AbortController().signal, () => {});
  assert.equal(sources[0].status, 'failed');
  await assert.rejects(fs.access(path.join(directory, 'job/input/S001/large.txt')), {code: 'ENOENT'});
  const unicode = path.join(directory, 'unicode.txt');
  await fs.writeFile(unicode, '文'.repeat(2000001));
  const result = await extractDocument(unicode, '.txt');
  assert.equal(result.limited, true); assert.equal(result.text, '文'.repeat(2000000));
});

test('training uses one bounded scheduler for starts and resumes, queued stop and shutdown remain terminal', async t => {
  const directory = await temp(), waiting = gate(); let active = 0, maximum = 0, entered = 0;
  let key = '';
  const core = await createCore({dataDir: path.join(directory, 'data'), resourcesDir: directory, runtime, trainingConcurrency: 2, secrets: {get: async () => key, set: async value => {key = value; return 'session';}}, emit() {}, prepareSources: async () => {entered++; active++; maximum = Math.max(maximum, active); try {await waiting.wait; return [];} finally {active--;}}, runnerFactory: () => async () => {throw new Error('fixture model unavailable');}});
  t.after(async () => {waiting.release(); core.close(); await until(() => active === 0); await fs.rm(directory, {recursive: true, force: true});});
  await core.call('settings.save', {workspacePath: path.join(directory, 'workspace'), provider: {baseUrl: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture'}});
  const request = {title: 'Fixture', slug: 'fixture', template: 'general', goal: 'Use supplied evidence', sources: [{kind: 'text', value: 'fixture'}], tests: [], videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 1}};
  const created: TrainingJob[] = [];
  for (let index = 0; index < 4; index++) created.push(await core.call('jobs.create', request) as TrainingJob);
  await until(() => entered === 2);
  assert.equal((await core.call('jobs.get', {id: created[2].id}) as TrainingJob).status, 'queued');
  await core.call('jobs.stop', {id: created[2].id});
  waiting.release();
  await until(() => entered === 3 && active === 0);
  assert.equal(maximum, 2);
  assert.equal((await core.call('jobs.get', {id: created[2].id}) as TrainingJob).status, 'stopped');
  await core.call('jobs.resume', {id: created[2].id});
  await until(() => entered === 4 && active === 0);
  core.close();
  await assert.rejects(core.call('jobs.resume', {id: created[2].id}), /正在退出/);
});

test('training log migration is idempotent and appends do not rewrite large job records', async t => {
  const directory = await temp(), store = new Store(directory);
  t.after(async () => {store.close(); await fs.rm(directory, {recursive: true, force: true});});
  const original = {id: 'job', status: 'stopped', request: {goal: 'x'.repeat(500000)}, logs: [{at: 'old', level: 'info', text: 'legacy'}]} as TrainingJob;
  store.put('job', original.id, original);
  let repository = new TrainingRepository(store);
  repository.save(original);
  const payload = store.get<TrainingJob>('job', original.id);
  for (let index = 0; index < 610; index++) repository.append(original.id, {at: String(index), level: 'info', text: `event-${index}`});
  assert.deepEqual(store.get('job', original.id), payload);
  repository = new TrainingRepository(store);
  const recovered = repository.get(original.id)!;
  assert.equal(recovered.logs.length, 600); assert.equal(recovered.logs[0].text, 'event-10');
  repository.save(recovered); repository.save(recovered);
  assert.equal(repository.get(original.id)!.logs.length, 600);
  repository.delete(original.id);
  assert.equal(store.query<{count: number}>('SELECT count(*) AS count FROM training_logs')[0].count, 0);
});

test('READY write failure leaves no invisible final version and same version can be retried', async t => {
  const directory = await temp(), source = path.join(directory, 'source'); await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'SKILL.md'), content);
  let settings = {author: 'fixture', nasPath: '', nasId: '', provider: {baseUrl: '', model: '', hasKey: false}, workspacePath: directory, movieSearchUrl: '', keyStorage: 'none'} as Settings;
  const library = new Library({settings: () => settings, saveSettings: value => {settings = value;}, secret: async () => undefined});
  await library.test(directory);
  const skill = {id: 'fixture-skill', root: source, slug: 'audit-fixture', title: 'Fixture', template: 'general', version: '1.0.0', quality: {human: 'approved', structure: 'passed', behavior: 'passed'}} as SkillRecord;
  skill.review = {version: skill.version, at: '', behavior: 'passed', acceptedBehaviorFailures: false, contentHash: (await captureSkillContent(skill)).hash};
  const write = fs.writeFile;
  fs.writeFile = (async (...args: Parameters<typeof fs.writeFile>) => {if (path.basename(String(args[0])) === 'READY') throw Object.assign(new Error('fixture full disk'), {code: 'ENOSPC'}); return write(...args);}) as typeof fs.writeFile;
  t.after(async () => {fs.writeFile = write; await fs.rm(directory, {recursive: true, force: true});});
  await assert.rejects(library.publish(skill, '1.0.0', ''), /fixture full disk/);
  assert.equal((await library.releases()).length, 0);
  fs.writeFile = write;
  await library.publish(skill, '1.0.0', 'retry');
  assert.equal((await library.releases()).length, 1);
});
