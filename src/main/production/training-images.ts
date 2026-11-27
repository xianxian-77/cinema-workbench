import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
import type {ImageGenerationInput, ImageResult, ProductionAdapters, ProductionSettings} from '../../shared/production-types';
import type {TrainingImageSource, TrainingImageTask} from '../../shared/training-image-types';
import {projectAspectRatio} from '../../shared/project-format';
import {imageCredentialScope,imageProvider} from '../../shared/image-settings';
import {frameAssetInEpisode, frameAssetReferenceCurrent, frameAssetAdoptedRevision} from '../../shared/frame-asset-state';
import {ensure} from '../core/files';
import {SubmissionRejectedError} from './image-http';
import {automationPolicy} from './draft-core';
import {backfillFrameSubmissions} from './frame-submission-migration';
import type {ProductionOptions,ProductionRuntime} from './contracts';
import type {Store} from '../core/store';
import {createTrainingImageRepository} from './training-image-repository';

export type TrainingImagePort=Pick<ProductionRuntime,'getProject'|'resolveAsset'|'isClosed'|'closeStoreWhenIdle'|'timestamp'|'uid'> & {
  store:Pick<Store,'get'|'put'|'query'|'transaction'>;
  options:Pick<ProductionOptions,'dataDir'|'emit'> & {getImageKey(settings:Pick<ProductionSettings['image'],'provider'|'baseUrl'>):Promise<string|undefined>};
  settings:Pick<ProductionSettings,'image'>;
  adapters:Pick<ProductionAdapters,'imageGenerate'|'imageQuery'|'imageSubmit'>;
};

const kind = 'training-image-task';
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const unresolved = (task: TrainingImageTask) => !task.resolution && (['submitting', 'pending', 'unknown'].includes(task.status) || task.status === 'cancelled' && !!task.budgetReservation);
const open = (task: TrainingImageTask) => unresolved(task) || ['preparing', 'paused'].includes(task.status);
export class TrainingImageTaskError extends Error {
  readonly taskId: string;
  readonly status: TrainingImageTask['status'];
  constructor(task: TrainingImageTask) {
    super(`${task.error || (task.status === 'pending' ? '原图片任务尚未完成，请查询原任务' : '请核对原图片任务后继续')} [训练图片任务:${task.id}]`);
    this.name = 'TrainingImageTaskError'; this.taskId = task.id; this.status = task.status;
  }
}

