import {useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
type Ticket={x:number;y:number;at:number;label:string;keyboard:boolean;used:boolean};
let current:Ticket|undefined;
const eventName='studio-completion-feedback';
/** Bind feedback to the user's confirmation, and invoke only after the operation succeeds. */
export function captureCompletion(action?:string){
 const ticket=current;
 const eligible=ticket&&!ticket.used&&Date.now()-ticket.at<10000&&(!action||(/确认|采用/.test(ticket.label)?/(?:confirm|adopt|select)(?:All)?$/.test(action):false));
 return ()=>{if(!eligible||ticket.used)return;ticket.used=true;window.dispatchEvent(new CustomEvent(eventName,{detail:ticket}));};
}
export function CompletionFeedback(){
 const [notice,setNotice]=useState<Ticket>();
 useEffect(()=>{let timer:ReturnType<typeof setTimeout>;
  const click=(event:MouseEvent)=>{clearTimeout(timer);setNotice(undefined);const button=(event.target as Element)?.closest<HTMLButtonElement>('button');current=undefined;if(!button||button.disabled)return;const label=(button.textContent||'').trim();if(!/^(?:完成|确认|保存|采用)/.test(label)||/取消|删除|清空/.test(label))return;const box=button.getBoundingClientRect();current={x:box.x+box.width/2,y:box.y,at:Date.now(),label,keyboard:event.detail===0,used:false};};
  const show=(event:Event)=>{const ticket=(event as CustomEvent<Ticket>).detail;clearTimeout(timer);setNotice({...ticket,at:Date.now()});timer=setTimeout(()=>setNotice(undefined),1250);};
  document.addEventListener('click',click,true);window.addEventListener(eventName,show);
  return()=>{document.removeEventListener('click',click,true);window.removeEventListener(eventName,show);clearTimeout(timer);current=undefined;};
 },[]);
 if(!notice)return null;
 return createPortal(<div key={notice.at} className="completion-robot" role="status" aria-label="操作已完成" data-keyboard={notice.keyboard||undefined} style={{left:Math.max(35,Math.min(innerWidth-35,notice.x)),top:Math.max(14,Math.min(innerHeight-100,notice.y-94))}}><svg aria-hidden="true" viewBox="0 0 72 90" shapeRendering="crispEdges"><g className="completion-tick"><path fill="white" stroke="black" d="M24 2h24v24H24z"/><path fill="black" d="m28 13 4-4 5 5 8-9 3 4-11 13z"/></g><g className="completion-bot"><path fill="white" stroke="black" strokeWidth="2" d="M24 37h24v5h6v5H18v-5h6zM24 48h24v17H24zm-3 17h30v14H21z"/><path fill="black" d="M31 52h3v6h-3zm10 0h3v6h-3zM24 79h8v5H20v-3h4zm16 0h8v2h4v3H40z"/><path fill="white" stroke="black" d="M18 66h-6V54h4v8h5zm33 0h9V54h-4v8h-5z"/></g></svg></div>,document.body);
}
