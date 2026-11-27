import {createHash,randomUUID} from 'node:crypto';
import {constants as fileFlags,promises as fs} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {atomicJson,confined,ensure,sha256} from '../core/files';
import {libraryCategories,type LibraryAsset,type LibraryAssetLocator,type LibraryCategory,type LibraryFolder,type LibraryImageCatalog} from '../../shared/library-assets';
import type {ModelGateway} from '../../shared/model-execution';
import type {ProductionAsset,ProductionProject} from '../../shared/production-types';
import {libraryAssetCategory,libraryClassification,libraryClassificationPrompt,libraryClassificationSchema,librarySubject,importClassification,importClassificationFolders,importClassificationPrompt,importClassificationSchema} from './library-asset-classification';
import {applyImageName,archiveId,claimImagePlacement,createLibraryImageIndex,deletedRecordPath,findLegacyImagePlacement,folderRecordPath,imageArchivedAt,imageNamePath,normalizedFolderName,readArchiveEntry,readImagePlacement,readRemoteFolder,readRemovedImage,removedFromLibrary,safeId,scanImageLibrary,type LibrarySnapshot} from './library-image-index';

export type LibraryAssetEntry=LibraryAsset & {source:string;hint:LibraryCategory;nasId?:string;retryAt?:number;digest?:string;requestedFolderId?:string;recordId?:string;cacheKey?:string};
export type LibraryAccess=()=>Promise<{root:string;guard():Promise<void>;nasId:string}>;
type Entry=LibraryAssetEntry;
interface AssetLibraryPort {
  root:string;
  active:Map<string,AbortController>;
  isClosed():boolean;
  closeStoreWhenIdle():void;
  timestamp():string;
  emit():void;
  runFrame?:ModelGateway['runFrame'];
  getProject(id:unknown):ProductionProject;
  assetOf(project:ProductionProject,id:unknown):ProductionAsset;
  ownerId(id:string):string;
  resolveAsset(id:string,file:string):Promise<{filename:string}>;
  get(id:string,nasId:string|undefined):Entry|undefined;
  list(nasId:string|undefined):Entry[];
  next(nasId:string|undefined):Entry|undefined;
  put(entry:Entry):void;
  bind(entry:Entry,nasId:string):void;
  delete(id:string,nasId:string|undefined):void;
  projects?():{id:string;name:string}[];
  configuredNasId?():Promise<string|undefined>;
}
const publicEntry=({source,hint,nasId,retryAt,digest,requestedFolderId,recordId,cacheKey,...entry}:Entry):LibraryAsset=>entry;
export const libraryAssetRecordId=(nasId:string|undefined,id:string)=>`nas-${sha256(nasId||'')}-${id}`;
export const libraryAssetQueueId=(entry:Entry)=>entry.recordId||libraryAssetRecordId(entry.nasId,entry.id);
export const libraryAssetCacheKey=(entry:Entry)=>entry.cacheKey||libraryAssetQueueId(entry);
const activeKeyFor=(entry:Entry)=>'library:'+libraryAssetQueueId(entry);
const localPath=(entry:Entry)=>'library-assets/'+libraryAssetCacheKey(entry);
const remoteDir=(e:Pick<LibraryAsset,'projectId'|'category'|'subjectId'|'id'>)=>['assets',e.projectId,e.category,e.subjectId,e.id].filter(Boolean).join('/');
const matchesArchive=(entry:LibraryAsset|undefined,placement:LibraryAsset):entry is LibraryAsset=>
  entry?.id===placement.id&&entry.projectId===placement.projectId&&entry.category===placement.category&&entry.subjectId===placement.subjectId
  &&entry.assetId===placement.assetId&&entry.revisionId===placement.revisionId;
const entryId=(projectId:string,assetId:string,revisionId:string)=>createHash('sha256').update(JSON.stringify([projectId,assetId,revisionId])).digest('hex');
const localOriginal=/^original\.(?:png|jpe?g|webp)$/i;
const importExtensions=new Map([['.png','png'],['.jpg','jpeg'],['.jpeg','jpeg'],['.webp','webp']]);
const maximumImportBytes=48*1024*1024;
const folderId=(projectId:string,category:LibraryCategory,name:string)=>'folder-'+sha256(JSON.stringify([projectId,category,normalizedFolderName(name)]));
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error);
const isCategory=(value:unknown):value is LibraryCategory=>libraryCategories.some(category=>category===value);

