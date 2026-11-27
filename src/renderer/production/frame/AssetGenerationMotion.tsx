import {useEffect,useRef,useState} from 'react';

/** Task motion stays local to its card and sleeps when it cannot be seen. */
export function AssetGenerationMotion({kind,paused=false}:{kind:'image'|'prompt';paused?:boolean}){
  const ref=useRef<HTMLSpanElement>(null);
  const [playing,setPlaying]=useState(false);
  useEffect(()=>{
    let visible=false;
    const update=()=>setPlaying(visible&&!document.hidden&&!paused);
    const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;update();});
    if(ref.current)observer.observe(ref.current);
    document.addEventListener('visibilitychange',update);
    return ()=>{observer.disconnect();document.removeEventListener('visibilitychange',update);};
  },[paused]);
  return <span ref={ref} className="asset-generation-motion" data-kind={kind} data-playing={playing} aria-hidden="true"><span className="asset-generation-edge"/><i/><i/><i/></span>;
}
