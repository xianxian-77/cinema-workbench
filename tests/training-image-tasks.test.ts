import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createProductionService, type ProductionOptions} from '../src/main/production/service';
import {Store} from '../src/main/core/store';
import {TrainingImageTaskError} from '../src/main/production/training-images';
import {SubmissionRejectedError, SubmissionUnknownError} from '../src/main/production/adapters';
import type {ImageGenerationInput, ImageResult, ProductionProject} from '../src/shared/production-types';
import type {TrainingImageRequest, TrainingImageTask} from '../src/shared/training-image-types';

async function fixture(t: {after(fn: () => unknown): void}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'training-image-tasks-'));
  const submitted: ImageGenerationInput[] = [], queried: string[] = [];
  let submit: ((input: ImageGenerationInput) => Promise<ImageResult>) | undefined;
  let query: ((id: string, output: string) => Promise<ImageResult>) | undefined;
  const image = async (output: string, name = 'result.png') => {
    await fs.mkdir(output, {recursive: true}); const filePath = path.join(output, name);
    await sharp({create: {width: 20, height: 20, channels: 3, background: '#ab23cd'}}).png().toFile(filePath); return filePath;
  };
  let secret = 'fixture-secret';
  const secrets = {get: async () => secret, set: async (value: string) => {secret = value;}};
  const options: ProductionOptions = {
    dataDir: directory, ffmpeg: '/unused', ffprobe: '/unused', imageSecrets: secrets, wechatSecrets: secrets, emit() {},
    core: {call: async () => ({}), runProduction: async () => {throw new Error('No model call expected');}},
    adapters: {
      imageGenerate: async () => {throw new Error('Persistent training must use imageSubmit');},
      imageSubmit: async input => {submitted.push(input); return submit ? submit(input) : {status: 'completed', filePath: await image(input.outputDir)};},
      imageQuery: async (id, output) => {queried.push(id); return query ? query(id, output) : {status: 'completed', remoteId: id, filePath: await image(output)};},
      videoSubmit: async () => {throw new Error('No video call expected');}, videoQuery: async remoteId => ({status: 'pending', remoteId}),
      videoProbe: async () => ({ready: true, detail: ''}), videoLogin: async () => ({detail: ''}), videoLoginCheck: async () => ({connected: true, detail: ''}),
    },
    createWechat: () => ({login: async () => ({url: '', qrCode: '', imageDataUrl: ''}), checkLogin: async () => ({connected: false, detail: ''}), start() {}, stop() {}, status: () => ({connected: false, detail: ''})}),
  };
  let service = await createProductionService(options);
  const store = new Store(path.join(directory, 'production'));
  t.after(async () => {service.close(); await new Promise(resolve => setTimeout(resolve, 20)); store.close(); await fs.rm(directory, {recursive: true, force: true});});
  const call = <T = TrainingImageTask>(action: string, payload: Record<string, unknown> = {}) => service.dispatch({action: `training.images.${action}`, payload}) as Promise<T>;
  await service.dispatch({action: 'settings.save', payload: {image: {provider: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture-model', apiKey: secret}}});
  const reference = await image(path.join(directory, 'source'), 'reference.png');
  let n = 0;
  const request = (overrides: Partial<TrainingImageRequest> = {}): TrainingImageRequest => ({prompt: '完整规则编译后的实际提示词', references: [reference], outputDir: path.join(directory, `trial-${++n}`), signal: new AbortController().signal,
    meta: {skillId: 'skill-a', skillName: '训练电影', skillHash: 'hash-a', skillVersion: '0.1.1', requestKey: 'manual-a', identity: 'manual'}, ...overrides});
  return {directory, options, store, call, request, reference, submitted, queried, image,
    get service() {return service;}, setSubmit(fn: typeof submit) {submit = fn;}, setQuery(fn: typeof query) {query = fn;},
    setSecret(value: string) {secret = value;},
    ledger(kind: string, id: string) {return store.get<{count: number}>(kind, id)?.count || 0;},
    async project() {return await service.dispatch({action: 'projects.create', payload: {title: '关联项目', workflow: 'frame-v1', aspectRatio: '9:16'}}) as ProductionProject;},
    async restart() {service.close(); await new Promise(resolve => setTimeout(resolve, 20)); service = await createProductionService(options);},
  };
}
async function failure(operation: Promise<unknown>) {
  try {await operation; assert.fail('expected a persistent task failure');}
  catch (error) {assert.ok(error instanceof TrainingImageTaskError, String(error)); assert.match(error.message, /训练图片任务:/); return error;}
}

test('训练生图持久保存真实输入与来源，共用关联项目额度但不污染制作资产', async t => {
  const f = await fixture(t), project = await f.project();
  const request = f.request(); request.meta.projectId = project.id;
  const result = await f.service.generateTrainingImage(request);
  const [task] = await f.call<TrainingImageTask[]>('list', {skillId: 'skill-a'});
  assert.equal(task.status, 'completed'); assert.equal(task.actualPrompt, request.prompt);
  assert.equal(task.source.projectTitle, project.title); assert.equal(task.source.skillName, '训练电影');
  assert.equal(task.executionSettings.aspectRatio, '9:16'); assert.equal(task.executionSettings.model, 'fixture-model');
  assert.equal(f.submitted[0].executionSettings?.aspectRatio, '9:16');
  assert.ok(task.referencePaths[0].startsWith(path.join(f.directory, 'production', 'training-images')));
  assert.notEqual(task.referencePaths[0], f.reference); assert.ok(result.startsWith(request.outputDir));
  assert.equal(f.ledger('submission-ledger', project.id), 1); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 0);
  assert.equal(f.store.list('task').length, 0); assert.equal(f.store.get<ProductionProject>('project', project.id)?.assets.length, 0);
  assert.equal((await f.call<{filename: string}>('asset', {taskId: task.id})).filename, task.filePath);
});

test('training image generation omits unrelated rich history before preparation and reservation',async t=>{
  const originalList=Store.prototype.list,originalQuery=Store.prototype.query;
  let checkedQueries=0;
  Store.prototype.list=function<T>(kind:string):T[]{
    assert.notEqual(kind,'training-image-task','generation must use scoped SQL');
    return originalList.call(this,kind) as T[];
  };
  Store.prototype.query=function<T>(sql:string,parameters:Array<string|number|null>=[]):T[]{
    const rows=originalQuery.call(this,sql,parameters) as T[];
    if(sql.includes('training-image-task')){
      checkedQueries++;
      for(const row of rows)assert.equal(String((row as {payload?:string}).payload||'').includes('UNRELATED_RICH_HISTORY'),false);
    }
    return rows;
  };
  t.after(()=>{Store.prototype.list=originalList;Store.prototype.query=originalQuery;});
  const f=await fixture(t);
  f.store.transaction(()=>{for(let index=0;index<1000;index++)f.store.put('training-image-task',`unrelated-${index}`,{
    id:`unrelated-${index}`,scope:'unrelated',source:{skillId:'other',requestKey:'other'},status:'completed',resolution:'completed',
    actualPrompt:'UNRELATED_RICH_HISTORY'.repeat(1024),referencePaths:[],referenceHashes:[],inputHash:'old',outputDir:'/fixture',createdAt:'',updatedAt:'',
  });});
  const result=await f.service.generateTrainingImage(f.request());
  assert.ok(result.endsWith('.png'));
  assert.equal(f.submitted.length,1);
  assert.equal(f.ledger('training-image-ledger','skill-a'),1);
  const current=await f.call<TrainingImageTask[]>('list',{skillId:'skill-a'});
  assert.equal(current.length,1);
  assert.equal(current[0].status,'completed');
  assert.ok(checkedQueries>=3,'startup, generation and reservation queries were intercepted');
});

test('同请求与实际内容跨目录复用完成图片，明确新请求仍新生成', async t => {
  const f = await fixture(t), first = f.request();
  const original = await f.service.generateTrainingImage(first);
  const newRef = path.join(f.directory, 'same-reference.png'); await fs.copyFile(f.reference, newRef);
  const next = f.request({references: [newRef]});
  const restored = await f.service.generateTrainingImage(next);
  assert.ok(restored.startsWith(next.outputDir)); assert.notEqual(original, restored); assert.equal(f.submitted.length, 1);
  await f.service.generateTrainingImage(f.request({meta: {...first.meta, requestKey: 'manual-new'}}));
  assert.equal(f.submitted.length, 2); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 2);
  assert.equal(f.store.list('project').length, 0);
});

test('独立Skill训练第500次可提交，之后不发请求且不清零额度', async t => {
  const f = await fixture(t); f.store.put('training-image-ledger', 'skill-a', {count: 499});
  await f.service.generateTrainingImage(f.request());
  const second = f.request(); second.meta.requestKey = 'next';
  const error = await failure(f.service.generateTrainingImage(second));
  assert.match(error.message, /500/); assert.equal(f.submitted.length, 1); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 500);
  assert.equal((await f.call('get', {taskId: error.taskId})).budgetReservation, undefined);
});

