import type {FramePromptTask} from '../../shared/frame-types';
import type {FramePrevisTask} from '../../shared/frame-previs';
import { createHash } from 'node:crypto';
import { ensure } from '../core/files';
import type { Bootstrap, SkillRecord, TrainingJob } from '../../shared/types';
import { skillReviewState } from '../../shared/skill-review';
import type { ProductionTask } from '../../shared/production-types';
import { hasPendingAssistantWork, type Session } from './assistant-types';
import type { ProductionOptions,ProductionRuntime } from './contracts';
import type {Store} from '../core/store';
import { blocksNewSubmission } from './queue';

type HiddenTask = {key: string; fingerprint: string; archivedAt: string};
const kind = 'task-history-hidden';
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export type TaskHistoryPort=Pick<ProductionRuntime,'timestamp'> & {
  store:Pick<Store,'get'|'list'|'put'|'delete'|'transaction'>;
  options:Pick<ProductionOptions,'emit'> & {core:Pick<ProductionOptions['core'],'call'>};
};
export async function handleTaskHistory(action: string, input: Record<string, unknown>, runtime: TaskHistoryPort) {
  const records = runtime.store.list<HiddenTask>(kind);
  const keys = action === 'taskHistory.list' ? records.map(record => record.key) : input.keys;
  ensure(Array.isArray(keys) && (action === 'taskHistory.list' || keys.length <= 10000) && keys.every(key => typeof key === 'string' && /^(media|training|assistant|frame|previs|library):[^\s:]{1,1000}$/.test(key)), '任务历史列表无效');
  const unique = [...new Set(keys as string[])];
  let library: Pick<Bootstrap, 'jobs' | 'skills'> | undefined;
  if ([...unique, ...records.map(record => record.key)].some(key => key.startsWith('training:'))) library = await runtime.options.core.call('bootstrap') as Bootstrap;
  const current = (key: string): {completed: boolean; fingerprint: string} | undefined => {
    const separator = key.indexOf(':');
    const source = key.slice(0, separator);
    const id = key.slice(separator + 1);
    if(source==='library'){const entry=runtime.store.get<import('../../shared/library-assets').LibraryAsset>('library-asset',id);return entry?{completed:entry.status==='completed',fingerprint:fingerprint([entry.id,entry.updatedAt])}:undefined;}
    if (source === 'previs') {const task=runtime.store.get<FramePrevisTask>('frame-previs-task',id);return task ? {completed:task.status==='completed'&&!!task.adoptedProgramId,fingerprint:fingerprint([task.status,task.updatedAt,task.adoptedProgramId])} : undefined;}
    if (source === 'frame') {const task=runtime.store.get<FramePromptTask>('frame-prompt-task',id);return task ? {completed:['completed','cancelled'].includes(task.status),fingerprint:fingerprint([task.status,task.updatedAt])} : undefined;}
    if (source === 'media') {
      const task = runtime.store.get<ProductionTask>('task', id);
      return task ? {completed: ['completed', 'cancelled'].includes(task.status) && !blocksNewSubmission(task), fingerprint: fingerprint(task)} : undefined;
    }
    if (source === 'assistant') {
      const session = runtime.store.get<Session>('assistant-session', id);
      return session ? {completed: session.status === 'complete' && !hasPendingAssistantWork(session), fingerprint: fingerprint(session)} : undefined;
    }
    const job = library?.jobs.find((job: TrainingJob) => job.id === id);
    const skill = job && library?.skills.find((skill: SkillRecord) => skill.id === job.skillId);
    const review = job ? skillReviewState(job, skill) : undefined;
    const completed = Boolean(job?.status === 'completed' && (!review?.associated || review.current && review.approved));
    return job ? {completed, fingerprint: fingerprint([job, skill])} : undefined;
  };
  const changed: string[] = [];
  if (action === 'taskHistory.archive') {
    const validated = unique.map(key => {
      const task = current(key);
      ensure(task?.completed, '仅可清理已完成或已明确停止的任务；进行中、待确认、失败或结果不明的任务需先处理');
      return {key, fingerprint: task.fingerprint, archivedAt: runtime.timestamp()};
    });
    runtime.store.transaction(() => {
      for (const record of validated) {
        runtime.store.put(kind, record.key, record);
        changed.push(record.key);
      }
    });
  } else if (action === 'taskHistory.restore') {
    runtime.store.transaction(() => {
      for (const key of unique) {
        runtime.store.delete(kind, key);
        changed.push(key);
      }
    });
  }
  const hiddenKeys: string[] = [];
  const saved = runtime.store.list<HiddenTask>(kind);
  runtime.store.transaction(() => {
    for (const record of saved) {
      const task = current(record.key);
      if (task?.completed && task.fingerprint === record.fingerprint) hiddenKeys.push(record.key);
      else runtime.store.delete(kind, record.key);
    }
  });
  if (action !== 'taskHistory.list') runtime.options.emit();
  return action === 'taskHistory.list' ? {hiddenKeys} : {hiddenKeys, changed};
}
