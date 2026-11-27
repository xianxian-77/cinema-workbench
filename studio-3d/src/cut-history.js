import {cutScope,legacyCutBelongsToPlan} from './cut-sources.js';
import {stored} from './studio-data.js';

async function savedCutKeys(db){
  if(!db)return new Set();
  const keys=await new Promise((resolve,reject)=>{
    const tx=db.transaction('studio','readonly');
    const request=tx.objectStore('studio').getAllKeys(IDBKeyRange.bound(['edit-cut'],['edit-export',[]]));
    tx.oncomplete=()=>resolve(request.result);tx.onabort=()=>reject(tx.error);
  });
  return new Set(keys.filter(key=>Array.isArray(key)&&['edit-cut','edit-export'].includes(key[0])).map(key=>key[1]));
}

export async function cutHistoryChoices(plan,db){
  const programs=(plan.project.frame.programs||[]).filter(program=>program.id!==plan.program?.id);
  if(!programs.length)return [];
  const saved=await savedCutKeys(db).catch(()=>new Set());
  const tasks=new Map(plan.videoTasks.filter(task=>task.projectId===plan.projectId&&task.status==='completed'&&task.filePath).map(task=>[task.id,task]));
  const choices=[];
  for(const program of programs){
    const segments=program.segments||[];
    const clips=segments.filter(segment=>tasks.get(segment.adoptedTaskId)?.targetId===segment.id).map(segment=>segment.title);
    const previous={...plan,program};
    if(!clips.length&&!saved.has(cutScope(previous))){
      const legacy=JSON.stringify([plan.projectId,segments.map(segment=>segment.id)]);
      if(!saved.has(legacy)||!legacyCutBelongsToPlan(previous,await stored(db,false,null,['edit-cut',legacy])))continue;
    }
    const version=program.versionNumber??program.revision,route=program.route==='previs'?'白模方案':'图文方案';
    choices.push({id:program.id,label:'V'+version,title:route,version,clips,createdAt:program.createdAt});
  }
  return choices.sort((a,b)=>b.version-a.version);
}
