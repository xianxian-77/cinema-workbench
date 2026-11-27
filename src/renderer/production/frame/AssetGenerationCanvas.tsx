import {useEffect,useRef,useState} from 'react';

/** A working image surface, not a progress estimate. The task owns its lifetime. */
export function AssetGenerationCanvas({overlay=false,kind='image',className='',paused=false}:{overlay?:boolean;kind?:'image'|'prompt';className?:string;paused?:boolean}) {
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

  return <span ref={ref} className={`asset-generation-canvas${overlay?' is-overlay':''}${className?' '+className:''}`} data-kind={kind} data-playing={playing} aria-hidden="true">
    <span className="asset-canvas-wash"/>
    <span className="asset-canvas-sheet asset-canvas-sheet-back"/>
    <span className="asset-canvas-sheet asset-canvas-sheet-front"/>
    <svg className="asset-canvas-contour" viewBox="0 0 200 200" fill="none" preserveAspectRatio="xMidYMid slice">
      <path className="asset-canvas-outline" d="M43 64V46H151V155H59"/>
      <path className="asset-canvas-trace" d="M31 124C57 102 72 127 94 101S133 77 165 91"/>
      <path className="asset-canvas-register" d="M25 44V25H44M156 175H175V156"/>
      <rect className="asset-canvas-pixel asset-canvas-pixel-one" x="42" y="64" width="5" height="5"/>
      <rect className="asset-canvas-pixel asset-canvas-pixel-two" x="148" y="151" width="5" height="5"/>
    </svg>
  </span>;
}
