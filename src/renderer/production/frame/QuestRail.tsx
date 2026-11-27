import {useLayoutEffect,useRef,useState,type CSSProperties,type Ref} from 'react';
import {Check} from 'lucide-react';
import type {FrameStage,FrameState} from '../../../shared/frame-types';
import {usePageVisibility} from '../../app/PageVisibility';
import {frameFlowNodes,frameStageColumn,frameStageLabels} from '../../../shared/frame-workflow';
import {BattleCloud,QuestChest,QuestLoot,QuestMonster,QuestRobot} from './QuestFigures';

const monsterSizes=[32,42,55,63,72];
type Travel={from:number;to:number;departure:number;direction:number;key:number};
export function QuestRail({stage,state,busy,onSelect,railRef}:{stage:FrameStage;state?:FrameState;busy:boolean;onSelect:(stage:FrameStage)=>void;railRef:Ref<HTMLElement>}){
  const index=frameStageColumn(stage);
  const previous=useRef<number|null>(null);
  const sequence=useRef(0);
  const [travel,setTravel]=useState<Travel|null>(null);
  const loaded=!!state;
  const pageVisible=usePageVisibility();
  useLayoutEffect(()=>{
    if(!loaded)return;
    const from=previous.current??index;
    previous.current=index;
    if(from===index||window.matchMedia('(prefers-reduced-motion: reduce)').matches){setTravel(null);return;}
    setTravel({from,to:index,departure:0,direction:index>from?1:-1,key:++sequence.current});
    const end=window.setTimeout(()=>setTravel(null),2000);
    return ()=>window.clearTimeout(end);
  },[index,loaded]);
  const stop=(id:FrameStage,column:number)=>{
    const current=id===stage;
    const ready=Boolean(state?.ready?.[id]);
    const cleared=ready||Boolean(state?.frame.clearedStages?.includes(id));
    const waiting=!state;
    const scene=cleared?'cleared':waiting?'locked':current?'fight':'ready';
    return <button type="button" key={id} className="quest-stop" data-stage={id} data-scene={scene} data-here={current} data-locked={waiting}
      style={{'--ledge':'0px','--beast-size':`${monsterSizes[column]}px`} as CSSProperties}
      disabled={busy} aria-current={current?'step':undefined}
      aria-label={frameStageLabels[id]+(current?'，当前阶段':ready?'，已完成':'')}
      title={frameStageLabels[id]} onClick={()=>onSelect(id)}>
      <span className="quest-land" aria-hidden="true"><i className="quest-soil"/><i className="quest-stone"/>
        <span className="quest-enemy"><QuestMonster stage={id} dead={cleared}/></span>
        {cleared&&(!current||!!travel)&&<QuestChest/>}
        {cleared&&current&&!travel&&<QuestLoot/>}
        {current&&state&&!cleared&&!travel&&<span className="quest-party"><QuestRobot action={cleared?'dig':'fight'}/></span>}
        {current&&scene==='fight'&&!travel&&<BattleCloud/>}
      </span>
      <span className="quest-label">{ready?<Check size={13}/>:<i/>}{frameStageLabels[id]}</span>
    </button>;
  };
  return <nav ref={railRef} className="quest-map" aria-label="制作流程" data-travel={!!travel} data-motion={pageVisible?'running':'paused'}>
    {frameFlowNodes.map((node,column)=>node.stages.length===1?stop(node.stages[0],column):<div className="quest-branch" key={node.id} data-branch={node.id}>{node.stages.map(id=>stop(id,column))}</div>)}
    {travel&&<span key={travel.key} className="quest-traveller" data-direction={travel.direction<0?'back':'forward'} aria-hidden="true"
      style={{'--from':travel.from,'--to':travel.to,'--departure':travel.departure+'px','--near-to':travel.to-travel.direction*.24,'--nearer-to':travel.to-travel.direction*.11,'--arrival':'0px'} as CSSProperties}>
      <QuestRobot action="walk"/>
    </span>}
  </nav>;
}
