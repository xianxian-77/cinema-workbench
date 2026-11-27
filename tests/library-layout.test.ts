import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Library} from '../src/main/core/library';
import {createCore} from '../src/main/core/index';
import {DESKTOP_BLOCKER_CODES} from '../src/shared/desktop-blocker-codes';
import type {LibraryOverview, Settings, StudioEvent} from '../src/shared/types';

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-studio-library-'));
  const nas = path.join(directory, 'nas');
  await fs.mkdir(nas);
  let settings: Settings = {
    author: '', workspacePath: directory,
    provider: {baseUrl: '', model: '', hasKey: false},
    nasPath: '', nasId: '', movieSearchUrl: '', keyStorage: 'none',
  };
  const library = new Library({settings: () => settings, saveSettings: value => {settings = value;}, secret: async () => undefined});
  return {
    directory, nas, root: path.join(nas, '.skill-studio'), library,
    settings: () => settings,
    patchSettings: (patch: Partial<Settings>) => {settings = {...settings, ...patch};},
    cleanup: () => fs.rm(directory, {recursive: true, force: true}),
  };
}

test('NAS 总览只读，连接测试不隐式建立三库，手动初始化幂等并保留内容', async () => {
  const state = await fixture();
  try {
    const before = await state.library.overview();
    assert.equal(before.connected, false);
    assert.equal(before.root, '');
    assert.deepEqual(await fs.readdir(state.nas), []);
    await assert.rejects(state.library.initialize(), /选择 NAS/);

    assert.equal((await state.library.test(state.nas)).passed, true);
    const identity = await fs.readFile(path.join(state.root, 'library.json'), 'utf8');
    const connected = await state.library.overview();
    assert.equal(connected.connected, true);
    assert.equal(connected.initialized, false);
    assert.deepEqual(connected.folders.map(folder => [folder.kind, folder.exists]), [['projects', false], ['assets', false], ['skills', false]]);
    assert.deepEqual(await fs.readdir(state.root), ['library.json']);

    await fs.mkdir(path.join(state.root, 'skills'));
    await fs.writeFile(path.join(state.root, 'skills', 'keep.txt'), 'existing skill content');
    const results = await Promise.all([state.library.initialize(), state.library.initialize()]);
    assert.ok(results.every(result => result.connected && result.initialized && result.libraryId === state.settings().nasId));
    assert.deepEqual((await fs.readdir(state.root)).sort(), ['assets', 'library.json', 'projects', 'skills']);
    assert.equal(await fs.readFile(path.join(state.root, 'library.json'), 'utf8'), identity);
    assert.equal(await fs.readFile(path.join(state.root, 'skills', 'keep.txt'), 'utf8'), 'existing skill content');
    assert.deepEqual(await fs.readdir(path.join(state.root, 'projects')), []);
    assert.deepEqual(await fs.readdir(path.join(state.root, 'assets')), []);
    assert.equal((await state.library.initialize()).initialized, true);
  } finally {await state.cleanup();}
});

test('NAS 断线、缺失库标识和库标识冲突都不能建立本地替代目录', async () => {
  const state = await fixture();
  try {
    assert.equal((await state.library.test(state.nas)).passed, true);
    const identity = path.join(state.root, 'library.json');
    await fs.rename(identity, path.join(state.root, 'identity-backup.json'));
    const missingIdentity = await state.library.overview();
    assert.equal(missingIdentity.connected, false);
    assert.equal(missingIdentity.blockerCode, DESKTOP_BLOCKER_CODES.nasLibrary);
    await assert.rejects(state.library.root(), {code: DESKTOP_BLOCKER_CODES.nasLibrary, message: /不存在或已断开/});
    await assert.rejects(state.library.initialize(), {code: DESKTOP_BLOCKER_CODES.nasLibrary});
    assert.deepEqual(await fs.readdir(state.root), ['identity-backup.json']);

    await fs.rename(path.join(state.root, 'identity-backup.json'), identity);
    if (process.getuid?.() !== 0) {
      await fs.chmod(identity, 0);
      try {
        await assert.rejects(state.library.root(), {code: DESKTOP_BLOCKER_CODES.nasLibrary, message: /访问权限/});
      } finally {await fs.chmod(identity, 0o600);}
    }
    state.patchSettings({nasId: 'different-library'});
    assert.match((await state.library.overview()).detail, /标识不匹配/);
    await assert.rejects(state.library.initialize(), /标识不匹配/);
    assert.deepEqual(await fs.readdir(state.root), ['library.json']);

    await fs.rename(state.nas, path.join(state.directory, 'disconnected'));
    const disconnected = await state.library.overview();
    assert.equal(disconnected.connected, false);
    assert.match(disconnected.detail, /不存在|断开/);
    await assert.rejects(state.library.initialize(), {code: DESKTOP_BLOCKER_CODES.nasLibrary});
    await assert.rejects(fs.stat(state.nas), {code: 'ENOENT'});
  } finally {await state.cleanup();}
});

