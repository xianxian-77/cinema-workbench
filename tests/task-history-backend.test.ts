import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Store} from '../src/main/core/store';
import {createProductionService} from '../src/main/production/service';
import type {Bootstrap, SkillRecord, TrainingJob} from '../src/shared/types';
import type {ProductionProject, ProductionTask} from '../src/shared/production-types';
import type {Session} from '../src/main/production/assistant-types';

const at = '2026-10-30T08:00:00Z';
type History = {hiddenKeys: string[]; changed?: string[]};
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-history-'));
  const library = {jobs: [] as TrainingJob[], skills: [] as SkillRecord[]};
  const options = {
    dataDir: directory, ffmpeg: '', ffprobe: '',
    imageSecrets: {get: async () => undefined, set: async () => {}},
    wechatSecrets: {get: async () => undefined, set: async () => {}},
    core: {call: async (action: string, input?: unknown) => {
      if (action === 'bootstrap') return library as unknown as Bootstrap;
      if (action === 'jobs.get') return library.jobs.find(job => job.id === (input as {id: string}).id);
      throw new Error(action);
    }, runProduction: async () => ({text: '{}'})},
    emit() {},
    createWechat: () => ({login: async () => ({url: '', qrCode: '', imageDataUrl: ''}), checkLogin: async () => ({connected: false, detail: ''}), start() {}, stop() {}, status: () => ({connected: false, detail: ''})}),
  };
  const service = await createProductionService(options);
  const store = new Store(path.join(directory, 'production'));
  const call = <T = unknown>(action: string, payload?: Record<string, unknown>) => service.dispatch({action, payload}) as Promise<T>;
  const project = await call<ProductionProject>('projects.create', {title: '待清理短片'});
  const task = (id: string, status: ProductionTask['status'], patch: Partial<ProductionTask> = {}) => ({id, projectId: project.id, targetId: 'asset', kind: 'image' as const, status, prompt: '', inputRevisionIds: [], createdAt: at, updatedAt: at, ...patch});
  return {directory, store, service, options, library, call, project, task, close: async () => {service.close(); store.close(); await fs.rm(directory, {recursive: true, force: true});}};
}

test('completed history is hidden and restored without deleting source tasks or products, then survives restart', async () => {
  const f = await fixture();
  let reopened: Awaited<ReturnType<typeof createProductionService>> | undefined;
  try {
    const task = f.task('done', 'completed', {filePath: 'output.png'});
    f.store.put('task', task.id, task);
    await fs.writeFile(path.join(f.service.projectRoot(f.project.id), 'output.png'), 'saved product');
    assert.deepEqual((await f.call<History>('taskHistory.archive', {keys: ['media:done']})).hiddenKeys, ['media:done']);
    assert.deepEqual(f.store.get('task', task.id), task);
    assert.equal(await fs.readFile(path.join(f.service.projectRoot(f.project.id), 'output.png'), 'utf8'), 'saved product');
    f.service.close();
    reopened = await createProductionService(f.options);
    assert.deepEqual(await reopened.dispatch({action: 'taskHistory.list'}), {hiddenKeys: ['media:done']});
    assert.deepEqual(await reopened.dispatch({action: 'taskHistory.restore', payload: {keys: ['media:done']}}), {hiddenKeys: [], changed: ['media:done']});
    assert.deepEqual(f.store.get('task', task.id), task);
  } finally {reopened?.close(); await f.close();}
});

test('history rejects running, failed, paused and unresolved cancellation atomically, and a new result reappears', async () => {
  const f = await fixture();
  try {
    f.store.put('task', 'done', f.task('done', 'completed'));
    for (const status of ['queued', 'running', 'pending', 'unknown', 'failed'] as const) {
      f.store.put('task', status, f.task(status, status));
      await assert.rejects(f.call('taskHistory.archive', {keys: ['media:done', `media:${status}`]}), /仅可清理/);
      assert.deepEqual(await f.call('taskHistory.list'), {hiddenKeys: []});
    }
    f.store.put('task', 'cancelled', f.task('cancelled', 'cancelled', {remoteId: 'remote', submissionState: 'submitted'}));
    await assert.rejects(f.call('taskHistory.archive', {keys: ['media:cancelled']}), /仅可清理/);
    f.store.put('task', 'cancelled', f.task('cancelled', 'cancelled', {remoteResolution: 'not-submitted'}));
    await f.call('taskHistory.archive', {keys: ['media:cancelled', 'media:done']});
    f.store.put('task', 'done', f.task('done', 'completed', {filePath: 'new-result.png'}));
    assert.deepEqual(await f.call('taskHistory.list'), {hiddenKeys: ['media:cancelled']});
    f.store.put('task', 'cancelled', f.task('cancelled', 'queued'));
    assert.deepEqual(await f.call('taskHistory.list'), {hiddenKeys: []});
  } finally {await f.close();}
});

