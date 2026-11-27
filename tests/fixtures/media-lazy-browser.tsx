import {createRoot} from 'react-dom/client';
import {Media} from '../../src/renderer/production/shared';
import {ProjectCover} from '../../src/renderer/production/ProjectCover';
import type {ProductionProjectSummary} from '../../src/shared/production-types';

const calls:string[]=[];
declare global{interface Window{__lazyMediaCalls:string[]}}
window.__lazyMediaCalls=calls;
window.studio={call:async(action:string,payload:{path:string})=>{
  calls.push(`${action}:${payload.path}`);
  return 'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="50"><rect width="80" height="50" fill="#51cdbc"/></svg>');
},onEvent:()=>()=>{}} as never;
const cover={id:'cover',coverPaths:['/cover-a.png','/cover-b.png'],storyboardPaths:[]} as unknown as ProductionProjectSummary;
function Fixture(){
  return <main>
    <Media path="/visible.png" projectId="p"/>
    <div style={{height:1800}}/>
    <Media path="/offscreen.png" projectId="p"/>
    <ProjectCover project={cover}/>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
