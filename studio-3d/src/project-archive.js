import {listProjects,createProject,desktopCall,nativeMode,invoke} from './production-link.js';

import {archivePaper} from './archive-paper.js';
import {transferPaper,unfoldProject} from './archive-motion.js';
import {archiveTrash} from './archive-trash.js';

export function projectArchive(root,onEnter){
  root.innerHTML=`
    <div class="archive-shell">
      <h1 id="archive-title" class="visually-hidden">项目菜单</h1>
      <div class="archive-desk" data-view="shelf">
        <div class="archive-stage">
          <section class="archive-folder" aria-label="档案柜" data-lid="closed"><div class="rack-stage"><div class="rack-body">
            <div class="cab-rear"></div><div class="cab-top"></div><div class="cab-side cab-left"></div><div class="cab-side cab-right"></div>
          </div></div></section>
          <div class="archive-page-slot"></div>
        </div>
        <button type="button" class="document-rest" aria-label="新建文档"></button>
        <button type="button" class="desk-bin" aria-label="打开回收站" title="回收站" aria-haspopup="dialog" aria-expanded="false"><span class="bin-model" aria-hidden="true"><i class="basket-mouth"></i></span></button>
        <nav class="archive-index" aria-label="项目导航">
          <header><h2>往期项目</h2><button class="new-project" type="button" aria-label="＋ 创建项目" title="创建项目">＋</button></header>
          <div class="archive-rows"></div><div class="archive-pages"></div>
          <form class="file-create-form" hidden><label>项目名称<input name="title" maxlength="120" required autocomplete="off"></label><p role="status"></p><footer><button type="button">返回</button><button class="archive-create" type="submit">创建并进入</button></footer></form>
          <p class="archive-status" role="status"></p>
        </nav>
      </div>
    </div>`;
  const $=s=>root.querySelector(s);
  const desk=$('.archive-desk'),folder=$('.archive-folder'),pageSlot=$('.archive-page-slot');
  const rows=$('.archive-rows'),status=$('.archive-status');
  const dividers=[];
  for(let level=0;level<2;level++){
    const drawer=document.createElement('div');
    drawer.className='rack-drawer '+(level?'lower-drawer':'upper-drawer');
    drawer.innerHTML='<div class="drawer-bed"></div><div class="drawer-side drawer-left"></div><div class="drawer-side drawer-middle"></div><div class="drawer-side drawer-right"></div><div class="drawer-front"></div>';
    for(let lane=0;lane<2;lane++){
      const pack=[];
      for(let depth=0;depth<10;depth++){
        const file=document.createElement('div');
        file.className='file-divider';
        file.style.setProperty('--lane',lane);
        file.style.setProperty('--file-depth',String(-.94+depth*.09));
        drawer.append(file);pack.push(file);
      }
      dividers.push(pack);
    }
    $('.rack-body').append(drawer);
  }
  const fileDocument=archivePaper(desk);
  const projectFiles=[dividers[0][6],dividers[1][4],dividers[2][6],dividers[3][5],dividers[0][3]];
  const assignedSlots=new Map();
  const slotKey=id=>'ink-file-slot:'+id;
  function allocateSlots(visible,preferred){
    assignedSlots.clear();
    const ordered=[...visible].sort((a,b)=>Number(b.id===preferred)-Number(a.id===preferred));
    const free=new Set(projectFiles.keys());
    for(const p of ordered){
      const known=localStorage.getItem(slotKey(p.id));
      if(known===null||!free.has(Number(known)))continue;
      assignedSlots.set(p.id,Number(known));free.delete(Number(known));
    }
    for(const p of visible){
      if(!assignedSlots.has(p.id)){
        const index=free.values().next().value;assignedSlots.set(p.id,index);free.delete(index);
      }
      localStorage.setItem(slotKey(p.id),String(assignedSlots.get(p.id)));
    }
  }
  const removeButton=archiveTrash(root,id=>show(id||selected?.id),async(id,restore)=>{
    if(reduced.matches||folder.dataset.quiet==='true')return;
    const project=list.find(item=>item.id===id);
    if(!project)return;
    if(desk.dataset.view!=='shelf')await present('shelf',project);
    const file=projectFiles[assignedSlots.get(id)];
    if(file)await transferPaper(file,$('.basket-mouth'),restore);
  });
  const slot=document.createElement('div'),flap=document.createElement('div'),sheet=document.createElement('article');
  slot.className='file-slot';flap.className='file-flap';sheet.className='file-sheet';sheet.id='archive-project-sheet';
  sheet.innerHTML=`<header class="file-titlebar"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 1h8l4 4v10H2zm2 2v10h8V6H9V3zm1 5h6v1H5zm0 2h5v1H5z" fill-rule="evenodd"/></svg><h2></h2><button type="button" class="file-return" aria-label="收起项目档案" title="收起项目档案">×</button></header>
    <div class="file-summary"></div>
    <div class="file-cover"><div class="cover-empty"><svg viewBox="0 0 32 24" aria-hidden="true"><path d="M1 1h30v22H1zm2 2v18h26V3zm2 14 6-7 5 5 4-4 7 7v1H5zm15-12h4v4h-4z" fill-rule="evenodd"/></svg><span>暂无封面</span></div><img alt="" hidden></div>
    <footer class="file-footer"><button type="button" class="archive-enter">继续项目 <span aria-hidden="true">↗</span></button></footer>`;
  const pick=document.createElement('button');
  pick.type='button';pick.className='file-pick';pick.hidden=true;pick.setAttribute('aria-controls',sheet.id);
  pick.innerHTML='<svg class="file-hand" viewBox="0 0 24 28" aria-hidden="true"><path d="M4 0h4v2h2v7h2V7h4v2h3v2h3v2h2v8h-2v3h-2v4H9v-3H7v-3H5v-3H3v-3H1v-4h2v-1h2V2H4z" fill="#fff" stroke="#fff" stroke-width="2"/><path d="M5 1h3v2H5zm-2 2h2v10h2v3H5v-2H3v-2H1v5h2v2h2v3h2v3h2v2h11v-4h2v-3h1v-7h-2v7h-1v3h-2v2h-7v-2H9v-2H7v-3H5v-2H3v-2h2V3zm5 0h2v7h2V8h4v2h3v2h3v2h-4v-2h-3v3h-2v-5h-3v4H8z" fill="#000"/></svg>';
  slot.append(sheet,flap,pick);projectFiles[0].append(slot);
  const img=sheet.querySelector('img'),summary=sheet.querySelector('.file-summary');
  const form=$('.file-create-form'),input=form.elements.title,formError=form.querySelector('[role=status]');
  const createSubmit=form.querySelector('[type=submit]'),createBack=form.querySelector('[type=button]');
  const titleKey='ink-archive-new-project-title';
  input.oninput=()=>localStorage.setItem(titleKey,input.value);
  const reduced=matchMedia('(prefers-reduced-motion: reduce)'),pageSize=5;
  let list=[],selected=null,page=0,loadId=0,imageId=0,sequence=0,busy=false,opener=null;
  const motion=new Set();
  function button(name,fn){
    const b=document.createElement('button');b.type='button';b.textContent=name;b.onclick=fn;return b;
  }
  function coverProject(project){
    const reload=selected!==project;
    selected=project;
    const title=project?.title||'项目档案';
    sheet.setAttribute('aria-label',title);sheet.querySelector('h2').textContent=title;
    pick.setAttribute('aria-label','打开档案：'+title);
    const idx=assignedSlots.get(project?.id);
    const picked=projectFiles[idx]||projectFiles[0];
    folder.querySelector('.file-divider.picked')?.classList.remove('picked');
    folder.querySelector('.rack-drawer.active')?.classList.remove('active');
    picked.classList.add('picked');picked.parentElement.classList.add('active');picked.append(slot);
    if(!reload)return;
    summary.replaceChildren();
    for(const [key,value] of [['分集',project?.episodeTitle]]){
      if(value==null||value==='')continue;
      const item=document.createElement('span'),label=document.createElement('small'),number=document.createElement('strong');
      label.textContent=key;number.textContent=typeof value==='number'?String(value).padStart(2,'0'):value;
      item.append(label,number);summary.append(item);
    }
    const turn=++imageId;img.hidden=true;img.removeAttribute('src');
    const candidates=nativeMode?[...new Set([...(project?.storyboardPaths||[]),...(project?.coverPaths||[])])]:project?.id==='legacy'?['images/lighthouse.jpg']:[];
    async function loadCover(){
      for(const path of candidates){
        try{
          const url=nativeMode?await desktopCall('production.asset',{projectId:project.id,path}):path;
          if(turn!==imageId)return;
          const next=new Image();next.src=url;await next.decode();
          if(turn!==imageId)return;
          img.src=url;img.alt=title+' · 项目封面';img.hidden=false;return;
        }catch{if(turn!==imageId)return}
      }
    }
    loadCover();
  }
  function mark(){
    const view=desk.dataset.view,reading=view==='project',ready=view==='ready';
    for(const b of rows.querySelectorAll('[data-id]')){
      if(!b.dataset.id)continue;
      const current=selected?.id===b.dataset.id;
      b.setAttribute('aria-pressed',String((reading||ready)&&current));
      b.setAttribute('aria-expanded',String(reading&&current));
    }
    pick.hidden=!ready;sheet.inert=!reading;form.hidden=view!=='create';
  }
  function stopMotion(){for(const a of motion)a.cancel();motion.clear();return ++sequence}
  function animate(el,keyframes,duration){
    const a=el.animate(keyframes,{duration,easing:'cubic-bezier(.24,.72,.25,1)'});
    motion.add(a);return a.finished.catch(()=>{}).finally(()=>motion.delete(a));
  }
  // Animate the same sheet between its slot in the folder and its full-size page.
  function move(el,from,tilt=0){
    const to=el.getBoundingClientRect();
    if(!from.width||!to.width||!from.height||!to.height)return;
    const x=from.left-to.left,y=from.top-to.top,sx=from.width/to.width,sy=from.height/to.height;
    if(Math.abs(x)+Math.abs(y)<1&&Math.abs(sx-1)+Math.abs(sy-1)<.015)return;
    return animate(el,[
      {transform:'translate('+x+'px,'+y+'px) scale('+sx+','+sy+') perspective(900px) rotateY('+tilt+'deg)'},
      {transform:'none'}
    ],490);
  }
  async function present(view,project,trigger){
    if(busy)return;
    delete desk.dataset.filing;
    const previous=desk.dataset.view;
    if(view===previous&&project===selected){
      if(view==='ready')pick.focus({preventScroll:true});
      return;
    }
    const reading=view==='project',wasReading=previous==='project';
    const sheetRect=sheet.getBoundingClientRect(),rackRect=folder.getBoundingClientRect();
    const token=stopMotion();
    if(trigger)opener=trigger;
    status.textContent='';
    coverProject(project);desk.dataset.view=view;
    folder.dataset.lid=(reading||view==='ready')?'open':'closed';
    folder.dataset.motion=reading?'opening':view==='ready'?'pulled':'closed';
    if(reading)pageSlot.append(sheet);else slot.prepend(sheet);
    mark();
    if(view==='ready')pick.focus({preventScroll:true});
    if(view==='create')input.focus({preventScroll:true});
    if(!reduced.matches&&folder.dataset.quiet!=='true'&&(reading||wasReading)){
      await Promise.all([move(folder,rackRect),move(sheet,sheetRect,reading?-12:8)]);
      if(token!==sequence)return;
    }
    if(reading){folder.dataset.motion='open';sheet.querySelector('.archive-enter').focus({preventScroll:true})}
    if(view==='shelf'&&opener?.isConnected)opener.focus({preventScroll:true});
  }
  const collapse=()=>present('shelf',selected);
  pick.onclick=()=>{if(desk.dataset.view==='ready')present('project',selected)};
  sheet.querySelector('.file-return').onclick=collapse;
  root.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&desk.dataset.view!=='shelf'&&!busy){e.preventDefault();collapse()}
  });
  async function enter(id){
    if(busy||!id)return;busy=true;status.replaceChildren();
    const resume=()=>desk.dataset.view==='project'&&!reduced.matches&&folder.dataset.quiet!=='true'?unfoldProject(sheet,()=>onEnter(id)):onEnter(id);
    desk.inert=true;
    try{await resume()}catch(e){
      status.textContent=e.message;
      if(e.legacyId===id)status.append(button('启用六工位并进入',async()=>{
        if(busy)return;busy=true;
        try{await invoke('frame.enable',{projectId:id});await resume()}catch(err){status.textContent=err.message}finally{busy=false}
      }));
    }finally{busy=false;desk.inert=false}
  }
  function draw(preferred){
    stopMotion();delete desk.dataset.filing;desk.dataset.view='shelf';slot.prepend(sheet);folder.dataset.lid='closed';folder.dataset.motion='closed';
    rows.replaceChildren();$('.archive-pages').replaceChildren();
    const visible=list.slice(page*pageSize,(page+1)*pageSize);
    allocateSlots(visible,preferred);
    for(const p of visible){
      const choose=e=>present('ready',p,e.currentTarget);
      const row=button('',choose);row.dataset.id=p.id;row.title=p.title;row.setAttribute('aria-controls',sheet.id);
      const glyph=document.createElementNS('http://www.w3.org/2000/svg','svg');
      glyph.setAttribute('viewBox','0 0 24 18');glyph.setAttribute('aria-hidden','true');glyph.classList.add('project-glyph');
      glyph.innerHTML='<path fill-rule="evenodd" d="M1 2h8v1h2v1h11v2h2v2h-1v7h-1v2H1zm2 2v10h1V7h1V6h15V5H10V4zm3 4-1 7h15l1-7z"/>';
      const name=document.createElement('strong');name.textContent=p.title;row.append(glyph,name);
      const tile=document.createElement('div');tile.className='archive-tile';
      const owner=list.find(project=>project.id===p.parentProjectId)||p;
      tile.append(row,removeButton(owner,message=>{status.textContent=message},p.id));rows.append(tile);
    }
    if(!list.length)rows.textContent='暂无项目';
    if(list.length>pageSize){
      const change=n=>{page+=n;draw()};
      const prev=button('←',()=>change(-1)),next=button('→',()=>change(1));
      prev.setAttribute('aria-label','上一页项目');next.setAttribute('aria-label','下一页项目');
      prev.disabled=page===0;next.disabled=(page+1)*pageSize>=list.length;
      $('.archive-pages').append(prev,document.createTextNode((page+1)+' / '+Math.ceil(list.length/pageSize)),next);
    }
    coverProject(visible.find(p=>p.id===preferred)||visible[0]||null);mark();opener=null;
  }
  sheet.querySelector('.archive-enter').onclick=()=>{if(selected)enter(selected.id)};
  async function newDocument(e){
    if(busy||['filing','create'].includes(desk.dataset.view))return;
    const trigger=e.currentTarget;
    if(desk.dataset.view==='project')await collapse();
    const token=stopMotion();opener=trigger;input.value=localStorage.getItem(titleKey)||'';formError.textContent='';status.textContent='';
    desk.dataset.view='filing';desk.dataset.filing='open';folder.dataset.lid='closed';mark();
    const current=()=>sequence===token&&desk.dataset.view==='filing';
    try{
      await fileDocument(reduced.matches||folder.dataset.quiet==='true',animate,current);
      if(current())await present('create',selected,trigger);
    }finally{if(current())collapse()}
  }
  $('.document-rest').onclick=newDocument;$('.new-project').onclick=newDocument;
  createBack.onclick=collapse;
  form.onsubmit=async e=>{
    e.preventDefault();const name=input.value.trim();if(busy||!name)return;
    busy=true;input.readOnly=true;createSubmit.disabled=createBack.disabled=true;
    createSubmit.setAttribute('aria-busy','true');formError.textContent='正在创建项目…';let created;
    try{
      created=await createProject(name);
      localStorage.removeItem(titleKey);
      formError.textContent='正在打开项目…';
      await onEnter(created.id);
      formError.textContent='';
    }
    catch(error){if(created){await show(created.id);status.textContent=error.message}else formError.textContent=error.message}
    finally{busy=false;input.readOnly=false;createSubmit.disabled=createBack.disabled=false;createSubmit.removeAttribute('aria-busy')}
  };
  async function show(preferred){
    const token=++loadId;status.textContent='';
    try{
      folder.dataset.quiet=String(localStorage.getItem('quiet-studio')==='true');
      const projects=await listProjects();if(token!==loadId)return;
      list=projects;window.dispatchEvent(new CustomEvent('studio:project-list',{detail:list}));
      page=Math.floor(Math.max(0,list.findIndex(p=>p.id===preferred))/pageSize);draw(preferred);return true;
    }catch(e){if(token===loadId)status.replaceChildren(document.createTextNode(e.message+' '),button('重试',()=>show(preferred)))}
  }
  async function select(id,{unfold=false,current=()=>true}={}){
    const i=list.findIndex(p=>p.id===id);
    if(i<0){if(unfold)status.textContent='找不到此项目档案。';return}
    if(page!==Math.floor(i/pageSize)){page=Math.floor(i/pageSize);draw(id)}
    const project=list[i],trigger=[...rows.querySelectorAll('[data-id]')].find(b=>b.dataset.id===id);
    if(!unfold)return present('ready',project,trigger);
    if(!reduced.matches&&folder.dataset.quiet!=='true'){
      // Paint the cabinet first so the drawer opens before the sheet unfolds.
      const token=sequence;
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      if(!current()||token!==sequence)return;
      await present('ready',project,trigger);
      const drawer=folder.querySelector('.rack-drawer.active'),pulled=sequence;
      await Promise.allSettled((drawer?.getAnimations()||[]).map(animation=>animation.finished));
      if(!current()||pulled!==sequence||desk.dataset.view!=='ready'||selected!==project)return;
    }
    if(current())await present('project',project,trigger);
  }
  return {show,select,motion(quiet){folder.dataset.quiet=String(quiet)}};
}
