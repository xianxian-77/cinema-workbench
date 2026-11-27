import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod, cp, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const copyModule = import(pathToFileURL(path.join(repository, 'scripts/portable-copy.mjs')).href);
const auditModule = import(pathToFileURL(path.join(repository, 'scripts/test-package-resources.mjs')).href);
const execute = promisify(execFile);

test('portable copy keeps framework files single, rewrites absolute internal links and materializes outside inputs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-portable-copy-'));
  try {
    const source = path.join(root, 'source'), output = path.join(root, 'output');
    await mkdir(path.join(source, 'Framework/Versions/A'), {recursive:true});
    await writeFile(path.join(source, 'Framework/Versions/A/binary'), 'framework');
    await chmod(path.join(source, 'Framework/Versions/A/binary'), 0o755);
    await symlink('A', path.join(source, 'Framework/Versions/Current'));
    await symlink('Versions/Current/binary', path.join(source, 'Framework/binary'));
    await symlink(path.join(source, 'Framework/Versions/A/binary'), path.join(source, 'absolute'));
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'resource'), 'external resource');
    await symlink(path.join(outside, 'resource'), path.join(outside, 'internal'));
    await symlink(outside, path.join(source, 'borrowed'));
    const {copyPortableTree} = await copyModule;
    const {assertPortableTree} = await auditModule;
    await copyPortableTree(source, output);
    await assertPortableTree(output);
    assert.equal((await lstat(path.join(output, 'Framework/binary'))).isSymbolicLink(), true);
    assert.equal(await readlink(path.join(output, 'absolute')), 'Framework/Versions/A/binary');
    assert.equal((await lstat(path.join(output, 'borrowed'))).isSymbolicLink(), false);
    assert.equal((await lstat(path.join(output, 'Framework/Versions/A/binary'))).mode & 0o777, 0o755);
    await rm(source, {recursive:true});
    await rm(outside, {recursive:true});
    const moved = path.join(root, 'moved');
    await rename(output, moved);
    await assertPortableTree(moved);
    assert.equal(await readFile(path.join(moved, 'Framework/binary'), 'utf8'), 'framework');
    assert.equal(await readFile(path.join(moved, 'borrowed/internal'), 'utf8'), 'external resource');
  } finally {await rm(root, {recursive:true, force:true});}
});

test('portable copy rejects cyclic external directory links instead of following them indefinitely', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-portable-cycle-'));
  try {
    const source = path.join(root, 'source'), outside = path.join(root, 'outside');
    await mkdir(source); await mkdir(outside);
    await symlink(outside, path.join(source, 'outside'));
    await symlink(source, path.join(outside, 'return'));
    const {copyPortableTree} = await copyModule;
    await assert.rejects(copyPortableTree(source, path.join(root, 'output')), /循环外部符号链接/);
    assert.equal((await lstat(path.join(source, 'outside'))).isSymbolicLink(), true);
  } finally {await rm(root, {recursive:true, force:true});}
});

test('framework audit rejects expanded links even when the bundle passes the outside-link audit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-framework-audit-'));
  try {
    const dist = path.join(root, 'dist'), bundle = path.join(root, 'Bundle.app');
    const framework = path.join('Contents/Frameworks/Electron Framework.framework');
    const source = path.join(dist, 'Electron.app', framework);
    await mkdir(path.join(source, 'Versions/A'), {recursive:true});
    await writeFile(path.join(source, 'Versions/A/binary'), 'framework');
    await symlink('A', path.join(source, 'Versions/Current'));
    await cp(path.join(dist, 'Electron.app'), bundle, {recursive:true, dereference:true});
    const {assertPortableTree} = await auditModule;
    const {assertElectronFrameworkLinks} = await copyModule;
    await assertPortableTree(bundle);
    await assert.rejects(assertElectronFrameworkLinks(dist, bundle), /链接被展开/);
    await rm(path.join(source, 'Versions/Current'));
    await cp(path.join(source, 'Versions/A'), path.join(source, 'Versions/Current'), {recursive:true});
    await assert.rejects(assertElectronFrameworkLinks(dist, bundle), /暂存目录已展开/);
  } finally {await rm(root, {recursive:true, force:true});}
});

test('the packaged SDK can execute the explicit runtime without an npm platform binary or CLI package', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-sdk-override-'));
  try {
    const source = path.join(repository, 'node_modules/@openai/codex-sdk');
    const sdk = path.join(root, 'sdk');
    await cp(source, sdk, {recursive:true});
    const executable = path.join(root, 'runtime-codex');
    await writeFile(executable, `#!${process.execPath}\nprocess.stdin.resume(); process.stdin.on('end', () => { for (const item of [{type:'thread.started',thread_id:'isolated-fixture'}, {type:'item.completed',item:{type:'agent_message',text:'runtime override used'}}, {type:'turn.completed',usage:{input_tokens:1,output_tokens:1,cached_input_tokens:0}}]) process.stdout.write(JSON.stringify(item)+'\\n'); });\n`);
    await chmod(executable, 0o755);
    const {Codex} = await import(pathToFileURL(path.join(sdk, 'dist/index.js')).href);
    const codex = new Codex({codexPathOverride:executable});
    const result = await codex.startThread({workingDirectory:root, skipGitRepoCheck:true}).run('fixture', {signal:AbortSignal.timeout(10000)});
    assert.equal(result.finalResponse, 'runtime override used');
  } finally {await rm(root, {recursive:true, force:true});}
});

