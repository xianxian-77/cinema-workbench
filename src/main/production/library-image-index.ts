import {promises as fs} from 'node:fs';
import path from 'node:path';
import {atomicJson,confined,ensure,sha256} from '../core/files';
import {libraryCategories,type LibraryAsset,type LibraryFolder} from '../../shared/library-assets';

export type FolderRecord=LibraryFolder & {nasId?:string;pending?:boolean;baseUpdatedAt?:string};
export type RemovedImage={id:string;at:string;archivedAt?:string};
export type ImageName={id:string;archivedAt:string;displayName:string;changeId:string};
type PendingImageName=ImageName & {nasId?:string};
export type LibrarySnapshot={entries:LibraryAsset[];folders:LibraryFolder[];removed:RemovedImage[];lastSyncedAt:string};
type ImageIndex={nasId?:string;folders:FolderRecord[];imageNames?:PendingImageName[];snapshots:Record<string,LibrarySnapshot>};

export const safeId=(value:unknown):value is string=>typeof value==='string'&&/^[\w-]{1,100}$/.test(value);
export const archiveId=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const normalizedFolderName=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase('zh-CN');
export const imageArchivedAt=(entry:LibraryAsset)=>entry.archivedAt||entry.updatedAt;
export function applyImageName(entry:LibraryAsset,record:ImageName|undefined):LibraryAsset{
  return record?.id===entry.id&&record.archivedAt===imageArchivedAt(entry)?{...entry,displayName:record.displayName}:entry;
}
export function removedFromLibrary(entry:LibraryAsset,removed:RemovedImage|undefined){
  if(!removed)return false;
  const date=imageArchivedAt(entry);
  return (removed.archivedAt!==undefined&&date===removed.archivedAt)||date<=removed.at;
}

async function boundedJson<T>(root:string,relative:string,limit=32768):Promise<T|undefined>{
  try{
    const file=await confined(root,relative);
    if((await fs.stat(file)).size>limit)return;
    return JSON.parse(await fs.readFile(file,'utf8')) as T;
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT'||error instanceof SyntaxError)return;
    throw error;
  }
}
async function names(root:string,relative:string,extension?:string){
  try{
    const directory=await confined(root,relative);
    return (await fs.readdir(directory,{withFileTypes:true}))
      .filter(item=>!item.name.startsWith('.')&&(extension?item.isFile()&&item.name.endsWith(extension):item.isDirectory()))
      .map(item=>extension?item.name.slice(0,-extension.length):item.name);
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error}
}

export async function readArchiveEntry(root:string,relative:string):Promise<LibraryAsset|undefined>{
  const entry=await boundedJson<LibraryAsset>(root,relative+'/entry.json');
  if(entry?.status==='completed'&&typeof entry.name==='string'&&typeof entry.projectName==='string'&&Number.isFinite(entry.version)&&typeof entry.revisionId==='string')return entry;
}
const metadata='assets/.image-library';
export const folderRecordPath=(id:string)=>metadata+'/folders/'+id+'.json';
export const deletedRecordPath=(id:string)=>metadata+'/deleted/'+id+'.json';
export const imageNamePath=(id:string)=>metadata+'/names/'+id+'.json';
export async function readRemovedImage(root:string,id:string){
  const removed=await boundedJson<RemovedImage>(root,deletedRecordPath(id));
  return removed?.id===id&&typeof removed.at==='string'?removed:undefined;
}
async function readImageName(root:string,id:string){
  const name=await boundedJson<ImageName>(root,imageNamePath(id));
  return name?.id===id&&typeof name.archivedAt==='string'&&typeof name.changeId==='string'&&typeof name.displayName==='string'
    &&name.displayName.trim().length>0&&name.displayName.length<=120?name:undefined;
}
export async function readRemoteFolder(root:string,id:string){
  const folder=await boundedJson<LibraryFolder>(root,folderRecordPath(id));
  if(folder?.id===id&&safeId(folder.projectId)&&libraryCategories.includes(folder.category)&&typeof folder.name==='string'&&typeof folder.updatedAt==='string')return folder;
}
// A placement claim is durable metadata, not a lock. Every client with the same
// image can finish publishing to the chosen directory after a writer disconnects.
function placementDirectory(id:string,removed:RemovedImage|undefined){
  const generation=sha256(JSON.stringify([removed?.at??null,removed?.archivedAt??null]));
  return metadata+'/placements/'+id+'/'+generation;
}
export async function readImagePlacement(root:string,id:string,projectId:string,removed:RemovedImage|undefined){
  const entry=await readArchiveEntry(root,placementDirectory(id,removed));
  return entry?.id===id&&entry.projectId===projectId&&entry.category&&libraryCategories.includes(entry.category)
    &&(entry.subjectId===undefined||safeId(entry.subjectId))&&!removedFromLibrary(entry,removed)?entry:undefined;
}
export async function claimImagePlacement(root:string,entry:LibraryAsset,removed:RemovedImage|undefined,beforePublish:()=>Promise<void>){
  const prior=await readImagePlacement(root,entry.id,entry.projectId,removed);
  if(prior)return prior;
  const destination=await confined(root,placementDirectory(entry.id,removed),true);
  const parent=path.dirname(destination);
  await beforePublish();
  await fs.mkdir(parent,{recursive:true});
  const stage=await fs.mkdtemp(path.join(parent,'.placement-'));
  try{
    await fs.writeFile(path.join(stage,'entry.json'),JSON.stringify(entry));
    await beforePublish();
    try{await fs.rename(stage,destination);return entry;}
    catch(error){
      const concurrent=await readImagePlacement(root,entry.id,entry.projectId,removed);
      if(concurrent)return concurrent;
      throw error;
    }
  }finally{await fs.rm(stage,{recursive:true,force:true}).catch(()=>{})}
}

