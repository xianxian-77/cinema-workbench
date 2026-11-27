type PendingRun = {start: () => void; reject: (reason: unknown) => void; signal?: AbortSignal; abort?: () => void};

export function createModelPool(concurrency = 2) {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('Model concurrency must be positive');
  let active = 0;
  const pending: PendingRun[] = [];
  const pump = () => {
    while (active < concurrency && pending.length) {
      const entry = pending.shift()!;
      entry.signal?.removeEventListener('abort', entry.abort!);
      if (entry.signal?.aborted) {entry.reject(entry.signal.reason); continue;}
      active++;
      entry.start();
    }
  };
  return {
    get active() {return active;},
    get waiting() {return pending.length;},
    run<T>(start: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        if (signal?.aborted) {reject(signal.reason); return;}
        const entry: PendingRun = {reject, signal, start: () => {
          Promise.resolve().then(start).then(resolve, reject).finally(() => {
            active--;
            pump();
          });
        }};
        entry.abort = () => {
          const index = pending.indexOf(entry);
          if (index >= 0) pending.splice(index, 1);
          reject(signal!.reason);
        };
        signal?.addEventListener('abort', entry.abort, {once: true});
        pending.push(entry);
        pump();
      });
    },
  };
}
