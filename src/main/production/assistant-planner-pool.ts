import {assistantLimits} from '../../shared/assistant-limits';
import {WorkbenchError} from './errors';

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason || new Error('模型等待已中止'));
    const cleanup = () => signal.removeEventListener('abort', abort);
    work.then(value => {cleanup(); resolve(value);}, error => {cleanup(); reject(error);});
    signal.addEventListener('abort', abort, {once: true});
    if (signal.aborted) {cleanup(); abort();}
  });
}

export function createAssistantPlannerPool() {
  const runs = new Map<Promise<unknown>, AbortSignal>();
  async function waitForChange(signal: AbortSignal): Promise<void> {
    const active = [...new Set(runs.values())].filter(value => !value.aborted);
    let wake!: () => void;
    const changed = new Promise<void>(resolve => {wake = resolve;});
    for (const value of active) value.addEventListener('abort', wake, {once: true});
    for (const work of runs.keys()) void work.then(wake, wake);
    try {await abortable(changed, signal);}
    finally {for (const value of active) value.removeEventListener('abort', wake);}
  }

  return {
    async run<T>(start: () => Promise<T>, signal: AbortSignal): Promise<T> {
      while (runs.size >= assistantLimits.plannerConcurrency) {
        if (signal.aborted) throw signal.reason || new Error('模型等待已中止');
        if ([...runs.values()].every(active => active.aborted)) {
          throw new WorkbenchError('PLANNER_CAPACITY_STALLED', '先前模型进程收到停止请求后仍未退出，暂时无法启动新的规划');
        }
        await waitForChange(signal);
      }
      if (signal.aborted) throw signal.reason || new Error('模型等待已中止');
      const work = Promise.resolve().then(start);
      runs.set(work, signal);
      void work.then(() => runs.delete(work), () => runs.delete(work));
      return abortable(work, signal);
    },
  };
}
