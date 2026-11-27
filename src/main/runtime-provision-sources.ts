import {createHash} from 'node:crypto';
import {constants, createReadStream, createWriteStream} from 'node:fs';
import {access, chmod, copyFile, cp, mkdir, readFile, realpath, stat, writeFile} from 'node:fs/promises';
import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createGunzip} from 'node:zlib';
import path from 'node:path';
import os from 'node:os';
import runtimeDescriptor from '../shared/runtime-descriptor.json';
import pinnedSources from '../../scripts/runtime-sources.json';
import {runManagedProcess} from './process-lifecycle';
import type {RuntimeTool} from './runtime';

export const runtimeGroups = {
  codex: ['codex'],
  python: ['python', 'ytdlp'],
  ffmpeg: ['ffmpeg', 'ffprobe'],
  dreamina: ['dreamina'],
  dreaminaCanvas: ['dreaminaCanvas'],
} satisfies Record<string, RuntimeTool[]>;
export type RuntimeGroup = keyof typeof runtimeGroups;

const codexPackage = {
  url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.166.0-darwin-arm64.tgz',
  hash: 'sha512-5fWH6qqUInACcRADIewjlnRxDb4QLe0uriwehiZz0+viuAAB8I+WWefqw4xwHvyKaxeiGX4uK56+vrgfvFk3FQ==',
};
const ffprobePackage = {
  url: 'https://registry.npmjs.org/@ffprobe-installer/darwin-arm64/-/darwin-arm64-5.0.1.tgz',
  hash: 'sha512-vwNCNjokH8hfkbl6m95zICHwkSzhEvDC3GVBcUp5HX8+4wsX10SP3B+bGur7XUzTIZ4cQpgJmEIAx6TUwRepMg==',
};
export const recoveryRevision = [codexPackage.hash, ffprobePackage.hash, ...Object.values(pinnedSources).map(source => source.sha256)];
const codexVendor = 'vendor/aarch64-apple-darwin';
const codexFiles = ['bin/codex', 'codex-path/rg', 'codex-package.json'];
const launcher = '#!/bin/sh\nSTUDIO_RUNTIME_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"\nexport PYTHONDONTWRITEBYTECODE=1\nexec "$STUDIO_RUNTIME_DIR/python/bin/python3" -m yt_dlp "$@"\n';
const maxDownload = 300 * 1024 * 1024;

type RuntimeManifest = Record<string, {path: string; sha256: string}>;
export async function runtimeManifest(root: string): Promise<RuntimeManifest> {
  // The file lives alongside the read-only application resources. Missing entries
  // do not authorize copying unverified executable files into writable storage.
  const file = path.join(root, 'manifest.json');
  try {
    if ((await stat(file)).size > 128 * 1024) return {};
    const manifest = JSON.parse(await readFile(file, 'utf8')) as RuntimeManifest;
    if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) return manifest;
  } catch {}
  return {};
}

async function verifiedFile(root: string, manifest: RuntimeManifest, name: string, expectedPath: string, signal: AbortSignal): Promise<boolean> {
  const entry = manifest[name];
  if (entry?.path !== expectedPath || !/^[0-9a-f]{64}$/i.test(entry.sha256)) return false;
  try {
    const source = await realpath(path.join(root, expectedPath));
    if (!(await stat(source)).isFile() || !source.startsWith(await realpath(root) + path.sep)) return false;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(source, {signal})) hash.update(chunk);
    return hash.digest('hex') === entry.sha256.toLowerCase();
  } catch { return false; }
}

async function copyRuntimeFile(source: string, destination: string, executable = true): Promise<void> {
  await mkdir(path.dirname(destination), {recursive: true});
  await copyFile(source, destination);
  await chmod(destination, executable ? 0o700 : 0o600);
}

async function copyCodex(source: string, destination: string): Promise<void> {
  const manifest = JSON.parse(await readFile(path.join(source, 'codex-package.json'), 'utf8'));
  if (manifest.entrypoint !== 'bin/codex' || manifest.pathDir !== 'codex-path' || manifest.resourcesDir !== 'codex-resources')
    throw new Error('Codex 运行环境清单无效');
  for (const name of codexFiles) await copyRuntimeFile(path.join(source, name), path.join(destination, name), !name.endsWith('.json'));
  for (const extra of ['bin/codex-code-mode-host', 'codex-resources']) {
    if (await access(path.join(source, extra)).then(() => true, () => false))
      await cp(path.join(source, extra), path.join(destination, extra), {recursive: true, verbatimSymlinks: true});
  }
}

async function download(url: string, expected: string, filename: string, signal: AbortSignal): Promise<void> {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('当前安装资源适用于 Apple Silicon Mac');
  const networkSignal = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  const response = await fetch(url, {signal: networkSignal});
  if (!response.ok || !response.body || new URL(response.url).protocol !== 'https:') throw new Error(`下载失败（HTTP ${response.status}）`);
  const sri = expected.startsWith('sha512-');
  const hash = createHash(sri ? 'sha512' : 'sha256');
  let size = 0;
  const check = new Transform({transform(chunk: Buffer, _encoding, callback) {
    size += chunk.length;
    if (size > maxDownload) return callback(new Error('运行环境下载超过大小上限'));
    hash.update(chunk);
    callback(null, chunk);
  }});
  await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>), check, createWriteStream(filename, {flags: 'wx', mode: 0o600}), {signal: networkSignal});
  const actual = sri ? `sha512-${hash.digest('base64')}` : hash.digest('hex');
  if (actual !== expected) throw new Error('运行环境下载校验失败');
}

