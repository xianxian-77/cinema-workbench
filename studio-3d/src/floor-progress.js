import {activeProjectId,invoke,nativeMode} from './production-link.js';
import {schemeComplete,schemeHasEditableDraft} from './scheme-generation.js';
import {openStore,stored} from './studio-data.js';

function savedLevel(key){
  try{
    const level=Number(localStorage.getItem(key));
    return Number.isInteger(level)&&level>=0&&level<=4?level:0;
  }catch{return 0}
}

function storedProgramLevel(project,state,tasks){
  const frame=project.frame,programs=[...(frame.programs||[]),state.program].filter(program=>program?.segments?.length);
  const cleared=frame.clearedStages||[];
  if(cleared.includes('edit')||cleared.includes('video')||project.timeline?.some(clip=>clip.videoPath))return 4;
  const completed=new Set(tasks.filter(task=>(!task.projectId||task.projectId===project.id)&&task.kind==='video'&&task.targetType==='segment'&&task.status==='completed'&&task.filePath).map(task=>task.targetId));
  if(programs.some(program=>program.segments.every(segment=>completed.has(segment.id))))return 4;
  if(completed.size||cleared.includes('prompts')||programs.some(program=>schemeComplete(program)||schemeHasEditableDraft(program)))return 3;
  const selected=frame.breakdownCandidates?.find(candidate=>candidate.id===frame.selectedBreakdownId);
  if(programs.length||project.shots?.length||state.breakdownAvailable||selected?.stageSheet?.stages?.length||cleared.includes('shots')||frame.storyVersions?.some(story=>story.projectId===project.id&&story.shots?.length))return 2;
  return frame.breakdownCandidates?.length||project.script?.trim()?1:0;
}

async function desktopLevel(projectId,project){
  // The lightweight state intentionally omits past programs. The episode detail
  // includes both routes and their retained results after changing the selection.
  if(!project){
    const {selectedProject,tasks=[]}=await invoke('workbench.project',{projectId});
    if(selectedProject?.id!==projectId||!selectedProject.frame||selectedProject.archivedAt)throw Error('项目不可用，请重新选择。');
    return storedProgramLevel(selectedProject,{},tasks);
  }
  const state=await invoke('frame.state',{projectId});
  const hasProgram=state.program?.segments?.length||project.frame.programs?.some(program=>program.segments?.length);
  const {tasks=[]}=hasProgram?await invoke('workbench.projectActivity',{projectId}):{};
  return storedProgramLevel(project,state,tasks);
}

function countLocalOutputs(db,scopes,kind){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('studio');
    // Both record kinds are keyed [kind, route scope, shot index]. Video files
    // live under a separate key and are never loaded just to open the building.
    const range=IDBKeyRange.bound([kind],[kind,[]]),cursor=tx.objectStore('studio').openCursor(range);
    cursor.onsuccess=()=>{
      const row=cursor.result;
      if(!row)return;
      const [,scope,index]=row.key,group=scopes.get(scope);
      if(group&&Number.isInteger(index)&&index>=0&&index<group.total){
        if(kind==='video-segment'&&row.value.versions?.length)group.takes++;
        if(kind==='shot-prompt'&&row.value.text?.trim())group.prompts++;
      }
      row.continue();
    };
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error);
  });
}

async function localLevel(db){
  const book=await stored(db,false,null,'breakdown-versions'),versions=book?.versions||[];
  let level=versions.some(version=>version.id===book.adopted)?2:versions.length?1:0;
  const scopes=new Map();
  for(const version of versions){
    if(!version.rows?.length)continue;
    for(const scope of [version.id,JSON.stringify([version.id,'previs'])]){
      scopes.set(scope,{total:version.rows.length,takes:0,prompts:0});
    }
  }
  if(!scopes.size)return level;
  await Promise.all(['video-segment','shot-prompt'].map(kind=>countLocalOutputs(db,scopes,kind)));
  for(const group of scopes.values()){
    if(group.takes===group.total)return 4;
    if(group.takes||group.prompts===group.total)level=3;
  }
  return level;
}

export async function unlockedLevel(project){
  const projectId=project?.id||activeProjectId();
  if(!nativeMode&&projectId==='legacy')return 4;
  const key='studio-floor:'+JSON.stringify([nativeMode?'desktop':'local',projectId]);
  const previous=savedLevel(key);
  if(previous===4)return previous;
  const computed=nativeMode?await desktopLevel(projectId,project):await localLevel(await openStore());
  // Desks remain navigable after switching stories, routes or takes. Generation
  // and adoption still validate their own currently selected inputs.
  const level=Math.max(computed,previous,savedLevel(key));
  if(level>previous)try{localStorage.setItem(key,String(level))}catch{/* Recover access from the episode's saved results. */}
  return level;
}
