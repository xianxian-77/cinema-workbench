import {librarySubjectFolders,type LibraryAsset,type LibraryCategory,type LibraryFolder,type LibraryImageCatalog} from './library-assets';

export function librarySubjectViewKey(name:string){
  return name.normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase('zh-CN');
}

/** Include hand-created folders even before their first picture has arrived. */
function libraryCatalogFolders(entries:LibraryAsset[],registered:LibraryFolder[]){
  const names=new Map(registered.map(folder=>[folder.id,folder.name.trim()]));
  const titledEntries=entries.map(entry=>{
    const name=names.get(entry.subjectId||entry.assetId);
    return name?{...entry,subjectName:name}:entry;
  });
  const byId=new Map(librarySubjectFolders(titledEntries).map(folder=>[folder.id,{
    ...folder,images:folder.images.map(picture=>({
      ...picture,label:picture.entry.displayName||
        (picture.entry.origin==='import'&&!picture.entry.contextLabel?picture.entry.name:picture.label),
    })),
  }]));
  for(const {id,name} of registered){
    if(!byId.has(id))byId.set(id,{id,name,images:[]});
  }
  return [...byId.values()];
}

export function libraryCategoryFolders(catalog:Pick<LibraryImageCatalog,'entries'|'folders'|'projects'>,category:LibraryCategory){
  const groups=new Map(catalog.projects.map(project=>[project.id,{
    projectName:project.name,entries:[] as LibraryAsset[],folders:[] as LibraryFolder[],
  }]));
  function group(item:{projectId:string;projectName:string}){
    let found=groups.get(item.projectId);
    if(!found){found={projectName:item.projectName,entries:[],folders:[]};groups.set(item.projectId,found);}
    return found;
  }
  for(const entry of catalog.entries){
    if(entry.category===category&&(entry.status==='waiting'||entry.status==='completed'))group(entry).entries.push(entry);
  }
  for(const folder of catalog.folders){
    if(folder.category===category)group(folder).folders.push(folder);
  }
  type SubjectPicture=ReturnType<typeof libraryCatalogFolders>[number]['images'][number];
  type SubjectMember={id:string;name:string;projectId:string;projectName:string};
  const subjects=new Map<string,{key:string;name:string;members:SubjectMember[];images:SubjectPicture[]}>();
  for(const [projectId,{projectName,entries,folders}] of groups){
    for(const folder of libraryCatalogFolders(entries,folders)){
      const key=librarySubjectViewKey(folder.name);
      let combined=subjects.get(key);
      if(!combined){combined={key,name:folder.name.normalize('NFKC').trim(),members:[],images:[]};subjects.set(key,combined);}
      combined.members.push({id:folder.id,name:folder.name,projectId,projectName});
      for(const image of folder.images)combined.images.push(image);
    }
  }
  for(const subject of subjects.values())subject.members.sort((a,b)=>a.id.localeCompare(b.id));
  return [...subjects.values()].sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
}
