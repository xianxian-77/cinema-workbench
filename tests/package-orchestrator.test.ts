import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contract = import(pathToFileURL(path.join(root, 'scripts/build-contract.mjs')).href);
const packaging = import(pathToFileURL(path.join(root, 'scripts/package-orchestrator.mjs')).href);
const {verifyRuntime, runtimeDescriptor} = createRequire(import.meta.url)('../scripts/runtime-contract.cjs');

test('development, test, release and ordinary startup use separate mode outputs', async () => {
  const {buildDirectory, buildMode, packageBuildConfiguration} = await contract;
  assert.equal(new Set(['development', 'normal', 'test', 'release'].map(buildDirectory)).size, 4);
  assert.equal(buildDirectory(buildMode([])), 'dist');
  assert.equal(buildDirectory(buildMode(['--test-package'])), 'dist-test');
  const config = packageBuildConfiguration({files: ['dist/**/*', 'package.json'], extraMetadata: {version: '1.0.0'}}, 'release');
  assert.deepEqual(config.files, ['dist-release/**/*', 'package.json']);
  assert.equal(config.extraMetadata.main, 'dist-release/main/main.cjs');
});

test('development launches with the same Electron app name as the normal package and resolves the development entry', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-development-package-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const original = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify(original));
  const {prepareDevelopmentApp} = await contract;
  const launch = await prepareDevelopmentApp(directory);
  const manifest = JSON.parse(await readFile(path.join(launch, 'package.json'), 'utf8'));
  assert.equal(manifest.productName || manifest.name, original.productName || original.name);
  assert.equal(manifest.version, original.version);
  const entry = path.join(directory, 'dist-dev/main/main.cjs');
  await writeFile(entry, 'module.exports = 1');
  assert.equal(await realpath(createRequire(import.meta.url).resolve(launch)), await realpath(entry));
});

for (const output of ['release', 'release/production', 'release/test']) test(`common packaging verifies effective ${output} output with a fake builder and restores shared links`, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-package-orchestration-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const modules = path.join(directory, 'shared-modules');
  const resources = path.join(directory, 'resources');
  const resource = path.join(directory, 'shared-runtime');
  const framework = 'Electron.app/Contents/Frameworks/Electron Framework.framework';
  await mkdir(path.join(modules, 'electron/dist', framework, 'Versions/A'), {recursive: true});
  await writeFile(path.join(modules, 'electron/dist', framework, 'Versions/A/binary'), 'framework');
  await symlink('A', path.join(modules, 'electron/dist', framework, 'Versions/Current'));
  await mkdir(resources); await mkdir(resource); await writeFile(path.join(resource, 'binary'), 'runtime');
  await symlink(resource, path.join(resources, 'runtime'));
  await symlink(modules, path.join(directory, 'node_modules'));
  const {packageMac} = await packaging;
  let verified = '';
  const configuration = {productName: 'Example', directories: {output}, electronDist: 'node_modules/electron/dist'};
  const result = await packageMac({root: directory, configuration, builder: async ({application, configuration, configFile}: {application: string; configuration: {electronDist: string}; configFile: string}) => {
    assert.equal((await lstat(path.join(directory, 'node_modules'))).isSymbolicLink(), false);
    assert.equal((await lstat(path.join(resources, 'runtime'))).isSymbolicLink(), false);
    assert.equal(JSON.parse(await readFile(configFile, 'utf8')).electronDist, configuration.electronDist);
    await mkdir(path.dirname(application), {recursive: true});
    await cp(path.join(configuration.electronDist, 'Electron.app'), application, {recursive: true, verbatimSymlinks: true});
  }, verifyNative: async ({application}: {application: string}) => {verified = application;}});
  assert.equal(result.application, path.join(directory, output, 'mac-arm64/Example.app'));
  assert.equal(verified, result.application);
  assert.equal((await lstat(path.join(directory, 'node_modules'))).isSymbolicLink(), true);
  assert.equal((await lstat(path.join(resources, 'runtime'))).isSymbolicLink(), true);
  assert.equal(await readFile(path.join(resource, 'binary'), 'utf8'), 'runtime');
});