test('关联项目保留自定义低上限，训练与制作使用同一个ledger', async t => {
  const f = await fixture(t), project = await f.project();
  project.automationPolicy = {mode: 'manual', maxSubmissions: 2, maxRetries: 1}; f.store.put('project', project.id, project); f.store.put('submission-ledger', project.id, {count: 2});
  const request = f.request(); request.meta.projectId = project.id;
  const error = await failure(f.service.generateTrainingImage(request)); assert.match(error.message, /上限 2/);
  assert.equal(f.submitted.length, 0); assert.equal(f.ledger('submission-ledger', project.id), 2);
});

test('未知提交持久taskId并阻挡同Skill验证新key，核对后才恢复', async t => {
  const f = await fixture(t); f.setSubmit(async () => {throw new SubmissionUnknownError('network lost');});
  const unknown = await failure(f.service.generateTrainingImage(f.request())); assert.equal(unknown.status, 'unknown');
  const changed = f.request({prompt: '换提示词也不能避开原请求'}); changed.meta.requestKey = 'new-key'; changed.meta.skillHash = 'new-hash';
  const blocked = await failure(f.service.generateTrainingImage(changed)); assert.equal(blocked.taskId, unknown.taskId); assert.equal(f.submitted.length, 1);
  await assert.rejects(f.call('retry', {taskId: unknown.taskId}), /尚未核对/);
  await assert.rejects(f.call('reconcile', {taskId: unknown.taskId, resolution: 'failed', note: ''}), /依据/);
  await f.call('reconcile', {taskId: unknown.taskId, resolution: 'not-submitted', note: '服务端历史确认没有该请求'});
  f.setSubmit(undefined); await f.service.generateTrainingImage(changed);
  assert.equal(f.submitted.length, 2); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 2);
});

