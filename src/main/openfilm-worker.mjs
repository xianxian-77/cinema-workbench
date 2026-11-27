import {existsSync} from "node:fs";
import {realpath, stat} from "node:fs/promises";
import path from "node:path";
import {pathToFileURL} from "node:url";
import readline from "node:readline";

const resources = process.env.OPENFILM_RESOURCES_DIR || path.resolve("resources");
const ffmpeg = process.env.OPENFILM_RUNTIME_FFMPEG;
const ffprobe = process.env.OPENFILM_RUNTIME_FFPROBE;
let studio;
let studioRoot;
let currentProject;
let currentAbort;
let currentOperation;
let studioUrl;
let commands = Promise.resolve();
const cancelled = new Set();
const runtimePackage = path.join(resources, "openfilm", "server-package");
const runtimeModule = (file) => import(pathToFileURL(path.join(runtimePackage, file)).href);

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const fail = (id, error) => send({id, ok: false, error: error instanceof Error ? error.message : String(error)});
const resolveDirectory = async (directory) => {
  if (typeof directory !== "string" || !path.isAbsolute(directory)) throw new Error("OpenFilm 项目目录必须是绝对路径");
  const real = await realpath(directory);
  const info = await stat(real);
  if (!info.isDirectory()) throw new Error("OpenFilm 项目路径必须是文件夹");
  return real;
};
const ensureInside = (directory) => {
  if (!studioRoot) throw new Error("尚未打开 OpenFilm 项目");
  const root = path.resolve(studioRoot);
  const target = path.resolve(directory);
  if (target !== root && !target.startsWith(root + path.sep)) throw new Error("OpenFilm 操作超出当前项目目录");
};
const runtimeEnv = () => {
  // The host already sets the browser cache and both media tool directories.
  // Let Playwright inherit Windows' system and profile directories when it starts its bundled shell.
  if (process.platform === "win32") return undefined;
  const bin = path.dirname(ffmpeg || path.join(resources, "runtime", "bin", "ffmpeg"));
  const systemChrome = process.env.OPENFILM_CHROMIUM_EXECUTABLE || [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find(candidate=>existsSync(candidate));
  return {
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
    PLAYWRIGHT_BROWSERS_PATH: path.join(resources, "openfilm", "browsers"),
    ...(systemChrome?{OPENFILM_CHROMIUM_EXECUTABLE:systemChrome}:{}),
  };
};
const setScopedRuntime = (projectId, real) => {
  const scopedHome = path.join(process.env.OPENFILM_DATA_DIR || path.join(resources, ".openfilm"), projectId);
  process.env.OPENFILM_HOME = path.join(scopedHome, "home");
  process.env.OPENFILM_SHARED_HOME = process.env.OPENFILM_HOME;
  process.env.OPENFILM_LIBRARY = real;
  process.env.OPENFILM_EXPORTS = path.join(scopedHome, "exports");
  process.env.OPENFILM_PROJECT_ROOT = real;
  process.env.OPENFILM_NO_UPDATE_CHECK = "1";
  process.env.OPENFILM_NO_BROWSER = "1";
};
const ensureRuntimeRoot = (real) => {
  if (!studioRoot) {
    studioRoot = real;
    currentProject = "__runtime__";
    setScopedRuntime(currentProject, real);
  }
};
const start = async (projectId, directory) => {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(projectId)) throw new Error("OpenFilm 项目标识无效");
  const real = await resolveDirectory(directory);
  if (studio && currentProject === projectId && studioRoot === real) return {url: studioUrl};
  if (studio) await studio.close();
  setScopedRuntime(projectId, real);
  const server = path.join(resources, "openfilm", "server-package", "studio", "server", "server.mjs");
  const {startStudio} = await import(pathToFileURL(server).href);
  studio = await startStudio({port: 0, advertise: false, stays: true, openBrowser: () => undefined, working: () => [real]});
  studioRoot = real;
  currentProject = projectId;
  const response = await fetch(`${studio.origin}/api/open`, {method: "POST", headers: {"content-type": "application/json", "x-studio-key": studio.key}, body: JSON.stringify({path: real, fallback: 0, now: false})});
  if (!response.ok) throw new Error(`OpenFilm Studio 打开项目失败（${response.status}）`);
  const value = await response.json();
  studioUrl = value.url || `${studio.origin}/open?key=${studio.key}`;
  return {url: studioUrl};
};
const inspect = async (directory, signal) => {
  const root = await resolveDirectory(directory);
  ensureRuntimeRoot(root);
  ensureInside(root);
  const {look} = await runtimeModule("src/look.mjs");
  currentAbort = new AbortController();
  const relay = () => currentAbort?.abort();
  signal?.addEventListener("abort", relay, {once: true});
  try {
    const result = await look([root], {root, count: 12, offline: true, launch: {env: runtimeEnv()}});
    if (currentAbort.signal.aborted) throw new Error("OpenFilm 检查已取消");
    return {images: result.files || [], detail: (result.lines || []).join("\n"), valid: result.ok === true};
  } finally {
    signal?.removeEventListener("abort", relay);
    currentAbort = undefined;
  }
};
const render = async (directory, output, fps, id, signal) => {
  const root = await resolveDirectory(directory);
  ensureRuntimeRoot(root);
  ensureInside(root);
  if (typeof output !== "string" || !path.isAbsolute(output)) throw new Error("OpenFilm 输出路径必须是绝对路径");
  const outputParent = await realpath(path.dirname(path.resolve(output)));
  ensureInside(outputParent);
  try { if ((await realpath(output)) !== path.join(outputParent, path.basename(output))) throw new Error("OpenFilm 输出路径发生重定向"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (!(Number.isFinite(fps) && fps > 0 && fps <= 240)) throw new Error("OpenFilm 帧率必须在 1 到 240 之间");
  const {render: renderFilm} = await runtimeModule("src/render.mjs");
  currentAbort = new AbortController();
  const relay = () => currentAbort?.abort();
  signal?.addEventListener("abort", relay, {once: true});
  try {
    await renderFilm([root], {root, out: output, fps, offline: true, workers: 1, signal: currentAbort.signal, launch: {env: runtimeEnv()}, onProgress: (done, total) => send({id, event: "progress", done, total, detail: `${done}/${total}`})});
  } finally {
    signal?.removeEventListener("abort", relay);
    currentAbort = undefined;
  }
};
const shutdown = async () => {
  currentAbort?.abort();
  currentAbort = undefined;
  if (studio) await studio.close().catch(() => undefined);
  studio = undefined;
  try { const {closeBrowsers} = await runtimeModule("src/host.mjs"); await closeBrowsers(); } catch {}
};

const input = readline.createInterface({input: process.stdin});
input.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const id = Number(message.id);
  if (message.command === "cancel") {
    if (currentOperation === id) {
      currentAbort?.abort();
      void runtimeModule("src/host.mjs").then(({closeBrowsers}) => closeBrowsers()).catch(() => {});
    } else {
      cancelled.add(id);
      fail(id, new Error('OpenFilm 操作已取消'));
    }
    return;
  }
  if (message.command === "shutdown") { void shutdown().finally(() => process.exit(0)); return; }
  commands = commands.then(async () => {
  if (cancelled.delete(id)) return;
  currentOperation = id;
  send({id, event: 'started'});
  try {
    let value;
    if (message.command === "open") value = await start(message.args?.projectId, message.args?.directory);
    else if (message.command === "inspect") value = await inspect(message.args?.directory, undefined);
    else if (message.command === "render") value = await render(message.args?.directory, message.args?.output, Number(message.args?.fps), id, undefined);
    else throw new Error("未知的 OpenFilm 操作");
    send({id, ok: true, value});
  } catch (error) { fail(id, error); }
  finally { currentOperation = undefined; }
  });
});
process.stdin.on("close", () => void shutdown().finally(() => process.exit(0)));
process.on("SIGTERM", () => void shutdown().finally(() => process.exit(0)));
