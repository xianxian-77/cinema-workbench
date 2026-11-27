// Isolated local form fixture. No project service, model or file system calls.
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {CreateProjectForm} from '../../src/renderer/create-project/CreateProjectForm';
import type {CreateProjectDraft,CreateProjectIntent} from '../../src/renderer/create-project/types';
import '../../src/renderer/styles.css';
const requests:Array<{draft:CreateProjectDraft;intent:CreateProjectIntent}>=[];
declare global {interface Window {__creationDraft:{requests:typeof requests;fail:boolean;delay?:boolean;release?:()=>void}}}
window.__creationDraft={requests,fail:true};
window.studio={pathForFile:(file:File)=>'/drops/'+file.name,call:async(method:string,request?:{action:string;payload?:{path?:string}})=>{
  if(method==='production.call'&&request?.action==='scripts.read')return {name:request.payload!.path!.split('/').at(-1),text:'导入的完整剧本：红虫与米虫穿过厨房，最后一行保留。'};
  if(method==='dialog.referenceImages')return [{path:'/mock/reference.png',thumbnail:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="112"><rect width="160" height="112" fill="#51cdbc"/></svg>')}];
  throw Error('Unexpected fixture action '+method);
}} as never;
function Fixture(){
  const [created,setCreated]=useState(false);
  return <div className="app-shell"><div className="workspace"><main><div className="page"><section className="production-root is-creating">{created?<button onClick={()=>setCreated(false)}>另建一个项目</button>:<CreateProjectForm workspacePath={new URLSearchParams(location.search).get('workspace')||'draft-test'} skills={['自然光','人物一致性'].map((title,index)=>({id:'s'+index,title,version:'1.0',quality:{human:'approved'}})) as any} busy="" onDirtyChange={()=>{}} onCancel={()=>{}} onChooseScript={async()=>undefined} onCreate={async(draft,intent)=>{requests.push({draft,intent});if(window.__creationDraft.delay)await new Promise<void>(resolve=>{window.__creationDraft.release=resolve;});if(window.__creationDraft.fail)return false;setCreated(true);return true;}}/>}</section></div></main></div></div>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture/></React.StrictMode>);
