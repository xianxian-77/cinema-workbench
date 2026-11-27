import type { TaskCenterPage } from '../../shared/task-center-types';
import type { TaskFilter } from '../../shared/task-center-state';

export type TaskPageQuery = { filter: TaskFilter; scopeProjectId: string; page: number; cleared: boolean };
type PageEntry = { value?: TaskCenterPage; error: string; loading: boolean; generation: number };
type ScopeSummary = Pick<TaskCenterPage, 'counts' | 'clearableKeys' | 'clearedKeys'> & { request: number };

export const taskPageKey = (query: TaskPageQuery) => JSON.stringify([query.scopeProjectId, query.filter, query.page, query.cleared]);

export class TaskPageCache {
  private pages = new Map<string, PageEntry>();
  private summaries = new Map<string, ScopeSummary>();
  private pending = new Map<string, Promise<TaskCenterPage | undefined>>();
  private listeners = new Set<() => void>();
  private generation = 0;
  private discardGeneration = 0;
  private request = 0;
  private version = 0;
  private projectOptions: TaskCenterPage['projects'] = [];

  constructor(private readonly loader: (query: TaskPageQuery) => Promise<TaskCenterPage>, private readonly capacity = 40) {}

  getSnapshot = () => this.version;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private notify() {
    this.version++;
    this.listeners.forEach(listener => listener());
  }
  get(query: TaskPageQuery) { return this.pages.get(taskPageKey(query)); }
  fresh(query: TaskPageQuery) { return this.get(query)?.generation === this.generation && !!this.get(query)?.value; }
  summary(projectId: string) { return this.summaries.get(projectId); }
  projects() { return this.projectOptions; }

  prime(query: TaskPageQuery, value: TaskCenterPage) {
    this.pages.set(taskPageKey(query), {value, error: '', loading: false, generation: this.generation});
    this.summaries.set(query.scopeProjectId, {counts: value.counts, clearableKeys: value.clearableKeys, clearedKeys: value.clearedKeys, request: ++this.request});
    this.projectOptions = value.projects;
    this.notify();
  }

  invalidate(discard = false) {
    this.generation++;
    if (discard) {
      this.discardGeneration++;
      this.pending.clear();
      this.pages.clear();
      this.summaries.clear();
      this.projectOptions = [];
    }
    this.notify();
  }

  ensure(query: TaskPageQuery): Promise<TaskCenterPage | undefined> {
    const key = taskPageKey(query);
    const previous = this.pages.get(key);
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (previous?.generation === this.generation && previous.value && !previous.loading) return Promise.resolve(previous.value);
    const generation = this.generation;
    const discardGeneration = this.discardGeneration;
    const request = ++this.request;
    this.pages.set(key, { ...previous, error: '', loading: true, generation });
    this.notify();
    const operation = this.loader(query).then(value => {
      if (discardGeneration !== this.discardGeneration) return undefined;
      const entry = { value, error: '', loading: false, generation };
      this.pages.delete(key);
      this.pages.set(key, entry);
      this.pages.set(taskPageKey({ ...query, page: value.page }), entry);
      while (this.pages.size > this.capacity) this.pages.delete(this.pages.keys().next().value!);
      if (request >= (this.summaries.get(query.scopeProjectId)?.request || 0)) {
        this.summaries.set(query.scopeProjectId, { counts: value.counts, clearableKeys: value.clearableKeys, clearedKeys: value.clearedKeys, request });
        this.projectOptions = value.projects;
      }
      this.notify();
      return value;
    }, error => {
      if (discardGeneration !== this.discardGeneration) return undefined;
      this.pages.set(key, { ...previous, error: error instanceof Error ? error.message : String(error), loading: false, generation: -1 });
      this.notify();
      throw error;
    }).finally(() => {
      if (this.pending.get(key) === operation) this.pending.delete(key);
      if (discardGeneration === this.discardGeneration && generation !== this.generation && !this.pages.get(key)?.error && this.listeners.size) {
        void this.ensure(query).catch(() => undefined);
      }
    });
    this.pending.set(key, operation);
    return operation;
  }
}
