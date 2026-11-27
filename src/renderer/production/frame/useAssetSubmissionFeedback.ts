import {useEffect,useRef} from 'react';
import {appendFlight} from '../../app/append-flight';
import {usePageVisibility} from '../../app/PageVisibility';

/** Submission is a short journey from the actual command to its own canvas.
 * The request never waits for this cue; durable task state owns the canvas loop. */
export function useAssetSubmissionFeedback(){
  const active=usePageVisibility();
  const visible=useRef(active);visible.current=active;
  const pending=useRef(new Set<()=>void>());
  useEffect(()=>{
    const clear=()=>{for(const cancel of [...pending.current])cancel();};
    if(!active)clear();
    const visibility=()=>{if(document.hidden)clear();};
    document.addEventListener('visibilitychange',visibility);
    return()=>{clear();document.removeEventListener('visibilitychange',visibility);};
  },[active]);
  return (source:HTMLElement|null,target:HTMLElement|null)=>{
    // Kept-alive pages can finish saving after navigation. Do not start a body
    // portal from their stale handler, or replay a cue when the user returns.
    if(!visible.current||document.hidden||!source||!target||!source.isConnected||!target.isConnected||!target.getClientRects().length)return (_success:boolean)=>{};
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let targetObserver:ResizeObserver|undefined;
    const cancel=()=>{clearTimeout(timer);targetObserver?.disconnect();controller.abort();source.removeAttribute('data-submitting');target.removeAttribute('data-generation-arrival');pending.current.delete(cancel);};
    pending.current.add(cancel);
    // Changing an asset category removes only its card, not the gallery hook.
    // Observe the destination itself so temporary body art cannot outlive it.
    if(typeof ResizeObserver!=='undefined'){
      targetObserver=new ResizeObserver(()=>{if(!source.isConnected||!target.isConnected||!target.getClientRects().length)cancel();});
      targetObserver.observe(target);
    }
    source.setAttribute('data-submitting','true');target.setAttribute('data-generation-arrival','true');
    const flight=appendFlight(source,target,3,controller.signal,'asset-submit-flight');
    // A reduced-motion user still sees the inked destination state, without travel.
    void Promise.resolve(flight()).finally(()=>{if(!controller.signal.aborted)timer=setTimeout(cancel,matchMedia('(prefers-reduced-motion: reduce)').matches?450:160);});
    return (success:boolean)=>{if(!success)cancel();};
  };
}
