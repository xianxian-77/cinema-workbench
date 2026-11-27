import {useCallback, useEffect, useState, useSyncExternalStore} from 'react';
import {DirtyRegistry} from './workspace-owners';

export function useWorkspaceEditing(active: boolean, onDirtyChange: (value: boolean) => void) {
  const [registry] = useState(() => new DirtyRegistry());
  const dirtyEpoch = useSyncExternalStore(registry.subscribe, registry.getSnapshot, registry.getSnapshot);
  const dirty = useCallback((key: string, value: boolean) => {registry.set(key, value); onDirtyChange(registry.hasUnsaved());}, [registry, onDirtyChange]);
  const resetDirty = useCallback(() => {registry.reset(); onDirtyChange(false);}, [registry, onDirtyChange]);
  const discardDirty = useCallback(() => {registry.discard(); onDirtyChange(false);}, [registry, onDirtyChange]);
  const rollbackDirty = useCallback(() => {registry.rollback(); onDirtyChange(registry.hasUnsaved());}, [registry, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => {if (active) onDirtyChange(registry.hasUnsaved());}, [active, registry, onDirtyChange]);
  return {dirty, dirtyEpoch, resetDirty, discardDirty, rollbackDirty, commitDirty: registry.commit, hasUnsaved: registry.hasUnsaved, hasUnsavedScope: registry.hasUnsavedScope};
}
