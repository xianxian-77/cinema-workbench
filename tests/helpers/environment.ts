/**
 * 测试运行环境探测器。
 *
 * 部分测试依赖本机真实资源（Codex 可执行文件、Playwright Chromium、真实 FFmpeg）。
 * 这些资源在受限沙箱、CI 容器或未下载浏览器时会缺失，此时应当跳过并说明原因，
 * 而不是让整条测试链失败。但跳过必须是「有条件的」：只有确认资源确实不可用时才跳过，
 * 资源可用时测试必须真实运行，避免真实回归被悄悄跳过。
 */
import { promises as fs, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export interface ProbeResult {
  available: boolean;
  reason: string;
}

/**
 * 同步判断 Codex 可执行文件是否存在。
 * 重型测试需要在模块顶层做守卫，这里不用异步版本（顶层 await 在 tsx 的 CJS 输出下会失败）。
 */
export function codexExecutablePresentSync(executable: string): boolean {
  try {
    return statSync(executable).isFile();
  } catch {
    return false;
  }
}

/** Codex 需要读取并同步 macOS 托管偏好（CFPreferences），受限沙箱会拒绝该操作。 */
export const CODEX_MANAGED_PREFERENCES_FAILURE = 'Failed to synchronize managed preferences';

export const CODEX_APP_SERVER_FAILURE = 'failed to initialize in-process app-server client';

/** 判断沙箱是否禁止写入用户偏好域；Codex 在受限环境会因此无法启动。 */
export async function codexPreferencesWritable(): Promise<boolean> {
  const directory = path.join(os.homedir(), 'Library', 'Preferences');
  const probe = path.join(directory, `.studio-codex-probe-${process.pid}`);
  try {
    await fs.mkdir(directory, {recursive: true});
    await fs.writeFile(probe, 'probe');
    await fs.rm(probe, {force: true});
    return true;
  } catch {
    await fs.rm(probe, {force: true}).catch(() => undefined);
    return false;
  }
}

export interface CodexProbeOptions {
  executable: string;
  configDirectory: string;
  timeoutMs?: number;
}
/**
 * 用一次极小的 Codex 调用预检当前环境能否启动 Codex。
 * 只有真正启动成功（拿到 thread.started 事件）才算可用，避免把真实回归误判为环境问题。
 */
export async function probeCodexRuntime(options: CodexProbeOptions): Promise<ProbeResult> {
  const { executable, configDirectory } = options;
  const timeoutMs = options.timeoutMs ?? 20000;
  await fs.mkdir(configDirectory, {recursive: true, mode: 0o700}).catch(() => undefined);
  const output = await runCodexProbe(executable, configDirectory, timeoutMs);
  if (output.includes(CODEX_MANAGED_PREFERENCES_FAILURE)) {
    return {available: false, reason: `Codex 无法同步 macOS 托管偏好（当前环境不允许写入用户偏好域）：${CODEX_MANAGED_PREFERENCES_FAILURE}`};
  }
  if (output.includes(CODEX_APP_SERVER_FAILURE)) {
    return {available: false, reason: `Codex 无法初始化本地 app-server 进程（当前环境禁止创建子进程或写入运行目录）：${CODEX_APP_SERVER_FAILURE}`};
  }
  if (!output.includes('"type":"thread.started"')) {
    return {available: false, reason: `Codex 预检未建立会话，输出：${output.slice(0, 200) || '（空）'}`};
  }
  return {available: true, reason: 'Codex 运行环境可用'};
}

function runCodexProbe(executable: string, configDirectory: string, timeoutMs: number): Promise<string> {
  return new Promise(resolve => {
    const child = spawn(executable, [
      'exec', '--experimental-json', '--skip-git-repo-check',
      '--config', 'model_provider="studio_probe"',
      '--config', 'model_providers.studio_probe.name="Studio Probe"',
      '--config', 'model_providers.studio_probe.base_url="http://127.0.0.1:9/v1"',
      '--config', 'model_providers.studio_probe.env_key="STUDIO_PROBE_KEY"',
      '--config', 'model_providers.studio_probe.wire_api="responses"',
      '-',
    ], {
      env: {...process.env, CODEX_HOME: configDirectory, STUDIO_PROBE_KEY: 'probe'},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    let settled = false;
    const finish = (value: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      resolve(value);
    };
    const timer = setTimeout(() => finish(output), timeoutMs);
    const collect = (chunk: unknown) => {
      output += String(chunk);
      // 一旦建立会话就说明配置加载与 app-server 启动都成功，无需等待模型调用结束。
      if (output.includes('"type":"thread.started"')) finish(output);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', error => finish(`codex spawn failed: ${error.message}`));
    child.once('exit', () => finish(output));
    try { child.stdin.end('probe\n'); } catch { finish(output); }
  });
}

/**
 * 解析 Playwright 在当前平台选择的 Chromium 目录。
 * Playwright 通过 os.cpus() 判断 Apple Silicon，而受限沙箱里 os.cpus() 可能返回空数组，
 * 导致它在 arm64 机器上错误地去找 mac-x64 目录。
 */
export function playwrightBrowserPlatform(processArch: string = process.arch): string {
  return processArch === 'arm64' ? 'mac-arm64' : 'mac-x64';
}

/** 找出已下载且架构匹配的 Chromium headless shell。 */
export async function findHeadlessShell(browserRoot: string, processArch: string = process.arch): Promise<string | undefined> {
  const base = path.join(browserRoot, 'chromium_headless_shell-1228');
  let entries: string[];
  try { entries = await fs.readdir(base); } catch { return undefined; }
  const preferred = [`chrome-headless-shell-${playwrightBrowserPlatform(processArch)}`];
  const candidates = [...preferred, ...entries.filter(name => name.startsWith('chrome-headless-shell-'))];
  for (const name of candidates) {
    const executable = path.join(base, name, 'chrome-headless-shell');
    if (await fs.stat(executable).then(info => info.isFile()).catch(() => false)) return executable;
  }
  return undefined;
}

/**
 * 预检 Chromium 是否真的可以启动。
 * 只检查文件存在是不够的：沙箱里 Chromium 可能因为缺少系统权限直接 SIGSEGV。
 */
export async function probeChromiumLaunch(browserRoot: string, processArch: string = process.arch): Promise<ProbeResult> {
  const executable = await findHeadlessShell(browserRoot, processArch);
  if (!executable) {
    return {available: false, reason: `未找到 Chromium headless shell，请在 ${browserRoot} 下运行 npx playwright install chromium-headless-shell`};
  }
  const result = await new Promise<{code: number | null; signal: string | null; stderr: string}>(resolve => {
    const child = spawn(executable, ['--headless', '--disable-gpu', '--dump-dom', 'about:blank'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', error => resolve({code: null, signal: null, stderr: error.message}));
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 20000);
    child.once('exit', (code, signal) => { clearTimeout(timer); resolve({code, signal, stderr}); });
  });
  if (result.code === 0) return {available: true, reason: 'Chromium 可以正常启动'};
  return {
    available: false,
    reason: `Chromium 无法启动（code=${result.code} signal=${result.signal}），当前环境不允许运行浏览器进程：${result.stderr.split('\n')[0] ?? ''}`,
  };
}

/**
 * 让 Playwright 使用与本机架构一致的浏览器目录。
 * 受限沙箱中 os.cpus() 可能为空，Playwright 会误判平台；此时用显式覆盖纠正。
 */
export function resolvePlaywrightHostPlatform(processArch: string = process.arch, cpuModels: string[] = safeCpuModels()): string | undefined {
  if (process.platform !== 'darwin') return undefined;
  if (processArch !== 'arm64') return undefined;
  if (cpuModels.some(model => model.includes('Apple'))) return undefined;
  return 'mac-arm64';
}

export function safeCpuModels(): string[] {
  try { return os.cpus().map(cpu => cpu.model); } catch { return []; }
}

/**
 * 顶部静态探测：Chromium 可执行文件是否存在。
 * 只做文件存在性检查（不启动进程），用于重型测试在文件缺失时立即跳过。
 */
export async function chromiumExecutablePresent(browserRoot: string, processArch: string = process.arch): Promise<boolean> {
  return Boolean(await findHeadlessShell(browserRoot, processArch));
}

/**
 * 顶部静态探测：Chromium headless shell 是否已下载且架构匹配。
 * 只做文件存在性检查（不启动进程），用于重型测试在二进制缺失时立即跳过。
 */
export function chromiumExecutablePresentSync(browserRoot: string, processArch: string = process.arch): boolean {
  const base = path.join(browserRoot, 'chromium_headless_shell-1228');
  let entries: string[];
  try { entries = readdirSync(base); } catch { return false; }
  const preferred = [`chrome-headless-shell-${playwrightBrowserPlatform(processArch)}`];
  const candidates = [...preferred, ...entries.filter(name => name.startsWith('chrome-headless-shell-'))];
  return candidates.some(name => {
    try { return statSync(path.join(base, name, 'chrome-headless-shell')).isFile(); } catch { return false; }
  });
}

/**
 * 统一的跳过提示：既打印到 stderr，也让测试报告里带上明确原因。
 */
export function reportSkip(label: string, reason: string): void {
  console.warn(`[skip] ${label}：${reason}`);
}
