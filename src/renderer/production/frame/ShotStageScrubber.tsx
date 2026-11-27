import {useLayoutEffect,useRef,useState} from 'react';
import {pacingStageLabel} from './pacing';
import type {DeskShot} from './ShotDesk';

/**
 * Navigation through existing shots; this never edits pacing or adopts a plan.
 *
 * `stages` lists the narrative stages that actually carry shots, by their real
 * stage number. A project may skip a stage (a zero-weight stage is delivered at
 * zero seconds), so the cells follow that list instead of assuming 1..N are all
 * present. Without the list the scrubber keeps its historical 1..N behaviour.
 */
export function ShotStageScrubber({rows,shot,onSelect,stageCount,stages}:{rows:DeskShot[];shot:DeskShot;onSelect:(id:string)=>void;stageCount?:number;stages?:number[]}) {
  const track=useRef<HTMLElement>(null),drag=useRef<number|undefined>(undefined);
  const [position,setPosition]=useState(0);
  // `5` is the historical fallback for callers without a stage count; the production
  // path always passes the real stage count, so the fallback never drives the app.
  const totalStages=Math.max(1,stageCount??Math.max(5,...rows.map(row=>typeof row.stage==='number'&&Number.isInteger(row.stage)&&row.stage>0?row.stage:0)));
  const phaseStages=stages?.length?stages:Array.from({length:totalStages},(_,index)=>index+1);
  const phases=phaseStages.map(stage=>({name:pacingStageLabel(totalStages,stage),stage,shots:rows.filter(row=>row.stage===stage)}));
  const known=phases.some(phase=>phase.shots.length),index=rows.indexOf(shot);
  useLayoutEffect(()=>{
    const element=track.current;if(!element)return;
    const measure=()=>{
      const cell=element.querySelector<HTMLButtonElement>(`button[data-narrative-stage="${shot.stage}"]`),phase=phases.find(item=>item.stage===shot.stage);
      if(!cell||!phase?.shots.length)return;
      const offset=phase.shots.indexOf(shot),total=phase.shots.reduce((sum,row)=>sum+row.duration,0);
      const before=phase.shots.slice(0,offset).reduce((sum,row)=>sum+row.duration,0);
      const cellRect=cell.getBoundingClientRect(),bounds=element.getBoundingClientRect();
      setPosition(cellRect.left-bounds.left+cellRect.width*(before+shot.duration/2)/Math.max(1,total));
    };
    measure();const observer=new ResizeObserver(measure);observer.observe(element);return()=>observer.disconnect();
  },[rows,shot,known]);
  if(!known)return <div className="shot-time" aria-hidden="true">{rows.map(row=><i key={row.id} style={{flex:Math.max(1,row.duration)}} data-active={row.id===shot.id}/>)}</div>;
  const seek=(clientX:number)=>{
    const cells=[...track.current!.querySelectorAll<HTMLButtonElement>('.shot-phase-cell')].filter(cell=>!cell.disabled);
    const cell=cells.find(cell=>clientX<=cell.getBoundingClientRect().right)||cells.at(-1);if(!cell)return;
    const phase=phases.find(phase=>phase.stage===Number(cell.dataset.narrativeStage))!;
    const bounds=cell.getBoundingClientRect(),total=phase.shots.reduce((sum,row)=>sum+row.duration,0);
    const time=Math.max(0,Math.min(1,(clientX-bounds.left)/bounds.width))*total;
    let end=0;const target=phase.shots.find(row=>{end+=row.duration;return time<end;})||phase.shots.at(-1)!;onSelect(target.id);
  };
  return <nav ref={track} className="shot-phase-nav" aria-label="叙事阶段分场">
    {phases.map(phase=><button className="shot-phase-cell" key={phase.stage} type="button" data-narrative-stage={phase.stage} style={{flex:Math.max(1,phase.shots.reduce((sum,row)=>sum+row.duration,0))}} aria-label={`跳转${phase.name}`} aria-pressed={phase.stage===shot.stage} disabled={!phase.shots.length} onClick={()=>onSelect(phase.shots[0].id)}><strong>{phase.name}</strong><small>{phase.shots.length?`${phase.shots.reduce((sum,row)=>sum+row.duration,0)} 秒`:'—'}</small><span className="shot-phase-ticks" aria-hidden="true">{phase.shots.map(row=><i key={row.id} style={{flex:Math.max(1,row.duration)}} data-active={row===shot}/>)}</span></button>)}
    {Number.isInteger(shot.stage)&&shot.stage!>=1&&shot.stage!<=totalStages&&<button type="button" role="slider" className="shot-position" style={{left:position}} aria-label="镜头位置" aria-valuemin={1} aria-valuemax={rows.length} aria-valuenow={index+1} aria-valuetext={`${pacingStageLabel(totalStages,shot.stage!)} · 镜头 ${index+1}`} aria-orientation="horizontal"
      onPointerDown={event=>{if(event.button!==0||!event.isPrimary)return;event.preventDefault();drag.current=event.pointerId;event.currentTarget.setPointerCapture(event.pointerId);}}
      onPointerMove={event=>{if(drag.current===event.pointerId)seek(event.clientX);}}
      onPointerUp={event=>{if(drag.current===event.pointerId){drag.current=undefined;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}}}
      onPointerCancel={()=>{drag.current=undefined;}} onLostPointerCapture={()=>{drag.current=undefined;}}
      onKeyDown={event=>{const next=event.key==='ArrowRight'?Math.min(rows.length-1,index+1):event.key==='ArrowLeft'?Math.max(0,index-1):event.key==='Home'?0:event.key==='End'?rows.length-1:undefined;if(next!==undefined){event.preventDefault();onSelect(rows[next].id);}}}/>
    }
  </nav>;
}