test('自动验证同case未决阻挡，另一case和另一Skill独立；完成后新hash允许下一轮', async t => {
  const f = await fixture(t), auto = f.request(); auto.meta.requestKey = auto.meta.identity = 'training:job:case:0';
  await f.service.generateTrainingImage(auto);
  const round2 = f.request({meta: {...auto.meta, skillHash: 'round2'}, prompt: '新一轮完整规则提示词'});
  await f.service.generateTrainingImage(round2); assert.equal(f.submitted.length, 2);
  f.setSubmit(async () => {throw new SubmissionUnknownError('lost');});
  const third = f.request({meta: {...auto.meta, skillHash: 'round3'}}); const error = await failure(f.service.generateTrainingImage(third));
  assert.equal((await failure(f.service.generateTrainingImage(f.request({meta: {...auto.meta, skillHash: 'round4'}})))).taskId, error.taskId);
  f.setSubmit(undefined);
  await f.service.generateTrainingImage(f.request({meta: {...auto.meta, requestKey: 'training:job:case:1', identity: 'training:job:case:1'}}));
  await f.service.generateTrainingImage(f.request({meta: {...auto.meta, skillId: 'skill-b'}}));
  assert.equal(f.submitted.length, 5);
});

test('并发同一验证请求只有一个实际提交，额度预留与任务状态原子落盘', async t => {
  const f = await fixture(t); let finish!: () => void;
  const gate = new Promise<void>(resolve => {finish = resolve;});
  f.setSubmit(async input => {
    const [record] = f.store.list<TrainingImageTask>('training-image-task');
    assert.equal(record.status, 'submitting'); assert.equal(record.budgetReservation?.submission, 1); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 1);
    await gate; return {status: 'completed', filePath: await f.image(input.outputDir)};
  });
  const first = f.service.generateTrainingImage(f.request());
  while (!f.submitted.length) await new Promise(resolve => setTimeout(resolve, 2));
  await failure(f.service.generateTrainingImage(f.request())); finish(); await first;
  assert.equal(f.submitted.length, 1);
});

test('已知远端任务保留编号，查询只取原任务，不重新提交或扣次数', async t => {
  const f = await fixture(t), controller = new AbortController();
  f.setSubmit(async () => {controller.abort(); return {status: 'pending', remoteId: 'original-remote'};});
  const error = await failure(f.service.generateTrainingImage(f.request({signal: controller.signal}))); assert.equal(error.status, 'pending');
  const completed = await f.call('query', {taskId: error.taskId});
  assert.equal(completed.status, 'completed'); assert.deepEqual(f.queried, ['original-remote']); assert.equal(f.submitted.length, 1); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 1);
});

test('关闭后重启不重提本地准备、提交未知或远端pending任务', async t => {
  const f = await fixture(t); await f.service.generateTrainingImage(f.request());
  const [base] = await f.call<TrainingImageTask[]>('list');
  for (const [id, status, remoteId] of [['local', 'preparing', undefined], ['unknown', 'submitting', undefined], ['remote', 'submitting', 'remote-id']] as const) {
    f.store.put('training-image-task', id, {...base, id, scope: id, status, resolution: undefined, remoteId, filePath: undefined, ...(id === 'local' ? {budgetReservation: undefined} : {})});
  }
  await f.restart(); const tasks = await f.call<TrainingImageTask[]>('list');
  assert.equal(tasks.find(task => task.id === 'local')?.status, 'paused');
  assert.equal(tasks.find(task => task.id === 'unknown')?.status, 'unknown');
  assert.equal(tasks.find(task => task.id === 'remote')?.status, 'pending');
  assert.ok(tasks.filter(task => task.id !== base.id).every(task => task.queuePaused));
  assert.equal(f.submitted.length, 1); assert.equal(f.queried.length, 0);
  const resumed = await f.call('resume', {taskId: 'remote'}); assert.equal(resumed.status, 'completed'); assert.equal(f.submitted.length, 1);
});