export function createLibraryAssetService(runtime:AssetLibraryPort,access:LibraryAccess){
  let working=false,nextCheck=0;
  const removing=new Set<string>();
  const index=createLibraryImageIndex(runtime.root);
  let knownNasId:string|undefined;
  let reachableNasId:string|undefined;
  let syncFailure:string|undefined, folderFailure:string|undefined, imageNameFailure:string|undefined;
  let cachedScan:{nasId:string;at:number;snapshot:LibrarySnapshot}|undefined;
  let inFlightScan:{nasId:string;epoch:number;request:Promise<LibrarySnapshot>}|undefined;
  let catalogEpoch=0;
  type Share=Awaited<ReturnType<LibraryAccess>>;
  async function scope(share?:Share){
    const state=await index.read();
    const nasId=runtime.configuredNasId?await runtime.configuredNasId():share?.nasId||state.nasId;
    knownNasId=nasId;
    return {state,nasId,snapshot:index.snapshot(state,nasId),share:share?.nasId===nasId?share:undefined};
  }
  function belongs(entry:{nasId?:string},nasId:string|undefined){return !entry.nasId||entry.nasId===nasId;}
  async function scan(share:Share,refresh=false):Promise<LibrarySnapshot>{
    if(inFlightScan?.nasId===share.nasId&&inFlightScan.epoch===catalogEpoch)return inFlightScan.request;
    if(!refresh&&cachedScan?.nasId===share.nasId&&Date.now()-cachedScan.at<5000)return cachedScan.snapshot;
    const epoch=catalogEpoch;
    const request=(async()=>{
      const data=await scanImageLibrary(share.root);
      await share.guard();
      if(epoch!==catalogEpoch)return scan(share,true);
      const snapshot=await index.saveSnapshot(share.nasId,{...data,lastSyncedAt:runtime.timestamp()});
      if(epoch!==catalogEpoch)return scan(share,true);
      cachedScan={nasId:share.nasId,at:Date.now(),snapshot};
      return snapshot;
    })();
    inFlightScan={nasId:share.nasId,epoch,request};
    try{return await request}finally{if(inFlightScan?.request===request)inFlightScan=undefined}
  }
  function invalidateCatalog(renamed=false){cachedScan=undefined;if(renamed)catalogEpoch++;}
  function wakeOnConnection(share:Share|undefined){
    if(!share){reachableNasId=undefined;return;}
    if(reachableNasId===share.nasId)return;
    reachableNasId=share.nasId;
    const awaiting=runtime.list(share.nasId).filter(row=>row.status==='waiting'&&row.retryAt);
    for(const row of awaiting){
      if(runtime.active.has(activeKeyFor(row)))continue;
      delete row.retryAt;runtime.put(row);
    }
    nextCheck=0;setImmediate(()=>{void tick()});
  }
  const save=(e:Entry)=>{e.updatedAt=runtime.timestamp();runtime.put(e);runtime.emit()};
  async function adoptRemoteArchive(entry:Entry,archived:LibraryAsset,nasId:string){
    const {subjectId,subjectName,contextLabel}=archived,archivedAt=imageArchivedAt(archived);
    await index.rebindImageName(nasId,entry.id,imageArchivedAt(entry),archivedAt);
    // A legacy flat archive may not have the optional subject fields that a
    // losing client's proposed placement contained.
    Object.assign(entry,archived,{subjectId,subjectName,contextLabel,archivedAt,nasId});
    delete entry.error;delete entry.retryAt;
    save(entry);invalidateCatalog();
  }
  async function run(entry:Entry,signal:AbortSignal,{state,nasId,snapshot,share:matchingShare}:Awaited<ReturnType<typeof scope>>){
    let placement:LibraryAsset|undefined;
    if(matchingShare&&(!entry.nasId||entry.nasId===matchingShare.nasId)){
      const removed=await readRemovedImage(matchingShare.root,entry.id);
      if(removedFromLibrary(entry,removed)){runtime.delete(entry.id,entry.nasId);runtime.emit();return}
      placement=await readImagePlacement(matchingShare.root,entry.id,entry.projectId,removed);
      let existing=placement&&await readArchiveEntry(matchingShare.root,remoteDir(placement));
      if(existing&&placement)ensure(matchesArchive(existing,placement),'资料库归档位置不一致');
      if(!existing&&!placement){
        existing=(await remoteRevision(matchingShare.root,entry.id,entry.projectId,entry.subjectId))?.entry;
      }
      if(!existing&&!placement&&entry.origin!=='import'){
        let legacy:string|undefined;
        try{
          const project=runtime.getProject(entry.episodeId),asset=runtime.assetOf(project,entry.assetId);
          legacy=librarySubject(project,asset,true).subjectId;
        }catch{/* Locally staged archives can outlive their source project. */}
        if(legacy&&legacy!==entry.subjectId)existing=(await remoteRevision(matchingShare.root,entry.id,entry.projectId,legacy))?.entry;
      }
      if(!existing&&!placement&&entry.origin==='import'){
        existing=await findLegacyImagePlacement(matchingShare.root,entry.id,entry.projectId,removed);
      }
      if(existing&&!removedFromLibrary(existing,removed)){
        ensure(existing.id===entry.id&&existing.assetId===entry.assetId&&existing.revisionId===entry.revisionId,'资料库版本记录不一致');
        await matchingShare.guard();signal.throwIfAborted();
        const currentRemoval=await readRemovedImage(matchingShare.root,entry.id);
        if(removedFromLibrary(entry,currentRemoval)){runtime.delete(entry.id,entry.nasId);runtime.emit();return;}
        if(!removedFromLibrary(existing,currentRemoval)){
          await adoptRemoteArchive(entry,existing,matchingShare.nasId);return;
        }
      }
    }
    signal.throwIfAborted();
    await fs.mkdir(runtime.root,{recursive:true});
    const directory=await confined(runtime.root,localPath(entry),true);
    const image=path.join(directory,'original'+path.extname(entry.source).toLowerCase());
    await fs.mkdir(directory,{recursive:true});
    if(!entry.category){
      entry.status='classifying';delete entry.error;save(entry);
      // Complete the local snapshot before asking the model or attempting a network write.
      if(!await fs.stat(image).then(f=>f.isFile(),()=>false)){
        const source=await runtime.resolveAsset(entry.episodeId,entry.source);
        await fs.copyFile(source.filename,image+'.part');await fs.rename(image+'.part',image);
      }
      if(entry.origin!=='import')await sharp(image).rotate().resize({width:320,height:240,fit:'inside',withoutEnlargement:true}).jpeg({quality:82}).toFile(path.join(directory,'thumbnail.jpg'));
      if(placement){
        const {category,subjectId,subjectName,contextLabel}=placement;
        Object.assign(entry,{category,subjectId,subjectName,contextLabel});
      }else{
        const model=runtime.runFrame;
        ensure(model,'当前模型服务不支持图片分类');
        const prior=[...(snapshot?.entries||[]),...runtime.list(nasId)];
        const context={images:[image],signal,stage:'资料库分类',executionContext:{projectId:entry.episodeId,stage:'资料库分类',identity:entry.id}};
        if(entry.origin==='import'){
          const folders=[...(snapshot?.folders||[]),...state.folders.filter(folder=>belongs(folder,nasId))];
          let project:ProductionProject|undefined;
          try{project=runtime.getProject(entry.episodeId);}catch{/* A team project may be absent from this device. */}
          const known=importClassificationFolders(entry.projectId,prior,folders,project);
          const response=await model(directory,importClassificationPrompt(entry,known,project?.brief),importClassificationSchema,context);
          signal.throwIfAborted();
          const classified=importClassification(response.text,known);
          Object.assign(entry,classified,{subjectId:classified.subjectId||folderId(entry.projectId,classified.category,classified.subjectName)});
        }else{
          const project=runtime.getProject(entry.episodeId),asset=runtime.assetOf(project,entry.assetId);
          Object.assign(entry,librarySubject(project,asset));
          entry.hint=libraryAssetCategory(project.assets?.find(row=>row.id===entry.subjectId)||asset);
          const prompt=libraryClassificationPrompt(entry,entry.hint,project,asset,prior);
          const response=await model(directory,prompt,libraryClassificationSchema,context);
          signal.throwIfAborted();
          Object.assign(entry,libraryClassification(response.text,entry,entry.hint,prior));
        }
      }
      entry.status='waiting';save(entry);
    }
    const share=matchingShare;
    if(!share){
      entry.status='waiting';entry.error='等待原团队资料库连接';
      entry.retryAt=Date.now()+60000;save(entry);return;
    }
    signal.throwIfAborted();
    const guard=async()=>{await share.guard();signal.throwIfAborted()};
    const removed=await readRemovedImage(share.root,entry.id);
    if(removedFromLibrary(entry,removed)){runtime.delete(entry.id,entry.nasId);runtime.emit();return;}
    const candidate={...publicEntry(entry),status:'completed' as const,updatedAt:runtime.timestamp()};delete candidate.error;
    const completed=await claimImagePlacement(share.root,candidate,removed,guard);
    ensure(completed.assetId===entry.assetId&&completed.revisionId===entry.revisionId,'资料库版本记录不一致');
    const relative=remoteDir(completed),parent=await confined(share.root,path.posix.dirname(relative),true);
    await fs.mkdir(parent,{recursive:true});
    const dest=await confined(share.root,relative,true);
    // Only a renamed, complete archive is visible to existing and updated clients.
    const stage=await fs.mkdtemp(path.join(parent,'.upload-'));
    let selected=completed;
    try{
      await fs.copyFile(image,path.join(stage,path.basename(image)));
      await fs.copyFile(path.join(directory,'thumbnail.jpg'),path.join(stage,'thumbnail.jpg'));
      await fs.writeFile(path.join(stage,'entry.json'),JSON.stringify(completed));
      await guard();
      const currentRemoval=await readRemovedImage(share.root,entry.id);
      if(removedFromLibrary(entry,currentRemoval)){runtime.delete(entry.id,entry.nasId);runtime.emit();return;}
      if(currentRemoval?.at!==removed?.at||currentRemoval?.archivedAt!==removed?.archivedAt)return;
      try{await fs.rename(stage,dest)}
      catch(error){
        const prior=await readArchiveEntry(share.root,relative);
        if(!matchesArchive(prior,completed)||removedFromLibrary(prior,currentRemoval))throw error;
        selected=prior;
      }
      const latestRemoval=await readRemovedImage(share.root,entry.id);
      if(removedFromLibrary(entry,latestRemoval)||removedFromLibrary(selected,latestRemoval)){
        runtime.delete(entry.id,entry.nasId);runtime.emit();return;
      }
    }finally{await fs.rm(stage,{force:true,recursive:true}).catch(()=>{})}
    await adoptRemoteArchive(entry,selected,share.nasId);
  }
  async function tick(){
    if(working||runtime.isClosed()||Date.now()<nextCheck)return;
    nextCheck=Date.now()+10000;
    working=true;
    try{
      const current=await scope(await access().catch(()=>undefined));
      if(runtime.isClosed())return;
      const {nasId,share}=current;
      wakeOnConnection(share);
      try{if(share)await syncFolders(share)}catch(error){folderFailure=errorText(error);}
      try{if(share)await syncImageNames(share)}catch(error){imageNameFailure=errorText(error);}
      if(runtime.isClosed())return;
      const row=runtime.next(nasId);
      if(!row||runtime.active.has(activeKeyFor(row)))return;
      if(!row.nasId&&nasId)runtime.bind(row,nasId);
      const controller=new AbortController(),key=activeKeyFor(row);
      runtime.active.set(key,controller);
      try{await run(row,controller.signal,current)}
      catch(error){
        if(!runtime.isClosed()){
          const code=(error as NodeJS.ErrnoException).code||'';
          const connectionLost=row.category&&row.nasId&&(!await access().then(share=>share.nasId===row.nasId,()=>false)||['ENETDOWN','ENETUNREACH','EHOSTDOWN','EHOSTUNREACH','ESTALE','ETIMEDOUT','ECONNRESET'].includes(code));
          row.status=connectionLost?'waiting':'failed';
          if(connectionLost)row.retryAt=Date.now()+60000;
          row.error=errorText(error);save(row);
        }
      }finally{nextCheck=0;runtime.active.delete(key);runtime.closeStoreWhenIdle()}
    }finally{working=false}
  }
  function requireRetryTarget(entry:Entry|undefined,taskId:unknown){
    if(taskId!==undefined)ensure(entry&&libraryAssetQueueId(entry)===taskId,'请切回原团队资料库重试');
  }
  function enqueue(data:Record<string,unknown>,binding?:{nasId?:string}){
    const project=runtime.getProject(data.projectId),asset=runtime.assetOf(project,data.assetId);
    const revision=asset.revisions.find(r=>r.id===data.revisionId);ensure(revision?.imagePath,'找不到要上传的图片版本');
    const group=runtime.ownerId(project.id),subject=librarySubject(project,asset);
    ensure(safeId(group)&&safeId(subject.subjectId),'项目或资产标识无效');
    const id=entryId(group,asset.id,revision.id),nasId=binding?binding.nasId:knownNasId;
    ensure(!removing.has(libraryAssetRecordId(nasId,id)),'这张图片正在删除');
    const existing=runtime.get(id,nasId);
    requireRetryTarget(existing,data.taskId);
    if(existing&&(runtime.active.has(activeKeyFor(existing))||!['failed','waiting'].includes(existing.status)))return publicEntry(existing);
    const entry:Entry=existing||{id,projectId:group,episodeId:project.id,assetId:asset.id,revisionId:revision.id,version:revision.number,
      nasId,...(!nasId?{cacheKey:'unbound-'+randomUUID()}:{}),
      ...subject,name:asset.name,projectName:runtime.getProject(group).title,source:revision.imagePath,status:'queued',updatedAt:runtime.timestamp(),archivedAt:runtime.timestamp(),
      hint:libraryAssetCategory(project.assets?.find(row=>row.id===subject.subjectId)||asset)};
    if(!entry.nasId&&nasId&&existing)runtime.bind(entry,nasId);
    delete entry.error;delete entry.retryAt;entry.status=entry.category?'waiting':'queued';save(entry);nextCheck=0;
    setImmediate(()=>{void tick()});return publicEntry(entry);
  }
  async function readCatalog(refresh=false):Promise<{catalog:LibraryImageCatalog;nasId?:string}>{
    const {state,nasId,snapshot:previous,share}=await scope(await access().catch(()=>undefined));
    wakeOnConnection(share);
    let snapshot=previous;
    if(share){
      try{snapshot=await scan(share,refresh);syncFailure=undefined;}
      catch(error){syncFailure=errorText(error);}
    }else syncFailure=undefined;
    const deleted=new Map(snapshot?.removed.map(row=>[row.id,row]));
    const remoteIds=new Set(snapshot?.entries.map(row=>row.id));
    const local=runtime.list(nasId).filter(row=>!removedFromLibrary(row,deleted.get(row.id)));
    const entries=new Map(local.filter(row=>!snapshot||row.status!=='completed'||remoteIds.has(row.id)).map(row=>[row.id,publicEntry(row)]));
    for(const remote of snapshot?.entries||[])entries.set(remote.id,remote);
    const pendingNames=(state.imageNames||[]).filter(record=>belongs(record,nasId));
    for(const record of pendingNames){
      const entry=entries.get(record.id);
      if(entry)entries.set(entry.id,applyImageName(entry,record));
    }
    const folderKey=(folder:Pick<LibraryFolder,'projectId'|'category'|'id'>)=>JSON.stringify([folder.projectId,folder.category,folder.id]);
    const folders=new Map<string,LibraryFolder>();
    for(const entry of entries.values()){
      if(!entry.category)continue;
      const folder={id:entry.subjectId||entry.assetId,projectId:entry.projectId,projectName:entry.projectName,category:entry.category,name:entry.subjectName||entry.name,updatedAt:entry.updatedAt};
      folders.set(folderKey(folder),folder);
    }
    for(const folder of snapshot?.folders||[])folders.set(folderKey(folder),folder);
    const folderRows=state.folders.filter(row=>belongs(row,nasId));
    for(const {nasId:bound,pending,baseUpdatedAt,...folder} of folderRows){
      if(!bound||pending||!folders.has(folderKey(folder)))folders.set(folderKey(folder),folder);
    }
    const projects=new Map((runtime.projects?.()||[]).map(project=>[project.id,project.name]));
    for(const item of [...folders.values(),...entries.values()]){
      if(!projects.has(item.projectId))projects.set(item.projectId,item.projectName);
    }
    const pending=local.filter(row=>['queued','classifying','waiting'].includes(row.status)).length+folderRows.filter(row=>row.pending).length+pendingNames.length;
    const error=syncFailure||folderFailure||imageNameFailure;
    return {nasId,catalog:{folders:[...folders.values()],entries:[...entries.values()],projects:[...projects].map(([id,name])=>({id,name})),sync:{
      status:!share?'offline':error?'error':pending?'syncing':'online',lastSyncedAt:snapshot?.lastSyncedAt,pending,...(error?{error}:{}),
    }}};
  }
  async function catalog(refresh=false){return (await readCatalog(refresh)).catalog;}
  async function list(){return (await catalog(true)).entries;}
  async function syncFolders(share:Share){
    const state=await index.read();
    if(!state.folders.some(folder=>folder.pending))return;
    for(const folder of state.folders.filter(folder=>folder.pending&&belongs(folder,share.nasId))){
      const {nasId,pending,baseUpdatedAt,...result}=folder;
      const destination=await confined(share.root,folderRecordPath(result.id),true);
      await share.guard();
      const previous=await readRemoteFolder(share.root,result.id);
      if(previous)ensure(previous.projectId===result.projectId&&previous.category===result.category,'资料库文件夹所属项目已变化');
      const conflicting=previous&&baseUpdatedAt&&previous.updatedAt!==baseUpdatedAt&&previous.name!==result.name;
      const published=conflicting?previous:result;
      if(!conflicting)await atomicJson(destination,published);
      await index.write(value=>{
        const at=value.folders.findIndex(row=>row.id===result.id&&row.nasId===nasId&&row.updatedAt===result.updatedAt);
        if(at>=0)value.folders[at]={...published,nasId:share.nasId};
      });
      folderFailure=conflicting?'同一文件夹已在另一台设备重命名，请重新核对。':undefined;
      invalidateCatalog();runtime.emit();
    }
  }
  async function projectIdentity(projectId:unknown){
    ensure(safeId(projectId),'请选择项目');
    try {
      const project=runtime.getProject(projectId);
      if(!project?.archivedAt&&project?.id){
        const group=runtime.ownerId(project.id);
        return {id:group,name:runtime.getProject(group).title};
      }
    }catch{}
    const {projects}=await catalog();
    const known=projects.find(row=>row.id===projectId);
    ensure(known,'找不到图片库项目');
    return known;
  }
  function folderName(name:unknown){
    ensure(typeof name==='string'&&name.trim().length>0&&name.trim().length<=120&&!/[\\/:*?"<>|\x00-\x1f]/.test(name),'请输入有效的文件夹名称（最多 120 字）');
    const normalized=name.normalize('NFKC').trim();
    ensure(normalized.length<=120&&normalized!=='.'&&normalized!=='..'&&!/[\\/:*?"<>|\x00-\x1f]/.test(normalized),'请输入有效的文件夹名称');
    return normalized;
  }
  async function syncImageNames(share:Share){
    const state=await index.read();
    if(!state.imageNames?.length||runtime.isClosed())return;
    for(const record of state.imageNames.filter(row=>belongs(row,share.nasId))){
      const removed=await readRemovedImage(share.root,record.id);
      const deleted=removed&&(removed.archivedAt===record.archivedAt||record.archivedAt<=removed.at);
      if(runtime.isClosed())return;
      const local=runtime.get(record.id,share.nasId);
      if(!deleted&&local&&imageArchivedAt(local)===record.archivedAt&&local.status!=='completed')continue;
      if(!deleted){
        const {nasId,...name}=record;
        const destination=await confined(share.root,imageNamePath(name.id),true);
        await share.guard();
        if(removing.has(libraryAssetRecordId(share.nasId,record.id))||!state.imageNames?.some(row=>row.changeId===record.changeId))continue;
        await atomicJson(destination,name);
      }
      await index.settleImageName(share.nasId,record,!deleted);
      imageNameFailure=undefined;invalidateCatalog(true);runtime.emit();
    }
  }
  async function renameImage(input:Record<string,unknown>):Promise<LibraryAsset>{
    const key=locator(input),name=typeof input.name==='string'?input.name.trim():'';
    ensure(name.length>0&&name.length<=120&&!/[\x00-\x1f\x7f]/.test(name),'请输入有效的图片名称（最多 120 字）');
    const {catalog:{entries},nasId}=await readCatalog();
    const recordId=libraryAssetRecordId(nasId,key.id);
    const entry=entries.find(row=>row.id===key.id&&row.projectId===key.groupId&&row.category===key.category&&row.subjectId===key.subjectId);
    ensure(entry&&!removing.has(recordId),'找不到该资料库图片');
    if(entry.displayName===name)return entry;
    const record={id:entry.id,archivedAt:imageArchivedAt(entry),displayName:name,changeId:randomUUID(),nasId};
    await index.write(state=>{
      ensure(!removing.has(recordId),'这张图片正在删除');
      state.imageNames=[...(state.imageNames||[]).filter(row=>row.id!==record.id||!belongs(row,nasId)),record];
    });
    imageNameFailure=undefined;runtime.emit();nextCheck=0;setImmediate(()=>{void tick()});
    return applyImageName(entry,record);
  }
  let folderWrites=Promise.resolve();
  function queueFolderWrite<Result>(work:()=>Promise<Result>){
    const result=folderWrites.then(work);
    folderWrites=result.then(()=>{},()=>{});
    return result;
  }
  async function persistFolder(folder:LibraryFolder,nasId:string|undefined,baseUpdatedAt?:string){
    await index.write(state=>{
      const existing=state.folders.findIndex(row=>row.id===folder.id&&belongs(row,nasId));
      const previous=state.folders[existing];
      const row={...folder,nasId,pending:true,baseUpdatedAt:previous?.baseUpdatedAt||baseUpdatedAt};
      if(existing<0)state.folders.push(row);
      else state.folders[existing]=row;
    });
    folderFailure=undefined;
    runtime.emit();nextCheck=0;setImmediate(()=>{void tick()});
    return folder;
  }
  function createFolder(projectId:unknown,category:unknown,name:unknown){
    return queueFolderWrite(async()=>{
      ensure(isCategory(category),'无效的图片分类');
      const title=folderName(name);
      const project=await projectIdentity(projectId);
      const {catalog:{folders},nasId}=await readCatalog(true);
      const siblings=folders.filter(row=>row.projectId===project.id&&row.category===category);
      const existing=siblings.find(row=>normalizedFolderName(row.name)===normalizedFolderName(title));
      if(existing)return existing;
      let id=folderId(project.id,category,title);
      while(siblings.some(row=>row.id===id))id=folderId(project.id,category,id);
      return persistFolder({id,projectId:project.id,projectName:project.name,category,name:title,updatedAt:runtime.timestamp()},nasId);
    });
  }
  function renameFolder(projectId:unknown,category:unknown,id:unknown,name:unknown){
    return queueFolderWrite(async()=>{
      ensure(safeId(id)&&isCategory(category),'无效的图片库文件夹');
      const title=folderName(name);
      const project=await projectIdentity(projectId);
      const {catalog:{folders},nasId}=await readCatalog(true);
      const siblings=folders.filter(row=>row.projectId===project.id&&row.category===category);
      const existing=siblings.find(row=>row.id===id);
      ensure(existing,'找不到图片库文件夹');
      if(existing.name===title)return existing;
      ensure(!siblings.some(row=>row.id!==id&&normalizedFolderName(row.name)===normalizedFolderName(title)),'此分类下已有同名文件夹');
      return persistFolder({...existing,name:title,updatedAt:runtime.timestamp()},nasId,existing.updatedAt);
    });
  }
  async function readImport(filename:string){
    ensure(path.isAbsolute(filename),'无效的图片路径');
    const extension=path.extname(filename).toLowerCase(),format=importExtensions.get(extension);
    ensure(format,'仅支持 PNG、JPG 或 WebP 图片');
    const handle=await fs.open(filename,fileFlags.O_RDONLY|fileFlags.O_NOFOLLOW|fileFlags.O_NONBLOCK);
    let bytes:Buffer;
    try{
      const info=await handle.stat();
      ensure(info.isFile()&&info.size>0&&info.size<=maximumImportBytes,'图片文件无效或超过 48 MB');
      bytes=Buffer.alloc(info.size);
      let offset=0;
      while(offset<bytes.length){
        const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
        ensure(bytesRead>0,'读取时图片文件已变化');
        offset+=bytesRead;
      }
      ensure((await handle.stat()).mtimeMs===info.mtimeMs,'读取时图片文件已变化');
    }finally{await handle.close()}
    const image=sharp(bytes,{failOn:'error',limitInputPixels:100_000_000});
    const metadata=await image.metadata();
    ensure(metadata.format===format&&metadata.width&&metadata.height,'图片内容与所选格式不一致');
    const thumbnail=await image.rotate().resize({width:320,height:240,fit:'inside',withoutEnlargement:true}).jpeg({quality:82}).toBuffer();
    return {bytes,thumbnail,extension,digest:sha256(bytes)};
  }
  let imports=Promise.resolve();
  function importImages(projectId:unknown,paths:unknown,requestedFolderId?:unknown){
    const operation=imports.then(()=>stageImports(projectId,paths,requestedFolderId));
    imports=operation.then(()=>{},()=>{});
    return operation;
  }
  async function stageImports(projectId:unknown,paths:unknown,requestedFolderId?:unknown){
    ensure(Array.isArray(paths)&&paths.length>0&&paths.length<=100&&paths.every(filename=>typeof filename==='string'&&filename.length<=4096),'每次请选择 1–100 张图片');
    ensure(requestedFolderId===undefined||safeId(requestedFolderId),'无效的图片库文件夹');
    const project=await projectIdentity(projectId);
    const {catalog:current,nasId}=await readCatalog(true);
    const folder=requestedFolderId?current.folders.find(row=>row.projectId===project.id&&row.id===requestedFolderId):undefined;
    ensure(!requestedFolderId||folder,'图片库文件夹已变化，请重新选择');
    const result:LibraryAsset[]=[];
    const removed=new Map(index.snapshot(await index.read(),nasId)?.removed.map(row=>[row.id,row]));
    await fs.mkdir(runtime.root,{recursive:true});
    const uploads=await confined(runtime.root,'library-assets',true);
    await fs.mkdir(uploads,{recursive:true});
    for(const filename of paths){
      const now=runtime.timestamp(),name=path.basename(filename,path.extname(filename)).slice(0,120)||'图片';
      const common={origin:'import' as const,projectId:project.id,projectName:project.name,episodeId:project.id,name,version:1,updatedAt:now,archivedAt:now};
      try{
        const image=await readImport(filename);
        const identity=(bound:string|undefined)=>sha256(JSON.stringify(['direct-image',bound||'',project.id,requestedFolderId||'',image.digest]));
        let id=identity(nasId);
        while(removed.has(id))id=sha256(JSON.stringify([id,removed.get(id)!.at]));
        const previous=current.entries.find(row=>row.id===id||row.id===identity(undefined))||result.find(row=>row.id===id);
        if(previous){result.push(previous);continue;}
        const cacheKey=nasId?libraryAssetRecordId(nasId,id):'unbound-'+randomUUID();
        const relative='library-assets/'+cacheKey;
        const directory=await confined(runtime.root,relative,true),stage=await fs.mkdtemp(path.join(uploads,'.import-'));
        const source='original'+image.extension;
        try{
          await fs.writeFile(path.join(stage,source),image.bytes);
          await fs.writeFile(path.join(stage,'thumbnail.jpg'),image.thumbnail);
          try{await fs.rename(stage,directory)}
          catch(error){
            if(!['ENOTEMPTY','EEXIST'].includes((error as NodeJS.ErrnoException).code||''))throw error;
            const existing=await confined(runtime.root,relative+'/'+source);
            ensure(sha256(await fs.readFile(existing))===image.digest,'图片归档内容不一致');
          }
        }finally{await fs.rm(stage,{recursive:true,force:true})}
        const entry:Entry={...common,id,assetId:id,revisionId:id,source,nasId,cacheKey,digest:image.digest,requestedFolderId,
          hint:folder?.category||'场景',status:folder?'waiting':'queued',
          ...(folder?{category:folder.category,subjectId:folder.id,subjectName:folder.name,contextLabel:''}:{})};
        save(entry);result.push(publicEntry(entry));
      }catch(error){
        const id=sha256(randomUUID());
        result.push({...common,id,assetId:id,revisionId:id,status:'failed',error:errorText(error)});
      }
    }
    nextCheck=0;setImmediate(()=>{void tick()});
    return result;
  }
  async function retryImport(id:unknown,taskId?:unknown){
    ensure(archiveId(id),'无效的图片库任务');
    const {nasId}=await scope(await access().catch(()=>undefined));
    const entry=runtime.get(id,nasId);
    requireRetryTarget(entry,taskId);
    ensure(entry?.origin==='import','找不到图片库任务');
    if(entry.status==='failed'){
      if(!entry.nasId&&nasId)runtime.bind(entry,nasId);
      delete entry.error;delete entry.retryAt;entry.status=entry.category?'waiting':'queued';
      save(entry);nextCheck=0;setImmediate(()=>{void tick()});
    }
    return publicEntry(entry);
  }
  async function remoteRevision(root:string,id:string,groupId:string,subjectId?:string){
    const matches=await Promise.all(libraryCategories.map(category=>remote(root,{id,groupId,category,subjectId})));
    return matches.find(Boolean);
  }
  async function remote(root:string,locator:LibraryAssetLocator){
    const removed=await readRemovedImage(root,locator.id);
    for(const subjectId of locator.subjectId?[locator.subjectId,undefined]:[undefined]){
      const relative=remoteDir({projectId:locator.groupId,category:locator.category,id:locator.id,subjectId});
      const entry=await readArchiveEntry(root,relative);
      if(entry?.id===locator.id&&entry.projectId===locator.groupId&&entry.category===locator.category&&entry.subjectId===subjectId&&!removedFromLibrary(entry,removed))return {relative,entry};
    }
  }
  function locator(input:Record<string,unknown>):LibraryAssetLocator{
    const {id,groupId,category,subjectId}=input;
    ensure(archiveId(id)&&typeof groupId==='string'&&safeId(groupId)&&libraryCategories.includes(category as LibraryCategory)&&(subjectId===undefined||typeof subjectId==='string'&&safeId(subjectId)),'无效的资料库图片');
    return {id,groupId,category:category as LibraryCategory,subjectId:subjectId as string|undefined};
  }
  async function archiveDirectory(input:Record<string,unknown>){
    const key=locator(input);
    const {nasId,snapshot,share}=await scope(await access().catch(()=>undefined));
    const local=runtime.get(key.id,nasId);
    const removed=share?await readRemovedImage(share.root,key.id):snapshot?.removed.find(row=>row.id===key.id);
    if(local?.projectId===key.groupId&&local.category===key.category&&local.subjectId===key.subjectId&&!removedFromLibrary(local,removed)){
      const thumb=await confined(runtime.root,localPath(local)+'/thumbnail.jpg').catch(error=>{
        if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
      });
      if(thumb&&(await fs.stat(thumb)).isFile())return path.dirname(thumb);
    }
    ensure(share,'请连接图片库 NAS 以查看远端原图');
    const found=await remote(share.root,key);
    ensure(found,'找不到该资料库图片');
    const directory=await confined(share.root,found.relative);
    await share.guard();
    return directory;
  }
  async function thumbnail(input:Record<string,unknown>){
    const file=await confined(await archiveDirectory(input),'thumbnail.jpg');
    ensure((await fs.stat(file)).size<1024*1024,'缩略图过大');
    return 'data:image/jpeg;base64,'+(await fs.readFile(file)).toString('base64');
  }
  async function source(input:Record<string,unknown>){
    const directory=await archiveDirectory(input);
    const original=(await fs.readdir(directory,{withFileTypes:true})).find(row=>row.isFile()&&localOriginal.test(row.name));
    ensure(original,'资料库原图不可用');
    return confined(directory,original.name);
  }
  async function remove(input:Record<string,unknown>){
    const key=locator(input);
    let unavailable:unknown;
    const {nasId,snapshot,share}=await scope(await access().catch(error=>{unavailable=error;return undefined}));
    const entry=runtime.get(key.id,nasId);
    const recordId=libraryAssetRecordId(nasId,key.id),activeKey=entry?activeKeyFor(entry):'library:'+recordId;
    ensure(!removing.has(recordId)&&!runtime.active.has(activeKey),'这张图片正在同步，请稍后再删除');
    const controller=new AbortController();
    removing.add(recordId);
    runtime.active.set(activeKey,controller);
    const staged:{directory:string;temporary:string}[]=[];
    let committed=false;
    async function stage(directory:string){
      ensure((await fs.lstat(directory)).isDirectory(),'找不到该资料库图片');
      const temporary=path.join(path.dirname(directory),'.removed-'+randomUUID());
      await fs.rename(directory,temporary);
      staged.push({directory,temporary});
    }
    try{
      if(entry)ensure(entry.projectId===key.groupId&&entry.category===key.category&&entry.subjectId===key.subjectId,'找不到该资料库图片');
      if(!share&&(!entry||entry.status==='completed'||snapshot?.entries.some(item=>item.id===key.id)))throw unavailable||new Error('请连接图片库 NAS 后删除');
      const found=share&&await remote(share.root,key);
      ensure(entry||found,'找不到该资料库图片');
      const local=entry&&await confined(runtime.root,localPath(entry)).catch(error=>{
        if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
      });
      if(share&&found){
        const directory=await confined(share.root,found.relative);
        await share.guard();
        controller.signal.throwIfAborted();
        await stage(directory);
      }
      controller.signal.throwIfAborted();
      if(local)await stage(local);
      if(share&&found){
        const marker={id:key.id,at:runtime.timestamp(),archivedAt:found.entry.archivedAt||found.entry.updatedAt};
        const file=await confined(share.root,deletedRecordPath(key.id),true);
        await share.guard();
        await atomicJson(file,marker);
        committed=true;
        await index.noteDeletion(share.nasId,marker).catch(error=>{syncFailure=errorText(error)});
      }else if(entry)await index.forgetImageName(key.id,nasId,imageArchivedAt(entry));
      if(entry)runtime.delete(key.id,nasId);
    }catch(error){
      if(!committed)for(const {directory,temporary} of staged.reverse())await fs.rename(temporary,directory);
      throw error;
    }finally{
      nextCheck=0;
      invalidateCatalog();
      removing.delete(recordId);
      runtime.active.delete(activeKey);
      runtime.closeStoreWhenIdle();
    }
    runtime.emit();
    await Promise.allSettled(staged.map(({temporary})=>fs.rm(temporary,{recursive:true,force:true})));
    return true;
  }
  async function status(input:Record<string,unknown>):Promise<LibraryAsset['status']|'available'>{
    const project=runtime.getProject(input.projectId),asset=runtime.assetOf(project,input.assetId);
    const revision=asset.revisions.find(row=>row.id===input.revisionId);
    ensure(revision?.imagePath,'找不到此图片版本');
    const groupId=runtime.ownerId(project.id),id=entryId(groupId,asset.id,revision.id);
    const {nasId,snapshot,share}=await scope(await access().catch(()=>undefined));
    const previous=runtime.get(id,nasId);
    if(previous){
      const removed=share?await readRemovedImage(share.root,id):snapshot?.removed.find(row=>row.id===id);
      if(!removedFromLibrary(previous,removed))return previous.status;
      if(!runtime.active.has(activeKeyFor(previous)))runtime.delete(id,nasId);
    }
    if(!share)return 'available';
    const {subjectId}=librarySubject(project,asset),legacy=librarySubject(project,asset,true).subjectId;
    const active=await remoteRevision(share.root,id,groupId,subjectId);
    const archived=active||(legacy!==subjectId&&await remoteRevision(share.root,id,groupId,legacy));
    return archived?'completed':'available';
  }
  return {enqueue,tick,list,thumbnail,source,remove,status,catalog,createFolder,renameFolder,renameImage,importImages,retryImport};
}