test('runtime contract rejects omitted companions, missing required manifest entries and unsafe paths', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-runtime-contract-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const runtime = path.join(directory, 'runtime');
  const entries = {...runtimeDescriptor, rg: {path: 'codex-path/rg', companions: []}};
  const manifest: Record<string, {path: string; sha256: string; version: string}> = {};
  for (const [name, definition] of Object.entries(entries) as Array<[string, {path: string; companions: string[]}]>) {
    for (const filename of [definition.path, ...definition.companions]) {
      const target = path.join(runtime, filename);
      await mkdir(path.dirname(target), {recursive: true});
      await writeFile(target, 'binary', {mode: 0o755});
    }
    manifest[name] = {path: definition.path, sha256: createHash('sha256').update('binary').digest('hex'), version: '1.0.0'};
  }
  await writeFile(path.join(runtime, 'codex-package.json'), JSON.stringify({version: '1.0.0'}));
  const save = () => writeFile(path.join(runtime, 'manifest.json'), JSON.stringify(manifest));
  await save(); await verifyRuntime(directory);
  const dreamina = manifest.dreamina; delete manifest.dreamina; await save();
  await assert.rejects(verifyRuntime(directory), /dreamina/);
  manifest.dreamina = dreamina; manifest.evil = {...dreamina, path: '../outside'}; await save();
  await assert.rejects(verifyRuntime(directory), /evil/);
  delete manifest.evil; await save(); await rm(path.join(runtime, 'codex-path/rg'));
  await assert.rejects(verifyRuntime(directory), {code: 'ENOENT'});
});

test('different build modes cannot concurrently materialize the same shared packaging links', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-package-lock-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const {acquireProcessLock} = await contract;
  const release = await acquireProcessLock(path.join(directory, '.tmp/package.lock'));
  const {packageMac} = await packaging;
  try {
    await assert.rejects(packageMac({root: directory, configuration: {productName: 'Example'}, buildDirectory: 'dist-test', builder: () => {throw new Error('Builder must not run');}}), /另一进程/);
    await assert.rejects(lstat(path.join(directory, '.tmp/build-dist-test.lock')), {code: 'ENOENT'});
  } finally {await release();}
});

test('process locks publish complete owners, serialize stale reclamation and retain one winner', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-process-lock-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const filename = path.join(directory, 'build.lock');
  const moduleUrl = pathToFileURL(path.join(root, 'scripts/build-contract.mjs')).href;
  const source = `
    const {acquireProcessLock} = await import(process.argv[1]);
    let release;
    process.on('message', async message => {
      if (message === 'release') {if(release)await release();process.exit(0);}
      if (message === 'acquire') {
        try {release = await acquireProcessLock(process.argv[2]);process.send('acquired');}
        catch(error) {process.send('rejected');}
      }
    });
    process.send('ready');
  `;
  async function compete() {
    const children = Array.from({length: 6}, () => spawn(process.execPath, ['--input-type=module', '-e', source, moduleUrl, filename], {stdio: ['ignore', 'ignore', 'inherit', 'ipc']}));
    const next = (child: typeof children[number]) => new Promise<string>((resolve, reject) => {child.once('message', message => resolve(String(message))); child.once('error', reject);});
    await Promise.all(children.map(next));
    const results = children.map(next);
    children.forEach(child => child.send('acquire'));
    const values = await Promise.all(results);
    assert.equal(values.filter(value => value === 'acquired').length, 1);
    const owner = await readFile(filename, 'utf8');
    assert.match(owner, /^\d+\n[0-9a-f-]+\n$/);
    const exits = children.map(child => new Promise(resolve => child.once('exit', resolve)));
    children.forEach(child => child.send('release'));
    await Promise.all(exits);
    await assert.rejects(readFile(filename), {code: 'ENOENT'});
  }
  await compete();
  const dead = spawn(process.execPath, ['-e', '']);
  await new Promise(resolve => dead.once('exit', resolve));
  await writeFile(filename, `${dead.pid}\n`);
  await compete();
});

test('uninitialized lock owners stay protected and stale release cannot remove another owner', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-lock-owner-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const filename = path.join(directory, 'build.lock');
  const {acquireProcessLock} = await contract;
  for (const partialOwner of ['', '42']) {
    await writeFile(filename, partialOwner);
    await assert.rejects(acquireProcessLock(filename), /初始化/);
    assert.equal(await readFile(filename, 'utf8'), partialOwner);
  }
  await rm(filename);
  const release = await acquireProcessLock(filename);
  await writeFile(filename, `${process.pid}\nreplacement\n`);
  await release();
  assert.equal(await readFile(filename, 'utf8'), `${process.pid}\nreplacement\n`);
});
