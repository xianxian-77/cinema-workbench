import {markEditButton} from './edit-control.js';
import {desktopCall,getProject,invoke} from './production-link.js';
import {openAtmosphereCrop} from './atmosphere-crop.js';
import {openAtmosphereTileEditor} from './atmosphere-tile-editor.js';
import {atmosphereSummary} from './video-atmosphere-summary.js';
import {gallerySourceFilter,isVideoFrame} from './atmosphere-gallery.js';
import {textDraft} from './text-draft.js';

const node=(tag,text,cls)=>{const item=document.createElement(tag);if(text)item.textContent=text;if(cls)item.className=cls;return item};
const control=(text,label,callback)=>{const button=node('button',text);button.type='button';button.title=label;button.setAttribute('aria-label',label);button.onclick=callback;return button};
const boardKey=board=>JSON.stringify([board.assetId,board.revisionId]);
const key=panel=>JSON.stringify([panel.assetId,panel.revisionId,panel.rect.left,panel.rect.top,panel.rect.width,panel.rect.height]);

function videoAtmosphereSelection(project,segment){
  const assets=new Map(project.assets.map(asset=>[asset.id,asset]));
  const references=segment.referenceAssetIds.map(id=>assets.get(id));
  const used=references.filter(asset=>asset?.purpose==='atmosphere'||asset?.atmospherePanel?.rect);
  return {used,panels:used.flatMap(asset=>asset.atmospherePanel?.rect?[asset.atmospherePanel]:[]),hasBoard:used.some(asset=>!asset.atmospherePanel?.rect)};
}

export function adoptedAtmosphereDraft(draft,selected){
  const selectedKeys=new Set(selected.map(key));
  return {...draft,versions:new Map(),excluded:new Set((draft.panels||[]).map(key).filter(id=>!selectedKeys.has(id)))};
}

