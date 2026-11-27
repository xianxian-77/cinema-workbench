import {EditButton, EditIcon} from '../../app/EditButton';
import {RemovalButton} from '../../app/RemovalButton';
import {useEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeft,Check,Cloud,CloudOff,Folder,FolderOpen,FolderPlus,Image,LoaderCircle,RotateCw,Search,Upload} from 'lucide-react';
import {libraryAssetLocator,libraryCategories,type LibraryAsset,type LibraryCategory,type LibraryImageCatalog} from '../../../shared/library-assets';
import {libraryCategoryFolders,librarySubjectViewKey} from '../../../shared/library-catalog-view';
import {call} from '../../app/production-client';
import {productionErrorMessage} from '../../app/production-errors';
import {confirmWorkspaceAction} from '../../app/workspace-confirm';
import {useImageDrop} from '../../app/useImageDrop';
import {usePageVisibility} from '../../app/PageVisibility';
import {ImageViewer} from '../../production/ImageViewer';

function AssetTile({entry,label,connected,onRemoved,onRenamed}:{
  entry:LibraryAsset;label:string;connected:boolean;
  onRemoved:(id:string)=>void;onRenamed:(entry:LibraryAsset)=>void;
}){
  const tile=useRef<HTMLElement>(null);
  const nameButton=useRef<HTMLButtonElement>(null);
  const editing=useRef(false),renamePending=useRef(false);
  const [draftName,setDraftName]=useState<string>(),[renaming,setRenaming]=useState(false);
  const [visible,setVisible]=useState(false);
  const [url,setUrl]=useState(''),[preview,setPreview]=useState('');
  const [thumbnailError,setThumbnailError]=useState(false),[error,setError]=useState('');
  const [opening,setOpening]=useState(false),[removing,setRemoving]=useState(false);
  const locator=entry.category?libraryAssetLocator({...entry,category:entry.category}):undefined;
  useEffect(()=>{
    const observer=new IntersectionObserver(([item])=>{
      if(item.isIntersecting){
        setVisible(true);
        observer.disconnect();
      }
    },{rootMargin:'140px'});
    observer.observe(tile.current!);
    return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    if(!entry.category||!visible)return;
    let live=true;
    void call('storage.assetThumbnail',libraryAssetLocator({...entry,category:entry.category}))
      .then(src=>{if(live){setUrl(src);setThumbnailError(false)}})
      .catch(()=>{if(live)setThumbnailError(true)});
    return ()=>{live=false};
  },[connected,entry.id,entry.projectId,entry.category,entry.subjectId,entry.status,visible]);
  async function openImage(){
    if(!locator||opening||removing||renamePending.current)return;
    setOpening(true);
    setError('');
    try{setPreview(await window.studio.call('library.assetPreview',{locator}));}
    catch(error){setError(productionErrorMessage(error));}
    finally{setOpening(false);}
  }
  async function removeImage(){
    if(!locator||removing||renamePending.current)return;
    setRemoving(true);
    setError('');
    try{
      if(!await confirmWorkspaceAction(`删除资料库中的「${label}」？`))return;
      await call('storage.assetDelete',locator);
      onRemoved(entry.id);
    }catch(error){setError(productionErrorMessage(error));}
    finally{setRemoving(false);}
  }
  function startRename(){
    if(!locator||editing.current||removing)return;
    editing.current=true;
    setDraftName(label);
    setError('');
  }
  function finishRename(refocus:boolean){
    editing.current=false;
    setDraftName(undefined);
    if(refocus)requestAnimationFrame(()=>nameButton.current?.focus({preventScroll:true}));
  }
  async function saveName(value:string,refocus:boolean){
    if(!locator||!editing.current||renamePending.current)return;
    const name=value.trim();
    if(!name||name===label){finishRename(refocus);return;}
    renamePending.current=true;
    setRenaming(true);setError('');
    try{
      onRenamed(await call('storage.assetRename',{...locator,name}));
      finishRename(refocus);
    }catch(error){setError(productionErrorMessage(error))}
    finally{renamePending.current=false;setRenaming(false);}
  }
  return <figure ref={tile} className="library-image-card">
    <button className="library-asset-preview" type="button" aria-label={`查看原图 · ${label}`} aria-busy={opening} aria-disabled={opening||removing||renaming} onClick={()=>void openImage()}>
      {url?<img src={url} alt={label}/>:thumbnailError?<span>缩略图暂不可用</span>:<Image size={20} aria-hidden="true"/>}
    </button>
    <figcaption>
      {draftName===undefined?
        <button ref={nameButton} type="button" className="library-image-name" title="双击重命名" aria-label={`重命名图片 · ${label}`}
          onDoubleClick={startRename} onClick={event=>{if(event.detail===0)startRename()}}
          onKeyDown={event=>{if(event.key==='F2'){event.preventDefault();startRename();}}}>{label}<EditIcon/></button>:
        <input className="library-image-name-input" aria-label="图片名称" value={draftName} maxLength={120} readOnly={renaming} aria-busy={renaming}
          onFocus={event=>event.currentTarget.select()} autoFocus onChange={event=>setDraftName(event.target.value)}
          onBlur={event=>void saveName(event.currentTarget.value,false)} onKeyDown={event=>{
            if(event.nativeEvent.isComposing)return;
            if(event.key==='Enter'){event.preventDefault();void saveName(event.currentTarget.value,true);}
            else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(!renamePending.current){setError('');finishRename(true);}}
          }}/>}
      {entry.status==='waiting'&&<small><CloudOff size={12}/> 待同步</small>}
    </figcaption>
    {opening&&<span className="library-image-opening" role="status">正在打开原图…</span>}
    <RemovalButton className="library-image-delete" label={`删除 · ${label}`} title="删除资料库图片" aria-busy={removing} aria-disabled={removing||renaming} onClick={()=>void removeImage()}/>
    {error&&<p className="library-image-error" role="alert">{error}</p>}
    {locator&&preview&&<ImageViewer src={preview} appearance="pixel" onClose={()=>setPreview('')} onDownload={()=>window.studio.call('library.assetDownload',{locator,name:label})}/>}
  </figure>;
}

