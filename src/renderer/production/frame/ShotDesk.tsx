import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Camera,Clock3,MessageSquare,Volume2} from 'lucide-react';
import {Comparison} from './ShotReading';
import {shotSceneLabel} from './shot-scene-label';
import {pacingStageLabel} from './pacing';
import {ShotStageScrubber} from './ShotStageScrubber';
const narrativeStage=(stage:number|undefined,stageCount:number)=>typeof stage==='number'&&Number.isInteger(stage)&&stage>=1&&stage<=stageCount?stage:undefined;
export interface DeskShot {id:string;stage?:number;groupId:string;scene:string;title:string;source:string;action:string;duration:number;dialogue:string[];camera?:string;sound?:string;warning?:string;metadata?:string[];}
const fmt=(n:number)=>String(n).padStart(2,'0');
/**
 * `stages` lists the narrative stages that are actually delivered, by real stage
 * number. A zero-weight stage is skipped at zero seconds, so the desk offers only
 * the stages that carry shots instead of empty cells for stages that never exist.
 * Without the list the desk keeps its historical 1..N behaviour.
 */
export function ShotDesk({rows,children,actionControl,stageCount,stages}:{rows:DeskShot[];children:ReactNode;actionControl?:(shot:DeskShot)=>ReactNode;stageCount?:number;stages?:number[]}){
 const [selected,setSelected]=useState(''),shot=rows.find(r=>r.id===selected)||rows[0];
 const indexRef=useRef<HTMLElement>(null);
 // `5` is the historical fallback for callers without a stage count; the production
 // path always passes the real stage count, so the fallback never drives the app.
 const totalStages=Math.max(1,stageCount??Math.max(5,...rows.map(row=>typeof row.stage==='number'&&Number.isInteger(row.stage)&&row.stage>0?row.stage:0)));
 useEffect(()=>{const list=indexRef.current,active=list?.querySelector<HTMLButtonElement>('button[aria-pressed=true]');if(!list||!active)return;const frame=list.getBoundingClientRect(),item=active.getBoundingClientRect();if(item.top<frame.top)list.scrollTop-=frame.top-item.top+12;else if(item.bottom>frame.bottom)list.scrollTop+=item.bottom-frame.bottom+12;},[shot?.id]);
 if(!shot)return null;
 const groups=[...new Set(rows.map(r=>r.groupId))],index=rows.indexOf(shot),stage=narrativeStage(shot.stage,totalStages);
 return <div className="shot-review"><nav ref={indexRef} className="shot-index" aria-label="分场镜序"><h3>分场镜序</h3>
 {groups.map((g,i)=>{const members=rows.filter(r=>r.groupId===g),stages=[...new Set(members.map(row=>narrativeStage(row.stage,totalStages)))],groupStage=stages.length===1?stages[0]:undefined;return <section key={g} data-narrative-stage={groupStage}><h4>{groupStage?<span className="shot-phase-label">{pacingStageLabel(totalStages,groupStage)}</span>:<i/>}<span>{fmt(i+1)}　{shotSceneLabel(members[0]?.scene||'')}</span></h4>
 {rows.map((r,j)=>r.groupId===g&&<button key={r.id} aria-pressed={r===shot} data-narrative-stage={narrativeStage(r.stage,totalStages)} title={r.action} onClick={()=>setSelected(r.id)}><strong>{fmt(j+1)}</strong><span>{r.title?.startsWith(r.scene+' · ')?shotSceneLabel(r.scene)+r.title.slice(r.scene.length):r.title||r.action}</span><small>{r.duration}s</small></button>)}</section>;})}</nav>
 <article className="shot-sheet frame-shot"><div className="shot-bar"><i/><i/><i/><span>镜头 {fmt(index+1)}</span></div>
 <div className="shot-reading" data-narrative-stage={stage}><header><strong>{fmt(index+1)}</strong><div className="shot-heading">{stage&&<span className="shot-phase-label">{pacingStageLabel(totalStages,stage)}</span>}<h3>{shotSceneLabel(shot.scene)}</h3></div><small><Clock3 size={15}/>{shot.duration} 秒</small></header>
 <ShotStageScrubber rows={rows} shot={shot} onSelect={setSelected} stageCount={totalStages} stages={stages}/>
 <Comparison key={shot.id} source={shot.source} action={shot.action} actionControl={actionControl?.(shot)}/>
 {shot.warning&&<p className="shot-note">{shot.warning}</p>}
 {!!shot.metadata?.length&&<details className="shot-note"><summary>标题与场次信息（非剧情依据）</summary>{shot.metadata.map((m,i)=><p key={i}>{m}</p>)}</details>}
 <div className="shot-facts">{!!shot.dialogue.length&&<details><summary><MessageSquare size={14}/>对白 · {shot.dialogue.length}</summary>{shot.dialogue.map((d,i)=><p key={i}>{d}</p>)}</details>}
 {shot.camera&&<p><Camera size={14}/>{shot.camera}</p>}{shot.sound&&<p><Volume2 size={14}/>{shot.sound}</p>}</div></div><footer className="shot-foot">{children}</footer></article></div>;
}