test('未知任务人工绑定远端编号后只查询；不能替换已记录编号', async t => {
  const f = await fixture(t); f.setSubmit(async () => {throw new SubmissionUnknownError('lost');});
  const error = await failure(f.service.generateTrainingImage(f.request()));
  f.setQuery(async id => ({status: 'pending', remoteId: id}));
  assert.equal((await f.call('query', {taskId: error.taskId, remoteId: 'found-original'})).remoteId, 'found-original');
  await assert.rejects(f.call('query', {taskId: error.taskId, remoteId: 'different'}), /不能替换/);
  assert.equal(f.submitted.length, 1);
});

test('人工导入原结果关闭unknown并保留核对依据和原额度', async t => {
  const f = await fixture(t); f.setSubmit(async () => {throw new SubmissionUnknownError('lost');});
  const error = await failure(f.service.generateTrainingImage(f.request()));
  const completed = await f.call('reconcile', {taskId: error.taskId, resolution: 'completed', note: '从服务端同一请求下载', filePath: f.reference});
  assert.equal(completed.status, 'completed'); assert.ok(completed.filePath?.startsWith(completed.outputDir)); assert.equal(completed.reconciliation?.note, '从服务端同一请求下载');
  assert.equal(f.ledger('training-image-ledger', 'skill-a'), 1); assert.equal(f.submitted.length, 1);
});

test('明确失败可手动重试保存的输入副本，删掉原参考图也不丢素材', async t => {
  const f = await fixture(t); f.setSubmit(async () => {throw new SubmissionRejectedError('rejected');});
  const error = await failure(f.service.generateTrainingImage(f.request()));
  await fs.unlink(f.reference); f.setSubmit(undefined);
  const retried = await f.call('retry', {taskId: error.taskId});
  assert.equal(retried.status, 'completed'); assert.equal(retried.retryOfTaskId, error.taskId); assert.equal(f.submitted.length, 2);
  assert.equal(f.submitted[1].prompt, f.submitted[0].prompt); assert.notDeepEqual(f.submitted[1].references, f.submitted[0].references);
  assert.deepEqual(await fs.readFile(f.submitted[1].references[0]), await fs.readFile(f.submitted[0].references[0]));
});

test('配置缺失时尚未预留额度，错误仍有稳定任务记录', async t => {
  const f = await fixture(t); f.setSecret('');
  await f.restart();
  const error = await failure(f.service.generateTrainingImage(f.request()));
  assert.match(error.message, /密钥/); assert.equal(f.submitted.length, 0); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 0);
});

test('关停中断的真实提交保存unknown，重启后不自动重放', async t => {
  const f = await fixture(t); let reached!: () => void;
  const started = new Promise<void>(resolve => {reached = resolve;});
  f.setSubmit(input => new Promise((_resolve, reject) => {reached(); input.signal!.addEventListener('abort', () => reject(new SubmissionUnknownError('shutdown after submit')), {once: true});}));
  const outcome = failure(f.service.generateTrainingImage(f.request())); await started; f.service.close();
  const error = await outcome; assert.equal(error.status, 'unknown');
  await f.restart(); assert.equal((await f.call('get', {taskId: error.taskId})).status, 'unknown'); assert.equal(f.submitted.length, 1);
});

test('准备中暂停不会提交，继续沿用已保存输入且只计一次', async t => {
  const f = await fixture(t), original = fs.mkdir;
  let release!: () => void, reached!: () => void;
  const blocked = new Promise<void>(resolve => {release = resolve;}), entered = new Promise<void>(resolve => {reached = resolve;});
  fs.mkdir = (async (...args: Parameters<typeof fs.mkdir>) => {
    if (String(args[0]).includes('/training-images/') && String(args[0]).endsWith('/output')) {reached(); await blocked;}
    return original(...args);
  }) as typeof fs.mkdir;
  t.after(() => {fs.mkdir = original; release();});
  const result = failure(f.service.generateTrainingImage(f.request())); await entered;
  const [task] = await f.call<TrainingImageTask[]>('list'); await f.call('pause', {taskId: task.id});
  await assert.rejects(f.call('resume', {taskId: task.id}), /仍在执行/);
  release(); const paused = await result; assert.equal(paused.status, 'paused'); assert.equal(f.submitted.length, 0);
  const resumed = await f.call('resume', {taskId: task.id}); assert.equal(resumed.status, 'completed'); assert.equal(f.submitted.length, 1);
});

test('提交期间暂停保留远端结果，继续只查询且不重复预留', async t => {
  const f = await fixture(t); let release!: () => void, reached!: () => void;
  const blocked = new Promise<void>(resolve => {release = resolve;}), entered = new Promise<void>(resolve => {reached = resolve;});
  f.setSubmit(async () => {reached(); await blocked; return {status: 'pending', remoteId: 'paused-remote'};});
  const result = failure(f.service.generateTrainingImage(f.request())); await entered;
  const [task] = await f.call<TrainingImageTask[]>('list'); await f.call('pause', {taskId: task.id}); release(); await result;
  const resumed = await f.call('resume', {taskId: task.id}); assert.equal(resumed.status, 'completed'); assert.equal(f.submitted.length, 1);
  assert.equal(f.ledger('training-image-ledger', 'skill-a'), 1); assert.deepEqual(f.queried, ['paused-remote']);
});