const syncLabels={online:'已连接',offline:'离线',syncing:'同步中',error:'同步异常'};
const uploadLabels={queued:'待归档',classifying:'归档中',waiting:'待同步',completed:'已同步',failed:'归档失败'};
type FolderLocation=Pick<ReturnType<typeof libraryCategoryFolders>[number],'key'|'name'|'members'>;

export function LibraryAssetShelf({libraryId,preferredProjectId,onConnect}:{libraryId?:string;preferredProjectId?:string;onConnect:()=>void}){
  const active=usePageVisibility();
  const [catalog,setCatalog]=useState<LibraryImageCatalog>();
  const [kind,setKind]=useState<LibraryCategory>('角色'),[location,setLocation]=useState<FolderLocation>();
  const [query,setQuery]=useState(''),[folderName,setFolderName]=useState('');
  const [action,setAction]=useState<'create'|'rename'|'upload'>(),[savingFolder,setSavingFolder]=useState(false),[uploading,setUploading]=useState(false);
  const [projectChoice,setProjectChoice]=useState(''),[droppedPaths,setDroppedPaths]=useState<string[]>();
  const [loadError,setLoadError]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [importErrors,setImportErrors]=useState<LibraryAsset[]>([]),[retrying,setRetrying]=useState('');
  const requestRunning=useRef(false);
  const reload=useRef<()=>void>(()=>{});
  const mutations=useRef(0);

  useEffect(()=>{
    setCatalog(undefined);
    setLocation(undefined);
    setAction(undefined);
    setProjectChoice('');
    setDroppedPaths(undefined);
    setLoadError('');
  },[libraryId]);
  useEffect(()=>{
    if(!active)return;
    let live=true,updated=false,running=false,explicit=true,pending=false,timer:ReturnType<typeof setTimeout>|undefined;
    function schedule(refresh=false){
      explicit||=refresh;
      updated=true;
      clearTimeout(timer);
      if(!running)timer=setTimeout(load,150);
    }
    async function load(){
      if(document.visibilityState==='hidden')return;
      updated=false;
      running=true;
      const refresh=explicit;
      const startedAt=mutations.current;
      explicit=false;
      let nextPoll=15000;
      try{
        const next=await call('storage.assetCatalog',{...(refresh?{refresh:true}:{}),...(preferredProjectId?{projectId:preferredProjectId}:{})});
        if(!live||startedAt!==mutations.current)return;
        setCatalog(next);
        setLoadError('');
        pending=next.entries.some(row=>row.status==='queued'||row.status==='classifying')
          ||next.sync.status==='syncing'&&next.sync.pending>0;
        if(pending)nextPoll=3000;
      }catch(error){if(live&&startedAt===mutations.current)setLoadError(productionErrorMessage(error))}
      finally{
        running=false;
        if(live)timer=setTimeout(load,updated?150:nextPoll);
      }
    }
    const off=window.studio.onEvent(event=>{if(event.type==='library'||event.type==='production'&&pending)schedule();});
    const onFocus=()=>schedule(true);
    reload.current=()=>schedule();
    window.addEventListener('focus',onFocus);
    document.addEventListener('visibilitychange',onFocus);
    void load();
    return ()=>{
      live=false;
      clearTimeout(timer);
      off();
      window.removeEventListener('focus',onFocus);
      document.removeEventListener('visibilitychange',onFocus);
      reload.current=()=>{};
    };
  },[active,libraryId,preferredProjectId]);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotice(''),4500);
    return ()=>clearTimeout(timer);
  },[notice]);

  const projects=catalog?.projects||[];
  const preferredId=catalog?.preferredProjectId||preferredProjectId;
  const defaultProject=projects.find(project=>project.id===preferredId)?.id||(projects.length===1?projects[0].id:'');
  const folders=useMemo(()=>catalog?libraryCategoryFolders(catalog,kind):[],[catalog,kind]);
  const opened=folders.find(folder=>folder.key===location?.key);
  const activeFolder=opened||location;
  const owners=activeFolder?[...new Map(activeFolder.members.map(member=>[member.projectId,{id:member.projectId,name:member.projectName}])).values()]:projects;
  const projectId=activeFolder?
    owners.find(owner=>owner.id===preferredId)?.id||(owners.length===1?owners[0].id:''):defaultProject;
  const formDefaultId=action==='rename'&&owners.length>1?'':projectId;
  const formProjectId=formDefaultId||owners.find(owner=>owner.id===projectChoice)?.id||'';
  const hasProject=owners.length>0;
  function folderIdFor(ownerId:string){
    const memberships=activeFolder?.members.filter(member=>member.projectId===ownerId)||[];
    return memberships.find(member=>member.name===activeFolder?.name)?.id||memberships[0]?.id;
  }
  const needle=query.trim().toLocaleLowerCase();
  const matches=(name:string)=>name.toLocaleLowerCase().includes(needle);
  const visibleFolders=needle?folders.filter(folder=>matches(folder.name)||folder.images.some(image=>matches(image.label))):folders;
  const matchingImages=location?(opened?.images.filter(image=>!needle||matches(opened.name)||matches(image.label))||[]):
    needle?visibleFolders.flatMap(folder=>folder.images.filter(image=>matches(image.label))):[];
  const uploadQueue=catalog?.entries.filter(entry=>entry.status!=='completed')||[];
  const failedCount=uploadQueue.filter(entry=>entry.status==='failed').length;
  const sync=catalog?.sync;

  function selectLocation(category:LibraryCategory,folder?:FolderLocation){
    setKind(category);setLocation(folder);
    setAction(undefined);setFolderName('');setProjectChoice('');setDroppedPaths(undefined);setError('');setQuery('');
  }
  function onRemoved(id:string){
    mutations.current++;
    setCatalog(current=>current&&({...current,entries:current.entries.filter(entry=>entry.id!==id)}));
    reload.current();
  }
  function onRenamed(entry:LibraryAsset){
    mutations.current++;
    setCatalog(current=>current&&({...current,entries:current.entries.map(row=>row.id===entry.id?entry:row)}));
    reload.current();
  }
  async function importImages(projectId:string,folderId?:string,paths?:string[]){
    if(requestRunning.current)return;
    requestRunning.current=true;
    setUploading(true);
    setError('');
    setNotice('');
    setImportErrors([]);
    try{
      const chosen=paths??await window.studio.call('library.assetImportFiles');
      if(!chosen.length)return;
      const imported=await call('storage.assetImport',{projectId,paths:chosen,...(folderId?{folderId}:{})});
      const failed=imported.filter(entry=>entry.status==='failed');
      const accepted=imported.length-failed.length;
      if(accepted)setNotice(`已加入 ${accepted} 张图片`);
      setImportErrors(failed);
      mutations.current++;
      reload.current();
    }catch(error){setError(productionErrorMessage(error))}
    finally{requestRunning.current=false;setUploading(false);}
  }
  function startUpload(paths?:string[]){
    if(!hasProject||requestRunning.current)return;
    setError('');
    if(projectId){
      setAction(undefined);
      return importImages(projectId,folderIdFor(projectId),paths);
    }
    setProjectChoice('');
    setDroppedPaths(paths);
    setAction('upload');
  }
  const drop=useImageDrop({disabled:!hasProject||uploading,onFiles:files=>startUpload(files.map(file=>file.path)),onError:setError});

  async function retryImport(id:string){
    if(retrying)return;
    setRetrying(id);
    setError('');
    try{
      await call('storage.assetImportRetry',{id});
      mutations.current++;
      reload.current();
    }catch(error){setError(productionErrorMessage(error))}
    finally{setRetrying('');}
  }

  async function saveFolder(){
    const name=folderName.trim();
    const folderId=folderIdFor(formProjectId);
    if(!formProjectId||!name||savingFolder||action==='rename'&&!folderId)return;
    setSavingFolder(true);
    setError('');
    try{
      const target={projectId:formProjectId,category:kind,name};
      const folder=action==='rename'&&folderId
        ?await call('storage.assetFolderRename',{...target,id:folderId})
        :await call('storage.assetFolderCreate',target);
      mutations.current++;
      setCatalog(current=>current&&({...current,folders:[...current.folders.filter(item=>item.id!==folder.id||item.projectId!==folder.projectId||item.category!==folder.category),folder]}));
      selectLocation(folder.category,{name:folder.name,key:librarySubjectViewKey(folder.name),members:[folder]});
      reload.current();
    }catch(error){setError(productionErrorMessage(error))}
    finally{setSavingFolder(false);}
  }

  return <section className="library-asset-shelf" aria-label="图片资产库" {...drop}>
    <header className="image-library-toolbar">
      <div className="image-library-actions">
        <button type="button" className="image-library-upload" disabled={!hasProject||uploading} aria-busy={uploading} onClick={()=>void startUpload()}>
          {uploading?<LoaderCircle size={16} className="spin"/>:<Upload size={16}/>}上传图片
        </button>
        <button type="button" disabled={!hasProject||savingFolder} aria-expanded={action==='create'} aria-controls="image-library-action" onClick={()=>{setAction(mode=>mode==='create'?undefined:'create');setFolderName('');setProjectChoice('');setError('')}}>
          <FolderPlus size={16}/>新建文件夹
        </button>
      </div>
      <details className="image-library-sync">
        <summary aria-label="同步详情">
          {sync?.status==='offline'||sync?.status==='error'?<CloudOff size={16}/>:<Cloud size={16}/>}
          <span>{sync?syncLabels[sync.status]:loadError?'读取失败':'正在读取'}</span>
          {!!sync?.pending&&<small>{sync.pending} 待处理</small>}
          {!!failedCount&&<small>{failedCount} 失败</small>}
        </summary>
        <div className="image-library-sync-detail">
          {sync?.lastSyncedAt&&<p>最近同步 <time dateTime={sync.lastSyncedAt}>{new Date(sync.lastSyncedAt).toLocaleString('zh-CN',{hour12:false})}</time></p>}
          {sync?.error&&<p role="alert">{sync.error}</p>}
          {(sync?.status==='offline'||sync?.status==='error')&&<button type="button" onClick={onConnect}>管理 NAS 连接</button>}
          {!!uploadQueue.length&&<ul>{uploadQueue.map(entry=><li key={entry.id}>
            <span>{entry.displayName||entry.name}</span><small>{uploadLabels[entry.status]}{entry.error&&` · ${entry.error}`}</small>
            {entry.status==='failed'&&entry.origin==='import'&&<button type="button" disabled={!!retrying} onClick={()=>void retryImport(entry.id)}><RotateCw size={13}/>{retrying===entry.id?'提交中':'重试'}</button>}
          </li>)}</ul>}
          {sync?.status==='online'&&!sync.pending&&!uploadQueue.length&&<p>所有图片已同步</p>}
        </div>
      </details>
    </header>
    {(loadError||error)&&<p className="image-library-alert" role="alert">{error||loadError}</p>}
    {notice&&<p className="image-library-notice" role="status"><Check size={15}/>{notice}</p>}
    {!!importErrors.length&&<details className="image-library-errors" open>
      <summary>{importErrors.length} 张图片未加入</summary>
      <ul>{importErrors.map((entry,index)=><li key={`${entry.id}-${index}`}>{entry.name}{entry.error&&` · ${entry.error}`}</li>)}</ul>
    </details>}
    <div className="library-browser">
      <div className="library-browser-main">
        <div className="image-library-location">
          <nav className="library-categories" aria-label="资产分类">{libraryCategories.map(category=><button type="button" key={category} aria-pressed={category===kind} onClick={()=>selectLocation(category)}>{category}</button>)}</nav>
          <label className="image-library-search"><Search size={16} aria-hidden="true"/><input type="search" value={query} onChange={event=>setQuery(event.target.value)} aria-label="搜索文件夹和图片" placeholder="搜索文件夹和图片"/></label>
        </div>
        {activeFolder&&
          <div className="library-folder-crumb">
            <button type="button" aria-label="返回分类" onClick={()=>selectLocation(kind)}><ArrowLeft size={15}/></button>
            <FolderOpen size={16} aria-hidden="true"/><strong>{activeFolder.name}</strong>
            <EditButton label="重命名文件夹" aria-expanded={action==='rename'} aria-controls="image-library-action" disabled={!opened||savingFolder} onClick={()=>{setAction(mode=>mode==='rename'?undefined:'rename');setProjectChoice('');setFolderName(activeFolder.name);setError('')}}/>
          </div>}
        {action&&<form className="image-library-folder-form" id="image-library-action" onSubmit={event=>{
          event.preventDefault();
          if(!formProjectId)return;
          if(action==='upload'){
            setAction(undefined);setDroppedPaths(undefined);
            void importImages(formProjectId,folderIdFor(formProjectId),droppedPaths);
          }else void saveFolder();
        }}>
          {!formDefaultId&&<label>归属项目<select autoFocus required value={projectChoice} onChange={event=>setProjectChoice(event.target.value)}>
            <option value="" disabled>选择项目</option>
            {owners.map(project=><option value={project.id} key={project.id}>{project.name}</option>)}
          </select></label>}
          {action!=='upload'&&<label>文件夹名称<input autoFocus={!!formDefaultId} value={folderName} maxLength={120} onChange={event=>setFolderName(event.target.value)} required/></label>}
          <button type="submit" disabled={savingFolder||!formProjectId||action!=='upload'&&!folderName.trim()}>
            {savingFolder?'保存中':action==='upload'?droppedPaths?'上传图片':'选择图片':action==='rename'?'保存名称':'创建'}
          </button>
          <button type="button" disabled={savingFolder} onClick={()=>{setAction(undefined);setDroppedPaths(undefined);}}>取消</button>
        </form>}
        {!location&&!!visibleFolders.length&&<div className="library-folders">
          {visibleFolders.map(({key,name,members,images})=><button className="library-folder" type="button" key={key} onClick={()=>selectLocation(kind,{key,name,members})}>
            <Folder size={26} aria-hidden="true"/><span>{name}</span><small>{images.length} 张</small>
          </button>)}
        </div>}
        {!!matchingImages.length&&<div className="library-asset-tiles">{matchingImages.map(({entry,label})=>
          <AssetTile key={entry.id} entry={entry} label={label} connected={!!sync&&sync.status!=='offline'} onRemoved={onRemoved} onRenamed={onRenamed}/>
        )}</div>}
        {!(location?matchingImages.length:visibleFolders.length)&&<div className="library-empty">
          {needle?<Search size={26}/>:<Image size={26}/>}
          <p>{!catalog?(loadError?'暂时无法读取图片资产库':'正在读取图片资产库…'):needle?'没有匹配的图片或文件夹':location?(opened?'文件夹为空':'暂时无法读取该文件夹'):`暂无${kind}图片`}</p>
          {hasProject&&!needle&&<small>拖入图片即可上传</small>}
        </div>}
      </div>
    </div>
  </section>;
}
