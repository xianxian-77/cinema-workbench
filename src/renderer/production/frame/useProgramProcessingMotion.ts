import {useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import type {FramePromptTask} from '../../../shared/frame-types';
import {usePageVisibility} from '../../app/PageVisibility';

const inViewport=(rect:DOMRect)=>rect.width>0&&rect.height>0&&rect.bottom>0&&rect.top<innerHeight&&rect.right>0&&rect.left<innerWidth;
const reduce=()=>typeof matchMedia!=='undefined'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
const finished=(animation:Animation)=>animation.finished.catch(()=>undefined);

/** Each invocation owns and removes its temporary art, including on navigation. */
function flightScope(){
  const nodes=new Set<HTMLElement>(),animations=new Set<Animation>();
  let cancelled=false;
  return {
    get cancelled(){return cancelled;},
    node(node:HTMLElement){nodes.add(node);document.body.append(node);return node;},
    animate(node:Element,frames:Keyframe[],options:KeyframeAnimationOptions){const animation=node.animate(frames,options);animations.add(animation);void finished(animation).then(()=>animations.delete(animation));return animation;},
    remove(node:HTMLElement){nodes.delete(node);node.remove();},
    cancel(){cancelled=true;for(const animation of animations)animation.cancel();for(const node of nodes)node.remove();nodes.clear();animations.clear();},
  };
}

export function useProgramProcessingMotion(scene:RefObject<HTMLDivElement|null>,task:FramePromptTask){
  const pageVisible=usePageVisibility();
  const [onScreen,setOnScreen]=useState(false),[documentVisible,setDocumentVisible]=useState(typeof document==='undefined'||!document.hidden),[reduced,setReduced]=useState(reduce);
  const intake=useRef<ReturnType<typeof flightScope>|null>(null);
  useEffect(()=>{
    const node=scene.current;if(!node)return;
    const observer=new IntersectionObserver(entries=>{const visible=entries.some(entry=>entry.isIntersecting);setOnScreen(visible);if(!visible)intake.current?.cancel();},{threshold:.1});observer.observe(node);
    const preference=matchMedia('(prefers-reduced-motion: reduce)'),change=()=>setReduced(preference.matches),visibility=()=>setDocumentVisible(!document.hidden);
    preference.addEventListener('change',change);document.addEventListener('visibilitychange',visibility);
    return()=>{observer.disconnect();preference.removeEventListener('change',change);document.removeEventListener('visibilitychange',visibility);};
  },[]);
  const moving=task.status==='running'&&pageVisible&&documentVisible&&onScreen&&!reduced;
  useEffect(()=>{
    if(!moving)return;
    let timer:number|undefined,disposed=false;
    const clear=()=>{window.clearTimeout(timer);intake.current?.cancel();intake.current=null;};
    const schedule=(delay:number)=>{timer=window.setTimeout(feed,delay);};
    const feed=()=>{
      if(disposed||document.hidden)return;
      const node=scene.current,inlet=node?.querySelector('.program-processing-inlet');
      if(!node||!inlet||!inViewport(node.getBoundingClientRect()))return;
      intake.current?.cancel();
      const scope=flightScope(),to=inlet.getBoundingClientRect();intake.current=scope;
      if(inViewport(to)&&node.contains(document.elementFromPoint(to.left+to.width/2,to.top+to.height/2)))node.querySelectorAll<HTMLElement>('.program-coin-template').forEach((template,index)=>{
        const stage=node.closest('.production-root')?.querySelector(`.quest-stop[data-stage="${template.dataset.source}"][data-scene="cleared"]`);
        const chest=stage?.querySelector<SVGSVGElement>('.quest-chest');
        // Always emerge from the real chest mouth. No local/head-level fallback.
        if(!chest||!inViewport(chest.getBoundingClientRect())||getComputedStyle(chest).visibility==='hidden')return;
        const matrix=chest.getScreenCTM();if(!matrix)return;
        const from=new DOMPoint(16,14).matrixTransform(matrix);
        if(!stage?.contains(document.elementFromPoint(from.x,from.y)))return;
        const copy=template.cloneNode(true) as HTMLElement;
        copy.className='program-input-flight';copy.setAttribute('aria-hidden','true');
        copy.style.left=`${from.x-20}px`;copy.style.top=`${from.y-20}px`;
        scope.node(copy);
        const x=to.left+to.width/2-from.x,y=to.top+to.height/2-from.y,delay=index*180;
        const lid=chest.querySelector('.quest-chest-lid'),inside=chest.querySelector('.quest-chest-inside');
        if(lid)scope.animate(lid,[{transform:'rotate(0deg)'},{offset:.2,transform:'translateY(-2px) rotate(-60deg)'},{offset:.65,transform:'translateY(-2px) rotate(-60deg)'},{transform:'rotate(0deg)'}],{duration:700,delay,easing:'ease-in-out',fill:'backwards'});
        if(inside)scope.animate(inside,[{opacity:0},{offset:.2,opacity:1},{offset:.65,opacity:1},{opacity:0}],{duration:700,delay,fill:'backwards'});
        const animation=scope.animate(copy,[
          {transform:'translate(0,0) scale(.16) rotate(-12deg)',opacity:0},
          {offset:.16,transform:'translate(0,-24px) scale(.48) rotate(-8deg)',opacity:1},
          {offset:.5,transform:`translate(${x*.4}px,${y*.35-26}px) scale(1.3) rotate(12deg)`,opacity:1},
          {offset:.78,transform:`translate(${x*.84}px,${y*.78}px) scale(.9) rotate(-4deg)`,opacity:1},
          {transform:`translate(${x}px,${y}px) scale(.06) rotate(0deg)`,opacity:0},
        ],{duration:1500,delay:delay+100,easing:'cubic-bezier(.3,0,.25,1)',fill:'both'});
        void finished(animation).then(()=>scope.remove(copy));
      });
      // A decorative intake cycle, independent of real segment-save progress.
      schedule(7600);
    };
    // Re-measure after scrolling/resizing; never let a stale path fly through UI.
    const reposition=()=>{clear();if(!document.hidden)schedule(400);};
    const hidden=()=>{if(document.hidden)clear();};
    schedule(220);
    window.addEventListener('scroll',reposition,true);window.addEventListener('resize',reposition);document.addEventListener('visibilitychange',hidden);
    return()=>{disposed=true;clear();window.removeEventListener('scroll',reposition,true);window.removeEventListener('resize',reposition);document.removeEventListener('visibilitychange',hidden);};
  },[task.id,moving]);
  return moving;
}

/** Kept above the version-keyed editor so the last saved segment can land even
 * when the same poll publishes a completed program. Data and controls never wait. */
export function useProgramOutputMotion(task:FramePromptTask|undefined,enabled=true){
  const root=useRef<HTMLDivElement>(null);
  const seen=useRef<{id:string;orders:Set<number>}>({id:'',orders:new Set()});
  const source=useRef<DOMRect|null>(null);
  const pending=useRef(new Set<ReturnType<typeof flightScope>>());
  const pageVisible=usePageVisibility();
  const clear=()=>{for(const scope of pending.current)scope.cancel();pending.current.clear();};
  useEffect(()=>{
    if(!enabled)return;
    const hidden=()=>{if(document.hidden)clear();},preference=matchMedia('(prefers-reduced-motion: reduce)'),changed=()=>{if(preference.matches)clear();};
    const reposition=()=>{clear();source.current=root.current?.querySelector('.program-processing-outlet')?.getBoundingClientRect()||null;};
    document.addEventListener('visibilitychange',hidden);preference.addEventListener('change',changed);window.addEventListener('resize',reposition);window.addEventListener('scroll',reposition,true);
    return()=>{clear();document.removeEventListener('visibilitychange',hidden);preference.removeEventListener('change',changed);window.removeEventListener('resize',reposition);window.removeEventListener('scroll',reposition,true);};
  },[enabled]);
  useLayoutEffect(()=>{
    const node=root.current,segments=task?.partialSegments||[];
    if(!enabled){seen.current={id:task?.id||'',orders:new Set(segments.map(segment=>segment.order))};source.current=null;clear();return;}
    const outlet=node?.querySelector('.program-processing-outlet');
    if(outlet)source.current=outlet.getBoundingClientRect();
    if(!task){seen.current={id:'',orders:new Set()};clear();return;}
    if(seen.current.id!==task.id){seen.current={id:task.id,orders:new Set(segments.map(segment=>segment.order))};clear();return;}
    const added=segments.filter(segment=>!seen.current.orders.has(segment.order));
    segments.forEach(segment=>seen.current.orders.add(segment.order));
    if(!pageVisible||document.hidden||!['running','completed'].includes(task.status)||reduce()){clear();return;}
    if(!node||!source.current||!inViewport(source.current))return;
    const from=source.current;
    added.forEach((segment,index)=>{
      const target=[...node.querySelectorAll<HTMLElement>('.program-saved-segment')].find(element=>Number(element.dataset.segmentOrder)===segment.order)
        ||node.querySelectorAll<HTMLElement>('.program-segment-index>button')[segment.order];
      if(!target||!inViewport(target.getBoundingClientRect()))return;
      const scope=flightScope();pending.current.add(scope);
      const to=target.getBoundingClientRect(),card=document.createElement('span');
      card.className='program-output-flight';card.dataset.segmentId=segment.id;card.setAttribute('aria-hidden','true');card.textContent=String(segment.order+1).padStart(2,'0');
      card.style.left=`${from.left-18}px`;card.style.top=`${from.top}px`;scope.node(card);
      const x=to.left+Math.min(48,to.width/2)-from.left+18,y=to.top+18-from.top;
      // Reserve its actual layout immediately; only the new sheet unfolds.
      // Cancelling the cue restores readable content rather than a hidden state.
      const savedCard=target.matches('.program-saved-segment');
      if(savedCard)scope.animate(target,[{transform:'scale(.16)',opacity:0},{offset:.64,transform:'scale(.16)',opacity:0},{offset:.72,transform:'scale(.25)',opacity:1},{transform:'scale(1)',opacity:1}],{duration:1040,delay:Math.min(index*130,650),easing:'cubic-bezier(.16,1,.3,1)',fill:'backwards'});
      const flight=scope.animate(card,[{transform:'translate(0,-8px) scale(.5)',opacity:0},{offset:.18,transform:'translate(0,15px) scale(1)',opacity:1},{offset:.78,transform:`translate(${x}px,${y}px) scale(1.15) rotate(-4deg)`,opacity:1},{transform:`translate(${x}px,${y}px) scale(1.7) rotate(0deg)`,opacity:0}],{duration:740,delay:Math.min(index*130,650),easing:'cubic-bezier(.25,.05,.2,1)',fill:'both'});
      void finished(flight).then(async()=>{
        scope.remove(card);if(scope.cancelled||!target.isConnected)return;
        target.dataset.arriving='true';
        await finished(scope.animate(target,[{backgroundColor:'#f2e4ad'},{backgroundColor:getComputedStyle(target).backgroundColor}],{duration:330,easing:'ease-out'}));
      }).finally(()=>{delete target.dataset.arriving;pending.current.delete(scope);scope.cancel();});
    });
  },[task,pageVisible,enabled]);
  return root;
}
