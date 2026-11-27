import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isLocalMovieSearch } from '../shared/movies';
import {DESKTOP_BLOCKER_CODES, CodedError} from '../shared/desktop-blocker-codes';
import type { MovieLocation } from '../shared/types';
import { createMovieCatalog } from './movie-catalog';

interface MovieServiceOptions {
  resourcesDir: string;
  dataDir: string;
  executable?: string;
  port?: number;
  defaultSources?: {name: string; url: string}[];
  authenticate(url: string, password: string): Promise<void>;
  searchUrl?: () => string;
  request?: (url: string, init?: RequestInit) => Promise<Response>;
  configuration?: (url: string) => Promise<unknown>;
}

export function createMovieService(options: MovieServiceOptions) {
  let child: ChildProcess | undefined;
  let pending: Promise<MovieLocation> | undefined;
  let stopped = false;
  const password = randomBytes(24).toString('base64url');
  const port = options.port || 8787;
  const url = `http://127.0.0.1:${port}/`;

  async function startLocal(): Promise<MovieLocation> {
    const directory = path.join(options.resourcesDir, 'libretv');
    try { await access(path.join(directory, 'server.js')); }
    catch { throw new CodedError(DESKTOP_BLOCKER_CODES.movieSource, '本地影片服务尚未安装，请先完成 LibreTV 安装。'); }
    if (!child) {
      await new Promise<void>((resolve, reject) => {
        const probe = createServer();
        probe.once('error', () => reject(new Error('影片服务端口 8787 已被占用，请关闭占用服务后重试，或在设置中填写自部署地址。')));
        probe.listen(port, '127.0.0.1', () => probe.close(error => error ? reject(error) : resolve()));
      });
      if (stopped) throw new Error('应用正在退出');
      const running = spawn(options.executable || process.execPath, [path.join(directory, 'server.js')], {
        cwd: options.dataDir,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
          NODE_ENV: 'production',
          ELECTRON_RUN_AS_NODE: '1',
          HOSTNAME: '127.0.0.1',
          PORT: String(port),
          PASSWORD: password,
          DEFAULT_SOURCES: JSON.stringify(options.defaultSources || []),
          NEXT_TELEMETRY_DISABLED: '1',
        },
        stdio: 'ignore',
      });
      child = running;
      running.once('error', () => { if (child === running) child = undefined; });
      running.once('exit', () => { if (child === running) child = undefined; });
    }
    try {
      for (let attempt = 0; attempt < 80 && !stopped; attempt++) {
        if (!child) throw new Error('本地影片服务启动失败，请检查安装后重试。');
        let version: string | undefined;
        try {
          const response = await fetch(new URL('api/status', url), {
            signal: AbortSignal.timeout(800), redirect: 'error',
          });
          const status = await response.json() as {version?: string; passwordRequired?: boolean};
          if (response.ok && status.passwordRequired && status.version) {
            version = status.version;
          }
        } catch {}
        if (version) {
          await options.authenticate(url, password);
          if (stopped) throw new Error('应用正在退出');
          return {url, local: true, version};
        }
        await delay(250);
      }
      throw new Error('本地影片服务启动超时，请重试。');
    } catch (error) {
      child?.kill();
      throw error;
    }
  }

  async function prepare(target: string): Promise<MovieLocation> {
      if (stopped) throw new Error('应用正在退出');
      if (!isLocalMovieSearch(target)) return {url: target, local: false};
      if (!pending) pending = startLocal().finally(() => { pending = undefined; });
      return pending;
  }
  const catalog = createMovieCatalog({
    prepare: () => prepare(options.searchUrl?.() || 'http://127.0.0.1:8787/'),
    request: options.request || ((target, init) => fetch(target, init)),
    configuration: options.configuration || (async () => ({})),
  });
  return {
    prepare,
    search: catalog.search,
    detail: catalog.detail,
    close() {
      stopped = true;
      const running = child;
      running?.kill();
      if (running) {
        const timer = setTimeout(() => { if (running.exitCode === null && running.signalCode === null) running.kill('SIGKILL'); }, 2000);
        timer.unref();
        running.once('exit', () => clearTimeout(timer));
      }
    },
  };
}