test('查询期间人工核对不能覆盖查询结果', async t => {
  const f = await fixture(t); f.setSubmit(async () => {throw new SubmissionUnknownError('lost');});
  const error = await failure(f.service.generateTrainingImage(f.request()));
  let release!: () => void, reached!: () => void;
  const blocked = new Promise<void>(resolve => {release = resolve;}), entered = new Promise<void>(resolve => {reached = resolve;});
  f.setQuery(async (id, output) => {reached(); await blocked; return {status: 'completed', remoteId: id, filePath: await f.image(output)};});
  const querying = f.call('query', {taskId: error.taskId, remoteId: 'found-remote'}); await entered;
  await assert.rejects(f.call('reconcile', {taskId: error.taskId, resolution: 'not-submitted', note: 'conflicting'}), /仍在执行/);
  release(); assert.equal((await querying).status, 'completed');
});

test('重启paused任务缺少副本时不能静默丢掉参考图提交', async t => {
  const f = await fixture(t); await f.service.generateTrainingImage(f.request());
  const [base] = await f.call<TrainingImageTask[]>('list');
  const task = {...base, id: 'incomplete', status: 'preparing', scope: 'incomplete', referencePaths: [], resolution: undefined, filePath: undefined, budgetReservation: undefined};
  f.store.put('training-image-task', task.id, task); await f.restart();
  const resumed = await f.call('resume', {taskId: task.id}); assert.equal(resumed.status, 'failed'); assert.match(resumed.error!, /副本未完整/); assert.equal(f.submitted.length, 1);
});

test('多个训练范围同时争用项目最后一次额度，只提交其中一个', async t => {
  const f = await fixture(t), project = await f.project(); f.store.put('submission-ledger', project.id, {count: 499});
  const first = f.request(); first.meta.projectId = project.id;
  const second = f.request({meta: {...first.meta, skillId: 'skill-b'}});
  const outcomes = await Promise.allSettled([f.service.generateTrainingImage(first), f.service.generateTrainingImage(second)]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1); assert.equal(f.submitted.length, 1); assert.equal(f.ledger('submission-ledger', project.id), 500);
});

test('跨验证范围最多同时两个外部请求，排队暂停不预留次数且可恢复', async t => {
  const f = await fixture(t); let release!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;});
  f.setSubmit(async input => {await gate; return {status: 'completed', filePath: await f.image(input.outputDir)};});
  const first = f.service.generateTrainingImage(f.request());
  const second = f.service.generateTrainingImage(f.request({meta: {...f.request().meta, skillId: 'skill-b'}}));
  while (f.submitted.length < 2) await new Promise(resolve => setTimeout(resolve, 2));
  const thirdResult = failure(f.service.generateTrainingImage(f.request({meta: {...f.request().meta, skillId: 'skill-c'}})));
  let third: TrainingImageTask | undefined;
  while (!third?.referencePaths.length) {third = (await f.call<TrainingImageTask[]>('list', {skillId: 'skill-c'}))[0]; await new Promise(resolve => setTimeout(resolve, 2));}
  assert.equal(f.submitted.length, 2); assert.equal(third.budgetReservation, undefined);
  await f.call('pause', {taskId: third.id}); assert.equal((await thirdResult).status, 'paused');
  release(); await Promise.all([first, second]);
  assert.equal((await f.call('resume', {taskId: third.id})).status, 'completed'); assert.equal(f.submitted.length, 3);
});

test('暂停或重试前参考副本被改写时不静默提交不同素材', async t => {
  const f = await fixture(t); f.setSubmit(async () => {throw new SubmissionRejectedError('rejected');});
  const error = await failure(f.service.generateTrainingImage(f.request())), original = await f.call('get', {taskId: error.taskId});
  await sharp({create: {width: 20, height: 20, channels: 3, background: '#000'}}).png().toFile(original.referencePaths[0]);
  f.setSubmit(undefined); const retry = await f.call('retry', {taskId: original.id});
  assert.equal(retry.status, 'failed'); assert.match(retry.error!, /副本已变化/); assert.equal(f.submitted.length, 1);
  assert.equal(f.ledger('training-image-ledger', 'skill-a'), 1);
});

