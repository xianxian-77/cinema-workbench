import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, rename, rm} from 'node:fs/promises';
import path from 'node:path';
import type {DependencyStatus} from '../shared/types';
import {dependencyStatuses, runtimePaths, type RuntimePaths, type RuntimeTool} from './runtime';
import {provisionRuntimeGroup, recoveryRevision, runtimeGroups, runtimeManifest, type RuntimeGroup} from './runtime-provision-sources';

interface RuntimeProvisionOptions {
  automatic: boolean;
  onChange?: () => void;
  install?: typeof provisionRuntimeGroup;
}

const startupProbeLimitMs = 2000;
const toolPaths = (paths: RuntimePaths, names: RuntimeTool[]): Partial<RuntimePaths> =>
  Object.fromEntries(names.map(name => [name, paths[name]]));

export async function createRuntimeProvisioner(resourcesDir: string, dataDir: string, options: RuntimeProvisionOptions) {
  const paths = runtimePaths(resourcesDir);
  if (!options.automatic || process.platform === 'win32') {
    // The automatic recovery archives target Apple Silicon. Windows uses the
    // local executables selected by runtimePaths and never downloads those archives.
    const controller = new AbortController();
    let snapshot: Promise<DependencyStatus[]> | undefined;
    const refresh = () => snapshot = dependencyStatuses(paths, controller.signal);
    const statuses = () => options.automatic && snapshot ? snapshot : refresh();
    return {paths, statuses, refresh, start: async () => {}, stop: () => controller.abort()};
  }
  const [manifest, bundled] = await Promise.all([
    runtimeManifest(path.join(resourcesDir, 'runtime')),
    dependencyStatuses(paths, undefined, startupProbeLimitMs),
  ]);
  const readyBundled = new Set(bundled.filter(status => status.ready).map(status => status.name));
  const version = createHash('sha256').update(JSON.stringify([process.arch, manifest, recoveryRevision])).digest('hex').slice(0, 16);
  const privateBase = path.join(dataDir, 'runtime-tools', version);
  const selected = new Map<RuntimeGroup, string>();
  for (const [group, names] of Object.entries(runtimeGroups)) {
    if (names.every(name => readyBundled.has(name))) continue;
    const groupRoot = path.join(privateBase, group);
    const privatePaths = runtimePaths(groupRoot);
    for (const name of names) paths[name] = privatePaths[name];
    selected.set(group as RuntimeGroup, groupRoot);
  }

  const installing = new Set<RuntimeTool>();
  const failures = new Map<RuntimeTool, string>();
  const controller = new AbortController();
  const {signal} = controller;
  let pending: Promise<void> | undefined;
  let probe: Promise<DependencyStatus[]> | undefined = selected.size ? undefined : Promise.resolve(bundled);
  const reportChange = () => {
    probe = undefined;
    try { options.onChange?.(); } catch {/* A closed window cannot interrupt installation. */}
  };

  async function prepare(group: RuntimeGroup, directory: string): Promise<void> {
    const names = runtimeGroups[group];
    if ((await dependencyStatuses(toolPaths(paths,names), signal, startupProbeLimitMs)).every(status => status.ready)) return;
    signal.throwIfAborted();
    for (const name of names) {
      failures.delete(name);
      installing.add(name);
    }
    reportChange();
    let stage: string | undefined;
    try {
      await mkdir(privateBase, {recursive: true, mode: 0o700});
      stage = await mkdtemp(path.join(privateBase, '.setup-'));
      const destination = path.join(stage, 'runtime'), scratch = path.join(stage, 'scratch');
      await Promise.all([mkdir(destination), mkdir(scratch)]);
      await (options.install ?? provisionRuntimeGroup)(group, {resourcesDir, manifest, destination, scratch, signal});
      const tests = await dependencyStatuses(toolPaths(runtimePaths(stage), names), signal);
      const failed = tests.find(status => !status.ready);
      if (failed) throw new Error(`${failed.name} 版本检查失败`);
      signal.throwIfAborted();
      await mkdir(directory, {recursive: true, mode: 0o700});
      const target = path.join(directory, 'runtime');
      // A partial private installation, if any, stays in place until the entire
      // replacement passes its probe. App consumers always use the same target.
      let previous = false;
      try { await rename(target, path.join(stage, 'previous')); previous = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      try { await rename(destination, target); }
      catch (error) {
        if (previous) await rename(path.join(stage, 'previous'), target);
        throw error;
      }
    } catch (error) {
      if (!signal.aborted) {
        const detail = error instanceof Error ? error.message : '运行环境准备失败';
        for (const name of names) failures.set(name, detail);
      }
    } finally {
      if (stage) await rm(stage, {recursive: true, force: true}).catch(() => {});
      for (const name of names) installing.delete(name);
      reportChange();
    }
  }

  function start(): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    pending ??= Promise.allSettled([...selected].map(([group, directory]) => prepare(group, directory)))
      .then(() => {}).finally(() => { pending = undefined; });
    return pending;
  }

  function statuses(): Promise<DependencyStatus[]> {
    // Cache the version probes between installer changes to keep `bootstrap`
    // lightweight. The manual refresh can always re-run the filesystem checks.
    return probe ??= (async () => {
      const snapshot = [...Object.entries(paths)] as [RuntimeTool, string][];
      const active = Object.fromEntries(snapshot.filter(([name]) => !installing.has(name)));
      const results = new Map((await dependencyStatuses(active, signal)).map(status => [status.name, status]));
      return snapshot.map(([name, executable]): DependencyStatus => {
        if (installing.has(name)) return {name, path: executable, ready: false, detail: '正在后台安装', state: 'installing'};
        const failed = failures.get(name);
        if (failed) return {name, path: executable, ready: false, detail: failed, state: 'failed'};
        return results.get(name) ?? {name, path: executable, ready: false, detail: '正在检查运行环境', state: 'installing'};
      });
    })();
  }

  return {
    paths, start, statuses,
    refresh: () => { probe = undefined; void start(); return statuses(); },
    stop: () => controller.abort(),
  };
}
