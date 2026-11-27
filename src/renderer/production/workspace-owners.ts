import {actionScopeConflicts, productionActionScope} from './action-scope';
import {hasUnsavedInScope} from './selection-guard';

export class DirtyRegistry {
  private sections = new Set<string>();
  private discarded: string[] = [];
  private epoch = 0;
  private listeners = new Set<() => void>();

  getSnapshot = () => this.epoch;
  subscribe = (listener: () => void) => {this.listeners.add(listener); return () => {this.listeners.delete(listener);};};
  hasUnsaved = () => this.sections.size > 0;
  hasUnsavedScope = (scope?: string) => hasUnsavedInScope(this.sections, scope);
  set = (key: string, value: boolean) => {if (value) this.sections.add(key); else this.sections.delete(key);};
  reset = () => {this.sections.clear(); this.epoch++; this.listeners.forEach(listener => listener());};
  discard = () => {this.discarded = [...this.sections]; this.reset();};
  commit = () => {this.discarded = [];};
  rollback = () => {for (const key of this.discarded) this.sections.add(key); this.discarded = [];};
}

export class ProductionActionCoordinator {
  private scopes = new Set<string>();
  private names = new Map<string, string>();
  private errors = new Map<string, string>();
  private version = 0;
  private listeners = new Set<() => void>();

  getSnapshot = () => this.version;
  subscribe = (listener: () => void) => {this.listeners.add(listener); return () => {this.listeners.delete(listener);};};
  private notify() {this.version++; this.listeners.forEach(listener => listener());}
  hasPending = () => this.scopes.size > 0;
  isActing = (action: string, payload: Record<string, unknown> = {}) => actionScopeConflicts(this.scopes, productionActionScope(action, payload));
  activeAction = (payload: Record<string, unknown> = {}) => this.names.get(productionActionScope('assets.generate', payload)) || '';
  actionError = (action: string, payload: Record<string, unknown> = {}) => this.errors.get(productionActionScope(action, payload)) || '';

  begin(action: string, payload: Record<string, unknown>) {
    const scope = productionActionScope(action, payload);
    if (actionScopeConflicts(this.scopes, scope)) return undefined;
    this.scopes.add(scope);
    this.names.set(scope, action);
    this.errors.delete(scope);
    this.notify();
    return {
      foreground: scope === 'global',
      fail: (message: string) => {this.errors.set(scope, message); this.notify();},
      finish: () => {this.scopes.delete(scope); this.names.delete(scope); this.notify();},
    };
  }
}
