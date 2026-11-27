import {selectedRevision} from './asset-window.js';
import {stations} from './stations.js';

const demoRows=stations.find(station=>station.id==='video').rows;

export function segmentInput(plan,index){
  const record=plan.records[index],refs=record.refs.map(id=>plan.assets.find(a=>a.id===id)).filter(Boolean);
  const duration=record.duration??(plan.demo&&demoRows[index]?parseInt(demoRows[index][1],10):plan.shots[index].duration);
  const images=refs.map(asset=>{
    const revision=selectedRevision(asset);
    if(!revision||!(revision.file||revision.hasImage||revision.imagePath))return [asset.id,null];
    if(revision.file===asset.exampleFile)return [asset.id,'example'];
    return [asset.id,revision.id||['reference',revision.file?.name,revision.file?.size,revision.file?.lastModified]];
  });
  return {prompt:record.text,duration,mode:record.mode,refs:refs.map(a=>a.name),imageKey:JSON.stringify(images)};
}

// New takes freeze the actual image versions. Older takes retained only the names.
export function takeMatches(take,input,parent){
  if(!take||take.prompt!==input.prompt||take.duration!==input.duration||take.mode!==input.mode)return false;
  if(take.imageKey!==undefined?take.imageKey!==input.imageKey:JSON.stringify(take.refs)!==JSON.stringify(input.refs))return false;
  if(input.mode==='previous')return !!parent?.tail&&take.previous===parent.id;
  return !take.previous;
}

export function currentTakes(plan,books){
  const active=[];
  for(let i=0;i<plan.records.length;i++){
    const book=books[i],take=book?.versions.find(v=>v.id===book.active);
    active.push(takeMatches(take,segmentInput(plan,i),active[i-1])?take:null);
  }
  return active;
}

// Within one studio visit keep both workstations on the shot being revised.
let cursor;
export function rememberShot(scope,index){cursor={scope,index}}
export function recalledShot(scope,length){return length&&cursor?.scope===scope?Math.min(cursor.index,length-1):0}
