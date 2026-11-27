import {createHash} from 'node:crypto';
import {access, chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {createRuntimeProvisioner} from '../src/main/runtime-provisioner';
import {dependencyStatuses, runtimePaths, type RuntimeTool} from '../src/main/runtime';
import descriptor from '../src/shared/runtime-descriptor.json';

// These installer fixtures are POSIX shell scripts with Unix permission bits.
const posixTest = process.platform === 'win32' ? test.skip : test;

async function write(root: string, relative: string, value: string, mode = 0o600) {
  const filename = path.join(root, relative);
  await mkdir(path.dirname(filename), {recursive: true});
  await writeFile(filename, value, {mode});
  return filename;
}

async function tool(directory: string, name: RuntimeTool, mode = 0o700) {
  for (const companion of descriptor[name].companions) await write(directory, companion, '{}', companion === 'codex-path/rg' ? 0o700 : 0o600);
  return write(directory, descriptor[name].path, `#!/bin/sh\nprintf '%s\\n' '${name} fixture'\n`, mode);
}

async function fixture(t: TestContext, excluded: RuntimeTool[] = []) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'studio-runtime-provision-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const resources = path.join(directory, 'resources'), data = path.join(directory, 'user-data');
  const runtime = path.join(resources, 'runtime');
  for (const name of Object.keys(descriptor) as RuntimeTool[]) if (!excluded.includes(name)) await tool(runtime, name);
  return {resources, data, runtime};
}

posixTest('完整随包运行环境直接使用，既不写缓存也不运行安装器', async t => {
  const {resources, data} = await fixture(t);
  const provisioning = await createRuntimeProvisioner(resources, data, {automatic: true, install: async () => assert.fail('不应安装完整工具')});
  assert.deepEqual(provisioning.paths, runtimePaths(resources));
  await provisioning.start();
  assert.ok((await provisioning.statuses()).every(status => status.ready));
  await assert.rejects(access(data), {code: 'ENOENT'});
});

posixTest('缺失运行环境在后台检查同组工具，失败不发布，重试及重启复用稳定私有路径', async t => {
  const {resources, data} = await fixture(t, ['ytdlp']);
  let attempts = 0;
  let started = () => {};
  let resume = () => {};
  const began = new Promise<void>(resolve => { started = resolve; });
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  const provisioning = await createRuntimeProvisioner(resources, data, {automatic: true, install: async (group, {destination}) => {
    assert.equal(group, 'python');
    attempts++;
    await tool(destination, 'python');
    if (attempts === 1) {
      started();
      await waiting;
      throw Error('测试下载中断');
    }
    await tool(destination, 'ytdlp');
  }});
  const selected = provisioning.paths.python;
  assert.ok(selected.startsWith(data + path.sep));
  assert.equal(provisioning.paths.codex, runtimePaths(resources).codex);
  const installing = provisioning.start();
  assert.strictEqual(provisioning.start(), installing);
  await began;
  const status = (name: RuntimeTool) => provisioning.statuses().then(rows => rows.find(row => row.name === name));
  assert.equal((await status('python'))?.state, 'installing');
  await assert.rejects(access(selected), {code: 'ENOENT'});
  resume();
  await installing;
  assert.equal((await status('ytdlp'))?.state, 'failed');
  assert.match((await status('ytdlp'))?.detail || '', /测试下载中断/);
  assert.equal((await status('ffmpeg'))?.ready, true);
  await provisioning.refresh();
  await provisioning.start();
  assert.equal(attempts, 2);
  assert.equal((await status('python'))?.ready, true);
  assert.equal((await status('ytdlp'))?.ready, true);
  const restarted = await createRuntimeProvisioner(resources, data, {automatic: true, install: async () => assert.fail('重启后应复用已安装文件')});
  assert.equal(restarted.paths.python, selected);
  await restarted.start();
  assert.equal((await restarted.statuses()).find(row => row.name === 'ytdlp')?.ready, true);
});