test('training review versions and assistant approvals stay actionable; later source changes unhide all task kinds', async () => {
  const f = await fixture();
  try {
    const job = {id: 'research', status: 'completed', skillId: 'style', updatedAt: at, reports: [{round: 1, skillVersion: '1.0', structure: 'passed', behavior: 'passed', cases: [], createdAt: at}]} as unknown as TrainingJob;
    const skill = {id: 'style', version: '1.0', sourceJobId: job.id, quality: {human: 'pending'}} as SkillRecord;
    f.library.jobs.push(job);
    f.library.skills.push(skill);
    await assert.rejects(f.call('taskHistory.archive', {keys: ['training:research']}), /仅可清理/);
    skill.quality.human = 'approved';
    await f.call('taskHistory.archive', {keys: ['training:research']});
    const session = {id: 'assistant', status: 'complete', projectId: f.project.id, updatedAt: at} as Session;
    f.store.put('assistant-session', session.id, {...session, pending: {action: 'assets.adopt'}});
    await assert.rejects(f.call('taskHistory.archive', {keys: ['assistant:assistant']}), /仅可清理/);
    f.store.put('assistant-session', session.id, session);
    await f.call('taskHistory.archive', {keys: ['assistant:assistant']});
    assert.equal((await f.call<History>('taskHistory.list')).hiddenKeys.length, 2);
    skill.version = '1.1';
    f.store.put('assistant-session', session.id, {...session, status: 'running'});
    assert.deepEqual(await f.call('taskHistory.list'), {hiddenKeys: []});
    job.status = 'review';
    await assert.rejects(f.call('taskHistory.archive', {keys: ['training:research']}), /仅可清理/);
  } finally {await f.close();}
});

test('assistant overview and history cleanup share pending-work detection for approvals, calls, waits and uncertain results', async () => {
  const f = await fixture();
  try {
    for (const pending of [{pending: {action: 'assets.adopt'}}, {inFlight: {action: 'assets.generate'}}, {waits: [{kind: 'task', id: 'remote'}]}, {uncertain: ['unknown-call']}]) {
      f.store.put('assistant-session', 'session', {id: 'session', status: 'complete', projectId: f.project.id, ...pending});
      const [overview] = await f.call<Array<{hasPendingWork: boolean}>>('assistant.status');
      assert.equal(overview.hasPendingWork, true);
      await assert.rejects(f.call('taskHistory.archive', {keys: ['assistant:session']}), /仅可清理/);
    }
    f.store.put('assistant-session', 'session', {id: 'session', status: 'complete', projectId: f.project.id});
    const [overview] = await f.call<Array<{hasPendingWork: boolean}>>('assistant.status');
    assert.equal(overview.hasPendingWork, false);
    assert.deepEqual((await f.call<History>('taskHistory.archive', {keys: ['assistant:session']})).hiddenKeys, ['assistant:session']);
  } finally {await f.close();}
});

test('purge requires an archived, explicitly confirmed, idle project and removes only its own files and rows', async () => {
  const f = await fixture();
  try {
    const other = await f.call<ProductionProject>('projects.create', {title: '保留项目'});
    const original = f.service.projectRoot(f.project.id);
    const otherRoot = f.service.projectRoot(other.id);
    await fs.writeFile(path.join(original, 'output.png'), 'remove');
    await fs.writeFile(path.join(otherRoot, 'output.png'), 'keep');
    await assert.rejects(f.call('projects.purge', {id: f.project.id, confirmation: f.project.title}), /只能永久删除回收站/);
    await f.call('projects.archive', {id: f.project.id});
    await assert.rejects(f.call('projects.purge', {id: f.project.id}), /制作参数无效：payload.confirmation 缺失/);
    assert.ok(f.store.get('project', f.project.id));
    assert.equal(await fs.readFile(path.join(original, 'output.png'), 'utf8'), 'remove');
    const task = f.task('done', 'completed');
    f.store.put('task', task.id, task);
    f.store.put('task', 'other-task', {...task, id: 'other-task', projectId: other.id});
    f.store.put('assistant-chat', 'chat', {id: 'chat', projectId: f.project.id});
    f.store.put('assistant-chat-messages', 'chat', {messages: [{text: '删除聊天'}]});
    f.store.put('assistant-chat', 'other-chat', {id: 'other-chat', projectId: other.id});
    f.store.put('assistant-chat-messages', 'other-chat', {messages: [{text: '保留聊天'}]});
    f.store.put('assistant-chat-submission', 'submission', {projectId: f.project.id, state: 'settled'});
    f.store.put('shot-history', 'history', {projectId: f.project.id});
    for(const kind of ['media-prompt-cache-check','media-prompt-compiled']){
      f.store.put(kind,'own-cache',{projectId:f.project.id});f.store.put(kind,'other-cache',{projectId:other.id});
    }
    f.store.put('assistant-workspace', `owner:${f.project.id}`, {goal: '清理'});
    f.store.put('assistant-workspace', `owner:${other.id}`, {goal: '保留'});
    const result = await f.call<{deleted: boolean}>('projects.purge', {id: f.project.id, confirmation: f.project.title});
    assert.equal(result.deleted, true);
    for(const kind of ['media-prompt-cache-check','media-prompt-compiled']){
      assert.equal(f.store.get(kind,'own-cache'),undefined);assert.ok(f.store.get(kind,'other-cache'));
    }
    await assert.rejects(fs.access(original), /ENOENT/);
    assert.equal(await fs.readFile(path.join(otherRoot, 'output.png'), 'utf8'), 'keep');
    for (const [kind, id] of [['project', f.project.id], ['task', task.id], ['assistant-chat', 'chat'], ['assistant-chat-messages', 'chat'], ['assistant-chat-submission', 'submission'], ['shot-history', 'history'], ['assistant-workspace', `owner:${f.project.id}`]]) assert.equal(f.store.get(kind, id), undefined, kind);
    for (const [kind, id] of [['project', other.id], ['task', 'other-task'], ['assistant-chat', 'other-chat'], ['assistant-chat-messages', 'other-chat'], ['assistant-workspace', `owner:${other.id}`]]) assert.ok(f.store.get(kind, id), kind);
    await assert.rejects(f.call('projects.restore', {id: f.project.id}), /找不到项目/);
    await assert.rejects(f.call('conversations.create', {projectId: f.project.id}), /找不到项目/);
  } finally {await f.close();}
});

