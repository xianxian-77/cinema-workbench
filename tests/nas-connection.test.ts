import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createNasConnection, parseSmbServices} from '../src/main/core/nas-connection';
import {identifyExistingLibrary} from '../src/main/core/library';
import {normalizeSmbEndpoint, parseSmbMounts, type SmbMount} from '../src/main/core/nas-locations';

type Binding = {nasPath: string; nasId: string};
type Endpoint = {url: string; relativePath: string};

const mount = (directory: string, url?: string): SmbMount => ({name: path.basename(directory), path: directory, url});
const binding = (nasPath = '', nasId = '') => ({nasPath, nasId});

function fixture(initial = binding()) {
  let selected = initial;
  const saved: Binding[] = [];
  const endpoints = new Map<string, Endpoint>();
  const calls: string[] = [];
  const identities = new Map<string, string>();
  let notifications = 0;
  let mounts: SmbMount[] = [];
  let onMount: (url: string, signal?: AbortSignal) => Promise<void> = async () => {};
  let inspect = async (directory: string) => {
    const id = identities.get(directory);
    if (!id) throw new Error('test library unavailable');
    return {root: path.join(directory, '.skill-studio'), id};
  };
  const connection = createNasConnection({
    enabled: true,
    binding: () => selected,
    saveBinding(value) {selected = value; saved.push(value);},
    endpoint: id => endpoints.get(id),
    saveEndpoint: (id, value) => {endpoints.set(id, value);},
    changed() {notifications++;},
    closed: () => false,
  }, {
    mounts: async () => mounts,
    identify: directory => inspect(directory),
    browse: async () => ['其他团队的 SMB 服务器'],
    mount: async (url, signal) => {calls.push(url); await onMount(url, signal);},
  });
  return {connection, get selected() {return selected;}, saved, endpoints, calls, identities,
    mounts(value: SmbMount[]) {mounts = value;},
    inspect(fn: typeof inspect) {inspect = fn;},
    onMount(fn: typeof onMount) {onMount = fn;},
    select(value: Binding) {selected = value;},
    get notifications() {return notifications;}};
}

test('既有 SMB 共享源地址去掉认证信息，Bonjour 仅报告在场的服务器名称', () => {
  const mounted = parseSmbMounts('//private-user:private-password@TEAMNAS.local/Team%20Media on /Volumes/团队资料 (Team Media) (smbfs, nodev, nosuid, mounted by creator)');
  assert.deepEqual(mounted, [mount('/Volumes/团队资料 (Team Media)', 'smb://teamnas.local/Team%20Media')]);
  assert.equal(normalizeSmbEndpoint('smb://name:secret@server.local/share'), undefined);
  assert.equal(normalizeSmbEndpoint('smb://server.local/share/%2e%2e'), undefined);
  assert.equal(normalizeSmbEndpoint('https://server.local/share'), undefined);
  assert.equal(normalizeSmbEndpoint('smb://server.local/Team%0APrivate'), undefined);
  assert.deepEqual(parseSmbServices([
    'Timestamp A/R Flags if Domain Service Type Instance Name',
    '10:30:33.000 Add 2 4 local. _smb._tcp. 创作组 NAS',
    '10:30:33.000 Add 2 6 local. _smb._tcp. 创作组 NAS',
    '10:30:33.000 Rmv 0 4 local. _smb._tcp. 创作组 NAS',
    '10:30:33.000 Add 2 4 local. _smb._tcp. Removed',
    '10:30:33.000 Rmv 0 4 local. _smb._tcp. Removed',
    '10:30:33.000 Add 2 4 local. _http._tcp. HTTP only',
  ].join('\n')), ['创作组 NAS']);
});