posixTest('按随包清单校验并修复缺少执行权限的二进制，源应用目录保持只读输入', async t => {
  const {resources, data, runtime} = await fixture(t);
  const bundled = runtimePaths(resources);
  await chmod(bundled.ffmpeg, 0o600);
  const manifest = {} as Record<string, {path: string;sha256: string}>;
  for (const name of ['ffmpeg', 'ffprobe'] as const) {
    manifest[name] = {path: descriptor[name].path, sha256: createHash('sha256').update(await readFile(bundled[name])).digest('hex')};
  }
  await write(runtime, 'manifest.json', JSON.stringify(manifest));
  const provisioning = await createRuntimeProvisioner(resources, data, {automatic: true});
  await provisioning.start();
  assert.equal((await provisioning.statuses()).find(row => row.name === 'ffmpeg')?.ready, true);
  assert.deepEqual(await readFile(provisioning.paths.ffmpeg), await readFile(bundled.ffmpeg));
  assert.equal((await stat(bundled.ffmpeg)).mode & 0o777, 0o600);
  assert.equal((await stat(provisioning.paths.ffmpeg)).mode & 0o777, 0o700);
});

posixTest('文件存在但版本检查失败时也修复，私有缓存失效可在重启后替换', async t => {
  const {resources, data} = await fixture(t);
  const bundled = runtimePaths(resources);
  const broken = '#!/bin/sh\nexit 1\n';
  await writeFile(bundled.dreaminaCanvas, broken);
  let attempts = 0;
  const options: Parameters<typeof createRuntimeProvisioner>[2] = {automatic: true, install: async (group, {destination}) => {
    assert.equal(group, 'dreaminaCanvas');
    attempts++;
    await tool(destination, 'dreaminaCanvas');
  }};
  const first = await createRuntimeProvisioner(resources, data, options);
  const selected = first.paths.dreaminaCanvas;
  assert.notEqual(selected, bundled.dreaminaCanvas);
  await first.start();
  assert.equal((await first.statuses()).find(row => row.name === 'dreaminaCanvas')?.ready, true);
  await writeFile(selected, broken);
  const second = await createRuntimeProvisioner(resources, data, options);
  assert.equal(second.paths.dreaminaCanvas, selected);
  await second.start();
  assert.equal(attempts, 2);
  assert.equal((await second.statuses()).find(row => row.name === 'dreaminaCanvas')?.ready, true);
  assert.equal(await readFile(bundled.dreaminaCanvas, 'utf8'), broken);
});

posixTest('隔离启动只报告缺失，后台安装不触碰测试配置的数据目录', async t => {
  const {resources, data} = await fixture(t, ['codex']);
  const provisioning = await createRuntimeProvisioner(resources, data, {automatic: false, install: async () => assert.fail('隔离启动不应安装工具')});
  await provisioning.start();
  assert.deepEqual(provisioning.paths, runtimePaths(resources));
  assert.equal((await provisioning.refresh()).find(row => row.name === 'codex')?.ready, false);
  await assert.rejects(access(data), {code: 'ENOENT'});
});

test('Windows resolves native project tools and skips the Mac recovery installer', {skip: process.platform !== 'win32'}, async t => {
  const project = await mkdtemp(path.join(os.tmpdir(), 'studio-win-runtime-'));
  t.after(() => rm(project, {recursive: true, force: true}));
  const resources = path.join(project, 'resources');
  const data = path.join(project, 'user-data');
  const python = await write(project, '.venv/Scripts/python.exe', '');
  const ytdlp = await write(project, '.venv/Scripts/yt-dlp.exe', '');
  const ffmpeg = await write(project, 'node_modules/ffmpeg-static/ffmpeg.exe', '');
  const ffprobe = await write(project, `node_modules/ffprobe-static/bin/win32/${process.arch}/ffprobe.exe`, '');
  const provisioner = await createRuntimeProvisioner(resources, data, {automatic: true, install: async () => assert.fail('unexpected macOS installation')});
  assert.equal(provisioner.paths.python, python);
  assert.equal(provisioner.paths.ytdlp, ytdlp);
  assert.equal(provisioner.paths.ffmpeg, ffmpeg);
  assert.equal(provisioner.paths.ffprobe, ffprobe);
  const bundled = await write(resources, 'runtime/bin/ffmpeg.exe', '');
  assert.equal(runtimePaths(resources).ffmpeg, bundled);
  await provisioner.start();
  await assert.rejects(access(data), {code: 'ENOENT'});
  const [native] = await dependencyStatuses({codex: process.execPath});
  assert.equal(native.ready, true, native.detail);
});
