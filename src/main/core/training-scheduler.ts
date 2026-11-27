export function createTrainingScheduler(concurrency = 2) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) throw new Error('训练并发预算须为 1–16');
  const pending = new Map<string, () => Promise<void>>();
  const running = new Set<string>();
  let closed = false;
  function drain(): void {
    if (closed) return;
    while (running.size < concurrency && pending.size) {
      const entry = [...pending.entries()].find(([id]) => !running.has(id));
      if (!entry) break;
      const [id, work] = entry;
      pending.delete(id);
      running.add(id);
      void Promise.resolve().then(work).catch(() => undefined).finally(() => {running.delete(id); drain();});
    }
  }
  return {
    enqueue(id: string, work: () => Promise<void>): void {
      if (closed || pending.has(id)) return;
      pending.set(id, work);
      drain();
    },
    cancel(id: string): void {pending.delete(id);},
    close(): void {closed = true; pending.clear();},
  };
}
