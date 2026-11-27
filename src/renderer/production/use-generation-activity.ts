import {useEffect,useState} from 'react';

import {ResourceCache,useCachedResource} from '../app/task-cache';
import {call} from './shared';


const activityCache = new ResourceCache(() => call('workbench.activity'));
const frameActivityCache = new ResourceCache(() => call('workbench.frameActivity'));

export function useGenerationActivity(enabled:boolean){
  const [cache]=useState(()=>activityCache);
  const snapshot=useCachedResource(cache,enabled);
  useEffect(()=>{
    if(!enabled){cache.invalidate();return;}
    return window.studio.onEvent(event=>{if(event.type==='production')cache.invalidate();});
  },[enabled,cache]);
  return snapshot;
}

export function useFrameGenerationActivity(enabled: boolean) {
  const snapshot = useCachedResource(frameActivityCache, enabled);
  useEffect(() => {
    if (!enabled) {frameActivityCache.invalidate(); return;}
    const timer = setInterval(() => {if (document.visibilityState !== 'hidden') frameActivityCache.invalidate();}, 2000);
    const unsubscribe = window.studio.onEvent(event => {if (event.type === 'production') frameActivityCache.invalidate();});
    return () => {clearInterval(timer); unsubscribe();};
  }, [enabled]);
  return snapshot;
}