export async function findLegacyImagePlacement(root:string,id:string,projectId:string,removed:RemovedImage|undefined){
  const active=(entry:LibraryAsset|undefined,category:LibraryFolder['category'],subjectId?:string)=>
    entry?.id===id&&entry.projectId===projectId&&entry.category===category&&entry.subjectId===subjectId&&!removedFromLibrary(entry,removed);
  for(const category of libraryCategories){
    const parent='assets/'+projectId+'/'+category;
    const flat=await readArchiveEntry(root,parent+'/'+id);
    if(active(flat,category))return flat;
    const subjects=(await names(root,parent)).filter(safeId).sort();
    for(const subjectId of subjects){
      if(subjectId===id)continue;
      const entry=await readArchiveEntry(root,parent+'/'+subjectId+'/'+id);
      if(active(entry,category,subjectId))return entry;
    }
  }
}

export async function scanImageLibrary(root:string){
  const entries=new Map<string,LibraryAsset>();
  const [folderIds,deletedIds,imageNameIds,projects]=await Promise.all([
    names(root,metadata+'/folders','.json'),names(root,metadata+'/deleted','.json'),names(root,metadata+'/names','.json'),names(root,'assets'),
  ]);
  const folders=(await Promise.all(folderIds.filter(safeId).map(id=>readRemoteFolder(root,id)))).filter((row):row is LibraryFolder=>!!row);
  const removed=(await Promise.all(deletedIds.filter(archiveId).map(id=>readRemovedImage(root,id)))).filter((row):row is RemovedImage=>!!row);
  const deleted=new Map(removed.map(row=>[row.id,row]));
  for(const project of projects.filter(safeId)){
    for(const category of await names(root,'assets/'+project)){
      if(!libraryCategories.includes(category as LibraryFolder['category']))continue;
      const parent='assets/'+project+'/'+category;
      for(const folder of (await names(root,parent)).filter(safeId)){
        if(archiveId(folder)){
          const entry=await readArchiveEntry(root,parent+'/'+folder);
          if(entry?.id===folder&&entry.projectId===project&&entry.category===category){
            if(!removedFromLibrary(entry,deleted.get(entry.id))&&!entries.has(entry.id))entries.set(entry.id,entry);
            continue;
          }
        }
        for(const id of (await names(root,parent+'/'+folder)).filter(archiveId)){
          const entry=await readArchiveEntry(root,parent+'/'+folder+'/'+id);
          if(entry?.id===id&&entry.projectId===project&&entry.category===category&&entry.subjectId===folder&&!removedFromLibrary(entry,deleted.get(id)))entries.set(id,entry);
        }
      }
    }
  }
  const nameRecords=await Promise.all(imageNameIds.filter(id=>entries.has(id)).map(id=>readImageName(root,id)));
  const imageNames=new Map(nameRecords.flatMap(name=>name?[[name.id,name] as const]:[]));
  return {entries:[...entries.values()].map(entry=>applyImageName(entry,imageNames.get(entry.id))),folders,removed};
}