test('首次启动只绑定唯一已存在的团队库，发现过程不初始化其他目录', async t => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nas-auto-bind-')));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  const team = path.join(directory, 'film'), unrelated = path.join(directory, 'unrelated'), malformed = path.join(directory, 'malformed');
  const root = (target: string) => path.join(target, '.skill-studio');
  await Promise.all([fs.mkdir(root(team), {recursive: true}), fs.mkdir(root(malformed), {recursive: true}), fs.mkdir(unrelated)]);
  await fs.writeFile(path.join(root(team), 'library.json'), JSON.stringify({schema: 1, id: 'film-team'}));
  await fs.writeFile(path.join(root(malformed), 'library.json'), 'broken-marker');
  const state = fixture();
  state.mounts([mount(team, 'smb://nas.local/film'), mount(unrelated), mount(malformed)]);
  state.inspect(identifyExistingLibrary);
  assert.equal((await state.connection.reconnect()).state, 'connected');
  assert.deepEqual(state.saved, [binding(team, 'film-team')]);
  assert.deepEqual(state.endpoints.get('film-team'), {url: 'smb://nas.local/film', relativePath: ''});
  assert.deepEqual(await fs.readdir(unrelated), []);
  assert.deepEqual(await fs.readdir(root(team)), ['library.json']);
  assert.equal(await fs.readFile(path.join(root(malformed), 'library.json'), 'utf8'), 'broken-marker');
  const notificationCount = state.notifications;
  await state.connection.reconnect();
  assert.equal(state.notifications, notificationCount, '定期核认同一挂载时不用重复刷新');
});

test('首次发现多套库保留选择，Bonjour 服务器不会被自动挂载', async () => {
  const confirmed = fixture();
  confirmed.mounts([mount('/Volumes/one'), mount('/Volumes/two')]);
  confirmed.identities.set('/Volumes/one', 'first-team');
  confirmed.identities.set('/Volumes/two', 'second-team');
  assert.equal((await confirmed.connection.reconnect()).state, 'multiple');
  assert.deepEqual(confirmed.saved, []);
  assert.deepEqual(confirmed.calls, []);

  const unknown = fixture();
  const status = await unknown.connection.reconnect();
  assert.equal(status.state, 'offline');
  assert.deepEqual(status.servers, ['其他团队的 SMB 服务器']);
  assert.deepEqual(unknown.calls, []);
});

test('NAS 已挂载但路径改名或需要系统重挂载时，按原库身份恢复，不使用同名的其他库', async () => {
  const before = '/Volumes/原挂载/团队资料', after = '/Volumes/自动挂载-1/团队资料';
  const state = fixture(binding(before, 'original-team'));
  const remembered = 'smb://my-nas.local/team-share';
  state.endpoints.set('original-team', {url: remembered, relativePath: '团队资料'});
  state.mounts([mount('/Volumes/原挂载', 'smb://other-nas.local/other')]);
  state.identities.set(before, 'unrelated-team');
  state.onMount(async url => {
    assert.equal(url, remembered);
    state.mounts([mount('/Volumes/自动挂载-1', remembered)]);
    state.identities.set(after, 'original-team');
  });
  assert.equal((await state.connection.reconnect()).state, 'connected');
  assert.deepEqual(state.calls, [remembered]);
  assert.deepEqual(state.saved, [binding(after, 'original-team')]);

  const existing = fixture(binding(before, 'original-team'));
  existing.mounts([mount('/Volumes/自动挂载-1', remembered)]);
  existing.identities.set(after, 'original-team');
  assert.equal((await existing.connection.reconnect()).state, 'connected');
  assert.deepEqual(existing.calls, []);
  assert.deepEqual(existing.saved, [binding(after, 'original-team')]);
});

test('自动重连进行中手动切换队列绑定，旧尝试不能覆盖新设置', async () => {
  const original = binding('/Volumes/original', 'original-team'), selected = binding('/Volumes/selected', 'selected-team');
  const state = fixture(original);
  state.endpoints.set(original.nasId, {url: 'smb://a.local/share', relativePath: ''});
  let enter!: () => void;
  const started = new Promise<void>(resolve => {enter = resolve;});
  state.onMount(async (_url, signal) => {
    enter();
    await new Promise<void>(resolve => {
      signal!.addEventListener('abort', () => resolve(), {once: true});
    });
  });
  const background = state.connection.reconnect();
  await started;
  await state.connection.connectManually(async () => {
    state.select(selected);
    state.mounts([mount(selected.nasPath, 'smb://b.local/share')]);
    return {passed: true};
  });
  await background;
  assert.deepEqual(state.selected, selected);
  assert.deepEqual(state.saved, []);
  assert.equal(state.connection.get().state, 'connected');
  assert.equal(state.endpoints.get(selected.nasId)?.url, 'smb://b.local/share');
});
