import {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {readWorkbench,readWorkbenchActivity} from './read-resources';
import {WorkbenchResource} from './workbench-resource';

export function useWorkbench(active: boolean) {
  const [resource] = useState(() => new WorkbenchResource(readWorkbench,readWorkbenchActivity));
  const snapshot = useSyncExternalStore(resource.subscribe, resource.getSnapshot, resource.getSnapshot);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refresh = useCallback((afterMutation = false) => {clearTimeout(timer.current); return resource.refresh(afterMutation);}, [resource]);
  useEffect(() => {
    if (!active) return;
    const update = (full = false) => {if (document.visibilityState !== 'hidden') void refresh(full).catch(() => undefined);};
    const unsubscribe = window.studio.onEvent(event => {
      if (event.type !== 'production') return;
      resource.invalidate();
      clearTimeout(timer.current);
      timer.current = setTimeout(() => update(false), 180);
    });
    const foreground = () => update(true), visibility = () => {if (document.visibilityState !== 'hidden') update(true);};
    update(true);
    window.addEventListener('focus', foreground);
    document.addEventListener('visibilitychange', visibility);
    return () => {clearTimeout(timer.current); unsubscribe(); window.removeEventListener('focus', foreground); document.removeEventListener('visibilitychange', visibility);};
  }, [active, refresh]);
  return {...snapshot, select: resource.select, refresh};
}
