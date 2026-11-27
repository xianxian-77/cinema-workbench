import {createContext,useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Minus} from 'lucide-react';
import {usePageVisibility} from '../app/PageVisibility';
import {GenerationMotion} from './GenerationMotion';
import type {MotionPhase} from './generation-motion.js';

const generationLabels:Record<string,string>={
  'frame.script.breakdown':'正在拆解镜头',
  'shots.refine':'正在生成本镜',
  'frame.asset.plan':'图片提示词生成中','frame.atmosphere.prepare':'正在设计氛围图',
  'frame.asset.generate':'图片生成中','assets.generate':'图片生成中',
  'frame.program.rewritePrompts':'正在重写视频提示词','frame.program.addAudio':'正在补齐音效与配乐','frame.video.generate':'正在准备视频','frame.program.generate':'正在准备制作方案',
  'frame.segment.generate':'正在编写片段提示词','scripts.generate':'正在创作剧本',
};
export const generationLabel=(action:string)=>generationLabels[action];

type GenerationEntry={id:string;title:string;project?:string;phase?:MotionPhase};
export type BackgroundGenerationEntry=GenerationEntry&{projectId:string;project:string;action?:string};
/** Durable tasks polled by a retained page share the same waiting host as image/video jobs. */
export const BackgroundGenerationContext=createContext<((source:string,entries:BackgroundGenerationEntry[])=>void)|null>(null);

