import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import type {NasConnectionStatus, Settings} from '../../shared/types';
import {identifyExistingLibrary} from './library';
import {listSmbMounts, normalizeSmbEndpoint, type SmbMount} from './nas-locations';

const execute = promisify(execFile);
type Binding = Pick<Settings, 'nasId' | 'nasPath'>;
interface Endpoint {url: string; relativePath: string;}
interface Configuration {
  enabled: boolean;
  binding(): Binding;
  saveBinding(binding: Binding): void;
  endpoint(id: string): Endpoint | undefined;
  saveEndpoint(id: string, endpoint: Endpoint): void;
  changed(): void;
  closed(): boolean;
}

export function parseSmbServices(output: string): string[] {
  const services = new Map<string, string>();
  for (const line of output.split('\n')) {
    const match = line.match(/^\S+\s+(Add|Rmv)\s+\d+\s+(\d+)\s+local\.\s+_smb\._tcp\.\s+(.+)$/);
    if (!match) continue;
    const [, action, adapter, title] = match;
    const name = title.trim();
    if (!name || name.length > 255 || /[\x00-\x1f\x7f]/.test(name)) continue;
    const key = JSON.stringify([adapter, name]);
    if (action === 'Add') services.set(key, name);
    else services.delete(key);
  }
  return [...new Set(services.values())].sort().slice(0, 20);
}

async function browseSmbServices(signal?: AbortSignal): Promise<string[]> {
  if (process.platform !== 'darwin') return [];
  try {
    const {stdout} = await execute('/usr/bin/dns-sd', ['-B', '_smb._tcp', 'local.'], {timeout: 2500, maxBuffer: 64 * 1024, signal});
    return parseSmbServices(stdout);
  } catch (error) {
    const stdout = (error as {stdout?: string}).stdout;
    return typeof stdout === 'string' ? parseSmbServices(stdout) : [];
  }
}

// Use the macOS network-volume service and its saved authentication, with UI disabled.
const NETFS_MOUNT = `
ObjC.import('Foundation');
ObjC.import('NetFS');
function run(argv) {
  const options = $({UIOption: 'NoUI'});
  const mounted = Ref();
  return $.NetFSMountURLSync($.NSURL.URLWithString(argv[0]), null, null, null, options, options, mounted);
}`;

async function mountSmb(url: string, signal?: AbortSignal): Promise<void> {
  if (process.platform !== 'darwin') return;
  await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', NETFS_MOUNT, url], {timeout: 9000, maxBuffer: 4096, signal});
}

const discovery = {mounts: listSmbMounts, identify: identifyExistingLibrary, browse: browseSmbServices, mount: mountSmb};
const emptyStatus: NasConnectionStatus = {state: 'idle', detail: '等待自动查找团队 NAS。'};

function containingMount(directory: string, mounts: SmbMount[]): SmbMount | undefined {
  return mounts.find(mount => directory === mount.path || directory.startsWith(mount.path + path.sep));
}

function configuredSubfolder(directory: string) {
  const parts = path.normalize(directory).split(path.sep);
  return parts[1] === 'Volumes' ? parts.slice(3).join(path.sep) : '';
}

function validSubfolder(directory: unknown): directory is string {
  return typeof directory === 'string' && !path.isAbsolute(directory) && !directory.split(path.sep).includes('..');
}