test('media build dependencies remain available to tests but are excluded from production dependencies in the lockfile', async () => {
  const metadata = JSON.parse(await readFile(path.join(repository, 'package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(path.join(repository, 'package-lock.json'), 'utf8'));
  for (const name of ['ffmpeg-static', 'ffprobe-static', '@ffprobe-installer/darwin-arm64']) {
    assert.equal(metadata.dependencies[name], undefined);
    assert.ok(metadata.devDependencies[name]);
    assert.equal(lock.packages[''].devDependencies[name], metadata.devDependencies[name]);
    assert.equal(lock.packages[`node_modules/${name}`].dev, true);
  }
});

test('real package wrapper preserves framework links through a symlinked node_modules and final electron-builder output', {skip:process.platform !== 'darwin' || process.env.STUDIO_TEST_REAL_PACKAGE !== '1', timeout:240000}, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'studio-real-package-'));
  try {
    const project = path.join(root, 'project'), donor = path.join(root, 'donor');
    await mkdir(path.join(project, 'scripts'), {recursive:true});
    await mkdir(path.join(project, 'resources'));
    await mkdir(path.join(project, 'dist'));
    await mkdir(path.join(donor, '.bin'), {recursive:true});
    for (const name of ['package-macos.mjs', 'package-orchestrator.mjs', 'build-contract.mjs', 'portable-copy.mjs', 'test-package-resources.mjs']) {
      await cp(path.join(repository, 'scripts', name), path.join(project, 'scripts', name));
    }
    await cp(path.join(repository, 'node_modules/electron'), path.join(donor, 'electron'), {recursive:true, dereference:false, verbatimSymlinks:true});
    await symlink(await realpath(path.join(repository, 'node_modules/.bin/electron-builder')), path.join(donor, '.bin/electron-builder'));
    await mkdir(path.join(donor, 'sharp'));
    await writeFile(path.join(donor, 'sharp/package.json'), JSON.stringify({name:'sharp', version:'0.0.0', main:'index.js'}));
    await writeFile(path.join(donor, 'sharp/index.js'), 'module.exports = {};');
    await symlink(donor, path.join(project, 'node_modules'));
    const electron = JSON.parse(await readFile(path.join(donor, 'electron/package.json'), 'utf8'));
    await writeFile(path.join(project, 'package.json'), JSON.stringify({
      name:'studio-framework-fixture', version:'0.0.0', main:'dist/main.cjs', dependencies:{sharp:'0.0.0'},
      build:{appId:'studio.framework.fixture', productName:'源筑映画', electronVersion:electron.version, npmRebuild:false, files:['dist/**', 'package.json'], directories:{output:'release'}, mac:{target:['dir'], identity:null}},
    }));
    await writeFile(path.join(project, 'dist/main.cjs'), 'console.log("framework fixture");');
    await execute(process.execPath, [path.join(project, 'scripts/package-macos.mjs')], {cwd:project, timeout:180000, maxBuffer:5*1024*1024, env:{...process.env, CSC_IDENTITY_AUTO_DISCOVERY:'false'}});
    assert.equal((await lstat(path.join(project, 'node_modules'))).isSymbolicLink(), true);
    const bundle = path.join(project, 'release/mac-arm64/源筑映画.app');
    const framework = path.join(bundle, 'Contents/Frameworks/Electron Framework.framework');
    for (const name of ['Versions/Current', 'Electron Framework', 'Helpers', 'Libraries', 'Resources']) {
      assert.equal((await lstat(path.join(framework, name))).isSymbolicLink(), true, name);
    }
    const {stdout:size} = await execute('/usr/bin/du', ['-sk', framework]);
    assert.ok(Number(size.split(/\s+/)[0]) < 400*1024, size);
    await rename(donor, path.join(root, 'donor-unavailable'));
    const moved = path.join(root, 'Relocated.app');
    await rename(bundle, moved);
    const {assertPortableTree} = await auditModule;
    await assertPortableTree(moved);
    const {stdout} = await execute(path.join(moved, 'Contents/MacOS/源筑映画'), ['-e', 'console.log("relocated framework executed")'], {env:{...process.env, ELECTRON_RUN_AS_NODE:'1'}});
    assert.match(stdout, /relocated framework executed/);
    console.log(`Final electron-builder framework: ${size.trim()}; five required paths remain symlinks; relocated app executes without donor`);
  } finally {await rm(root, {recursive:true, force:true});}
});
