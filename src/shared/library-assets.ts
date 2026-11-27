export const libraryCategories=['角色','场景','道具','氛围图'] as const;
export type LibraryCategory=typeof libraryCategories[number];
export type LibraryAssetLocator={id:string;groupId:string;category:LibraryCategory;subjectId?:string};
export interface LibraryFolder {
  id:string;
  projectId:string;
  projectName:string;
  category:LibraryCategory;
  name:string;
  updatedAt:string;
}

export interface LibraryImageCatalog {
  folders:LibraryFolder[];
  entries:LibraryAsset[];
  projects:{id:string;name:string}[];
  preferredProjectId?:string;
  sync:{
    status:'online'|'offline'|'syncing'|'error';
    lastSyncedAt?:string;
    pending:number;
    error?:string;
  };
}

export interface LibraryAsset {
  id:string;
  projectId:string;
  projectName:string;
  episodeId:string;
  assetId:string;
  revisionId:string;
  version:number;
  origin?:'import';
  name:string;
  displayName?:string;
  subjectId?:string;
  subjectName?:string;
  contextLabel?:string;
  archivedAt?:string;
  category?:LibraryCategory;
  status:'queued'|'classifying'|'waiting'|'completed'|'failed';
  updatedAt:string;
  error?:string;
}

export function libraryAssetLocator(entry: LibraryAsset & {category: LibraryCategory}): LibraryAssetLocator {
  return {id:entry.id,groupId:entry.projectId,category:entry.category,...(entry.subjectId?{subjectId:entry.subjectId}:{})};
}

export function librarySubjectFolders(entries: LibraryAsset[]) {
  const bySubject=new Map<string,{id:string;name:string;images:LibraryAsset[]}>();
  for(const entry of entries){
    const id=entry.subjectId||entry.assetId;
    const folder=bySubject.get(id)||{id,name:entry.subjectName||entry.name,images:[]};
    folder.images.push(entry);bySubject.set(id,folder);
  }
  return [...bySubject.values()].sort((first,second)=>first.name.localeCompare(second.name,'zh-CN')).map(folder=>{
    const stem=(entry:LibraryAsset)=>entry.contextLabel?entry.contextLabel+'的'+folder.name:folder.name;
    const ordered=[...folder.images].sort((first,second)=>(first.archivedAt||first.updatedAt).localeCompare(second.archivedAt||second.updatedAt)||first.id.localeCompare(second.id));
    const counts=new Map<string,number>(),seen=new Map<string,number>();
    for(const entry of ordered){const name=stem(entry);counts.set(name,(counts.get(name)||0)+1);}
    const images=ordered.map(entry=>{
      const name=stem(entry),index=(seen.get(name)||0)+1;seen.set(name,index);
      return {entry,label:(counts.get(name)||0)>1?name+index:name};
    });
    return {id:folder.id,name:folder.name,images};
  });
}
