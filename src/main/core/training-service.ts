import type {LogEntry, SkillRecord, StudioEvent, TrainingJob} from '../../shared/types';
import type {Runner} from './model';
import {redact} from './model';
import {ensure} from './files';
import {createTrainingScheduler} from './training-scheduler';
import {rateLimitDelay} from '../../shared/model/backoff';
import {modelOperation, TransientModelFailure} from './training-model-operation';

export interface TrainingJobRecords {
  get(id: string): TrainingJob | undefined;
  list(): TrainingJob[];
  save(job: TrainingJob): void;
  append(id: string, entry: LogEntry): void;
}
export interface TrainingServiceDependencies {
  jobs: TrainingJobRecords;
  emit(event: StudioEvent): void;
  runner(): Promise<Runner>;
  execute(job: TrainingJob, run: Runner, signal: AbortSignal): Promise<void>;
  skill(id: unknown): SkillRecord;
  verifySupplement(job: TrainingJob): Promise<SkillRecord>;
  secret(): Promise<string | undefined>;
  onDrained(): void;
  concurrency?: number;
  timing?: {now(): number; schedule(callback: () => void, delay: number): () => void};
}

export class TrainingService {
  private active = new Map<string, AbortController>();
  private resuming = new Map<string, object>();
  private pendingResumes = new Set<object>();
  private retryTimers = new Map<string, {cancel(): void}>();
  private scheduler: ReturnType<typeof createTrainingScheduler>;
  private closed = false;
  private initialized = false;
  private drained = false;
  private now: () => number;
  private schedule: (callback: () => void, delay: number) => () => void;

