import {useLayoutEffect, useSyncExternalStore} from 'react';
import {usePageVisibility} from '../app/PageVisibility';

export interface PlayingVideo {
  projectId: string;
  segmentId: string;
  taskId: string;
  label: string;
}

let current: PlayingVideo | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => {listeners.delete(listener);}; };
const notify = () => listeners.forEach(listener => listener());

/** The visible player owns the context; closing it removes the implicit reference. */
export function usePublishPlayingVideo(projectId: string, segmentId: string, taskId: string | undefined, label: string) {
  const visible = usePageVisibility();
  useLayoutEffect(() => {
    if (!visible || !taskId) return;
    const video = {projectId, segmentId, taskId, label};
    current = video;
    notify();
    return () => {
      if (current === video) {current = null; notify();}
    };
  }, [visible, projectId, segmentId, taskId, label]);
}

export function useCurrentVideo(projectId: string) {
  return useSyncExternalStore(subscribe, () => current?.projectId === projectId ? current : null, () => null);
}

export interface RequestedRetake {
  projectId: string;
  segmentId: string;
  sourceTaskId: string;
  newTaskId: string;
}

const retakeListeners = new Set<(retake: RequestedRetake) => void>();

export function onRequestedRetake(listener: (retake: RequestedRetake) => void) {
  retakeListeners.add(listener);
  return () => {retakeListeners.delete(listener);};
}

export function publishVideoRetake(retake: RequestedRetake) {
  retakeListeners.forEach(listener => listener(retake));
}
