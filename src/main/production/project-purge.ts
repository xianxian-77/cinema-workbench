import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ensure } from '../core/files';
import type { ProductionProject, ProductionTask } from '../../shared/production-types';
import type { AssistantChat } from '../../shared/assistant-conversations';
import type { Session } from './assistant-types';
import type { Store } from '../core/store';
import {deleteChatMessages, initializeChatStorage} from './assistant-chat-store';
import {groupProjectIds, ownerProjectId} from './episodes';

type PendingCleanup = {id: string; relativePath: string; projectId: string};

export interface ProjectPurgeRetryPort {
  root: string;
  store: Pick<Store,'list'|'delete'>;
}

export interface ProjectPurgePort {
  root: string;
  store: Pick<Store,'get'|'put'|'list'|'delete'|'execute'|'query'|'transaction'|'entries'>;
  projectRoot: (id:string) => string;
  uid: () => string;
  emit: () => void;
}

export async function retryProjectPurges(runtime: ProjectPurgeRetryPort) {
  const root = path.resolve(runtime.root);
  for (const record of runtime.store.list<PendingCleanup>('project-purge-pending')) {
    const target = path.resolve(root, record.relativePath);
    if (path.dirname(target) !== root || !/^\.purging-[0-9a-f-]{36}$/i.test(record.relativePath)) continue;
    try {
      const directory = await fs.lstat(target).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return undefined;
      });
      if (directory && (!directory.isDirectory() || directory.isSymbolicLink() || path.dirname(await fs.realpath(target)) !== await fs.realpath(root))) continue;
      if (directory) await fs.rm(target, {recursive: true, force: true});
      runtime.store.delete('project-purge-pending', record.id);
    } catch {}
  }
  return {pending: runtime.store.list<PendingCleanup>('project-purge-pending').length};
}

export async function purgeProject(runtime: ProjectPurgePort, project: ProductionProject) {
  const {store} = runtime;
  initializeChatStorage(store);
  ensure(ownerProjectId(store, project.id) === project.id, '请从项目回收站清理整部项目');
  const projectIds = groupProjectIds(store, project.id);
  const scope = new Set(projectIds);
  const root = path.resolve(runtime.root);
  const directories: Array<{target: string; staged: string; cleanup: PendingCleanup}> = [];
  for (const id of projectIds) {
    const target = path.resolve(runtime.projectRoot(id));
    ensure(path.dirname(target) === root && path.basename(target) === id && target !== root, '项目目录无效，无法清理');
    const directory = await fs.lstat(target).catch(error => {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return undefined;});
    ensure(!directory || directory.isDirectory() && !directory.isSymbolicLink(), '项目目录异常，无法清理');
    if (!directory) continue;
    ensure(path.dirname(await fs.realpath(target)) === await fs.realpath(root), '项目目录不在工作区，无法清理');
    const cleanup = {id: runtime.uid(), relativePath: '', projectId: id};
    cleanup.relativePath = `.purging-${cleanup.id}`;
    directories.push({target, staged: path.join(root, cleanup.relativePath), cleanup});
  }
  const tasks = store.list<ProductionTask>('task').filter(task => scope.has(task.projectId));
  const sessions = store.list<Session>('assistant-session').filter(session => session.projectId && scope.has(session.projectId));
  const chats = store.list<AssistantChat>('assistant-chat').filter(chat => scope.has(chat.projectId));
  const keys = new Map<string, Set<string>>();
  const add = (kind: string, id: string) => {
    if (!keys.has(kind)) keys.set(kind, new Set());
    keys.get(kind)!.add(id);
  };
  for (const id of projectIds) {add('project', id); add('submission-ledger', id);}
  for (const task of tasks) {
    add('task', task.id);
    add('wechat-task', task.id);
    add('task-history-hidden', `media:${task.id}`);
  }
  for (const session of sessions) {
    add('assistant-session', session.id);
    add('task-history-hidden', `assistant:${session.id}`);
  }
  for (const chat of chats) {
    add('assistant-chat', chat.id);
    add('assistant-chat-messages', chat.id);
  }
  for (const kind of ['batch', 'shot-history', 'assistant-draft-audit', 'assistant-draft-video-check', 'assistant-chat-submission', 'assistant-chat-attachment', 'frame-prompt-task', 'frame-previs-task', 'frame-content-timing', 'frame-content-candidate', 'media-prompt-cache-check', 'media-prompt-compiled', 'frame-breakdown-history', 'frame-import','frame-legacy-state']) {
    for (const entry of store.entries<{projectId?: string}>(kind)) if (entry.value.projectId && scope.has(entry.value.projectId)) {add(kind, entry.id); if(kind==='frame-prompt-task')add('task-history-hidden', `frame:${entry.id}`);if(kind==='frame-previs-task')add('task-history-hidden', `previs:${entry.id}`);}
  }
  for (const entry of store.entries<unknown>('assistant-workspace')) if (projectIds.some(id => entry.id.endsWith(`:${id}`))) add('assistant-workspace', entry.id);
  const staged: typeof directories = [];
  try {
    for (const directory of directories) {await fs.rename(directory.target, directory.staged); staged.push(directory);}
    store.transaction(() => {
      for (const chat of chats) deleteChatMessages(store, chat.id);
      for (const [kind, ids] of keys) for (const id of ids) store.delete(kind, id);
      for (const directory of directories) store.put('project-purge-pending', directory.cleanup.id, directory.cleanup);
    });
  } catch (error) {
    for (const directory of staged.reverse()) await fs.rename(directory.staged, directory.target);
    throw error;
  }
  let cleanupPending = false;
  for (const directory of directories) {
    let pending = false;
    await fs.rm(directory.staged, {recursive: true, force: true}).catch(() => {pending = cleanupPending = true;});
    if (!pending) store.delete('project-purge-pending', directory.cleanup.id);
  }
  runtime.emit();
  return {id: project.id, deleted: true, cleanupPending};
}
