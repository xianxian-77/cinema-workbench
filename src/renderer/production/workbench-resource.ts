import type { ProductionProjectActivity, ProductionWorkbenchState } from '../../shared/production-types';

export type WorkbenchSnapshot = {value: ProductionWorkbenchState | null; error: string; loading: boolean; requestedId: string};

const sameActivity = (current: ProductionWorkbenchState, activity: ProductionProjectActivity) =>
  JSON.stringify(current.tasks) === JSON.stringify(activity.tasks) &&
  JSON.stringify(current.batches) === JSON.stringify(activity.batches);

export class WorkbenchResource {
  private snapshot: WorkbenchSnapshot = {value: null, error: '', loading: false, requestedId: ''};
  private listeners = new Set<() => void>();
  private sequence = 0;
  private revision = 0;
  private pending?: {id: string; operation: Promise<ProductionWorkbenchState | undefined>};
  private refreshPending?: {id: string; operation: Promise<ProductionWorkbenchState | undefined>};

  constructor(
    private readonly loader: (selectedProjectId: string) => Promise<ProductionWorkbenchState>,
    private readonly activityLoader?: (selectedProjectId: string) => Promise<ProductionProjectActivity>,
  ) {}

  getSnapshot = () => this.snapshot;
  invalidate = () => {this.revision++;};
  subscribe = (listener: () => void) => {this.listeners.add(listener); return () => {this.listeners.delete(listener);};};
  private update(snapshot: WorkbenchSnapshot) {this.snapshot = snapshot; this.listeners.forEach(listener => listener());}

  select = (id: string): Promise<ProductionWorkbenchState | undefined> => {
    if (this.pending?.id === id) return this.pending.operation;
    const sequence = ++this.sequence;
    this.update({...this.snapshot, requestedId: id, loading: true, error: ''});
    const operation = this.loader(id).then(value => {
      if (sequence !== this.sequence) return undefined;
      if ((value.selectedProjectId || '') !== id) throw new Error('分集加载结果不匹配，请重试');
      if (value.selectedProject && value.selectedProject.id !== id) throw new Error('分集正文与所选分集不匹配，请重试');
      this.update({value, requestedId: id && !value.selectedProject ? '' : id, loading: false, error: ''});
      return value;
    }).catch(error => {
      if (sequence !== this.sequence) return undefined;
      this.update({...this.snapshot, requestedId: this.snapshot.value?.selectedProject?.id || '', loading: false, error: error instanceof Error ? error.message : String(error)});
      throw error;
    }).finally(() => {if (this.pending?.operation === operation) this.pending = undefined;});
    this.pending = {id, operation};
    return operation;
  };

  refresh = (afterMutation = false): Promise<ProductionWorkbenchState | undefined> => {
    if (afterMutation) this.invalidate();
    const id = this.snapshot.requestedId;
    if (this.refreshPending?.id === id) return this.refreshPending.operation;
    const operation = this.refreshCurrent(id,!afterMutation).finally(() => {
      if (this.refreshPending?.operation === operation) this.refreshPending = undefined;
    });
    this.refreshPending = {id, operation};
    return operation;
  };

  private refreshCurrent = async (id: string, activityOnly = false):Promise<ProductionWorkbenchState|undefined> => {
    if (this.pending?.id === id) {
      /**
       * 等待中的加载失败时不能直接把错误抛出去：
       * select 失败已经把原因写进快照，
       * 这里再抛一次会让 refresh 的调用方（动作提交、事件刷新）
       * 以为是自己触发的操作失败，从而显示与实际原因不符的错误提示。
       */
      try {await this.pending.operation;} catch { /* 失败原因已在快照中记录 */ }
    }
    if (id !== this.snapshot.requestedId) return undefined;
    if (activityOnly && id && this.activityLoader && this.snapshot.value?.selectedProjectId === id) {
      const revision = this.revision;
      try {
        const activity = await this.activityLoader(id);
        if (revision !== this.revision) return this.refreshCurrent(id,false);
        if (id !== this.snapshot.requestedId || !this.snapshot.value) return undefined;
        if (sameActivity(this.snapshot.value, activity)) {
          if (this.snapshot.error) this.update({...this.snapshot,error:''});
          return this.snapshot.value;
        }
        const value = {...this.snapshot.value,tasks:activity.tasks,batches:activity.batches};
        this.update({...this.snapshot,value,error:''});
        return value;
      } catch (error) {
        if (revision === this.revision) this.update({...this.snapshot,error:error instanceof Error?error.message:String(error)});
        throw error;
      }
    }
    while (id === this.snapshot.requestedId) {
      const revision = this.revision;
      try {
        const result = await this.select(id);
        if (revision === this.revision) return result;
      } catch (error) {
        if (revision === this.revision) throw error;
      }
    }
    return undefined;
  };
}