test('关联项目参考仅解析本集有效已采用资产，禁止过期变体与其他集氛围', async t => {
  const f = await fixture(t), project = await f.project();
  const source = await f.image(f.service.projectRoot(project.id), 'adopted.png');
  const revision = {id: 'rev1', number: 1, imagePath: source, prompt: '', changeRequest: '', createdAt: ''};
  project.assets = [
    {id: 'character', kind: 'character', name: '角色', description: '', prompt: '', adoptedRevisionId: 'rev1', revisions: [revision]},
    {id: 'other-episode', kind: 'scene', name: '其他集氛围', description: '', prompt: '', purpose: 'atmosphere', sourceEpisodeId: 'different', adoptedRevisionId: 'rev1', revisions: [revision]},
    {id: 'stale', kind: 'character', name: '过期表情', description: '', prompt: '', parentAssetId: 'character', adoptedRevisionId: 'rev1', revisions: [{...revision, sourceRevisionIds: ['old-parent']}]},
    {id: 'outside', kind: 'scene', name: '外部未登记', description: '', prompt: '', adoptedRevisionId: 'rev1', revisions: [{...revision, imagePath: f.reference}]},
  ];
  f.store.put('project', project.id, project);
  assert.deepEqual(await f.service.resolveTrainingReferences(project.id, ['character']), [await fs.realpath(source)]);
  await assert.rejects(f.service.resolveTrainingReferences(project.id, ['other-episode']), /不属于当前集/);
  await assert.rejects(f.service.resolveTrainingReferences(project.id, ['stale']), /当前有效/);
  await assert.rejects(f.service.resolveTrainingReferences(project.id, ['outside']), /目录/);
  await assert.rejects(f.service.resolveTrainingReferences(project.id, ['character', 'character']), /不同资产/);
});

test('试跑参考只读取采用图，不回退到旧正式参考或未采用图片', async t => {
  const f = await fixture(t), project = await f.project();
  const root = f.service.projectRoot(project.id), adopted = await f.image(root, 'adopted.png'), old = await f.image(root, 'old.png');
  const revision = {id: 'current', number: 1, imagePath: adopted, prompt: '', changeRequest: '', createdAt: ''};
  project.assets = [{id: 'hero', kind: 'character', name: '角色', description: '', prompt: '', adoptedRevisionId: 'current', referenceRevisionId: 'old', revisions: [revision, {...revision, id: 'old', imagePath: old}]}];
  f.store.put('project', project.id, project);
  assert.deepEqual(await f.service.resolveTrainingReferences(project.id, ['hero']), [await fs.realpath(adopted)]);
  delete project.assets[0].adoptedRevisionId; f.store.put('project', project.id, project);
  await assert.rejects(f.service.resolveTrainingReferences(project.id, ['hero']), /当前有效的已采用图片/);
  assert.equal(f.submitted.length, 0);
});

test('关联训练unknown阻止删除项目，核对后正常归档且不会重提', async t => {
  const f = await fixture(t), project = await f.project(); f.setSubmit(async () => {throw new SubmissionUnknownError('lost');});
  const request = f.request(); request.meta.projectId = project.id;
  const error = await failure(f.service.generateTrainingImage(request));
  await assert.rejects(f.service.dispatch({action: 'projects.archive', payload: {id: project.id}}), /训练图片/);
  await f.call('reconcile', {taskId: error.taskId, resolution: 'failed', note: '服务已失败'});
  await f.service.dispatch({action: 'projects.archive', payload: {id: project.id}});
  assert.ok(f.store.get<ProductionProject>('project', project.id)?.archivedAt); assert.equal(f.submitted.length, 1);
});

test('完成后试跑目录不可写仍返回原任务编号，再次恢复仅复制不提交', async t => {
  const f = await fixture(t), request = f.request({outputDir: f.reference});
  const error = await failure(f.service.generateTrainingImage(request)); assert.equal(error.status, 'completed');
  const result = await f.service.generateTrainingImage(f.request()); assert.ok((await fs.stat(result)).isFile()); assert.equal(f.submitted.length, 1);
});

test('自动case原稳定key跨重启复用多级手动重试的成功图片，不再次付费', async t => {
  const f = await fixture(t), request = f.request(); request.meta.requestKey = request.meta.identity = 'training:job:case:0';
  f.setSubmit(async () => {throw new SubmissionRejectedError('confirmed failure');});
  const original = await failure(f.service.generateTrainingImage(request));
  const failedRetry = await f.call('retry', {taskId: original.taskId}); assert.equal(failedRetry.status, 'failed');
  f.setSubmit(undefined);
  const success = await f.call('retry', {taskId: failedRetry.id}); assert.equal(success.status, 'completed');
  assert.equal(success.retryOfTaskId, failedRetry.id); assert.equal(f.submitted.length, 3);
  await f.restart();
  const resumedRequest = f.request({meta: request.meta});
  const resumed = await f.service.generateTrainingImage(resumedRequest);
  assert.ok(resumed.startsWith(resumedRequest.outputDir)); assert.ok(resumed.endsWith(`training-${success.id}.png`));
  assert.deepEqual(await fs.readFile(resumed), await fs.readFile(success.filePath!));
  assert.equal(f.submitted.length, 3); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 3);
});

