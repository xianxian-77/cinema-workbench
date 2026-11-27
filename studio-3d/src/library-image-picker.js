import {libraryAssetLocator,libraryCategories} from '../../src/shared/library-assets';
import {libraryCategoryFolders} from '../../src/shared/library-catalog-view';
import {invoke} from './production-link.js';

function element(tag,text,className){
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  if(className)node.className=className;
  return node;
}
function button(label,action,cls){
  const node=element('button',label,cls);node.type='button';node.onclick=action;return node;
}

export function chooseAssetImage(projectId,preferredCategory,{libraryOnly=false}={}){
  const dialog=element('dialog',null,'production-picker library-image-picker');
  const caption=libraryOnly?'从资料库调取':'导入图片';
  dialog.setAttribute('aria-label',caption);
  const header=element('header'),title=element('strong',caption),close=button('×',()=>dialog.close(),'exit');
  close.setAttribute('aria-label','关闭图片导入');
  header.append(title,close);
  const area=element('div',null,'library-picker-body'),status=element('p');
  status.setAttribute('role','status');
  dialog.append(header,area,status);
  const preferred={character:'角色',scene:'场景',prop:'道具',atmosphere:'氛围图'}[preferredCategory]||preferredCategory;
  let value,catalog,category=libraryCategories.includes(preferred)?preferred:'角色',subject='',query='';
  function finish(selection){value=selection;dialog.close()}
  function chooseSource(){
    area.replaceChildren(
      button('从资料库调取',openLibrary,'library-source-option library-source-archive'),
      button('导入本地图片',()=>finish({source:'file'}),'library-source-option library-source-local')
    );
    status.textContent='';
  }
  async function openLibrary(){
    area.replaceChildren();status.textContent='正在读取资料库…';
    try{
      const snapshot=await invoke('storage.assetCatalog',{projectId}).catch(async()=>{
        const entries=await invoke('storage.assetList',{});
        return {entries,folders:[],projects:[...new Map(entries.map(entry=>[entry.projectId,entry.projectName]))].map(([id,name])=>({id,name}))};
      });
      if(!dialog.open)return;
      catalog=snapshot;
      subject='';query='';
      status.textContent='';render();
    }catch(error){if(dialog.open){
      if(libraryOnly)area.append(button('重试',openLibrary));else chooseSource();
      status.textContent=error.message;
    }}
  }
  function render(){
    const toolbar=element('div',null,'library-picker-path');
    const categories=element('nav',null,'library-picker-path');
    categories.setAttribute('aria-label','资产分类');
    if(!libraryOnly)toolbar.append(button('← 来源',chooseSource));
    toolbar.append(categories);
    for(const item of libraryCategories){
      const tab=button(item,()=>{category=item;subject='';query='';render()});
      tab.setAttribute('aria-pressed',String(item===category));categories.append(tab);
    }
    const folders=libraryCategoryFolders(catalog,category);
    const selected=folders.find(folder=>folder.key===subject);
    const grid=element('div',null,'library-picker-grid');
    area.replaceChildren(toolbar);
    if(selected){
      const name=element('div',null,'library-picker-path');
      name.append(button('← 返回目录',()=>{subject='';query='';render()}),element('strong',selected.name));area.append(name);
    }
    const search=element('input',null,'library-picker-search');
    search.type='search';search.placeholder='搜索文件夹和图片';search.value=query;search.setAttribute('aria-label',search.placeholder);
    area.append(search,grid);
    function renderGrid(){
      grid.replaceChildren();
      const text=query.trim().toLocaleLowerCase();
      const matches=name=>name.toLocaleLowerCase().includes(text);
      if(!selected){
        for(const folder of folders.filter(item=>matches(item.name)||item.images.some(image=>matches(image.label)))){
          const label=folder.name+' · '+folder.images.length+' 张';
          grid.append(button(label,()=>{subject=folder.key;render()},'library-picker-folder'));
        }
      }
      const pictures=selected?selected.images.filter(image=>matches(selected.name)||matches(image.label)):
        text?folders.flatMap(folder=>folder.images.filter(image=>matches(image.label))):[];
      for(const {entry,label} of pictures){
        const pick=button('',()=>finish({source:'library',entry:libraryAssetLocator(entry),label}),'library-image-choice');
        const image=element('img'),caption=element('span',label);image.alt='';pick.append(image,caption);
        void invoke('storage.assetThumbnail',libraryAssetLocator(entry)).then(url=>{if(pick.isConnected)image.src=url}).catch(()=>{image.hidden=true});
        grid.append(pick);
      }
      if(!grid.children.length)grid.append(element('p',text?'没有匹配的图片或文件夹':'暂无可调取的图片'));
    }
    search.oninput=()=>{query=search.value;renderGrid()};
    renderGrid();
  }
  return new Promise(resolve=>{
    dialog.onclose=()=>{dialog.remove();resolve(value)};
    document.body.append(dialog);dialog.showModal();
    if(libraryOnly)void openLibrary();else chooseSource();
  });
}

export function libraryUploadButton(button,caption,target,report){
  const names={available:'上传到资料库',queued:'待上传',classifying:'归档中',failed:'重试上传'};
  const saved=element('span','✓ 已储存','library-saved');
  saved.setAttribute('role','status');
  saved.hidden=true;
  button.after(saved);
  let submitting=false,status;
  function paint(state){
    status=state;
    const stored=state==='waiting'||state==='completed';
    saved.hidden=!stored;
    saved.title=state==='waiting'?'已储存到本机，连接资料库后自动同步':'已储存到团队资料库';
    button.hidden=stored;
    caption.textContent=names[state]||names.available;
    button.disabled=submitting||!['available','failed'].includes(state);
    button.setAttribute('aria-busy',String(submitting||state==='queued'||state==='classifying'));
    if(button.disabled&&state!=='available'&&state!=='completed')setTimeout(read,3500);
  }
  async function read(){
    if(!button.isConnected||submitting)return;
    try{const state=await invoke('storage.assetUploadState',target);if(button.isConnected&&!submitting)paint(state)}
    catch{if(button.isConnected&&!submitting)paint(status||'available')}
  }
  button.disabled=true;button.hidden=true;
  button.onclick=async()=>{
    if(submitting||button.disabled)return;
    submitting=true;button.disabled=true;button.setAttribute('aria-busy','true');caption.textContent='提交中';
    try{const job=await invoke('storage.assetUpload',target);submitting=false;if(button.isConnected)paint(job.status)}
    catch(error){submitting=false;if(button.isConnected){paint('failed');report(error.message)}}
  };
  queueMicrotask(read);
}
