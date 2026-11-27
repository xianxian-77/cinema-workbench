import { useEffect, useState, useSyncExternalStore } from "react";
export type { AssistantOverview } from '../../shared/task-center-types';


import { productionErrorMessage } from './production-errors';

export type ResourceSnapshot<T> = { value: T | null; error: string; loading: boolean };

export class ResourceCache<T> {
  private snapshot: ResourceSnapshot<T> = { value: null, error: "", loading: false };
  private listeners = new Set<() => void>();
  private pending?: Promise<T>;
  private stale = true;
  private revision = 0;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly loader: () => Promise<T>) {}
  getSnapshot = () => this.snapshot;
  isRetained = () => this.listeners.size > 0 || Boolean(this.pending);
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private update(snapshot: ResourceSnapshot<T>) {
    this.snapshot = snapshot;
    this.listeners.forEach(listener => listener());
  }
  setValue(value: T) {
    this.revision++;
    this.stale = false;
    this.update({value, error: '', loading: false});
  }
  invalidate() {
    this.stale = true;
    if (this.listeners.size && !this.timer) this.timer = setTimeout(() => { this.timer = undefined; if (this.listeners.size) void this.ensure().catch(() => undefined); }, 180);
  }
  ensure() {
    return this.stale || !this.snapshot.value ? this.refresh() : Promise.resolve(this.snapshot.value);
  }
  refreshAfterMutation = async (): Promise<T> => {
    this.invalidate();
    if (this.pending) {
      try {await this.pending;} catch { /* Retry the invalidated read after the existing request settles. */ }
    }
    return this.ensure();
  };
  refresh = (): Promise<T> => {
    if (this.pending) return this.pending;
    this.stale = false;
    const revision = this.revision;
    // A quiet background refresh must not invalidate the whole page just to
    // toggle an internal loading flag. Components that already have data keep
    // rendering it until the new value is ready.
    if (this.snapshot.value === null) this.update({ ...this.snapshot, loading: true, error: "" });
    this.pending = this.loader().then(value => {
      if (revision === this.revision) {
        if (this.snapshot.value === null || !Object.is(this.snapshot.value, value) || this.snapshot.error || this.snapshot.loading) {
          this.update({ value, error: "", loading: false });
        }
      }
      return value;
    }, error => {
      if (revision === this.revision) {
        this.stale = true;
        this.update({ ...this.snapshot, loading: false, error: productionErrorMessage(error) });
      }
      throw error;
    }).finally(() => {
      this.pending = undefined;
      if (this.stale && !this.snapshot.error && this.listeners.size) this.invalidate();
    });
    return this.pending;
  };
}

import {call as productionCall} from './production-client';
export const assistantCache = new ResourceCache(() => productionCall("assistant.status"));
export const taskProjectsCache = new ResourceCache(() => productionCall('projects.options'));

export function useCachedResource<T>(cache: ResourceCache<T>, active: boolean) {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  const enabled = active && visible;
  const snapshot = useSyncExternalStore(enabled ? cache.subscribe : () => () => {}, cache.getSnapshot, cache.getSnapshot);
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const update = () => {
      if (document.visibilityState !== "hidden") void cache.ensure().catch(() => undefined);
    };
    update();
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [enabled, cache]);
  return snapshot;
}
