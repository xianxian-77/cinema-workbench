import React,{useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {FrameAssets} from '../../src/renderer/production/frame/FrameAssets';
import {Context} from '../../src/renderer/production/shared';
import type {ProductionProject} from '../../src/shared/production-types';

type Payload=Record<string,unknown>;
declare global {interface Window {
  __assetReferenceInitial:ProductionProject;
  __assetReferenceDispatch:(action:string,payload:Payload)=>Promise<unknown>;
  __assetReferenceImage:(filename:string)=>Promise<string>;
  __assetReferenceVersions:{project():ProductionProject;refresh(project:ProductionProject):void};
}}

function Harness(){
  const [project,setProject]=useState(window.__assetReferenceInitial);
  const latest=useRef(project);latest.current=project;
  const [error,setError]=useState('');
  const act=async(action:string,payload:Payload={})=>{
    setError('');
    try{
      const updated=await window.__assetReferenceDispatch(action,payload) as ProductionProject;
      setProject(updated);
      return updated;
    }catch(failure){setError(failure instanceof Error?failure.message:String(failure));return undefined;}
  };
  window.__assetReferenceVersions={project:()=>latest.current,refresh:setProject};
  window.studio={call:async(method:string,payload:{path?:string;action?:string;payload?:Payload})=>{
    if(method==='production.asset'&&payload.path)return window.__assetReferenceImage(payload.path);
    if(method==='production.call'&&payload.action)return window.__assetReferenceDispatch(payload.action,payload.payload||{});
    throw Error('Unexpected fixture call '+method);
  },onEvent:()=>()=>{}} as never;
  const value={project,tasks:[],batches:[],busy:'',act,dirty(){},hasUnsaved:()=>false,hasUnsavedScope:()=>false,goToStage(){},scriptVersion:null,loadScriptVersion(){},settings:{image:{},video:{}}} as unknown as React.ContextType<typeof Context>;
  return <Context.Provider value={value}><FrameAssets ready/>{error&&<p role="alert">{error}</p>}</Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
