import path from "node:path";
import {spawn, type ChildProcessWithoutNullStreams} from "node:child_process";
import {createInterface, type Interface} from "node:readline";
import {terminateProcess} from './process-lifecycle';

export interface OpenFilmHost {
  open(projectId: string, directory: string): Promise<{url: string}>;
  inspect(directory: string, signal?: AbortSignal): Promise<{images: string[]; detail: string; valid?: boolean}>;
  render(directory: string, output: string, fps: number, signal: AbortSignal, onProgress: (detail: string) => void): Promise<void>;
  close(): void;
}

type WorkerMessage = {id: number; ok: true; value?: unknown} | {id: number; ok: false; error: string};
type Pending = {resolve: (value: unknown) => void; reject: (error: Error) => void; started: () => void};

function workerFilename(): string {
  return path.join(__dirname, "openfilm-worker.mjs");
}

function abortError(): Error {
  return new Error("OpenFilm 操作已取消");
}

export function createOpenFilmHost(options: {dataDir: string; resourcesDir: string; ffmpeg: string; ffprobe: string}): OpenFilmHost {
  let child: ChildProcessWithoutNullStreams | undefined;
  let lines: Interface | undefined;
  let nextId = 1;
  let closed = false;
  const pending = new Map<number, Pending>();
  const progress = new Map<number, (detail: string) => void>();

  const rejectAll = (error: Error) => {
    for (const item of pending.values()) item.reject(error);
    pending.clear();
    progress.clear();
  };

  const ensureChild = () => {
    if (closed) throw new Error("OpenFilm 宿主已关闭");
    if (child) return child;
    const runtimePath = path.join(options.resourcesDir, "runtime", "bin");
    const toolDirectories = new Set([path.dirname(options.ffmpeg), path.dirname(options.ffprobe), runtimePath].filter(path.isAbsolute));
    const browserPath = path.join(options.resourcesDir, "openfilm", "browsers");
    const workerEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      OPENFILM_RUNTIME_FFMPEG: options.ffmpeg,
      OPENFILM_RUNTIME_FFPROBE: options.ffprobe,
      OPENFILM_RESOURCES_DIR: options.resourcesDir,
      OPENFILM_DATA_DIR: options.dataDir,
      PLAYWRIGHT_BROWSERS_PATH: browserPath,
      PATH: [...toolDirectories, process.env.PATH ?? ""].join(path.delimiter),
    };
    const proc = spawn(process.execPath, [workerFilename()], {env: workerEnv, windowsHide: true, detached: process.platform !== 'win32', stdio: ["pipe", "pipe", "pipe"]});
    child = proc;
    lines = createInterface({input: proc.stdout});
    lines.on("line", (line) => {
      let message: WorkerMessage & {event?: string; detail?: string; done?: number; total?: number};
      try { message = JSON.parse(line) as typeof message; } catch { return; }
      if (message.event === "started") {pending.get(message.id)?.started(); return;}
      if (message.event === "progress") {
        const callback = progress.get(message.id);
        if (callback) callback(message.detail ?? `${message.done ?? 0}/${message.total ?? 0}`);
        return;
      }
      if (typeof message.id !== "number") return;
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      progress.delete(message.id);
      if (message.ok) waiter.resolve(message.value);
      else waiter.reject(new Error(message.error));
    });
    proc.stderr.on("data", () => undefined);
    proc.once("error", (error) => { if (child !== proc) return; child = undefined; lines?.close(); lines = undefined; rejectAll(error); });
    proc.once("close", (code, signal) => {
      if (child !== proc) return;
      child = undefined;
      lines?.close();
      lines = undefined;
      if (!closed) rejectAll(new Error(`OpenFilm 运行进程已退出（${signal ?? code ?? "unknown"}）`));
    });
    return proc;
  };

  const call = <T>(command: string, args: Record<string, unknown>, signal?: AbortSignal, onProgress?: (detail: string) => void): Promise<T> => {
    if (signal?.aborted) return Promise.reject(abortError());
    const proc = ensureChild();
    const id = nextId++;
    let cleanup = () => {};
    return new Promise<T>((resolve, reject) => {
      let abortTimer: ReturnType<typeof setTimeout> | undefined;
      let inactivityTimer: ReturnType<typeof setTimeout> | undefined;
      let timeoutError: Error | undefined;
      let executing = false;
      const abort = () => {
        if (!pending.has(id)) return;
        proc.stdin.write(JSON.stringify({id, command: "cancel"}) + "\n");
        if (executing) {
          abortTimer ??= setTimeout(() => { terminateProcess(proc, {group: true}); }, 5000);
          abortTimer.unref();
        }
      };
      if (signal?.aborted) { reject(abortError()); return; }
      cleanup = () => {
        signal?.removeEventListener("abort", abort);
        if (abortTimer) clearTimeout(abortTimer);
        if (inactivityTimer) clearTimeout(inactivityTimer);
        pending.delete(id);
        progress.delete(id);
      };
      const watchActivity = () => {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        inactivityTimer = setTimeout(() => {
          timeoutError = new Error(`OpenFilm ${command === "open" ? "打开" : command === "inspect" ? "检查" : "导出"}长时间未响应；工程已保留，可重试该操作`);
          abort();
        }, command === "open" ? 30000 : command === "inspect" ? 120000 : 300000);
        inactivityTimer.unref();
      };
      pending.set(id, {resolve: (value) => timeoutError ? reject(timeoutError) : signal?.aborted ? reject(abortError()) : resolve(value as T), reject: (error) => reject(timeoutError || (signal?.aborted ? abortError() : error)), started: () => {executing = true; watchActivity(); if (signal?.aborted) abort();}});
      progress.set(id, (detail) => { watchActivity(); onProgress?.(detail); });
      inactivityTimer = setTimeout(() => {timeoutError = new Error('OpenFilm 排队等待超时，请稍后重试'); abort(); reject(timeoutError);}, 30 * 60 * 1000);
      inactivityTimer.unref();
      signal?.addEventListener("abort", abort, {once: true});
      proc.stdin.write(JSON.stringify({id, command, args}) + "\n", (error) => {
        if (error) reject(error);
      });
    }).finally(() => { cleanup(); });
  };

  const host: OpenFilmHost = {
    async open(projectId, directory) {
      return call<{url: string}>("open", {projectId, directory});
    },
    async inspect(directory, signal) {
      return call<{images: string[]; detail: string; valid?: boolean}>("inspect", {directory}, signal);
    },
    async render(directory, output, fps, signal, onProgress) {
      await call<void>("render", {directory, output, fps}, signal, onProgress);
    },
    close() {
      if (closed) return;
      closed = true;
      try { child?.stdin.write(JSON.stringify({id: 0, command: "shutdown", args: {}}) + "\n"); } catch {}
      const processToClose = child;
      child = undefined;
      lines?.close();
      lines = undefined;
      rejectAll(new Error("OpenFilm 宿主已关闭"));
      if (processToClose) setTimeout(() => terminateProcess(processToClose, {group: true}), 500).unref();
    },
  };
  return host;
}
