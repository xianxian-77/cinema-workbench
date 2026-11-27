import {useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {BookOpen,Clapperboard,GripHorizontal} from 'lucide-react';
export function Comparison({source,action,phase,actionControl}:{source:string;action:string;phase?:string;actionControl?:ReactNode}) {
 const region=useRef<HTMLDivElement>(null);
 const [shape,setShape]=useState<'normal'|'long-source'|'long-action'|'long-both'>('normal');
 const [height,setHeight]=useState(176);
 const drag=useRef<{y:number,start:number}|null>(null);
 const resize=(value:number)=>setHeight(Math.min(580,Math.max(120,Math.round(value))));
 useLayoutEffect(()=>{
   const node=region.current;if(!node)return;
   const measure=()=>{
     const [s,a]=Array.from(node.querySelectorAll<HTMLElement>('.measure p')).map(p=>p.offsetHeight/parseFloat(getComputedStyle(p).lineHeight)>5.05);
     setShape(s?(a?'long-both':'long-source'):a?'long-action':'normal');
   };
   measure();const observer=new ResizeObserver(measure);observer.observe(node);return()=>observer.disconnect();
 },[source,action]);
 const long=shape!=='normal';
 return <div className="compare-wrap" ref={region} style={{'--read-height':height+'px'} as CSSProperties}>
  <div className="measure" aria-hidden="true"><div><p>{source}</p></div><div><p>{action}</p></div></div>
  <div className={'comparison '+shape}>
    <section className="source"><header><BookOpen size={16}/>原文依据</header><blockquote tabIndex={shape==='long-source'||shape==='long-both'?0:undefined} aria-label="本镜原文" className="reading-block">{source}</blockquote></section>
    <section className="action"><header><Clapperboard size={16}/>画面与动作</header><p tabIndex={shape==='long-action'||shape==='long-both'?0:undefined} aria-label="本镜动作" className="reading-block">{action}</p>{phase&&<small className="phase"><i/>{phase}</small>}{actionControl}</section>
  </div>
  {long&&<div className="reading-handle" role="separator" aria-orientation="horizontal" aria-label="上下拖动调整阅读区高度" aria-valuemin={120} aria-valuemax={580} aria-valuenow={height} tabIndex={0}
    onPointerDown={e=>{if(e.button!==0)return;e.preventDefault();drag.current={y:e.clientY,start:height};e.currentTarget.setPointerCapture(e.pointerId);}}
    onPointerMove={e=>{if(drag.current)resize(drag.current.start+e.clientY-drag.current.y);}}
    onLostPointerCapture={()=>{drag.current=null;}}
    onKeyDown={e=>{if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;e.preventDefault();resize(e.key==='Home'?120:e.key==='End'?580:height+(e.key==='ArrowUp'?-24:24));}}>
    <span/><GripHorizontal size={17}/><span/>
  </div>}
 </div>;
}