test('自动case重试后仍未知时原key与新hash均被后代阻挡，不重提', async t => {
  const f = await fixture(t), request = f.request(); request.meta.requestKey = request.meta.identity = 'training:job:case:0';
  f.setSubmit(async () => {throw new SubmissionRejectedError('confirmed failure');});
  const original = await failure(f.service.generateTrainingImage(request));
  f.setSubmit(async () => {throw new SubmissionUnknownError('retry disconnected');});
  const unknown = await f.call('retry', {taskId: original.taskId}); assert.equal(unknown.status, 'unknown');
  for (const skillHash of ['hash-a', 'hash-new']) {
    const blocked = await failure(f.service.generateTrainingImage(f.request({meta: {...request.meta, skillHash}})));
    assert.equal(blocked.taskId, unknown.id);
  }
  assert.equal(f.submitted.length, 2); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 2);
});

for (const changed of ['skill', 'prompt'] as const) test(`自动case ${changed}改变不借用旧重试图，生成当前输入的新任务`, async t => {
  const f = await fixture(t), request = f.request(); request.meta.requestKey = request.meta.identity = 'training:job:case:0';
  f.setSubmit(async () => {throw new SubmissionRejectedError('confirmed failure');});
  const original = await failure(f.service.generateTrainingImage(request)); f.setSubmit(undefined);
  const success = await f.call('retry', {taskId: original.taskId});
  const next = f.request({meta: {...request.meta, ...(changed === 'skill' ? {skillHash: 'hash-new', skillVersion: '0.1.2'} : {})}, ...(changed === 'prompt' ? {prompt: '新一轮实际提示词'} : {})});
  const result = await f.service.generateTrainingImage(next);
  assert.ok(!result.endsWith(`training-${success.id}.png`)); assert.equal(f.submitted.length, 3); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 3);
});

test('同scope同输入但无重试关系的其他完成请求不能冒充原失败请求的结果', async t => {
  const f = await fixture(t), request = f.request();
  f.setSubmit(async () => {throw new SubmissionRejectedError('confirmed failure');});
  const original = await failure(f.service.generateTrainingImage(request)); f.setSubmit(undefined);
  await f.service.generateTrainingImage(f.request({meta: {...request.meta, requestKey: 'unrelated-manual'}}));
  const resumed = await failure(f.service.generateTrainingImage(f.request({meta: request.meta})));
  assert.equal(resumed.taskId, original.taskId); assert.equal(f.submitted.length, 2);
});

test('本地暂停训练可明确取消，跨重启后原稳定key可重新验证且只计新提交', async t => {
  const f = await fixture(t), mkdir = fs.mkdir, controller = new AbortController();
  let release!: () => void, reached!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;}), ready = new Promise<void>(resolve => {reached = resolve;});
  fs.mkdir = (async (...args: Parameters<typeof fs.mkdir>) => {if (String(args[0]).includes('/training-images/') && String(args[0]).endsWith('/output')) {reached(); await gate;} return mkdir(...args);}) as typeof fs.mkdir;
  t.after(() => {fs.mkdir = mkdir; release();});
  const request = f.request({signal: controller.signal}); request.meta.requestKey = request.meta.identity = 'training:job:case:0';
  const result = failure(f.service.generateTrainingImage(request)); await ready; controller.abort(); release();
  const paused = await result; assert.equal(paused.status, 'paused');
  const cancelled = await f.call('cancel', {taskId: paused.taskId});
  assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.resolution, 'not-submitted'); assert.equal(cancelled.budgetReservation, undefined);
  assert.equal(cancelled.actualPrompt, request.prompt); assert.deepEqual(cancelled.source, request.meta); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 0);
  assert.equal((await f.call('cancel', {taskId: paused.taskId})).id, cancelled.id);
  await f.restart(); const restored = await f.call('get', {taskId: paused.taskId}); assert.equal(restored.status, 'cancelled');
  const output = await f.service.generateTrainingImage(f.request({meta: request.meta})); assert.ok((await fs.stat(output)).isFile());
  assert.equal(f.submitted.length, 1); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 1);
});

test('取消仍在结束处理的本地worker后新验证可执行，旧worker不能复活或覆盖新任务', async t => {
  const f = await fixture(t), mkdir = fs.mkdir; let blocked = false, release!: () => void, reached!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;}), ready = new Promise<void>(resolve => {reached = resolve;});
  fs.mkdir = (async (...args: Parameters<typeof fs.mkdir>) => {if (!blocked && String(args[0]).includes('/training-images/') && String(args[0]).endsWith('/output')) {blocked = true; reached(); await gate;} return mkdir(...args);}) as typeof fs.mkdir;
  t.after(() => {fs.mkdir = mkdir; release();});
  const request = f.request(); const result = failure(f.service.generateTrainingImage(request)); await ready;
  const [old] = await f.call<TrainingImageTask[]>('list'); await f.call('cancel', {taskId: old.id});
  const next = f.request({meta: {...request.meta, skillHash: 'current-rules'}, prompt: '当前规则下新的提示词'});
  const generated = await f.service.generateTrainingImage(next); assert.ok((await fs.stat(generated)).isFile());
  release(); assert.equal((await result).status, 'cancelled');
  const original = await f.call('get', {taskId: old.id}); assert.equal(original.status, 'cancelled'); assert.equal(original.source.skillHash, request.meta.skillHash);
  assert.equal(original.actualPrompt, request.prompt); assert.equal(f.submitted.length, 1); assert.equal(f.submitted[0].prompt, next.prompt);
});