async function run(file: string, args: string[], signal: AbortSignal): Promise<void> {
  const result = await runManagedProcess(file, args, {signal, timeoutMs: 90_000, stdoutLimit: 2000, stderrLimit: 2000});
  if (result.code !== 0) throw new Error(`${path.basename(file)} 准备失败（${result.code ?? result.signal}）`);
}

async function extract(downloadSpec: typeof codexPackage, scratch: string, signal: AbortSignal): Promise<string> {
  const archive = path.join(scratch, 'package.tar.gz');
  await download(downloadSpec.url, downloadSpec.hash, archive, signal);
  await run('/usr/bin/tar', ['-xzf', archive, '-C', scratch], signal);
  return path.join(scratch, 'package');
}

async function installPython(bundled: string, manifest: RuntimeManifest, destination: string, scratch: string, signal: AbortSignal): Promise<void> {
  const python = path.join(destination, runtimeDescriptor.python.path);
  const reusable = await verifiedFile(bundled, manifest, 'python', runtimeDescriptor.python.path, signal);
  if (reusable) {
    await cp(path.join(bundled, 'python'), path.join(destination, 'python'), {recursive: true, verbatimSymlinks: true});
    const interpreter = await realpath(python);
    if (!interpreter.startsWith(await realpath(destination) + path.sep)) throw new Error('随包 Python 路径无效');
    await chmod(interpreter, 0o700);
  } else {
    const source = pinnedSources.python;
    const archive = path.join(scratch, 'python.tar.gz');
    await download(source.browser_download_url, source.sha256, archive, signal);
    await run('/usr/bin/tar', ['-xzf', archive, '-C', destination], signal);
  }
  const sitePackages = path.join(destination, 'python/lib/python3.12/site-packages');
  for (const [module, source] of Object.entries({yaml: pinnedSources.pyyaml, yt_dlp: pinnedSources.yt_dlp, yt_dlp_ejs: pinnedSources.yt_dlp_ejs})) {
    if (reusable) {
      const present = await run(python, ['-B', '-c', `import ${module}`], signal).then(() => true, () => false);
      if (present) continue;
    }
    signal.throwIfAborted();
    const wheel = path.join(scratch, source.name);
    await download(source.browser_download_url, source.sha256, wheel, signal);
    await run(python, ['-c', 'import sys,zipfile,pathlib; z=zipfile.ZipFile(sys.argv[1]); base=pathlib.Path(sys.argv[2]).resolve(); assert all((base/n).resolve().is_relative_to(base) for n in z.namelist()); z.extractall(base)', wheel, sitePackages], signal);
  }
  await mkdir(path.join(destination, 'bin'), {recursive: true});
  await writeFile(path.join(destination, runtimeDescriptor.ytdlp.path), launcher, {mode: 0o700});
}

export async function provisionRuntimeGroup(group: RuntimeGroup, sources: {
  resourcesDir: string; manifest: RuntimeManifest; destination: string; scratch: string; signal: AbortSignal;
}): Promise<void> {
  const {resourcesDir, manifest, destination, scratch, signal} = sources;
  const bundled = path.join(resourcesDir, 'runtime');
  const dependencies = path.join(resourcesDir, '..', 'node_modules');
  const recoveryFile = async (name: RuntimeTool, local?: string): Promise<boolean> => {
    const relative = runtimeDescriptor[name].path;
    if (await verifiedFile(bundled, manifest, name, relative, signal))
      await copyRuntimeFile(path.join(bundled, relative), path.join(destination, relative));
    else if (local && await access(local, constants.X_OK).then(() => true, () => false))
      await copyRuntimeFile(local, path.join(destination, relative));
    else return false;
    return true;
  };
  signal.throwIfAborted();
  if (group === 'codex') {
    if (await verifiedFile(bundled, manifest, 'codex', runtimeDescriptor.codex.path, signal) &&
        await verifiedFile(bundled, manifest, 'rg', 'codex-path/rg', signal) &&
        await access(path.join(bundled, 'codex-package.json')).then(() => true, () => false)) {
      await copyCodex(bundled, destination);
    } else {
      const local = path.join(dependencies, '@openai/codex-darwin-arm64', codexVendor);
      const available = await Promise.all(codexFiles.map(file => access(path.join(local, file)))).then(() => true, () => false);
      const source = available ? local : path.join(await extract(codexPackage, scratch, signal), codexVendor);
      await copyCodex(source, destination);
    }
  } else if (group === 'python') {
    await installPython(bundled, manifest, destination, scratch, signal);
  } else if (group === 'ffmpeg') {
    if (!await recoveryFile('ffmpeg', path.join(dependencies, 'ffmpeg-static', 'ffmpeg'))) {
      const source = pinnedSources.ffmpeg;
      const archive = path.join(scratch, source.name), filename = path.join(destination, runtimeDescriptor.ffmpeg.path);
      await download(source.browser_download_url, source.sha256, archive, signal);
      await mkdir(path.dirname(filename), {recursive: true});
      await pipeline(createReadStream(archive), createGunzip(), createWriteStream(filename, {flags: 'wx', mode: 0o700}), {signal});
    }
    if (!await recoveryFile('ffprobe', path.join(dependencies, '@ffprobe-installer/darwin-arm64/ffprobe'))) {
      const source = await extract(ffprobePackage, scratch, signal);
      await copyRuntimeFile(path.join(source, 'ffprobe'), path.join(destination, runtimeDescriptor.ffprobe.path));
    }
  } else if (!await recoveryFile(group, path.join(os.homedir(), '.local/bin', path.basename(runtimeDescriptor[group].path)))) {
    const source = pinnedSources[group];
    const filename = path.join(destination, runtimeDescriptor[group].path);
    await mkdir(path.dirname(filename), {recursive: true});
    await download(source.browser_download_url, source.sha256, filename, signal);
    await chmod(filename, 0o700);
  }
}