/** Independent validation records share the production ledger, never production assets. */
export class TrainingImages {
  private active = new Map<string, AbortController>();
  private operations = 0;
  private slots = 0;
  private waiting: Array<() => void> = [];
  private controls = new Set<string>();
  private stopped = false;
  private readonly repository: ReturnType<typeof createTrainingImageRepository>;
  readonly root: string;
  constructor(private runtime: TrainingImagePort) {
    this.root = path.join(runtime.options.dataDir, 'production', 'training-images');
    this.repository = createTrainingImageRepository({query: runtime.store.query.bind(runtime.store)});
    for (const task of this.repository.interrupted()) {
      if (task.status === 'preparing') {
        task.status = 'paused'; task.queuePaused = true;
        task.error = '应用关闭时尚未提交；核对保存的输入后可继续。';
      } else if (task.status === 'submitting') {
        task.status = task.remoteId ? 'pending' : 'unknown'; task.queuePaused = true;
        task.error = '上次提交中断；请查询原任务或核对服务端记录，不会自动重新提交。';
      } else if (task.status === 'pending') task.queuePaused = true;
      else continue;
      this.save(task);
    }
  }
  get busy() {return this.operations > 0;}
  private save(task: TrainingImageTask) {
    task.updatedAt = this.runtime.timestamp(); this.runtime.store.put(kind, task.id, task);
    if (!this.runtime.isClosed()) this.runtime.options.emit();
    return task;
  }
  get(id: unknown): TrainingImageTask {
    ensure(typeof id === 'string', '训练图片任务编号无效');
    const task = this.runtime.store.get<TrainingImageTask>(kind, id);
    ensure(task, '找不到训练图片任务'); return task;
  }
  list(input: Record<string, unknown>) {
    return this.repository.list(input);
  }
  assertProjectIdle(projectIds: string[]) {
    ensure(!this.repository.projectBusy(projectIds), '项目还有未完成或结果不明的训练图片，请先核对原任务');
  }
  private current(id: string, signal?: AbortSignal) {
    const task = this.get(id);
    ensure(!this.stopped && !this.runtime.isClosed(), '工作台已关闭，原任务已保留');
    signal?.throwIfAborted();
    ensure(task.status !== 'cancelled', '训练图片任务已取消，未提交生成');
    ensure(!task.queuePaused, '训练图片任务已暂停');
    return task;
  }
  private async track<T>(work: () => Promise<T>): Promise<T> {
    ensure(!this.stopped && !this.runtime.isClosed(), '工作台已关闭'); this.operations++;
    try {return await work();} finally {this.operations--; this.runtime.closeStoreWhenIdle();}
  }
  private scope(source: TrainingImageSource) {
    const identity = source.identity || (source.requestKey.startsWith('training:') ? source.requestKey : 'manual');
    return JSON.stringify([source.projectId || '', source.skillId, identity]);
  }
  private async reference(filename: string) {
    const stat = await fs.stat(filename); ensure(stat.isFile() && stat.size <= 50 * 1024 * 1024, '参考图片须为不超过 50 MB 的本地文件');
    const bytes = await fs.readFile(filename);
    return sharp(bytes, {limitInputPixels: 50000000}).png().toBuffer();
  }
  async resolveReferences(projectId: string, assetIds: string[]): Promise<string[]> {
    return this.track(async () => {
      ensure(Array.isArray(assetIds) && assetIds.length <= 10 && assetIds.every(id => typeof id === 'string') && new Set(assetIds).size === assetIds.length, '项目参考资产须为最多 10 个不同资产');
      const project = this.runtime.getProject(projectId); ensure(!project.archivedAt, '关联项目已在回收站');
      return Promise.all(assetIds.map(async id => {
        const asset = project.assets.find(item => item.id === id);
        ensure(asset && frameAssetInEpisode(project, asset), '参考资产不属于当前集');
        const revision = frameAssetAdoptedRevision(asset);
        ensure(revision && frameAssetReferenceCurrent(project, asset, revision), '参考资产没有当前有效的已采用图片');
        return (await this.runtime.resolveAsset(project.id, revision.imagePath)).filename;
      }));
    });
  }
  async generate(input: ImageGenerationInput & {meta?: TrainingImageSource}): Promise<string> {
    return this.track(async () => {
      ensure(input.meta && typeof input.meta.skillId === 'string' && input.meta.skillId.length > 0 && input.meta.skillId.length <= 200 && typeof input.meta.requestKey === 'string' && input.meta.requestKey.length > 0 && input.meta.requestKey.length <= 1000, '训练生图缺少有效 Skill 与稳定请求标识');
      ensure(typeof input.prompt === 'string' && input.prompt.trim(), '训练生图提示词为空');
      ensure(Array.isArray(input.references) && input.references.length <= 10, '训练参考图数量须在 0–10 张');
      input.signal?.throwIfAborted();
      const source = {...input.meta};
      const project = source.projectId ? this.runtime.getProject(source.projectId) : undefined;
      ensure(!project?.archivedAt, '关联项目已在回收站');
      if (project) {source.projectTitle = project.title; source.episodeTitle = project.episodeTitle;}
      const {provider, baseUrl, model, quality, size,dreaminaCanvasCliPath,dreaminaCreditCeiling} = this.runtime.settings.image;
      if(provider==='dreamina'&&model==='5.5'){
        ensure(project,'即梦 5.5 训练生图需要关联一个制作项目');
        ensure(Number(dreaminaCreditCeiling)>0,'请先在设置中填写即梦 5.5 的单张积分上限，当前为 0');
      }
      const executionSettings = {provider, baseUrl, model, quality, size, ...(project ? {aspectRatio: projectAspectRatio(project),...(provider==='dreamina'?{dreaminaCanvasProjectId:project.id,dreaminaCanvasTitle:project.title,dreaminaCanvasCliPath,dreaminaCreditCeiling}: {})} : {})};
      const references = await Promise.all(input.references.map(filename => this.reference(filename)));
      input.signal?.throwIfAborted();
      const referenceHashes = references.map(hash);
      const inputHash = hash(JSON.stringify({prompt: input.prompt, referenceHashes, executionSettings, skillId: source.skillId, skillVersion: source.skillVersion, skillHash: source.skillHash}));
      const scope = this.scope(source);
      const task = this.runtime.store.transaction(() => {
        const matches = this.repository.scope(scope);
        const blocked = matches.find(open);
        if (blocked) throw new TrainingImageTaskError(blocked);
        // Explicit retry has its own key, but a resumed core case still uses the original key.
        // Follow recorded ancestry (not key prefixes), and never cross a changed input hash.
        const roots = new Set(matches.filter(item => item.source.requestKey === source.requestKey && item.inputHash === inputHash).map(item => item.id));
        const byId = new Map(matches.map(item => [item.id, item]));
        const lineage = matches.filter(item => {
          const visited = new Set<string>();
          let candidate: TrainingImageTask | undefined = item;
          while (candidate && candidate.inputHash === inputHash && !visited.has(candidate.id)) {
            if (roots.has(candidate.id)) return true;
            visited.add(candidate.id);
            candidate = candidate.retryOfTaskId ? byId.get(candidate.retryOfTaskId) : undefined;
          }
          return false;
        });
        // Store order is newest first; successful descendants are reusable in the new trial scope.
        const previous = lineage.find(item => item.status === 'completed') || lineage.find(item => !(item.status === 'cancelled' && item.resolution === 'not-submitted' && !item.budgetReservation && !item.remoteId));
        if (previous) {if (previous.status === 'completed') return previous; throw new TrainingImageTaskError(previous);}
        const id = this.runtime.uid(), now = this.runtime.timestamp();
        return this.save({id, status: 'preparing', scope, source, actualPrompt: input.prompt, referencePaths: [], referenceHashes, inputHash,
          executionSettings, outputDir: path.join(this.root, id, 'output'), createdAt: now, updatedAt: now});
      });
      if (task.status !== 'completed') {
        await this.execute(task.id, input.signal, references);
      }
      const finished = this.get(task.id);
      if (finished.status !== 'completed' || !finished.filePath) throw new TrainingImageTaskError(finished);
      // Core trial scopes change on resume. Keep the original and return a current-trial copy.
      try {
        await fs.mkdir(input.outputDir, {recursive: true});
        const destination = path.join(input.outputDir, `training-${finished.id}.png`);
        await fs.copyFile((await this.asset(finished.id)).filename, destination);
        return destination;
      } catch (error) {throw new TrainingImageTaskError({...finished, error: `原图已生成并保留，但无法复制到本次验证目录：${String(error)}`});}
    });
  }
  private reserve(id: string) {
    const initial = this.get(id);
    if (initial.source.projectId) backfillFrameSubmissions(this.runtime.store, this.runtime.timestamp(), initial.source.projectId);
    return this.runtime.store.transaction(() => {
      const task = this.current(id);
      ensure(task.status === 'preparing' && !task.budgetReservation, '原训练任务已经预留提交次数，请核对原请求');
      ensure(!this.repository.blocked(task.scope,id,true), '同一验证范围有未核对的生成请求');
      const project = task.source.projectId ? this.runtime.getProject(task.source.projectId) : undefined;
      ensure(!project?.archivedAt, '关联项目已在回收站');
      const maximum = project ? automationPolicy(project.automationPolicy).maxSubmissions : 500;
      const ledgerKind = project ? 'submission-ledger' : 'training-image-ledger';
      const ledgerId = project?.id || task.source.skillId;
      const ledger = this.runtime.store.get<{count: number}>(ledgerKind, ledgerId) || {count: 0};
      ensure(ledger.count < maximum, `${project ? '本项目' : '本 Skill 训练'}已达到外部生成提交上限 ${maximum} 次（含重试和结果不明请求）`);
      task.budgetReservation = {ledgerKind, ledgerId, submission: ledger.count + 1, reservedAt: this.runtime.timestamp()};
      task.status = 'submitting'; delete task.error;
      this.runtime.store.put(ledgerKind, ledgerId, {count: ledger.count + 1});
      return this.save(task);
    });
  }
  private async accept(id: string, result: ImageResult) {
    let task = this.get(id);
    // Persist remote identity before touching the downloaded file.
    task.remoteId = result.remoteId || task.remoteId;
    task.status = result.status === 'failed' ? 'failed' : 'pending';
    task.progress = result.progress; task.error = result.error;
    if (result.status === 'failed') task.resolution = 'failed';
    this.save(task);
    if (result.status === 'completed' && result.filePath) {
      const root = await fs.realpath(task.outputDir), filename = await fs.realpath(result.filePath);
      ensure(filename.startsWith(root + path.sep), '训练结果不在原任务保存目录内');
      await sharp(filename, {limitInputPixels: 50000000}).metadata();
      task = this.get(id); task.filePath = filename; task.status = 'completed'; task.resolution = 'completed'; delete task.error;
      this.save(task);
    } else if (!task.remoteId && result.status !== 'failed') {
      task.status = 'unknown'; task.error = result.error || '服务尚未返回可用图片或任务编号，请人工核对原请求。'; this.save(task);
    }
    return this.get(id);
  }
  private acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    const release = () => {const next = this.waiting.shift(); if (next) next(); else this.slots--;};
    if (this.slots < 2) {this.slots++; return Promise.resolve(release);}
    return new Promise((resolve, reject) => {
      const grant = () => {signal.removeEventListener('abort', abort); resolve(release);};
      const abort = () => {this.waiting = this.waiting.filter(item => item !== grant); reject(signal.reason);};
      this.waiting.push(grant); signal.addEventListener('abort', abort, {once: true});
    });
  }
  private async execute(id: string, external?: AbortSignal, references?: Buffer[]) {
    ensure(!this.active.has(id), '原任务仍在执行，请等待它结束');
    const controller = new AbortController(); this.active.set(id, controller);
    const signal = external ? AbortSignal.any([controller.signal, external]) : controller.signal;
    let release: (() => void) | undefined;
    try {
      let task = this.current(id, signal);
      await fs.mkdir(task.outputDir, {recursive: true});
      const referenceDir = path.join(this.root, id, 'references'); await fs.mkdir(referenceDir, {recursive: true});
      if (references) {
        const copies: string[] = [];
        for (let index = 0; index < references.length; index++) {
          const filename = path.join(referenceDir, `${index + 1}.png`);
          await fs.writeFile(filename, references[index]); copies.push(filename);
        }
        task = this.get(id); task.referencePaths = copies; this.save(task);
      }
      task = this.current(id, signal);
      ensure(task.referencePaths.length === task.referenceHashes.length, '参考副本未完整保存，请重新验证');
      release = await this.acquire(signal);
      task = this.current(id, signal);
      for (let index = 0; index < task.referencePaths.length; index++)
        ensure(hash(await this.reference(task.referencePaths[index])) === task.referenceHashes[index], '保存的参考副本已变化，未提交；请重新验证');
      this.current(id, signal);
      // Validate configuration before reserving; the frozen service must retain its original origin.
      ensure(task.executionSettings.model, '请先配置图片模型');
      if(imageProvider(task.executionSettings)!=='dreamina'){
        ensure(task.executionSettings.baseUrl, '请先配置图片 API 地址与模型');
        ensure(imageCredentialScope(task.executionSettings)===imageCredentialScope(this.runtime.settings.image), '图片服务已切换，请恢复原服务及密钥后继续');
        ensure(await this.runtime.options.getImageKey(task.executionSettings), '请先保存图片 API 密钥');
      }
      this.current(id, signal); task = this.reserve(id);
      const input: ImageGenerationInput = {prompt: task.actualPrompt, references: task.referencePaths, outputDir: task.outputDir, signal, executionSettings: task.executionSettings};
      const result = this.runtime.adapters.imageSubmit
        ? await this.runtime.adapters.imageSubmit(input)
        : {status: 'completed' as const, filePath: await this.runtime.adapters.imageGenerate(input)};
      task = await this.accept(id, result);
      // A successful response after cancellation is still evidence: save it before stopping the waiter.
      const until = Date.now() + 300000;
      while (task.status === 'pending' && task.remoteId && !task.queuePaused && !signal.aborted && !this.stopped && Date.now() < until) {
        if (!this.runtime.adapters.imageQuery) break;
        await delay(1500, undefined, {signal});
        task = await this.queryOne(id, signal);
      }
    } catch (error) {
      const task = this.get(id);
      if (task.status !== 'completed' && !task.resolution) {
        if (task.budgetReservation) {
          task.status = error instanceof SubmissionRejectedError ? 'failed' : task.remoteId ? 'pending' : 'unknown';
          if (task.status === 'failed') task.resolution = 'failed';
        } else task.status = signal.aborted || task.queuePaused || this.stopped ? 'paused' : 'failed';
        if (task.status === 'paused') task.queuePaused = true;
        task.error = error instanceof Error ? error.message : String(error); this.save(task);
      }
    } finally {release?.(); this.active.delete(id);}
    return this.get(id);
  }
  private async queryOne(id: string, signal?: AbortSignal) {
    const task = this.get(id); ensure(task.remoteId, '原任务没有远端编号，请先核对服务端记录');
    ensure(this.runtime.adapters.imageQuery, '此图片服务不支持查询，请人工核对');
    try {
      const result = await this.runtime.adapters.imageQuery(task.remoteId, task.outputDir, signal, task.executionSettings);
      ensure(!result.remoteId || result.remoteId === task.remoteId, '图片查询返回了不同任务编号，未采用结果');
      return await this.accept(id, result);
    }
    catch (error) {const fresh = this.get(id); fresh.error = error instanceof Error ? error.message : String(error); this.save(fresh); throw error;}
  }
  async asset(id: unknown) {
    const task = this.get(id); ensure(task.status === 'completed' && task.filePath, '这个任务还没有可预览的结果');
    const root = await fs.realpath(task.outputDir), filename = await fs.realpath(task.filePath);
    ensure(filename.startsWith(root + path.sep), '结果不在训练任务目录内'); return {filename, root};
  }
  async dispatch(action: string, input: Record<string, unknown>) {
    if (action === 'training.images.list') return this.list(input);
    if (action === 'training.images.get') return this.get(input.taskId);
    if (action === 'training.images.asset') return this.asset(input.taskId);
    return this.track(async () => {
      let task = this.get(input.taskId);
      if (action === 'training.images.cancel') {
        if (task.status === 'cancelled' && task.resolution === 'not-submitted' && !task.budgetReservation && !task.remoteId) return task;
        ensure(['preparing', 'paused'].includes(task.status) && !task.budgetReservation && !task.remoteId, '任务已提交或结果尚未核对，不能按未提交任务取消；请查询原请求');
        task.status = 'cancelled'; task.resolution = 'not-submitted'; task.queuePaused = false;
        task.error = '已取消本地验证准备，尚未向图片服务提交；可按当前要求重新验证。';
        this.save(task);
        this.active.get(task.id)?.abort(new Error(task.error));
        return task;
      }
      if (action === 'training.images.pause') {
        ensure(['preparing', 'submitting', 'pending'].includes(task.status), '当前训练任务不能暂停');
        task.queuePaused = true;
        if (!task.budgetReservation) {task.status = 'paused'; this.active.get(task.id)?.abort();}
        return this.save(task);
      }
      ensure(!this.active.has(task.id) && !this.controls.has(task.id), '原任务仍在执行，请等待当前请求结束后操作');
      const controlledId = task.id; this.controls.add(controlledId);
      try {
      if (action === 'training.images.query') {
        ensure(unresolved(task), '只有未确定结果的任务需要查询');
        if (input.remoteId) {
          ensure(typeof input.remoteId === 'string' && input.remoteId.length <= 500, '远端任务编号无效');
          ensure(!task.remoteId || task.remoteId === input.remoteId, '不能替换已记录的远端任务编号');
          task.remoteId = input.remoteId; this.save(task);
        }
        return await this.queryOne(task.id);
      }
      if (action === 'training.images.reconcile') {
        ensure(unresolved(task), '这个任务不需要人工核对');
        ensure(typeof input.note === 'string' && input.note.trim(), '请填写服务端核对依据');
        ensure(['not-submitted', 'failed', 'completed'].includes(String(input.resolution)), '核对结果无效');
        if (input.resolution === 'completed') {
          ensure(typeof input.filePath === 'string', '请选择原任务生成的图片');
          const bytes = await this.reference(input.filePath); await fs.mkdir(task.outputDir, {recursive: true});
          const filename = path.join(task.outputDir, 'reconciled.png'); await sharp(bytes).png().toFile(filename);
          task.filePath = filename; task.status = 'completed';
        } else task.status = 'failed';
        task.resolution = input.resolution as NonNullable<TrainingImageTask['resolution']>;
        task.reconciliation = {resolution: task.resolution, note: input.note.trim().slice(0, 4000), at: this.runtime.timestamp()};
        task.queuePaused = false; task.error = task.status === 'failed' ? `已人工核对：${task.reconciliation.note}` : undefined;
        return this.save(task);
      }
      if (action === 'training.images.resume') {
        ensure(task.queuePaused, '这个任务没有暂停');
        task.queuePaused = false; this.save(task);
        if (task.budgetReservation) return unresolved(task) && task.remoteId ? await this.queryOne(task.id) : task;
        ensure(task.status === 'paused', '只能继续尚未提交的暂停任务');
        task.status = 'preparing'; delete task.error; this.save(task);
        return await this.execute(task.id);
      }
      if (action === 'training.images.retry') {
        ensure(!open(task) && task.status !== 'completed', '原任务尚未核对或已完成，不能重复提交');
        ensure(!task.budgetReservation || !!task.resolution, '请先核对原请求的实际结果');
        const prior = task, id = this.runtime.uid(), now = this.runtime.timestamp();
        this.runtime.store.transaction(() => {
          const blocked = this.repository.blocked(prior.scope);
          if (blocked) throw new TrainingImageTaskError(blocked);
          task = this.save({id, status: 'preparing', scope: prior.scope, source: {...prior.source, requestKey: `${prior.source.requestKey}:retry:${id}`},
            actualPrompt: prior.actualPrompt, referencePaths: [], referenceHashes: prior.referenceHashes, inputHash: prior.inputHash,
            executionSettings: {...prior.executionSettings}, outputDir: path.join(this.root, id, 'output'), retryOfTaskId: prior.id, createdAt: now, updatedAt: now});
        });
        try {return await this.execute(task.id, undefined, await Promise.all(prior.referencePaths.map(filename => this.reference(filename))));}
        catch (error) {task = this.get(task.id); if (task.status === 'cancelled' || task.resolution) return task; task.status = 'failed'; task.error = String(error); return this.save(task);}
      }
      throw new Error(`不支持的训练图片操作：${action}`);
      } finally {this.controls.delete(controlledId);}
    });
  }
  close() {
    this.stopped = true;
    for (const controller of this.active.values()) controller.abort();
  }
}
