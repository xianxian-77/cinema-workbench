import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {CreativeWorkspace} from '../../src/renderer/production/CreativeWorkspace';
import type {ProductionProjectSummary,WorkspaceTaskSummary,WorkspaceTaskFilter,WorkspaceUsage} from '../../src/shared/production-types';

type Request={action:string;payload:Record<string,unknown>};
declare global {interface Window {__workspaceHistory:{calls:Request[];refresh():void;fail(action:string):void;hold(action:string):void;release():void}}}
const calls:Request[]=[],failures=new Set<string>(),held=new Set<string>();
const releases:Array<()=>void>=[];
const project:ProductionProjectSummary={id:'project',title:'History fixture',createdAt:'2026-11-01',updatedAt:'2026-11-01',coverPaths:[],assetCount:0,readyAssetCount:0,nextStage:0,blockerCount:0,episodeNumber:1,episodeTitle:'',brief:'',aspectRatio:'16:9',shotCount:0,formatLocked:false,automationPolicy:{mode:'manual',maxSubmissions:20,maxRetries:0}};
const projects=[project];
const task=(id:string,status:WorkspaceTaskSummary['status']):WorkspaceTaskSummary=>({id,projectId:project.id,targetId:'target',kind:'image',status,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
const histories:Record<WorkspaceTaskFilter,WorkspaceTaskSummary[]>={attention:Array.from({length:7},(_,index)=>task('attention-'+index,'failed')),processing:[task('processing-0','running')],completed:Array.from({length:45},(_,index)=>task('completed-'+index,'completed'))};
let refresh=()=>{};
window.__workspaceHistory={calls,refresh:()=>refresh(),fail:action=>failures.add(action),hold:action=>held.add(action),release:()=>releases.splice(0).forEach(release=>release())};
window.studio={call:async(_method:string,request:{action:string;payload?:Record<string,unknown>})=>{
  const {action,payload={}}=request;calls.push({action,payload});
  const failure=failures.delete(action);
  if(held.delete(action))await new Promise<void>(resolve=>releases.push(resolve));
  if(failure)throw new Error('Fixture read failed');
  const offset=Number(payload.offset||0),limit=Number(payload.limit||20);
  if(action==='workbench.tasks'){
    const rows=histories[payload.filter as WorkspaceTaskFilter];
    return {items:rows.slice(offset,offset+limit),offset,total:rows.length,hasMore:offset+limit<rows.length};
  }
  if(action==='workbench.usage'){
    const boundaries=payload.boundaries as number[],start=Number(payload.dayStart);
    const ranges=histories.completed.map((task,index)=>({task,start:start+3600000+index*1000,end:start+3600000+(index+1)*1000}));
    const value:WorkspaceUsage={days:boundaries.slice(0,-1).map((day,index)=>({start:day,end:boundaries[index+1],milliseconds:45_000,missing:0})),ranges:ranges.slice(offset,offset+limit),offset,total:ranges.length,hasMore:offset+limit<ranges.length};
    return value;
  }
  throw new Error('Unexpected fixture request '+action);
}} as unknown as Window['studio'];
function Fixture(){
  const [revision,setRevision]=useState(0);refresh=()=>setRevision(value=>value+1);
  const tasks=React.useMemo(()=>histories.processing.map(task=>({...task})),[revision]);
  const counts=React.useMemo(()=>({attention:7,processing:1,completed:45}),[revision]);
  return <CreativeWorkspace projects={projects} allProjects={projects} tasks={tasks} taskCounts={counts} query="" onOpen={()=>{}} onCreate={()=>{}} onTask={()=>{}} onTasks={()=>{}} onClearSearch={()=>{}} onTrash={()=>{}} trashOpen={false}/>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
