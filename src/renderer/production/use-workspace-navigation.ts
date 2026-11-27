import {useCallback, useEffect, useRef, useState} from 'react';
import type {useWorkbench} from './use-workbench';

export function useWorkspaceNavigation(production: ReturnType<typeof useWorkbench>, editing: {commitDirty: () => void; rollbackDirty: () => void}, onError: (message: string) => void) {
  const [selected, setSelected] = useState('');
  const current = useRef({production, editing, onError});
  current.current = {production, editing, onError};
  const navigate = useCallback(async (id: string, apply: () => void = () => {}) => {
    const {production, editing, onError} = current.current;
    const loaded = production.value?.selectedProject?.id || '';
    if (loaded === id && production.requestedId === id) {setSelected(id); editing.commitDirty(); apply(); return true;}
    try {
      const result = await production.select(id);
      if (!result) return false;
      if (id && result.selectedProject?.id !== id) {
        setSelected('');
        editing.rollbackDirty();
        onError(result.selectionError || '此项目暂不可用，请刷新项目列表。');
        return false;
      }
      setSelected(id);
      editing.commitDirty();
      apply();
      return true;
    } catch (error) {
      editing.rollbackDirty();
      onError(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, []);
  useEffect(() => {
    if (production.value?.selectionError) {setSelected(''); onError(production.value.selectionError);}
  }, [production.value?.selectionError, onError]);
  return {selected, navigate};
}