export function createLibraryImageIndex(root:string){
  const directory=path.join(root,'team-image-library');
  let ready:Promise<ImageIndex>|undefined;
  let writes=Promise.resolve();
  const read=()=>ready??=(async()=>{
    await fs.mkdir(directory,{recursive:true});
    const value=await boundedJson<ImageIndex>(directory,'index.json',32*1024*1024);
    if(value)ensure(Array.isArray(value.folders)&&value.snapshots&&typeof value.snapshots==='object','图片库同步索引无效');
    return value||{folders:[],snapshots:{}};
  })();
  async function write(update:(state:ImageIndex)=>void){
    const operation=writes.then(async()=>{
      const state=await read(),next=structuredClone(state);
      update(next);
      await atomicJson(path.join(directory,'index.json'),next);
      Object.assign(state,next);
    });
    writes=operation.catch(()=>{});
    return operation;
  }
  const key=(nasId:string)=>sha256(nasId);
  const snapshot=(state:ImageIndex,nasId:string|undefined)=>nasId?state.snapshots[key(nasId)]:undefined;
  function mergeRemovals(next:LibrarySnapshot,previous:RemovedImage[]):LibrarySnapshot{
    const removed=new Map(previous.map(row=>[row.id,row]));
    for(const row of next.removed){
      const earlier=removed.get(row.id);
      if(!earlier||row.at>=earlier.at)removed.set(row.id,row);
    }
    return {...next,removed:[...removed.values()],entries:next.entries.filter(row=>!removedFromLibrary(row,removed.get(row.id)))};
  }
  async function saveSnapshot(nasId:string,next:LibrarySnapshot){
    await write(state=>{
      state.nasId=nasId;
      state.snapshots[key(nasId)]=mergeRemovals(next,snapshot(state,nasId)?.removed||[]);
    });
    return snapshot(await read(),nasId)!;
  }
  function discardImageNames(state:ImageIndex,id:string,nasId?:string,archivedAt?:string){
    if(state.imageNames)state.imageNames=state.imageNames.filter(row=>
      row.id!==id||(row.nasId&&row.nasId!==nasId)||(archivedAt&&row.archivedAt!==archivedAt),
    );
  }
  function noteDeletion(nasId:string,marker:RemovedImage){
    return write(state=>{
      const previous=snapshot(state,nasId)||{entries:[],folders:[],removed:[],lastSyncedAt:marker.at};
      state.snapshots[key(nasId)]=mergeRemovals({...previous,removed:[marker]},previous.removed);
      discardImageNames(state,marker.id,nasId,marker.archivedAt);
    });
  }
  async function forgetImageName(id:string,nasId:string|undefined,archivedAt:string){
    if((await read()).imageNames?.some(row=>row.id===id))await write(state=>discardImageNames(state,id,nasId,archivedAt));
  }
  async function rebindImageName(nasId:string,id:string,previousArchive:string,archivedAt:string){
    if(previousArchive===archivedAt)return;
    const belongs=(row:PendingImageName)=>row.id===id&&(!row.nasId||row.nasId===nasId)&&row.archivedAt===previousArchive;
    if(!(await read()).imageNames?.some(belongs))return;
    await write(state=>{
      state.imageNames=state.imageNames?.map(row=>belongs(row)?{...row,nasId,archivedAt}:row);
    });
  }
  function settleImageName(nasId:string,record:PendingImageName,published:boolean){
    return write(state=>{
      state.imageNames=state.imageNames?.filter(row=>row.changeId!==record.changeId);
      const current=snapshot(state,nasId);
      if(published&&current)current.entries=current.entries.map(entry=>applyImageName(entry,record));
    });
  }
  return {read,write,snapshot,saveSnapshot,noteDeletion,settleImageName,forgetImageName,rebindImageName};
}