export function videoAtmospherePanel(project,segment,{draft,disabled=false,onApply,onAsset,onStaleChange}){
  const saved=videoAtmosphereSelection(project,segment);
  const library=textDraft('video-atmosphere-candidates',project.id);
  const removedLibrary=textDraft('video-atmosphere-removed',project.id);
  const cropAssets=new Map(project.assets.filter(asset=>asset.atmospherePanel?.rect&&asset.sourceEpisodeId===project.id).map(asset=>[key(asset.atmospherePanel),asset]));
  const versions=draft.versions??=new Map();
  const savedVersions=new Map((segment.referenceBindings||[]).map(binding=>[binding.assetId,binding.revisionId]));
  let ordered=[],candidates=[],removed=[],removedKeys=new Set();
  const visible=()=>ordered.filter(entry=>!removedKeys.has(key(entry)));
  function readGallery(){
    const entries=library.read(),storedOrder=Array.isArray(entries?.ordered)?entries.ordered:null;
    const trash=storedOrder?entries.removed:removedLibrary.read();
    removed=Array.isArray(trash)?trash:[];
    removedKeys=new Set(removed.map(item=>key(item.panel)));
    ordered=storedOrder??(Array.isArray(entries)?entries:[...cropAssets.values()].map(asset=>asset.atmospherePanel)).filter(entry=>!removedKeys.has(key(entry)));
    if(!storedOrder)for(const item of [...removed].reverse())ordered.splice(item.index,0,item.panel);
    const known=new Set(ordered.map(key));
    for(const [id,asset] of cropAssets)if(isVideoFrame(asset)&&!known.has(id)&&!removedKeys.has(id))ordered.push(asset.atmospherePanel);
    candidates=visible();
  }
  try{readGallery();}catch{ordered=candidates=[...cropAssets.values()].map(asset=>asset.atmospherePanel);}
  const savedKeys=new Set(saved.panels.map(key));
  const excluded=draft.excluded??=new Set();
  for(const id of draft.savedKeys||[])if(!savedKeys.has(id)){excluded.add(id);versions.delete(id);}
  for(const id of savedKeys)if(!draft.savedKeys?.has(id))excluded.delete(id);
  draft.savedKeys=savedKeys;
  function mergePanels(){
    const previous=new Set((draft.panels||[]).map(key)),candidateKeys=new Set(candidates.map(key));
    const merged=[...candidates,...saved.panels.filter(entry=>!candidateKeys.has(key(entry)))];
    const present=new Set(merged.map(key));
    for(const id of previous)if(!present.has(id)){excluded.delete(id);versions.delete(id);}
    for(const id of present)if(!previous.has(id)&&!savedKeys.has(id))excluded.add(id);
    draft.panels=merged;
    return merged;
  }
  let panels=mergePanels();
  const selectedPanels=()=>panels.filter(entry=>!excluded.has(key(entry)));
  const readBoards=assets=>assets.flatMap(asset=>{
    if(asset.purpose!=='atmosphere'||asset.atmospherePanel||asset.sourceEpisodeId!==project.id)return [];
    const revisions=asset.revisions.filter(revision=>revision.imagePath&&(revision.id===asset.adoptedRevisionId||panels.some(panel=>panel.assetId===asset.id&&panel.revisionId===revision.id)));
    const adopted=revisions.find(revision=>revision.id===asset.adoptedRevisionId);
    return (adopted?[adopted,...revisions.filter(revision=>revision!==adopted)]:revisions)
      .map(revision=>({assetId:asset.id,revisionId:revision.id,adoptedRevisionId:asset.adoptedRevisionId,path:revision.imagePath,name:`${asset.name} · V${revision.number}`}));
  });
  let boardAssets=project.assets,boards=readBoards(boardAssets);
  if(!boards.length&&!panels.length&&!saved.hasBoard&&!removed.length)return;
  const panel=node('section',null,'video-module video-atmosphere');panel.setAttribute('aria-label','氛围参考');
  let galleryDirty=true;
  const boundRevision=asset=>Array.isArray(segment.referenceBindings)?savedVersions.get(asset?.id):asset?.adoptedRevisionId;
  const {head,body,setPending}=atmosphereSummary(saved.used,boundRevision,project.id,draft,()=>{if(galleryDirty)drawOrder();});
  const source=node('select');source.setAttribute('aria-label','选择氛围图');
  const selectedBoard=()=>boards.find(board=>boardKey(board)===source.value);
  function syncSource(){
    const selection=draft.board;
    const board=boards.find(item=>item.assetId===selection?.assetId&&item.revisionId===selection.revisionId&&item.adoptedRevisionId===selection.adoptedRevisionId)
      ||boards.find(item=>item.assetId===selection?.assetId&&item.revisionId===item.adoptedRevisionId)
      ||boards.find(item=>item.revisionId===item.adoptedRevisionId)||boards[0];
    source.replaceChildren(...boards.map(item=>new Option(item.name,boardKey(item))));
    source.value=board?boardKey(board):'';
    source.hidden=boards.length<2;
    draft.board=board;
    return board;
  }
  syncSource();source.disabled=disabled;
  source.onchange=()=>{draft.board=selectedBoard();};
  const list=node('ol',null,'video-atmosphere-queue');list.setAttribute('aria-label','裁图顺序');
  const filter=gallerySourceFilter(draft,list);
  const trash=node('details',null,'video-atmosphere-removed'),trashLabel=node('summary'),trashList=node('div');trash.append(trashLabel,trashList);
  const bar=node('footer',null,'video-atmosphere-bar'),state=node('small');state.setAttribute('role','status');
  function repaint(){if(panel.isConnected)drawOrder();else onStaleChange?.();}
  panel.refreshGallery=event=>{
    if(event.key!==null&&event.key!==library.key&&event.key!==removedLibrary.key)return;
    try{readGallery();drawOrder();}catch{state.textContent='无法读取本机裁图库';}
  };
  async function changeGallery(change){
    try{
      const update=()=>{
        readGallery();
        const before=JSON.stringify({ordered,removed});
        change();
        if(JSON.stringify({ordered,removed})!==before)library.write({ordered,removed});
        candidates=visible();
        repaint();
      };
      if(navigator.locks)await navigator.locks.request(library.key,update);else update();
      return true;
    }catch{state.textContent='无法在本机保存裁图库';return false;}
  }
  const savedRevision=(asset,entry)=>savedKeys.has(key(entry))?boundRevision(asset):asset?.adoptedRevisionId;
  const selectedRevision=(asset,entry)=>versions.get(key(entry))||savedRevision(asset,entry);
  const available=entry=>{
    const id=key(entry),asset=cropAssets.get(id);
    if(asset)return asset.revisions.some(item=>item.id===selectedRevision(asset,entry)&&item.imagePath);
    if(versions.has(id))return false;
    return boardAssets.some(board=>board.id===entry.assetId&&board.purpose==='atmosphere'&&!board.atmospherePanel&&board.sourceEpisodeId===project.id&&board.revisions.some(revision=>revision.id===entry.revisionId&&revision.imagePath));
  };
  const pendingVersions=()=>Object.fromEntries(selectedPanels().flatMap(entry=>{
    const id=key(entry),asset=cropAssets.get(id),revision=versions.get(id);
    return asset&&revision&&savedVersions.get(asset.id)!==revision?[[asset.id,revision]]:[];
  }));
  const action=control('应用到本段','应用氛围裁图到本段',()=>void onApply(selectedPanels(),pendingVersions()));
  const images=new Map();
  function readImage(board){
    const id=boardKey(board);
    if(!images.has(id))images.set(id,desktopCall('production.asset',{projectId:project.id,path:board.path}).then(url=>new Promise((resolve,reject)=>{
      const image=new Image();image.onload=()=>resolve(image);image.onerror=reject;image.src=url;
    })).catch(error=>{images.delete(id);throw error;}));
    return images.get(id);
  }
  const crop=control('裁剪','裁剪氛围图',async()=>{
    crop.disabled=source.disabled=true;
    try{
      const latest=await getProject(project.id);
      if(!panel.isConnected)return;
      boardAssets=latest.assets;boards=readBoards(boardAssets);
      const board=syncSource();
      if(!board){state.textContent='没有可裁剪的氛围图';return;}
      const image=await readImage(board);
      if(panel.isConnected)openAtmosphereCrop(panel.closest('dialog')||panel,board,image,entries=>changeGallery(()=>{
        for(const entry of entries){
          const id=key(entry);
          if(removedKeys.has(id)){restore(id);continue;}
          if(!ordered.some(item=>key(item)===id))ordered.push(entry);
        }
      }));
    }catch(error){state.textContent=error instanceof Error?error.message:'氛围图读取失败';}
    finally{crop.disabled=disabled||!boards.length;source.disabled=disabled;}
  });
  crop.disabled=disabled||!boards.length;
  let dragging;
  function move(sourceId,targetId,after){
    return changeGallery(()=>{
      if(!candidates.some(entry=>key(entry)===sourceId)||!candidates.some(entry=>key(entry)===targetId))return;
      const from=ordered.findIndex(entry=>key(entry)===sourceId);
      const [entry]=ordered.splice(from,1);
      const to=ordered.findIndex(candidate=>key(candidate)===targetId);
      ordered.splice(to+(after?1:0),0,entry);
    });
  }
  function restore(id){
    const item=removed.find(entry=>key(entry.panel)===id);
    if(!item||!available(item.panel))return;
    removed=removed.filter(entry=>key(entry.panel)!==id);removedKeys.delete(id);
  }
  let opening=false;
  async function editTile(entry){
    if(opening)return;
    opening=true;
    const id=key(entry);
    try{
      const [crop]=await invoke('frame.atmosphere.crop',{projectId:project.id,panels:[entry]});
      if(!crop?.id)throw Error('未能读取氛围裁图');
      if(!panel.isConnected)return;
      const remember=asset=>{cropAssets.set(id,asset);onAsset?.(asset);};
      remember(crop);
      openAtmosphereTileEditor(panel.closest('dialog')||panel,{projectId:project.id,asset:crop,assets:boardAssets,revisionId:selectedRevision(crop,entry),appliedRevisionId:savedKeys.has(id)?savedRevision(crop,entry):undefined,
        onRefresh:remember,
        onChoose:(_,revision)=>{versions.set(id,revision);excluded.delete(id);repaint();},
      });
    }catch(error){state.textContent=error.message||'无法打开裁图编辑器';}
    finally{opening=false;}
  }
  function drawOrder(){
    panels=mergePanels();
    boards=readBoards(boardAssets);
    syncSource();crop.disabled=disabled||!boards.length;
    const selected=selectedPanels();
    const pending=Object.keys(pendingVersions()).length>0||JSON.stringify(selected.map(key))!==JSON.stringify(saved.panels.map(key));
    setPending(pending);
    galleryDirty=body.hidden;
    if(galleryDirty)return;
    const unreadable=new Set();
    function updateActions(){
      const invalid=selected.some(entry=>!available(entry)||unreadable.has(key(entry)));
      state.textContent=invalid?'有裁图不可用，可取消选择':selected.length===panels.length?`已选 ${selected.length} 项`:`已选 ${selected.length} / ${panels.length} 项`;
      action.disabled=disabled||invalid||!saved.hasBoard&&!pending;
    }
    const scrollLeft=list.scrollLeft;
    list.replaceChildren();list.hidden=!panels.length;
    trash.hidden=!removed.length;trashLabel.textContent=`已移除裁图（${removed.length}）`;
    trashList.replaceChildren(...removed.map(item=>{
      const asset=cropAssets.get(key(item.panel));
      const name=asset?.name||`裁图 ${item.index+1}`;
      if(!available(item.panel))return node('span',`${name} · 原图不可用`);
      const button=control(`恢复 ${name}`,`恢复 ${name}`,()=>void changeGallery(()=>restore(key(item.panel))));button.disabled=disabled;return button;
    }));
    for(const [index,entry] of panels.entries()){
      const row=node('li'),thumb=node('button',null,'video-atmosphere-thumb'),canvas=node('canvas');
      const board=boards.find(item=>boardKey(item)===boardKey(entry));
      const asset=cropAssets.get(key(entry)),revision=asset?.revisions.find(item=>item.id===selectedRevision(asset,entry));
      const frame=isVideoFrame(asset);
      const label=frame?'视频帧 '+asset.name:'裁图 '+(index+1);
      row.dataset.source=frame?'video-frame':'crop';
      const entryKey=key(entry),usable=available(entry),staged=versions.has(entryKey)&&(!savedKeys.has(entryKey)||versions.get(entryKey)!==savedRevision(asset,entry));
      const pressed=!excluded.has(entryKey);
      function showUnavailable(media){
        media.replaceWith(node('span','不可用','video-atmosphere-unavailable'));
        thumb.disabled=disabled||!pressed;
        thumb.title=pressed?'裁图不可用，点击取消引用':'裁图不可用';
      }
      function unreadableImage(media){
        if(!media.isConnected)return;
        unreadable.add(entryKey);showUnavailable(media);updateActions();
      }
      const {left,top,width,height}=entry.rect;
      thumb.style.aspectRatio=`${width} / ${height}`;
      thumb.append(canvas,node('span',frame?'视频帧':String(index+1).padStart(2,'0'),'video-atmosphere-number'));
      if(!usable)showUnavailable(canvas);
      else if(revision?.imagePath){
        const image=node('img');image.alt='';thumb.replaceChild(image,canvas);
        image.onerror=()=>unreadableImage(image);
        void desktopCall('production.asset',{projectId:project.id,path:revision.imagePath}).then(url=>{if(image.isConnected)image.src=url;}).catch(()=>unreadableImage(image));
        if(staged||revision.id!==asset.adoptedRevisionId)thumb.append(node('span',staged?`V${revision.number} · 待应用`:`V${revision.number}`,'video-atmosphere-revision'));
      }else if(board)void readImage(board).then(image=>{
        if(!canvas.isConnected)return;
        canvas.width=128;canvas.height=Math.max(1,Math.min(256,Math.round(128*height/width)));
        canvas.getContext('2d')?.drawImage(image,left,top,width,height,0,0,canvas.width,canvas.height);
      }).catch(()=>unreadableImage(canvas));
      const tools=node('div',null,'video-atmosphere-tools');
      thumb.type='button';thumb.disabled=disabled||!usable&&!pressed;thumb.setAttribute('aria-pressed',String(pressed));
      thumb.setAttribute('aria-label','引用'+label);if(usable)thumb.title='引用'+label;
      thumb.onclick=()=>{
        if(pressed)excluded.add(entryKey);else excluded.delete(entryKey);
        drawOrder();list.children[index]?.querySelector('.video-atmosphere-thumb')?.focus({preventScroll:true});
      };
      if(pressed){const mark=node('span','✓','video-atmosphere-mark');mark.setAttribute('aria-hidden','true');thumb.append(mark);}
      const edit=control('','编辑'+label,()=>void editTile(entry));markEditButton(edit,edit.title);edit.disabled=disabled||!available(entry)&&!asset;
      const isRemoved=removedKeys.has(entryKey);
      const remove=control(isRemoved?'↶':'×',(isRemoved?'恢复':'移除')+label,()=>void changeGallery(()=>{
        if(isRemoved){restore(entryKey);return;}
        const position=candidates.findIndex(item=>key(item)===entryKey);
        if(removedKeys.has(entryKey)||position<0&&!savedKeys.has(entryKey))return;
        removed.push({panel:entry,index:position<0?index:position});removedKeys.add(entryKey);
        if(position<0)ordered.push(entry);
      }));
      if(!isRemoved)remove.title='从裁图库移除；已应用的引用不变';
      remove.disabled=disabled||isRemoved&&!usable;
      thumb.draggable=!disabled&&index<candidates.length;
      if(thumb.draggable){
        thumb.setAttribute('aria-keyshortcuts','Alt+ArrowLeft Alt+ArrowRight');
        thumb.title+='（Alt + ← / → 调整顺序）';
        thumb.onkeydown=async event=>{
          if(!event.altKey||!['ArrowLeft','ArrowRight'].includes(event.key))return;
          event.preventDefault();
          const after=event.key==='ArrowRight';
          const group=candidates.filter((_,i)=>!list.children[i].hidden);
          const target=group[group.findIndex(item=>key(item)===entryKey)+(after?1:-1)];
          if(!target)return;
          await move(entryKey,key(target),after);
          const next=panels.findIndex(panel=>key(panel)===entryKey);
          list.children[next]?.querySelector('.video-atmosphere-thumb')?.focus();
        };
      }
      thumb.ondragstart=event=>{dragging={id:entryKey,index};event.dataTransfer.setData('text/plain',entryKey);event.dataTransfer.effectAllowed='move';};
      thumb.ondragend=()=>{dragging=undefined;};
      row.ondragover=event=>{if(dragging!==undefined)event.preventDefault();};
      row.ondrop=event=>{if(dragging===undefined)return;event.preventDefault();const from=dragging;dragging=undefined;if(from.id!==entryKey)void move(from.id,entryKey,from.index<index);};
      tools.append(edit,remove);row.append(thumb);
      if(frame){
        const caption=node('small',asset.name,'video-atmosphere-caption');caption.title=asset.name;row.append(caption);
      }
      row.append(tools);list.append(row);
    }
    filter.update();
    crop.hidden=!boards.length;
    sourceBar.hidden=crop.hidden&&filter.select.hidden;
    list.scrollLeft=scrollLeft;
    updateActions();
  }
  const sourceBar=node('div',null,'video-atmosphere-source');sourceBar.append(filter.select,source,crop);
  bar.append(state,action);body.append(sourceBar,list,bar,trash);panel.append(head,body);drawOrder();return panel;
}
