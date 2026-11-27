import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ProjectFormatDialog} from '../../src/renderer/production/ProjectFormatDialog';
import type {ProductionProject,ProjectAspectRatio} from '../../src/shared/production-types';

const stamp='2026-11-12T00:00:00Z';
const project={id:'project',title:'Format project',aspectRatio:'16:9',canvasSize:{width:2048,height:1152},formatVersionId:'format-1',formatVersions:[{id:'format-1',aspectRatio:'16:9',width:2048,height:1152,createdAt:stamp}]} as ProductionProject;
const state={calls:[] as ProjectAspectRatio[],dirty:false,tasks:0,fail:false};
declare global {interface Window {__formatUi:typeof state}}
window.__formatUi=state;
function App(){
  const [open,setOpen]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState<string>();
  return <><button onClick={()=>{setError(undefined);setOpen(true);}}>打开画幅版本</button><button onClick={()=>setBusy(value=>!value)}>切换忙碌状态</button>{open&&<ProjectFormatDialog project={project} busy={busy} error={error} onClose={()=>setOpen(false)} onDirty={dirty=>{state.dirty=dirty;}} onTasks={()=>{state.tasks++;setOpen(false);}} onSave={async ratio=>{state.calls.push(ratio);if(state.fail){state.fail=false;setError('原请求结果待核对，请到任务中心核实');return undefined;}return project;}}/>}</>;
}
createRoot(document.getElementById('root')!).render(<App/>);
