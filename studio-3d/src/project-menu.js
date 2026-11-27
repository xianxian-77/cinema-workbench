import {textDraft,rememberFields} from './text-draft.js';
import {openWorkspace} from './native-workspace.js';
import {nativeMode,activeProjectId,listProjects} from './production-link.js';
import {openStore,stored} from './studio-data.js';
import {mountSessionTasks} from './task-indicator.js';
import {revealEditor} from './editor-motion.js';

function el(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n}
function button(title,handler){const b=el('button',title);b.type='button';b.onclick=handler;return b}
function finished(tx){return new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)})}
async function collection(db,kind){
  const tx=db.transaction('studio'),req=tx.objectStore('studio').getAll(IDBKeyRange.bound([kind,''],[kind,'\uffff']));await finished(tx);return req.result;
}
const symbols={
  '返回主页':'M3 11 12 3l9 8M5.5 10v10h5v-6h3v6h5V10',
  '任务中心':'M19 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h9 M8 11l3 3 10-10',
  '对话助手':'M3 4h18v13H10l-6 4v-4H3z M7 9h2m2 0h2m2 0h2',
  '风格资产':'M3 7V5h7l2 2h9v13H3z M3 10h18',
  '图片资产库':'M5 3h16v15H5z M3 7H1v14h16v-2 M8 16l4-5 3 3 2-2 3 4 M16 8h1',
  '团队资料库':'M4 6c0-4 16-4 16 0s-16 4-16 0z M4 6v12c0 4 16 4 16 0V6 M4 12c0 4 16 4 16 0',
  '设置':'M4 6h4m4 0h8M4 12h10m4 0h2M4 18h2m4 0h10 M8 4v4h4V4z M14 10v4h4v-4z M6 16v4h4v-4z',
  '项目':'M2 7h8l2 2h10l-3 11H3z M3 7V4h7l2 2h8v3',
  '导航':'M3 4h18v16H3z M15 4v16 M8 9l3 3-3 3',
  '关闭':'m6 6 12 12 M18 6 6 18'
};
function navIcon(name){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),path=document.createElementNS(svg.namespaceURI,'path');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');path.setAttribute('d',symbols[name]);svg.append(path);return svg;
}
export function projectMenu(home,quiet,setQuiet,selectProject,enterWorkspaceProject){
  const nav=document.getElementById('project-nav'),trigger=document.getElementById('nav-handle'),edge=trigger.parentElement;
  const d=el('dialog',null,'script-window project-window');
  d.setAttribute('aria-labelledby','project-title');
  d.innerHTML='<div class="script-head"><h2 id="project-title"></h2><button class="exit" aria-label="关闭项目面板">×</button></div><div class="script-content"></div><p class="script-status" role="status"></p>';
  const content=d.querySelector('.script-content'),status=d.querySelector('.script-status');
  document.body.append(d);let db,version=0,urls=[],busy=false;
  const ready=()=>openStore().then(conn=>db=conn).catch(()=>null);
  function release(){urls.forEach(url=>URL.revokeObjectURL(url));urls=[]}
  let leaveTimer,skipFocus=false,pinned=false;
  function toggle(open,keyboard=false){
    clearTimeout(leaveTimer);
    if(!open)pinned=false;
    nav.hidden=!open;edge.dataset.open=String(open);
    trigger.setAttribute('aria-expanded',String(open));
    trigger.setAttribute('aria-label',pinned?'收起导航':open?'固定导航':'打开导航');
    trigger.title=trigger.getAttribute('aria-label');
    edge.dataset.pinned=String(pinned);
    if(open){
      if(!recentLoaded&&!readingRecent){
        readingRecent=true;
        listProjects().then(projects=>{if(!recentLoaded)renderRecent(projects)}).catch(()=>{
          if(!recentLoaded)recentLinks.textContent='暂时无法读取项目';
        }).finally(()=>{readingRecent=false});
      }
      const homeLink=nav.querySelector('[data-home]');
      if(document.body.classList.contains('at-archive'))homeLink.setAttribute('aria-current','page');
      else homeLink.removeAttribute('aria-current');
      if(keyboard)homeLink.focus();
    }
  }
  trigger.onclick=e=>{
    if(pinned){toggle(false);return}
    pinned=true;toggle(true,e.detail===0);
  };
  edge.onpointerenter=e=>{if(e.pointerType==='mouse')toggle(true)};
  edge.onpointerleave=e=>{
    if(e.pointerType==='mouse'&&!pinned&&!edge.querySelector(':focus-visible')){
      clearTimeout(leaveTimer);leaveTimer=setTimeout(()=>toggle(false),1000);
    }
  };
  edge.onfocusin=()=>{if(!skipFocus)toggle(true)};
  edge.onfocusout=e=>{if(!edge.contains(e.relatedTarget)&&!pinned&&!edge.matches(':hover'))toggle(false)};
  document.addEventListener('pointerdown',e=>{if(!edge.contains(e.target))toggle(false)});
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!nav.hidden){
      e.preventDefault();e.stopImmediatePropagation();skipFocus=true;trigger.focus();skipFocus=false;toggle(false);
    }
  },true);
  function link(group,title,fn){
    const b=button('',()=>{toggle(false);fn()});b.setAttribute('aria-label',title);b.title=title;
    if(symbols[title])b.append(navIcon(title));b.append(el('span',title));group.append(b);return b;
  }
  const primary=el('div'),secondary=el('div');
  trigger.replaceChildren(navIcon('导航'));
  const head=el('header'),dismiss=button('',()=>{skipFocus=true;trigger.focus();skipFocus=false;toggle(false)});
  dismiss.setAttribute('aria-label','收起导航');dismiss.append(navIcon('关闭'));head.append(el('strong','工作区'),dismiss);
  primary.className=secondary.className='drawer-tools';primary.setAttribute('role','group');primary.setAttribute('aria-label','主要导航');secondary.setAttribute('role','group');secondary.setAttribute('aria-label','资料与设置');
  const recent=el('section',null,'drawer-recent'),recentLinks=el('div');recent.append(el('h3','往期项目'),recentLinks);
  let recentLoaded=false,readingRecent=false;
  nav.append(head,primary,recent,secondary);
  function renderRecent(projects){
    recentLoaded=true;recentLinks.replaceChildren();recent.hidden=!projects.length;
    const preferred=activeProjectId()||sessionStorage.getItem('ink-production-project');
    for(const row of [...projects].sort((a,b)=>Number(b.id===preferred)-Number(a.id===preferred)).slice(0,5)){
      const b=button('',()=>{toggle(false);selectProject(row.id)});
      b.dataset.project=row.id;b.append(navIcon('项目'),el('span',row.title));b.title=row.title+' · '+(row.episodeTitle||'');recentLinks.append(b);
    }
  }
  window.addEventListener('studio:project-list',e=>renderRecent(e.detail));
  link(primary,'返回主页',home).dataset.home='';
  document.getElementById('home-menu').onclick=home;
  link(primary,'任务中心',()=>open('任务中心'));
  if(nativeMode){primary.dataset.assistantTool='';link(primary,'对话助手',()=>open('对话助手'))}
  const tools=nativeMode?['风格资产','图片资产库','团队资料库','设置']:['风格资产','团队资料库','设置'];
  if(nativeMode)secondary.dataset.libraryTool='';
  for(const title of tools)link(secondary,title,()=>open(title));
  d.querySelector('.exit').onclick=()=>{if(!busy)d.close()};d.oncancel=e=>{if(busy)e.preventDefault()};
  let unsubscribeTasks;
  d.onclose=()=>{version++;unsubscribeTasks?.();release();trigger.focus()};
  window.addEventListener('studio:open-task-center',event=>open('任务中心',event.detail));
  async function open(title,attention){
    const token=++version;
    if(nativeMode){
      try{await openWorkspace(title,{trigger,quiet,setQuiet,home,enterWorkspaceProject,attention,current:()=>token===version});return}
      catch(error){if(token!==version)return;content.replaceChildren();d.querySelector('h2').textContent=title;status.textContent=error.message;d.showModal();return}
    }
    release();content.replaceChildren();status.textContent='';d.querySelector('h2').textContent=title==='风格研究'?'新建风格资产':title;
    if(!d.open){const rect=trigger.getBoundingClientRect();revealEditor(d,rect.x+rect.width/2,rect.y+rect.height/2);d.querySelector('.exit').focus()}
    const module=el('section',null,'workspace-module');content.append(module);
    if(title==='任务中心'){
      unsubscribeTasks=mountSessionTasks(module,row=>{d.close();window.dispatchEvent(new CustomEvent('studio:open-task',{detail:row}))},{expand:!!attention});return;
    }
    if(title==='设置'){
      module.append(el('h3','镜头运动'));const label=el('label'),input=el('input');input.type='checkbox';input.checked=quiet();input.onchange=()=>setQuiet(input.checked);
      label.className='quiet-option';label.append(input,'减少场景动态');module.append(label);
      const service=el('section',null,'workspace-module');content.append(service);service.append(el('h3','制作服务'));
      service.append(el('p','本地预演 · 从「启动桌面制片楼.command」连接你的 API。'));return;
    }
    await ready();if(token!==version)return;
    if(!db){status.textContent='当前浏览器无法读取本地项目。';return}
    try{
      if(title==='风格研究'){
        module.append(button('返回风格资产',()=>open('风格资产')));
        const form=el('form'),name=el('input'),notes=el('textarea');name.required=true;notes.required=true;name.maxLength=120;notes.rows=6;
        for(const [text,input] of [['研究主题',name],['画面、色彩与运镜笔记',notes]]){const label=el('label',text);label.append(input);form.append(label)}
        const draft=textDraft('local-style-research');rememberFields(form,draft,{name,notes});
        const save=el('button','保存到风格资产');save.type='submit';form.append(save);module.append(form);
        form.onsubmit=async e=>{e.preventDefault();if(busy||!name.value.trim()||!notes.value.trim())return;busy=true;save.disabled=true;
          try{const id=crypto.randomUUID();await stored(db,true,{name:name.value.trim(),notes:notes.value.trim(),time:Date.now()},['style-study',id]);draft.clear();await open('风格资产')}
          catch{status.textContent='保存失败，请检查本机存储。'}finally{busy=false;save.disabled=false}};
      }else if(title==='风格资产'){
        const studies=await collection(db,'style-study');if(token!==version)return;
        if(!studies.length)module.append(el('p','暂无风格笔记。'));
        studies.sort((a,b)=>b.time-a.time).forEach(study=>{const card=el('article');card.append(el('h3',study.name),el('p',study.notes));module.append(card)});
        module.append(button('新建风格资产',()=>open('风格研究')));
      }else if(title==='团队资料库'){
        const files=await collection(db,'workspace-file');if(token!==version)return;
        module.append(el('h3','本机项目资料'));
        const pick=el('input');pick.type='file';pick.multiple=true;pick.hidden=true;module.append(button('导入资料',()=>pick.click()),pick);
        pick.onchange=async()=>{if(!pick.files.length||busy)return;busy=true;d.inert=true;
          try{const tx=db.transaction('studio','readwrite');for(const file of pick.files)tx.objectStore('studio').put(file,['workspace-file',crypto.randomUUID()]);await finished(tx);await open(title)}
          catch{status.textContent='导入失败，请检查本机存储。'}finally{busy=false;d.inert=false}};
        for(const file of files){const url=URL.createObjectURL(file),a=el('a',file.name);urls.push(url);a.download=file.name;a.href=url;module.append(a)}
      }
    }catch{status.textContent='无法读取本机项目记录。'}
  }
  return {openTasks:()=>open('任务中心'),get visible(){return d.open||!nav.hidden}};
}