test('NAS 初始化拒绝根、库身份和三库子目录的符号链接以及文件冲突', async () => {
  const state = await fixture();
  try {
    const outside = path.join(state.directory, 'outside');
    await fs.mkdir(outside);
    await fs.symlink(outside, state.root);
    assert.equal((await state.library.test(state.nas)).passed, false);
    assert.equal((await state.library.overview()).connected, false);
    assert.deepEqual(await fs.readdir(outside), []);
    await fs.unlink(state.root);

    assert.equal((await state.library.test(state.nas)).passed, true);
    const identity = path.join(state.root, 'library.json');
    const storedIdentity = await fs.readFile(identity);
    await fs.writeFile(path.join(outside, 'library.json'), storedIdentity);
    await fs.unlink(identity);
    await fs.symlink(path.join(outside, 'library.json'), identity);
    assert.match((await state.library.overview()).detail, /符号链接/);
    await assert.rejects(state.library.initialize(), /符号链接/);
    await fs.unlink(identity);
    await fs.writeFile(identity, storedIdentity);

    for (const kind of ['projects', 'assets', 'skills']) {
      const folder = path.join(state.root, kind);
      await fs.symlink(outside, folder);
      assert.equal((await state.library.overview()).connected, false);
      await assert.rejects(state.library.initialize(), /符号链接/);
      assert.deepEqual((await fs.readdir(state.root)).sort(), [kind, 'library.json'].sort());
      await fs.unlink(folder);
    }
    assert.deepEqual(await fs.readdir(outside), ['library.json']);
    await fs.writeFile(path.join(state.root, 'assets'), 'do not overwrite');
    assert.equal((await state.library.overview()).initialized, false);
    await assert.rejects(state.library.initialize(), /安全文件夹/);
    assert.equal(await fs.readFile(path.join(state.root, 'assets'), 'utf8'), 'do not overwrite');
    await assert.rejects(fs.stat(path.join(state.root, 'projects')), {code: 'ENOENT'});
  } finally {await state.cleanup();}
});

test('NAS 总览拒绝被改为符号链接的已关联共享根', async () => {
  const state = await fixture();
  try {
    assert.equal((await state.library.test(state.nas)).passed, true);
    const moved = path.join(state.directory, 'moved-nas');
    await fs.rename(state.nas, moved);
    await fs.symlink(moved, state.nas);
    assert.match((await state.library.overview()).detail, /符号链接/);
    await assert.rejects(state.library.initialize(), /符号链接/);
    assert.deepEqual(await fs.readdir(path.join(moved, '.skill-studio')), ['library.json']);
  } finally {await state.cleanup();}
});

test('NAS 已关联路径的上级被重定向后拒绝写入新位置', async () => {
  const state = await fixture();
  try {
    const parent = path.join(state.directory, 'parent');
    const selected = path.join(parent, 'nas');
    await fs.mkdir(selected, {recursive: true});
    assert.equal((await state.library.test(selected)).passed, true);
    const moved = path.join(state.directory, 'moved-parent');
    await fs.rename(parent, moved);
    await fs.symlink(moved, parent);
    assert.match((await state.library.overview()).detail, /重定向/);
    await assert.rejects(state.library.initialize(), /重定向/);
    assert.deepEqual(await fs.readdir(path.join(moved, 'nas', '.skill-studio')), ['library.json']);
  } finally {await state.cleanup();}
});

test('三库接口经核心分派可用，仅初始化成功后发出团队库更新事件', async () => {
  const state = await fixture();
  const events: StudioEvent[] = [];
  const core = await createCore({
    dataDir: path.join(state.directory, 'data'), resourcesDir: state.directory,
    runtime: {codex: '', python: '', ffmpeg: '', ffprobe: '', ytdlp: ''},
    secrets: {get: async () => undefined, set: async () => 'session'},
    emit: event => events.push(event), prepareSources: async () => [],
  });
  try {
    assert.equal((await core.call('library.overview') as LibraryOverview).connected, false);
    await core.call('library.test', {path: state.nas});
    assert.equal((await core.call('library.overview') as LibraryOverview).initialized, false);
    assert.equal(events.length, 0);
    assert.equal((await core.call('library.initialize') as LibraryOverview).initialized, true);
    assert.deepEqual(events, [{type: 'library'}]);
  } finally {core.close(); await state.cleanup();}
});