  constructor(private dependencies: TrainingServiceDependencies) {
    this.scheduler = createTrainingScheduler(dependencies.concurrency);
    this.now = dependencies.timing?.now || Date.now;
    this.schedule = dependencies.timing?.schedule || ((callback, delay) => {const timer = setTimeout(callback, delay); timer.unref(); return () => clearTimeout(timer);});
  }
  get(id: unknown): TrainingJob {
    ensure(typeof id === 'string', '任务标识无效');
    const job = this.dependencies.jobs.get(id);
    ensure(job, '找不到任务');
    return job;
  }
  save(job: TrainingJob): void {
    job.updatedAt = new Date().toISOString();
    this.dependencies.jobs.save(job);
    this.dependencies.emit({type: 'job', id: job.id});
  }
  log(job: TrainingJob, text: string, level: 'info' | 'warning' | 'error' = 'info'): void {
    const entry = {at: new Date().toISOString(), level, text: text.slice(0, 2500)};
    this.dependencies.jobs.append(job.id, entry);
    job.logs.push(entry); job.logs = job.logs.slice(-600);
    this.dependencies.emit({type: 'job', id: job.id});
  }
  isActive(id: string): boolean {return this.active.has(id);}
  initialize(): void {
    if (this.initialized || this.closed) return;
    this.initialized = true;
    for (const job of this.dependencies.jobs.list()) {
      if (job.status === 'running' || job.status === 'queued' && !job.retry) {
        job.status = 'stopped'; job.stage = '上次运行中断，可继续'; this.save(job);
      }
    }
    for (const job of this.dependencies.jobs.list()) if (job.status === 'queued' && job.retry) this.scheduleRetry(job);
  }
  start(id: string): void {
    if (this.closed) return;
    this.scheduler.enqueue(id, () => this.run(id));
  }
  stop(id: unknown): TrainingJob {
    const job = this.get(id);
    this.resuming.delete(job.id);
    this.scheduler.cancel(job.id);
    this.cancelRetry(job.id);
    const controller = this.active.get(job.id);
    if (controller) controller.abort();
    else {job.status = 'stopped'; job.stage = '已停止'; this.save(job);}
    return this.get(job.id);
  }
  async resume(id: unknown, restartRetry: unknown): Promise<TrainingJob> {
    ensure(!this.closed, '应用正在退出');
    const job = this.get(id);
    ensure(!this.active.has(job.id), '任务仍在执行或停止中');
    ensure(!this.resuming.has(job.id), '任务正在检查继续条件，请等待当前操作完成');
    ensure(['failed', 'stopped'].includes(job.status), '仅中断或失败任务可以继续；增量研究请创建新任务');
    const identity = {};
    this.resuming.set(job.id, identity);
    this.pendingResumes.add(identity);
    try {
      if (job.skillId) {
        ensure(!this.dependencies.jobs.list().some(other => other.id !== job.id && other.skillId === job.skillId && ['queued', 'running'].includes(other.status)), '此 Skill 已有其他训练或验证在执行，请查看现有任务');
        const skill = this.dependencies.skill(job.skillId);
        if (job.validation) ensure(skill.sourceJobId === job.id && skill.root === job.validation.root && skill.version === job.validation.version, '当前 Skill 已有更新，请从风格资产验证当前版本，不要恢复历史验证');
        else if (job.request.supplement) await this.dependencies.verifySupplement(job);
        else ensure(!skill.sourceJobId || skill.sourceJobId === job.id, '当前 Skill 已有后续研究，请查看最新任务，不要恢复历史训练');
      }
      ensure(!this.closed, '应用正在退出');
      ensure(this.resuming.get(job.id) === identity, '任务在继续检查期间已停止或变化，请重新查看当前状态');
      ensure(!this.active.has(job.id) && ['failed', 'stopped'].includes(this.get(job.id).status), '任务状态已变化，请重新查看当前任务');
      ensure(!job.skillId || !this.dependencies.jobs.list().some(other => other.id !== job.id && other.skillId === job.skillId && ['queued', 'running'].includes(other.status)), '此 Skill 已有其他训练或验证在执行，请查看现有任务');
      if ((job.retry?.attempts || 0) >= 5) {
        ensure(restartRetry === true, '本轮模型故障恢复已达到 5 次上限，请检查模型服务后在任务卡中手动继续。');
        job.retry = {...job.retry!, attempts: 0};
      }
      job.status = 'queued'; job.error = undefined; this.save(job); this.start(job.id);
      return job;
    } finally {
      if (this.resuming.get(job.id) === identity) this.resuming.delete(job.id);
      this.pendingResumes.delete(identity);
      this.drain();
    }
  }
  private cancelRetry(id: string): void {this.retryTimers.get(id)?.cancel(); this.retryTimers.delete(id);}
  private scheduleRetry(job: TrainingJob): void {
    this.cancelRetry(job.id);
    if (this.closed || job.status !== 'queued' || !job.retry || job.retry.attempts >= 5) return;
    const delay = Math.max(0, Date.parse(job.retry.retryAt) - this.now());
    const timer = {cancel: () => {}};
    this.retryTimers.set(job.id, timer);
    timer.cancel = this.schedule(() => {
      if (this.retryTimers.get(job.id) !== timer) return;
      this.retryTimers.delete(job.id);
      this.start(job.id);
    }, Math.min(delay, 2_147_483_647));
  }
  private async run(id: string): Promise<void> {
    if (this.closed || this.active.has(id)) return;
    const job = this.get(id);
    if (job.status !== 'queued') return;
    if (job.retry && Date.parse(job.retry.retryAt) > this.now()) {this.scheduleRetry(job); return;}
    this.cancelRetry(id);
    const controller = new AbortController(); this.active.set(id, controller);
    const signal = controller.signal;
    try {
      job.status = 'running'; job.error = undefined; job.stage = '检查模型和任务环境'; this.save(job);
      if (job.request.supplement) await this.dependencies.verifySupplement(job);
      const rawRun = await this.dependencies.runner();
      signal.throwIfAborted();
      const run: Runner = request => modelOperation(() => rawRun(request), signal);
      await this.dependencies.execute(job, run, signal);
    } catch (error) {
      const key = await this.dependencies.secret().catch(() => undefined);
      if (!signal.aborted && error instanceof TransientModelFailure) {
        const attempts = (job.retry?.attempts || 0) + 1;
        const lastError = redact(error.message, key);
        job.retry = {attempts, retryAt: new Date(this.now() + rateLimitDelay(attempts, error.delayMs)).toISOString(), reason: error.reason, lastError};
        job.status = attempts < 5 ? 'queued' : 'failed';
        job.stage = attempts < 5 ? '模型服务暂不可用，等待自动恢复' : '本轮模型故障已达恢复上限，自动恢复已停止';
        job.error = attempts < 5 ? lastError : `已达到本轮 5 次模型故障恢复上限。请检查模型服务后手动继续。${lastError}`;
        this.log(job, `${job.stage}（${attempts}/5）。已完成的资料和生成检查点保留。${lastError}`, 'warning');
      } else {
        if (!signal.aborted) job.retry = undefined;
        job.status = signal.aborted ? 'stopped' : 'failed'; job.stage = signal.aborted ? '已停止，可从检查点继续' : '任务失败，可检查后重试';
        job.error = signal.aborted ? undefined : redact((error as Error).message, key);
        this.log(job, signal.aborted ? '已停止当前调用，已完成的资料和阶段保留。' : job.error!, signal.aborted ? 'warning' : 'error');
      }
    } finally {
      this.active.delete(id);
      if (!this.closed) {this.save(job); this.scheduleRetry(job);}
      else this.drain();
    }
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.resuming.clear();
    this.scheduler.close();
    for (const timer of this.retryTimers.values()) timer.cancel();
    this.retryTimers.clear();
    for (const [id, controller] of this.active) {
      const job = this.get(id); job.status = 'stopped'; job.stage = '应用退出，已保留检查点'; this.save(job);
      controller.abort();
    }
    this.drain();
  }
  private drain(): void {
    if (!this.closed || this.drained || this.active.size || this.pendingResumes.size) return;
    this.drained = true;
    this.dependencies.onDrained();
  }
}
