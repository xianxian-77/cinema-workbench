import {spawn, type ChildProcess} from 'node:child_process';
import {StringDecoder} from 'node:string_decoder';

export class ProcessStoppedError extends Error {
  constructor(readonly kind: 'aborted' | 'timeout' | 'output-limit') {super(`Process stopped: ${kind}`);}
}

export function terminateProcess(child: ChildProcess, options: {group: boolean; graceMs?: number}): void {
  const openPipes = [child.stdout, child.stderr].some(stream => stream && !stream.destroyed);
  if ((child.exitCode !== null || child.signalCode !== null) && (!options.group || !openPipes)) return;
  const signal = (force: boolean) => {
    try {
      if (options.group && child.pid && process.platform !== 'win32') process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM');
      else child.kill(force ? 'SIGKILL' : 'SIGTERM');
    } catch {}
  };
  signal(false);
  const timer = setTimeout(() => signal(true), options.graceMs ?? 1000);
  timer.unref();
  child.once('close', () => {clearTimeout(timer); if (options.group) signal(true);});
}

class TextTail {
  private chunks: string[] = [];
  private length = 0;
  constructor(private limit: number) {}
  append(text: string): boolean {
    this.chunks.push(text);
    this.length += text.length;
    const overflow = this.length > this.limit;
    while (this.length > this.limit && this.chunks.length) {
      const first = this.chunks[0];
      const excess = this.length - this.limit;
      if (first.length <= excess) {this.chunks.shift(); this.length -= first.length;}
      else {this.chunks[0] = first.slice(excess); this.length -= excess;}
    }
    return overflow;
  }
  text(): string {return this.chunks.join('');}
}

export interface ManagedProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs: number;
  killGraceMs?: number;
  stdoutLimit?: number;
  stderrLimit?: number;
  stdoutOverflow?: 'tail' | 'error';
  onLine?: (line: string) => void;
}

export async function runManagedProcess(executable: string, args: string[], options: ManagedProcessOptions): Promise<{stdout: string; stderr: string; tail: string; code: number | null; signal: NodeJS.Signals | null}> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32';
    const child = spawn(executable, args, {cwd: options.cwd, env: options.env, detached: group, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    const stdout = new TextTail(options.stdoutLimit ?? 1_000_000);
    const stderr = new TextTail(options.stderrLimit ?? 10_000);
    const tail = new TextTail(4000);
    let stopped: Error | undefined;
    let spawnError: Error | undefined;
    const stop = (reason: Error) => {
      if (stopped) return;
      stopped = reason;
      terminateProcess(child, {group, graceMs: options.killGraceMs});
    };
    const abort = () => stop(new ProcessStoppedError('aborted'));
    const timer = setTimeout(() => stop(new ProcessStoppedError('timeout')), options.timeoutMs);
    options.signal?.addEventListener('abort', abort, {once: true});
    if (options.signal?.aborted) abort();
    const flushers: Array<() => void> = [];
    for (const [stream, buffer, isStdout] of [[child.stdout, stdout, true], [child.stderr, stderr, false]] as const) {
      const decoder = new StringDecoder('utf8');
      let pending = '';
      const read = (text: string) => {
        const overflow = buffer.append(text);
        tail.append(text);
        if (overflow && isStdout && options.stdoutOverflow === 'error') stop(new ProcessStoppedError('output-limit'));
        if (!options.onLine) return;
        pending += text;
        const lines = pending.split(/[\r\n]+/);
        pending = lines.pop()!.slice(-4000);
        try {for (const line of lines) options.onLine(line.slice(0, 1000));}
        catch (error) {stop(error instanceof Error ? error : new Error(String(error)));}
      };
      stream.on('data', (bytes: Buffer) => read(decoder.write(bytes)));
      flushers.push(() => {
        read(decoder.end());
        try {if (pending) options.onLine?.(pending.slice(0, 1000));}
        catch (error) {stopped ||= error instanceof Error ? error : new Error(String(error));}
      });
    }
    child.once('error', error => {spawnError = error;});
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      for (const flush of flushers) flush();
      if (stopped || spawnError) reject(stopped || spawnError);
      else resolve({stdout: stdout.text(), stderr: stderr.text(), tail: tail.text(), code, signal});
    });
  });
}