test('等待并发槽位的本地任务取消后不会消耗额度或阻塞后续验证', async t => {
  const f = await fixture(t); let release!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;});
  f.setSubmit(async input => {await gate; return {status: 'completed', filePath: await f.image(input.outputDir)};});
  const first = f.service.generateTrainingImage(f.request()), second = f.service.generateTrainingImage(f.request({meta: {...f.request().meta, skillId: 'skill-b'}}));
  while (f.submitted.length < 2) await new Promise(resolve => setTimeout(resolve, 2));
  const request = f.request({meta: {...f.request().meta, skillId: 'skill-c'}}), result = failure(f.service.generateTrainingImage(request));
  let waiting: TrainingImageTask | undefined;
  while (!waiting?.referencePaths.length) {waiting = (await f.call<TrainingImageTask[]>('list', {skillId: 'skill-c'}))[0]; await new Promise(resolve => setTimeout(resolve, 2));}
  await f.call('cancel', {taskId: waiting.id}); assert.equal((await result).status, 'cancelled');
  assert.equal(f.ledger('training-image-ledger', 'skill-c'), 0);
  release(); await Promise.all([first, second]); await f.service.generateTrainingImage(f.request({meta: request.meta}));
  assert.equal(f.submitted.length, 3); assert.equal(f.ledger('training-image-ledger', 'skill-c'), 1);
});

test('已经预留或有远端证据的训练任务不能按未提交取消，unknown范围保护不变', async t => {
  const f = await fixture(t), controller = new AbortController(); let release!: () => void, reached!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;}), ready = new Promise<void>(resolve => {reached = resolve;});
  f.setSubmit(async () => {reached(); await gate; controller.abort(); return {status: 'pending', remoteId: 'accepted-remote'};});
  const outcome = failure(f.service.generateTrainingImage(f.request({signal: controller.signal}))); await ready;
  const [submitting] = await f.call<TrainingImageTask[]>('list'); await assert.rejects(f.call('cancel', {taskId: submitting.id}), /已提交或结果尚未核对/);
  release(); const pending = await outcome; await assert.rejects(f.call('cancel', {taskId: pending.taskId}), /已提交或结果尚未核对/);
  assert.equal(f.ledger('training-image-ledger', 'skill-a'), 1);
  f.setSubmit(async () => {throw new SubmissionUnknownError('unknown request');});
  const unknown = await failure(f.service.generateTrainingImage(f.request({meta: {...f.request().meta, skillId: 'skill-unknown'}})));
  await assert.rejects(f.call('cancel', {taskId: unknown.taskId}), /已提交或结果尚未核对/);
  const blocked = await failure(f.service.generateTrainingImage(f.request({meta: {...f.request().meta, skillId: 'skill-unknown', requestKey: 'new-key'}})));
  assert.equal(blocked.taskId, unknown.taskId);
  const abnormal = await f.call('get', {taskId: pending.taskId}); abnormal.status = 'paused'; f.store.put('training-image-task', abnormal.id, abnormal);
  await assert.rejects(f.call('cancel', {taskId: abnormal.id}), /已提交或结果尚未核对/);
  assert.equal(f.submitted.length, 2);
});

test('重试准备读取参考失败时保留已经取消的新记录，不被旧catch改回失败', async t => {
  const f = await fixture(t); f.setSubmit(async () => {throw new SubmissionRejectedError('original failure');});
  const original = await failure(f.service.generateTrainingImage(f.request())), prior = await f.call('get', {taskId: original.taskId});
  const read = fs.readFile; let release!: () => void, reached!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;}), ready = new Promise<void>(resolve => {reached = resolve;});
  fs.readFile = (async (...args: Parameters<typeof fs.readFile>) => {if (String(args[0]) === prior.referencePaths[0]) {reached(); await gate; throw new Error('fixture reference read failed');} return read(...args);}) as typeof fs.readFile;
  t.after(() => {fs.readFile = read; release();});
  const retry = f.call('retry', {taskId: prior.id}); await ready;
  const [preparing] = await f.call<TrainingImageTask[]>('list'); assert.notEqual(preparing.id, prior.id);
  await f.call('cancel', {taskId: preparing.id}); release();
  assert.equal((await retry).status, 'cancelled');
  const cancelled = await f.call('get', {taskId: preparing.id}); assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.resolution, 'not-submitted'); assert.match(cancelled.error!, /已取消本地/);
  assert.equal(f.submitted.length, 1); assert.equal(f.ledger('training-image-ledger', 'skill-a'), 1);
});
