import {once} from 'node:events';
import {runManagedProcess} from '../process-lifecycle';

// Query the caller's Quartz session and Metal device without opening an NSApplication.
// osascript and the two frameworks ship with macOS; no developer tools or UI automation.
const graphicsProbe = `
ObjC.import("CoreGraphics");
ObjC.import("Metal");
ObjC.bindFunction("CGSessionCopyCurrentDictionary", ["id", []]);
ObjC.bindFunction("MTLCreateSystemDefaultDevice", ["id", []]);
JSON.stringify({
  session: !$.CGSessionCopyCurrentDictionary().isNil(),
  metal: !$.MTLCreateSystemDefaultDevice().isNil()
})
`;

export async function checkMacPrevisGraphics(signal: AbortSignal, run = runManagedProcess): Promise<void> {
  signal.throwIfAborted();
  let session: boolean;
  let metal: boolean;
  try {
    const result = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', graphicsProbe], {
      signal, timeoutMs: 8000, stdoutLimit: 512, stderrLimit: 512, stdoutOverflow: 'error',
    });
    if (result.code !== 0) throw new Error(result.stderr || String(result.signal));
    const status = JSON.parse(result.stdout);
    if (typeof status?.session !== 'boolean' || typeof status?.metal !== 'boolean') throw new Error('无效的检测结果');
    ({session, metal} = status);
  } catch (error) {
    signal.throwIfAborted();
    throw new Error('无法检查 macOS 图形环境，请从已登录的桌面启动应用后重试。', {cause: error});
  }
  if (!session) throw new Error('当前进程无法访问 macOS 图形会话，请从已登录的桌面启动应用后重试。');
  if (!metal) throw new Error('当前图形会话没有可用的 Metal 设备，恢复图形设备后可重试白模渲染。');
}

const crashSignals = new Set(['SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGILL', 'SIGTRAP', 'SIGFPE']);

export class PrevisProcessExit extends Error {
  constructor(readonly exitSignal: NodeJS.Signals | null, code: number | null, tail: string) {
    super(`白模执行失败（${exitSignal || code}）：${tail}`);
  }
}

export class MacPrevisRenderGuard {
  private readonly starting = new Map<string, EventTarget>();
  private readonly crashes = new Map<string, Error>();

  // A second project can start rendering after the first has actually drawn a frame.
  async launch<T>(path: string, signal: AbortSignal, render: (firstFrame: () => void) => Promise<T>): Promise<T> {
    while (this.starting.has(path)) {
      try {await once(this.starting.get(path)!, 'ready', {signal});}
      catch (error) {signal.throwIfAborted();throw error;}
    }
    signal.throwIfAborted();
    const previous = this.crashes.get(path);
    if (previous) throw previous;
    const gate = new EventTarget();
    this.starting.set(path, gate);
    const release = () => {
      if (this.starting.get(path) !== gate) return;
      this.starting.delete(path);
      gate.dispatchEvent(new Event('ready'));
    };
    try {
      return await render(release);
    } catch (error) {
      if (error instanceof PrevisProcessExit && error.exitSignal && crashSignals.has(error.exitSignal)) {
        const failure = new Error(`Blender 异常退出（${error.exitSignal}）。已暂停此 Blender 的渲染，请检查图形环境后重启应用。`, {cause: error});
        this.crashes.set(path, failure);
        throw failure;
      }
      throw error;
    } finally {release();}
  }
}

export const macPrevisRenderGuard = new MacPrevisRenderGuard();
