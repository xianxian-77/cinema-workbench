import runtimeDescriptor from '../shared/runtime-descriptor.json';
import { constants, statSync } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import {runManagedProcess, ProcessStoppedError} from './process-lifecycle';
import type { DependencyStatus } from '../shared/types';

export interface RuntimePaths { codex: string; python: string; ffmpeg: string; ffprobe: string; ytdlp: string; dreamina: string; dreaminaCanvas: string; }
export type RuntimeTool = keyof RuntimePaths;
function windowsRuntimePaths(resourcesDir: string): RuntimePaths {
  const bin = path.resolve(resourcesDir, 'runtime', 'bin');
  const project = path.resolve(resourcesDir, '..');
  const modules = path.join(project, 'node_modules');
  const scripts = path.join(project, '.venv', 'Scripts');
  const searchPath = (process.env.PATH ?? '').split(path.delimiter)
    .map(directory => directory.replace(/^"|"$/g, '')).filter(directory => path.isAbsolute(directory));

  function executable(filename: string, ...local: string[]): string {
    const bundled = path.join(bin, filename);
    const candidates = [bundled, ...local, ...searchPath.map(directory => path.join(directory, filename))];
    return candidates.find(candidate => {
      try { return statSync(candidate, {throwIfNoEntry: false})?.isFile(); }
      catch { return false; } // An inaccessible PATH directory cannot supply this tool.
    }) ?? bundled;
  }

  const triple = process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const codexVendor = path.join(modules, '@openai', `codex-win32-${process.arch}`, 'vendor', triple);
  return {
    codex: executable('codex.exe', path.join(codexVendor, 'bin', 'codex.exe')),
    python: executable('python.exe', path.join(scripts, 'python.exe')),
    ffmpeg: executable('ffmpeg.exe', path.join(modules, 'ffmpeg-static', 'ffmpeg.exe')),
    ffprobe: executable('ffprobe.exe', path.join(modules, 'ffprobe-static', 'bin', 'win32', process.arch, 'ffprobe.exe')),
    ytdlp: executable('yt-dlp.exe', path.join(scripts, 'yt-dlp.exe')),
    dreamina: executable('dreamina.exe'),
    dreaminaCanvas: executable('dreamina-canvas.exe'),
  };
}

export function runtimePaths(resourcesDir: string): RuntimePaths {
  if (process.platform === 'win32') return windowsRuntimePaths(resourcesDir);
  const runtime = path.join(resourcesDir, 'runtime');
  return Object.fromEntries(Object.entries(runtimeDescriptor).map(([name, definition]) => [name, path.join(runtime, definition.path)])) as unknown as RuntimePaths;
}
async function runtimeFiles(executable: string, name: RuntimeTool): Promise<void> {
  await access(executable, constants.X_OK);
  if (!(await stat(executable)).isFile()) throw new Error('运行环境程序路径无效');
  // Windows tools can come from a Python venv, npm, or a native installation.
  // Their version probes below validate the installation in its native layout.
  if (process.platform === 'win32') return;
  const definition = runtimeDescriptor[name];
  const root = path.resolve(executable, ...definition.path.split('/').map(() => '..'));
  for (const companion of definition.companions) await access(path.join(root, companion), companion === 'codex-path/rg' ? constants.X_OK : constants.R_OK);
}
function versionLabel(name: string, output: string): string {
  if (name === 'dreamina' || name === 'dreaminaCanvas') {
    try {
      const json = JSON.parse(output) as {version?: unknown; data?: {version?: unknown}};
      const version = json?.version ?? json?.data?.version;
      if (typeof version === 'string') return version;
    } catch {/* Some CLI versions print a plain version banner. */}
  }
  return output.split(/\r?\n/)[0].slice(0, 300);
}
export async function dependencyStatuses(runtime: Partial<RuntimePaths>, signal?: AbortSignal, timeoutMs = 15_000): Promise<DependencyStatus[]> {
  return Promise.all(Object.entries(runtime).map(async ([name, executable]) => {
    try {
      await runtimeFiles(executable, name as RuntimeTool);
      const definition = runtimeDescriptor[name as keyof typeof runtimeDescriptor];
      const env = name === 'python' && process.platform === 'win32' ? {...process.env, PYTHONIOENCODING: 'utf-8'} : undefined;
      const result = await runManagedProcess(executable, definition.args, {env, signal, timeoutMs, stdoutLimit: 10000, stderrLimit: 10000});
      if (result.code !== 0) throw new Error(result.stderr || result.stdout || `exit ${result.code}`);
      const detail = versionLabel(name, (result.stdout || result.stderr).trim());
      return {name, ready:true, path:executable, detail};
    } catch (error) {return {name,ready:false,path:executable,detail:`运行依赖不可用：${error instanceof ProcessStoppedError ? '版本探测超时，已停止运行进程' : error instanceof Error ? error.message : String(error)}`};}
  }));
}
