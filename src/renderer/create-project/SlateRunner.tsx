import {useEffect,useRef,type CSSProperties} from 'react';
import './slate-runner.css';

const robotWidth = 32;
const startInset = 4;
const wallWidth = 8;
const wallInset = 6;

export function SlateRunner(){
  const track = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const node = track.current;
    if(!node)return;
    let visible=false;
    const syncPlayback=()=>{node.dataset.playing=String(visible && !document.hidden);};
    const resize=()=>{
      // The rightmost pixel of the raised hand is one pixel inside the sprite.
      const distance=Math.max(0,node.clientWidth-wallInset-wallWidth-startInset-robotWidth+1);
      const turns=Math.max(1,Math.round(distance/(Math.PI*robotWidth)));
      node.style.setProperty('--run-distance',distance+'px');
      node.style.setProperty('--roll-angle',(-360*turns)+'deg');
      node.style.setProperty('--run-cycle',Math.max(5.6,Math.min(9.2,2+distance/125))+'s');
    };
    resize();
    const sizes=new ResizeObserver(resize);
    sizes.observe(node);
    const visibility=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;syncPlayback();});
    visibility.observe(node);
    document.addEventListener('visibilitychange',syncPlayback);
    return ()=>{
      sizes.disconnect();
      visibility.disconnect();
      document.removeEventListener('visibilitychange',syncPlayback);
    };
  },[]);
  const dimensions={'--runner-size':robotWidth+'px','--run-inset':startInset+'px','--wall-width':wallWidth+'px','--wall-inset':wallInset+'px'} as CSSProperties;
  return <div className="slate-runway" ref={track} style={dimensions} aria-hidden="true">
    <div className="slate-runner"><div className="runner-turn"><div className="runner-body">
      <svg viewBox="0 0 32 32" fill="none" stroke="var(--desk-line)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" focusable="false">
        <path d="m12 10-1-5 5-2"/><circle cx="17" cy="3" r="1.8" fill="var(--desk-sun)"/>
        <path d="M5 13H2v7h3" fill="var(--desk-sun)"/>
        <rect x="5" y="9" width="21" height="15" rx="3" fill="var(--desk-teal)"/>
        <path d="M12 14v3m8-3v3m-5 3h3"/>
        <path d="m26 17 2 1 2-2" strokeWidth="2"/>
        <g className="runner-rest"><path d="m11 24-1 5h4m5-5 2 5h4"/></g>
        <g className="runner-stride"><g className="runner-leg hind"><path d="m11 24-2 4H5"/></g>
          <g className="runner-leg fore"><path d="m20 24 3 5h4"/></g></g>
        <g className="runner-tuck"><path d="m11 24 1 2 3-2m4 0 2 2 2-2"/></g>
      </svg>
    </div></div></div>
    <svg className="runner-wall" viewBox="0 0 8 27" aria-hidden="true">
      <path d="M1 2h6v24H1z" stroke="var(--desk-line)" strokeWidth="1.3" fill="#bab5ab"/>
      <path d="M1 10h6m-6 8h6" stroke="var(--desk-line)" strokeWidth="1"/>
    </svg>
    <svg className="runner-impact" viewBox="0 0 14 12" fill="none" stroke="var(--desk-line)" strokeWidth="1.4" strokeLinecap="round">
      <path d="m7 8-5-2m7-1-3-4m6 4 1-4"/>
    </svg>
  </div>;
}