test('archive and purge reject unsettled remote results, active research and active assistant messages', async () => {
  const f = await fixture();
  try {
    f.store.put('task', 'uncertain', f.task('uncertain', 'cancelled', {kind: 'video', remoteId: 'remote'}));
    await assert.rejects(f.call('projects.archive', {id: f.project.id}), /进行中或结果不明/);
    f.store.delete('task', 'uncertain');
    await f.call('projects.archive', {id: f.project.id});
    f.store.put('task', 'running', f.task('running', 'running'));
    await assert.rejects(f.call('projects.purge', {id: f.project.id, confirmation: f.project.title}), /进行中或结果不明/);
    f.store.delete('task', 'running');
    f.store.put('assistant-chat-submission', 'pending', {projectId: f.project.id, state: 'pending'});
    await assert.rejects(f.call('projects.purge', {id: f.project.id, confirmation: f.project.title}), /待回报的对话/);
    f.store.delete('assistant-chat-submission', 'pending');
    f.library.jobs.push({id: 'research', status: 'running'} as TrainingJob);
    f.store.put('project', f.project.id, {...f.project, archivedAt: at, trainingJobId: 'research'});
    await assert.rejects(f.call('projects.purge', {id: f.project.id, confirmation: f.project.title}), /正在训练/);
    assert.ok(f.store.get('project', f.project.id));
    await assert.rejects(f.call('conversations.create', {projectId: f.project.id}), /回收站/);
  } finally {await f.close();}
});

for (const pending of [
  {label: 'paused assistant with uncertain results', status: 'paused', uncertain: ['unverified-request']},
  {label: 'complete assistant with unfinished waits', status: 'complete', waits: [{kind: 'task', id: 'unverified-task'}]},
]) {
  test(`archive and purge preserve a ${pending.label} even without blocking media tasks`, async () => {
    const f = await fixture();
    try {
      const session = {id: 'pending-session', projectId: f.project.id, status: pending.status, waits: pending.waits, uncertain: pending.uncertain};
      f.store.put('assistant-session', session.id, session);
      const retained = f.store.get('assistant-session', session.id);
      const directory = f.service.projectRoot(f.project.id);
      await fs.writeFile(path.join(directory, 'retained.txt'), 'keep unknown result context');
      assert.equal(f.store.list('task').length, 0);
      await assert.rejects(f.call('projects.archive', {id: f.project.id}), /结果待核对/);
      assert.equal(f.store.get<ProductionProject>('project', f.project.id)?.archivedAt, undefined);
      f.store.put('project', f.project.id, {...f.project, archivedAt: at});
      await assert.rejects(f.call('projects.purge', {id: f.project.id, confirmation: f.project.title}), /结果待核对/);
      assert.equal(f.store.get<ProductionProject>('project', f.project.id)?.archivedAt, at);
      assert.deepEqual(f.store.get('assistant-session', session.id), retained);
      assert.equal(await fs.readFile(path.join(directory, 'retained.txt'), 'utf8'), 'keep unknown result context');
      assert.equal(f.store.list('project-purge-pending').length, 0);
    } finally {await f.close();}
  });
}

