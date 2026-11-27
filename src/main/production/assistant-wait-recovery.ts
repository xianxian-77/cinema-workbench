import type {Store} from '../core/store';
import type {ProductionRuntime} from './contracts';
import type {Session} from './assistant-types';
import type {AssistantWait} from './assistant-tools';

type WaitRuntime = Pick<ProductionRuntime,'getProject'|'timestamp'> & {
  options: {core: {call(action:'jobs.get', input:{id:string}):Promise<unknown>}};
};

function missingHandle(error: unknown): boolean {
  return /找不到任务|任务不存在|not found/i.test(error instanceof Error ? error.message : String(error));
}

const activeTaskStatuses = new Set(['queued', 'running', 'pending']);
const activePrevisStatuses = new Set(['planning', 'rendering']);
const actionableJobStatuses = new Set(['queued', 'running', 'review', 'completed', 'failed']);

/** Remove waits whose backing work is terminal or missing; transient lookup failures remain blocking. */
export async function reconcileOrphanedAssistantWaits(
  store: Pick<Store,'get'|'list'|'put'>,
  runtime: WaitRuntime,
): Promise<number> {
  let changed = 0;
  for (const session of store.list<Session>('assistant-session')) {
    // A waiting/ready session still belongs to the normal continuation path.
    // Reconciliation is only for startup leftovers that cannot drain themselves.
    if (session.status !== 'paused') continue;
    if (!session.waits?.length) continue;
    const project = session.projectId
      ? (() => {
          try {return runtime.getProject(session.projectId!);}
          catch {return undefined;}
        })()
      : undefined;
    const retained: AssistantWait[] = [];
    const removed: AssistantWait[] = [];
    for (const wait of session.waits) {
      let orphaned = false;
      if (wait.kind === 'task') {
        try {
          const task = store.get<{status?: string}>('task', wait.id);
          orphaned = !task || !activeTaskStatuses.has(task.status || '');
        }
        catch {orphaned = true;}
      } else if (wait.kind === 'prompt') {
        orphaned = !store.get('frame-prompt-task', wait.id);
      } else if (wait.kind === 'previs') {
        const task = store.get<{status?: string}>('frame-previs-task', wait.id);
        orphaned = !task || !activePrevisStatuses.has(task.status || '');
      } else if (project?.trainingJobId !== wait.id) {
        orphaned = true;
      } else {
        try {
          const job = await runtime.options.core.call('jobs.get', {id: wait.id}) as {status?: string};
          orphaned = !actionableJobStatuses.has(job.status || '');
        }
        catch (error) {orphaned = missingHandle(error);}
      }
      (orphaned ? removed : retained).push(wait);
    }
    if (!removed.length) continue;
    if (retained.length) session.waits = retained;
    else delete session.waits;
    session.history.push({
      role: 'system',
      text: `已收口 ${removed.length} 个结束或失效的后台等待：${removed.map(wait => `${wait.kind}:${wait.id}`).join('、')}。`,
    });
    session.updatedAt = runtime.timestamp();
    store.put('assistant-session', session.id, session);
    changed++;
  }
  return changed;
}