/** The caller owns the actual job lifetime. Hiding the window never cancels a job. */
export function GenerationWait({title,initiallyMinimized=false,entries=[],foregroundId,persistAcrossPages=false,minimizeOnPageLeave=false,onMinimizedChange}:{title:string;initiallyMinimized?:boolean;foregroundId?:string;persistAcrossPages?:boolean;minimizeOnPageLeave?:boolean;onMinimizedChange?:(minimized:boolean)=>void;entries?:GenerationEntry[]}){
  const pageActive=usePageVisibility();
  const visible=persistAcrossPages||pageActive;
  const [selectedEntry,setSelectedEntry]=useState('');
  const [peekOpen,setPeekOpen]=useState(false);
  const menuId=useId();
  const items:GenerationEntry[]=entries.length?entries:[{id:'current',title,phase:'starting'}];
  const current=items.find(item=>item.id===selectedEntry)||items.find(item=>item.id===foregroundId)||items.at(-1)!;
  const starts=useRef(new Map<string,number>());
  const ids=new Set(items.map(item=>item.id));
  for(const id of starts.current.keys())if(!ids.has(id))starts.current.delete(id);
  for(const item of items)if(!starts.current.has(item.id))starts.current.set(item.id,Date.now());
  const [minimized,setMinimized]=useState(initiallyMinimized);
  useEffect(()=>{onMinimizedChange?.(minimized);},[minimized,onMinimizedChange]);
  useEffect(()=>{if(!visible)setMinimized(true);},[visible]);
  useEffect(()=>{if(minimizeOnPageLeave&&!pageActive)setMinimized(true);},[minimizeOnPageLeave,pageActive]);
  useEffect(()=>{if(entries.length&&!foregroundId)setMinimized(true);},[foregroundId]);
  const ref=useRef<HTMLDialogElement>(null);
  const dock=useRef<HTMLDivElement>(null);
  const revealed=useRef(false);
  useLayoutEffect(()=>{
    const node=dock.current;if(!node||!minimized||!visible)return;
    let shiftX=0,shiftY=0,frame=0;
    const place=()=>{
      frame=0;
      const box=node.getBoundingClientRect();
      let left=box.left+shiftX,right=box.right+shiftX,top=box.top+shiftY,bottom=box.bottom+shiftY;
      const originRight=right,originBottom=bottom;
      // Footer actions remain directly clickable even in a short desktop window.
      const controls=Array.from(document.querySelectorAll<HTMLElement>('footer button,.script-tools button,.script-inspector-bottom button')).filter(control=>!node.contains(control)).map(control=>({node:control,box:control.getBoundingClientRect()})).filter(({node:control,box:r})=>r.width>0&&r.height>0&&r.right>0&&r.left<innerWidth&&r.bottom>0&&r.top<innerHeight&&getComputedStyle(control).visibility!=='hidden');
      for(let pass=0;pass<controls.length;pass++){
        const hit=controls.find(({box:r})=>left<r.right+12&&right>r.left-12&&top<r.bottom+12&&bottom>r.top-12);
        if(!hit)break;
        const nextRight=hit.box.left-12;
        if(nextRight-box.width>=16){right=nextRight;left=right-box.width;}
        else {bottom=hit.box.top-12;top=bottom-box.height;}
      }
      shiftX=originRight-right;shiftY=originBottom-bottom;
      node.style.setProperty('--post-status-shift-x',`${shiftX}px`);node.style.setProperty('--post-status-shift-y',`${shiftY}px`);
    };
    const schedule=()=>{if(!frame)frame=requestAnimationFrame(place);};
    const resize=new ResizeObserver(schedule);resize.observe(node);resize.observe(document.documentElement);
    const changes=new MutationObserver(records=>{if(records.some(record=>!node.contains(record.target)))schedule();});changes.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['style','hidden','class']});
    window.addEventListener('resize',schedule);window.addEventListener('scroll',schedule,true);place();
    return()=>{cancelAnimationFrame(frame);resize.disconnect();changes.disconnect();window.removeEventListener('resize',schedule);window.removeEventListener('scroll',schedule,true);};
  },[minimized,visible]);
  useEffect(()=>{
    const dialog=ref.current;if(!dialog||minimized||!visible)return;
    const timer=setTimeout(()=>{if(dialog.isConnected){dialog.showModal();revealed.current=true;}},revealed.current?0:1100);
    return ()=>{clearTimeout(timer);dialog.close();};
  },[minimized,visible]);
  if(!visible)return null;
  const openEntry=(id:string)=>{revealed.current=true;setPeekOpen(false);setSelectedEntry(id);setMinimized(false);};
  const otherItems=items.filter(item=>item.id!==current.id);
  if(minimized)return createPortal(<div ref={dock} className="post-status-stack" aria-label="运行中的生成任务" data-count={items.length} data-expanded={peekOpen&&otherItems.length>0} onMouseEnter={()=>setPeekOpen(true)} onMouseLeave={event=>{if(!event.currentTarget.contains(document.activeElement))setPeekOpen(false);}} onFocusCapture={()=>setPeekOpen(true)} onBlurCapture={event=>{if(!event.currentTarget.contains(event.relatedTarget))setPeekOpen(false);}} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();setPeekOpen(false);}}}>
    <button className="post-status" type="button" aria-label={[current.project,current.title].filter(Boolean).join(' ')} aria-description={`共 ${items.length} 项任务`} aria-expanded={otherItems.length?peekOpen:undefined} aria-controls={otherItems.length?menuId:undefined} onClick={()=>openEntry(current.id)}><GenerationMotion title={current.title} phase={current.phase} className="post-machine" startedAt={starts.current.get(current.id)}/><span className="post-status-copy">{current.project&&<small>{current.project}</small>}<span>{current.title}</span></span>{items.length>1&&<span className="post-status-count" aria-hidden="true">{items.length}</span>}</button>
    {otherItems.length>0&&<div id={menuId} className="post-status-menu" role="group" aria-label="其他生成任务" aria-hidden={!peekOpen}>{otherItems.map(item=><button key={item.id} className="post-status-option" type="button" tabIndex={peekOpen?0:-1} aria-label={[item.project,item.title].filter(Boolean).join(' ')} onClick={()=>openEntry(item.id)}><GenerationMotion title={item.title} phase={item.phase} className="post-machine" startedAt={starts.current.get(item.id)}/><span>{item.project&&<small>{item.project}</small>}{item.title}</span></button>)}</div>}
  </div>,document.body);
  return createPortal(<dialog ref={ref} className="post-window" aria-label={current.title} onKeyDown={event=>{if(event.key==='Tab'){event.preventDefault();ref.current?.querySelector('button')?.focus();}}} onCancel={event=>{event.preventDefault();setMinimized(true);}}>
    <header><span className="post-dots" aria-hidden="true"><i/><i/><i/></span><strong>{current.title}</strong><button type="button" title="收起等待窗口" aria-label="收起等待窗口" onClick={()=>setMinimized(true)}><Minus size={17}/></button></header>
    <GenerationMotion title={current.title} phase={current.phase} className="post-scene" startedAt={starts.current.get(current.id)}/>{(items.length>1||current.project)&&<ul className="post-task-list">{items.map(item=><li key={item.id} data-current={item.id===current.id}>{item.project&&<small>{item.project}</small>}<span>{item.title}</span></li>)}</ul>}
  </dialog>,document.body);
}