test('failed file cleanup remains retryable and survives a restart without touching unrelated paths', async context => {
  const f = await fixture();
  let reopened: Awaited<ReturnType<typeof createProductionService>> | undefined;
  try {
    await f.call('projects.archive', {id: f.project.id});
    const remove = fs.rm.bind(fs);
    const failure = context.mock.method(fs, 'rm', async (...args: Parameters<typeof fs.rm>) => {
      if (String(args[0]).includes('.purging-')) throw new Error('file temporarily locked');
      return remove(...args);
    });
    assert.deepEqual(await f.call('projects.purge', {id: f.project.id, confirmation: f.project.title}), {id: f.project.id, deleted: true, cleanupPending: true});
    assert.equal(f.store.list('project-purge-pending').length, 1);
    assert.equal((await f.call<{pendingProjectCleanup: number}>('state')).pendingProjectCleanup, 1);
    assert.deepEqual(await f.call('projects.cleanup'), {pending: 1});
    const pending = f.store.list<{relativePath: string}>('project-purge-pending')[0];
    await fs.access(path.join(f.directory, 'production', 'projects', pending.relativePath));
    failure.mock.restore();
    f.service.close();
    reopened = await createProductionService(f.options);
    assert.equal(f.store.list('project-purge-pending').length, 0);
    await assert.rejects(fs.access(path.join(f.directory, 'production', 'projects', pending.relativePath)), /ENOENT/);
  } finally {context.mock.restoreAll(); reopened?.close(); await f.close();}
});

test('archive rechecks pending assistant work after the research lookup resolves', async () => {
  const f = await fixture();
  try {
    f.store.put('project', f.project.id, {...f.project, trainingJobId: 'research'});
    const call = f.options.core.call;
    f.options.core.call = async (action, input) => {
      if (action === 'jobs.get') {
        f.store.put('assistant-chat-submission', 'late-message', {projectId: f.project.id, state: 'pending'});
        return {id: 'research', status: 'completed'} as TrainingJob;
      }
      return call(action, input);
    };
    await assert.rejects(f.call('projects.archive', {id: f.project.id}), /待回报的对话/);
    assert.equal(f.store.get<ProductionProject>('project', f.project.id)?.archivedAt, undefined);
  } finally {await f.close();}
});

test('purge rejects a project directory symlink and pending cleanup rejects an escaping record', async () => {
  const f = await fixture();
  try {
    const original = f.service.projectRoot(f.project.id);
    const outside = path.join(f.directory, 'keep-outside');
    await fs.rename(original, outside);
    await fs.writeFile(path.join(outside, 'keep.txt'), 'do not remove');
    await fs.symlink(outside, original, 'dir');
    await f.call('projects.archive', {id: f.project.id});
    await assert.rejects(f.call('projects.purge', {id: f.project.id, confirmation: f.project.title}), /项目目录异常/);
    f.store.put('project-purge-pending', 'invalid', {id: 'invalid', relativePath: '../../keep-outside', projectId: f.project.id});
    assert.deepEqual(await f.call('projects.cleanup'), {pending: 1});
    assert.equal(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8'), 'do not remove');
    assert.ok(f.store.get('project', f.project.id));
  } finally {await f.close();}
});

test('internally accumulated history can exceed the request batch limit and stale marks are pruned', async () => {
  const f = await fixture();
  try {
    f.store.transaction(() => {
      for (let index = 0; index < 10001; index++) f.store.put('task-history-hidden', `media:missing-${index}`, {key: `media:missing-${index}`, fingerprint: '', archivedAt: at});
    });
    assert.deepEqual(await f.call('taskHistory.list'), {hiddenKeys: []});
    assert.equal(f.store.list('task-history-hidden').length, 0);
  } finally {await f.close();}
});

test('purging a project removes FRAME raw drafts and durable prompt records only within its project group',async()=>{
  const f=await fixture();try{
    for(const kind of ['frame-prompt-task','frame-content-candidate','frame-breakdown-history','frame-import']){
      f.store.put(kind,kind,{id:kind,projectId:f.project.id,status:'failed',request:{privateScript:'private draft'}});
      f.store.put(kind,kind+'-other',{projectId:'other',request:{privateScript:'other draft'}});
    }
    f.store.put('task-history-hidden','frame:frame-prompt-task',{key:'frame:frame-prompt-task'});
    await f.call('projects.archive',{id:f.project.id});await f.call('projects.purge',{id:f.project.id,confirmation:f.project.title});
    for(const kind of ['frame-prompt-task','frame-content-candidate','frame-breakdown-history','frame-import'])assert.deepEqual(f.store.entries(kind).map(entry=>entry.id),[kind+'-other']);
    assert.equal(f.store.get('task-history-hidden','frame:frame-prompt-task'),undefined);
  }finally{await f.close();}
});
