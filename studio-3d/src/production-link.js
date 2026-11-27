// Only the desktop preload owns service credentials. Browsers use their local project.
export const nativeMode=typeof window.studio?.call==='function';
let projectId='';
export const activeProjectId=()=>projectId;
const binding='ink-production-project';
export const databaseName=()=>nativeMode?'yuanzhu-ink-project-'+projectId:!projectId||projectId==='legacy'?'yuanzhu-ink-script':'yuanzhu-ink-local-'+projectId;
export function serviceMessage(error){
  const raw=String(error?.message||error||'').trim();
  return raw.replace(/^(?:(?:Error invoking remote method ['"][^'"]+['"]|Error):\s*)+/i,'').trim()||'制作服务暂时没有返回结果。';
}
export async function desktopCall(action,payload){
  try{return await window.studio.call(action,payload)}catch(e){throw Error(serviceMessage(e))}
}
export async function mediaBlob(projectId,path){
  const target={projectId,path};
  const url=await desktopCall('production.asset',target);
  if(!url.startsWith('studio:')){
    const response=await fetch(url);
    if(!response.ok)throw Error('无法读取所选素材。');
    return response.blob();
  }
  const data=await desktopCall('production.mediaBytes',target);
  const extension=path.split('.').at(-1).toLowerCase();
  const type={mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',svg:'image/svg+xml'}[extension];
  return new Blob([data],{type});
}
export function invoke(action,payload={}){
  if(!nativeMode)throw Error('请从「启动桌面制片楼」连接制作服务。');
  return desktopCall('production.call',{action,payload});
}
async function readProject(id){
  const {selectedProject}=await invoke('workbench.project',{projectId:id});
  if(!selectedProject||selectedProject.id!==id||selectedProject.archivedAt)throw Error('项目不可用，请重新选择。');
  if(!selectedProject.frame)throw Object.assign(Error('此项目使用旧制作流程。'),{legacyId:id});
  return selectedProject;
}
export async function getProject(id=projectId){
  if(!id)throw Error('请先选择制片项目。');
  return readProject(id);
}
const localKey='ink-local-projects';
const demo={id:'legacy',title:'灯塔来信',episodeTitle:'本地示例'};
function localProjects(){
  const rows=JSON.parse(localStorage.getItem(localKey)||'[]');
  if(!rows.some(p=>p.id===demo.id)&&!localStorage.getItem('ink-demo-removed'))rows.push({...demo});
  return rows;
}
export async function listProjects(){
  if(nativeMode)return (await invoke('workbench.shell')).projects.filter(p=>!p.archivedAt);
  return localProjects().filter(p=>!p.archivedAt);
}
export async function trashState(){
  if(!nativeMode)return {projects:localProjects().filter(p=>p.archivedAt),pending:0};
  const shell=await invoke('workbench.shell'),all=shell.archivedProjects||[];
  const ids=new Set(all.map(p=>p.id));
  return {projects:all.filter(p=>!ids.has(p.parentProjectId)),pending:shell.pendingProjectCleanup||0};
}
export async function changeArchived(project,action){
  const id=project.parentProjectId||project.id;
  if(nativeMode)return invoke('projects.'+action,{id,...(action==='purge'?{confirmation:project.title}:{})});
  const rows=localProjects(),row=rows.find(p=>p.id===id);
  if(!row)throw Error('项目已更新，请重新打开回收站。');
  if(action==='archive')row.archivedAt=new Date().toISOString();
  if(action==='restore')delete row.archivedAt;
  if(action==='purge'){
    if(!row.archivedAt)throw Error('请先将项目移到回收站。');
    const name=id==='legacy'?'yuanzhu-ink-script':'yuanzhu-ink-local-'+id;
    await new Promise((resolve,reject)=>{
      const req=indexedDB.deleteDatabase(name);
      req.onsuccess=resolve;req.onerror=()=>reject(req.error);
    });
    if(id==='legacy')localStorage.setItem('ink-demo-removed','true');
    localStorage.setItem(localKey,JSON.stringify(localProjects().filter(p=>p.id!==id)));return;
  }
  localStorage.setItem(localKey,JSON.stringify(rows));
}
export async function createProject(title){
  if(nativeMode)return invoke('projects.create',{title,workflow:'frame-v1'});
  const rows=JSON.parse(localStorage.getItem(localKey)||'[]');
  const project={id:crypto.randomUUID(),title,updatedAt:new Date().toISOString()};
  localStorage.setItem(localKey,JSON.stringify([project,...rows]));return project;
}
export async function bindProject(id,current=()=>true){
  let record;
  if(nativeMode){
    record=await readProject(id);
  }
  else{record=(await listProjects()).find(p=>p.id===id);if(!record)throw Error('找不到此项目。')}
  if(!current())return null;
  projectId=id;sessionStorage.setItem(binding,id);
  window.dispatchEvent(new Event('studio:project-changed'));return record;
}
