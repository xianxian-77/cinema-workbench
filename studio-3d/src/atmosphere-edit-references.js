import {FRAME_PRODUCT_CAPACITY} from '../../src/shared/frame-production.ts';
import {frameAssetInEpisode} from '../../src/shared/frame-asset-state.ts';
import {dropFiles} from './interaction-feedback.js';
import {removalControl} from './removal-control.js';

const limit=FRAME_PRODUCT_CAPACITY.referenceSelectionItems-1;
const types={character:'角色',scene:'场景',prop:'道具'};

export function atmosphereEditReferences(dialog,{projectId,targetId,assets,imageUrl,onChange}){
  const section=document.createElement('section');
  section.className='tile-edit-references';
  section.setAttribute('aria-label','修改参考图');
  section.innerHTML=`<div class="tile-edit-reference-tools">
    <h4>修改参考图</h4>
    <button type="button" data-assets aria-expanded="false">从资产选择</button>
    <button type="button" data-upload>上传图片</button>
    <input type="file" multiple accept="image/png,image/jpeg,image/webp" hidden>
  </div><div class="tile-edit-reference-selection" role="group" aria-label="已选修改参考图"></div>
  <div class="tile-edit-reference-catalog" role="group" aria-label="项目资产图片" hidden></div>
  <p class="tile-edit-reference-note" role="status"></p>`;
  const picker=section.querySelector('[data-assets]'),upload=section.querySelector('[data-upload]'),input=section.querySelector('input');
  const selection=section.querySelector('.tile-edit-reference-selection'),catalog=section.querySelector('.tile-edit-reference-catalog'),note=section.querySelector('[role=status]');
  const selected=new Map(),buttons=new Map();
  let locked=false,disposed=false;

  function thumbnail(entry){
    const image=document.createElement('img');image.alt='';image.loading='lazy';
    if(entry.url)image.src=entry.url;
    else void imageUrl(entry.path).then(url=>{if(image.isConnected)image.src=url;}).catch(()=>{image.alt='图片不可用';});
    return image;
  }
  function remove(entry){
    selected.delete(entry.key);
    if(entry.url)URL.revokeObjectURL(entry.url);
    note.textContent='';render();
  }
  function render(){
    selection.replaceChildren();
    selection.classList.toggle('is-empty',!selected.size);
    if(!selected.size)selection.textContent='可将图片拖到此处';
    for(const entry of selected.values()){
      const tile=document.createElement('div'),caption=document.createElement('span'),removeButton=document.createElement('button');
      tile.className='tile-edit-reference-item';
      caption.textContent=entry.name;caption.title=entry.name;
      removeButton.type='button';removeButton.title='移除 '+entry.name;removeButton.setAttribute('aria-label',removeButton.title);
      removalControl(removeButton);removeButton.disabled=locked;removeButton.onclick=()=>remove(entry);
      tile.append(thumbnail(entry),caption,removeButton);selection.append(tile);
    }
    for(const [key,button] of buttons)button.setAttribute('aria-pressed',String(selected.has(key)));
    onChange();
  }
  function add(entry){
    if(selected.size>=limit){note.textContent='最多可再添加 '+limit+' 张参考图';return false;}
    selected.set(entry.key,entry);return true;
  }
  function buildCatalog(){
    for(const asset of assets){
      if(asset.id===targetId||asset.library?.mergedIntoId||!frameAssetInEpisode({id:projectId},asset))continue;
      for(const revision of (asset.revisions||[]).filter(item=>item.imagePath).sort((a,b)=>b.number-a.number)){
        const name=asset.name+' · V'+revision.number;
        const entry={key:JSON.stringify([asset.id,revision.id]),name,path:revision.imagePath,reference:{assetId:asset.id,revisionId:revision.id}};
        const button=document.createElement('button'),caption=document.createElement('span');
        button.type='button';button.className='tile-edit-reference-option';caption.textContent=name;
        button.title=[asset.purpose==='atmosphere'?'氛围图':types[asset.kind],name].filter(Boolean).join(' · ');
        button.setAttribute('aria-label',name);button.setAttribute('aria-pressed',String(selected.has(entry.key)));
        button.onclick=()=>{
          if(locked)return;
          note.textContent='';
          if(selected.has(entry.key))remove(selected.get(entry.key));else if(add(entry))render();
        };
        button.append(thumbnail(entry),caption);catalog.append(button);buttons.set(entry.key,button);
      }
    }
    if(!buttons.size)catalog.textContent='暂无已生成的资产图片';
  }
  picker.onclick=()=>{
    if(!catalog.hasChildNodes())buildCatalog();
    catalog.hidden=!catalog.hidden;
    picker.setAttribute('aria-expanded',String(!catalog.hidden));
  };
  upload.onclick=()=>input.click();
  function receive(files){
    if(locked||disposed)return;
    const issues=[];
    for(const file of files){
      if(!/\.(png|jpe?g|webp)$/i.test(file.name)||!file.size||file.size>40*1024*1024){
        issues.push(file.name+'：请选择 40 MB 以内的 PNG、JPEG 或 WebP 图片');continue;
      }
      let path;
      try{path=window.studio.pathForFile(file);}catch{}
      if(!path){issues.push(file.name+'：请从本机文件夹选择或拖入');continue;}
      if(selected.has(path))continue;
      const entry={key:path,name:file.name,path,reference:{path},loading:true};
      if(!add(entry)){issues.push('最多可再添加 '+limit+' 张参考图');break;}
      entry.url=URL.createObjectURL(file);
      const preview=new Image();preview.src=entry.url;
      void preview.decode().then(()=>{
        if(disposed||selected.get(path)!==entry)return;
        entry.loading=false;onChange();
      }).catch(()=>{
        if(disposed||selected.get(path)!==entry)return;
        remove(entry);note.textContent=file.name+'：无法读取这张图片';
      });
    }
    note.textContent=issues.join('；');render();
  }
  input.onchange=()=>{receive([...input.files]);input.value='';};
  dropFiles(dialog,'松开添加参考图',receive,()=>!locked,selection);
  function setLocked(value){
    if(locked===value)return;
    locked=value;section.inert=value;
    for(const button of selection.querySelectorAll('button'))button.disabled=value;
  }
  function dispose(){
    disposed=true;
    for(const entry of selected.values())if(entry.url)URL.revokeObjectURL(entry.url);
    selected.clear();
  }
  return {section,render,setLocked,dispose,pending:()=>[...selected.values()].some(entry=>entry.loading),references:()=>Array.from(selected.values(),entry=>entry.reference)};
}