export function createNasConnection(configuration: Configuration, operations = discovery) {
  let current = emptyStatus;
  let inFlight: Promise<NasConnectionStatus> | undefined;
  let controller: AbortController | undefined;
  let generation = 0;
  let manual = 0;
  let lastMount: {url: string; at: number} | undefined;

  function update(next: NasConnectionStatus, changedBinding = false) {
    if (changedBinding || current.state !== next.state || current.detail !== next.detail || JSON.stringify(current.servers) !== JSON.stringify(next.servers)) {
      current = next;
      configuration.changed();
    }
    return current;
  }

  function remember(binding: Binding, mounts: SmbMount[]) {
    const mount = containingMount(binding.nasPath, mounts);
    if (!mount?.url || !binding.nasId || configuration.closed()) return;
    const endpoint = {url: mount.url, relativePath: path.relative(mount.path, binding.nasPath)};
    const prior = configuration.endpoint(binding.nasId);
    if (prior?.url !== endpoint.url || prior.relativePath !== endpoint.relativePath) configuration.saveEndpoint(binding.nasId, endpoint);
  }

  async function findBinding(binding: Binding, mounts: SmbMount[], endpoint?: Endpoint) {
    async function verified(directory: string): Promise<Binding | undefined> {
      const found = await operations.identify(directory).catch(() => undefined);
      if (found && (!binding.nasId || found.id === binding.nasId)) return {nasPath: directory, nasId: found.id};
    }
    const {nasPath, nasId} = binding;
    if (path.isAbsolute(nasPath) && (!nasPath.startsWith('/Volumes/') || containingMount(nasPath, mounts))) {
      const selected = await verified(nasPath);
      if (selected) return [selected];
    }
    // An explicitly selected path with no accepted library ID cannot be used to infer another team.
    if (nasPath && !nasId) return [];
    const subfolder = configuredSubfolder(nasPath);
    const directories = [...new Set(mounts.flatMap(mount => {
      const nested = endpoint && mount.url === endpoint.url && validSubfolder(endpoint.relativePath) ? endpoint.relativePath : subfolder;
      return [path.join(mount.path, nested), mount.path];
    }))];
    const matches = await Promise.all(directories.map(verified));
    return matches.filter((match): match is Binding => Boolean(match));
  }

  async function run(explicit: boolean, signal: AbortSignal) {
    const token = generation;
    const binding = configuration.binding();
    const active = () => {
      if (configuration.closed() || signal.aborted || token !== generation) return false;
      const latest = configuration.binding();
      return latest.nasId === binding.nasId && latest.nasPath === binding.nasPath;
    };
    if (current.state === 'idle' || explicit) update({state: 'searching', detail: '正在查找团队 NAS…'});
    let mounts = await operations.mounts().catch(() => []);
    if (!active()) return current;
    const savedEndpoint = binding.nasId ? configuration.endpoint(binding.nasId) : undefined;
    const endpoint = savedEndpoint && normalizeSmbEndpoint(savedEndpoint.url);
    const known = savedEndpoint && endpoint ? {...savedEndpoint, url: endpoint} : undefined;
    let found = await findBinding(binding, mounts, known);
    if (!active()) return current;
    if (!found.length && endpoint && !mounts.some(mount => mount.url === endpoint)
      && (explicit || lastMount?.url !== endpoint || Date.now() - lastMount.at > 60_000)) {
      lastMount = {url: endpoint, at: Date.now()};
      await operations.mount(endpoint, signal).catch(() => undefined);
      if (!active()) return current;
      mounts = await operations.mounts().catch(() => []);
      if (!active()) return current;
      found = await findBinding(binding, mounts, known);
      if (!active()) return current;
    }
    if (found.length === 1) {
      const match = found[0];
      const changed = match.nasPath !== binding.nasPath || match.nasId !== binding.nasId;
      if (changed) configuration.saveBinding(match);
      remember(match, mounts);
      return update({state: 'connected', detail: '团队 NAS 已连接。'}, changed);
    }
    if (found.length > 1) return update({state: 'multiple', detail: '发现多个团队库，请在挂载列表中选择。'});
    const servers = await operations.browse(signal).catch(() => []);
    if (!active()) return current;
    const detail = binding.nasId ? '原团队 NAS 暂不可用，恢复连接后会继续同步。'
      : servers.length ? '已发现 SMB 服务器。首次使用请在访达连接团队共享目录。'
      : '还未发现团队 NAS。请检查局域网，或在访达连接团队共享目录。';
    return update({state: 'offline', detail, ...(servers.length ? {servers} : {})});
  }

  function reconnect(explicit = false) {
    if (!configuration.enabled || configuration.closed() || manual) return Promise.resolve(current);
    if (inFlight) return inFlight;
    controller = new AbortController();
    const job = run(explicit, controller.signal);
    inFlight = job;
    return job.finally(() => {if (inFlight === job) inFlight = undefined;});
  }

  function selectionChanged() {
    generation++;
    controller?.abort();
    inFlight = undefined;
  }

  function bindingChanged(changed: boolean) {
    if (!changed) return;
    selectionChanged();
    void reconnect().catch(() => {});
  }

  async function connectManually<T extends {passed: boolean}>(connect: () => Promise<T>) {
    if (!configuration.enabled) return connect();
    manual++;
    selectionChanged();
    try {
      const result = await connect();
      if (result.passed && !configuration.closed()) {
        const binding = configuration.binding();
        const mounts = await operations.mounts().catch(() => []);
        const latest = configuration.binding();
        if (!configuration.closed() && binding.nasId === latest.nasId && binding.nasPath === latest.nasPath) {
          remember(binding, mounts);
          update({state: 'connected', detail: '团队 NAS 已连接。'}, true);
        }
      }
      return result;
    } finally {manual--;}
  }

  return {get: () => current, reconnect, bindingChanged, selectionChanged, connectManually};
}
