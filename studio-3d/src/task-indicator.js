import {generationDock} from './generation-dock.js';
import {closePage} from './page-close.js';
import {navigateStation} from './station-link.js';
import {nativeMode,invoke,serviceMessage,activeProjectId,getProject} from './production-link.js';
import {readSchemeJob,savedSchemeActivity,schemeFailureDetails,schemeRecovery} from './scheme-generation.js';
import {promptProgress} from './scheme-progress.js';

const pending=new Set(['submitting','queued','running','pending']);
const needsAttention=new Set(['unknown','failed','interrupted']);
export const stateNames={submitting:'提交中',queued:'排队中',running:'生成中',pending:'生成中',unknown:'待核实',paused:'已暂停',failed:'失败',interrupted:'已中断',completed:'已完成',cancelled:'已取消'};
const mediaNames={image:'生成图片',video:'生成视频',export:'导出成片',program:'分镜制作方案'};
const mediaStations={image:'assets',video:'video',export:'edit',program:'prompts'};
const stationByTitle={'script-title':'script','board-title':'shots','assets-title':'assets','prompt-title':'prompts','video-title':'video','cut-title':'edit'};
const rows=new Map(),calls=new Map(),queryTimes=new Map();
const mediaArrivals=new Map();
function rememberArrival(key,unseen){
  mediaArrivals.set(key,unseen);
  if(mediaArrivals.size>180)mediaArrivals.delete(mediaArrivals.keys().next().value);
}
const arrivalKey=(projectId,kind,targetId,artifact)=>JSON.stringify([projectId,kind,targetId,artifact]);
export function takeMediaArrival(projectId,kind,targetId,artifact,arrived=false){
  if(!artifact)return arrived;
  const key=arrivalKey(projectId,kind,targetId,artifact);
  const unseen=mediaArrivals.get(key)??arrived;
  if(unseen)rememberArrival(key,false);
  return unseen;
}
const sameProgress=(a,b)=>a&&b&&a.stage===b.stage&&a.completed===b.completed&&a.total===b.total&&a.current===b.current&&a.unit===b.unit
  &&a.scene?.number===b.scene?.number&&a.scene?.completed===b.scene?.completed&&a.scene?.total===b.scene?.total;
export const hasRunningJobs=()=>[...rows.values()].some(row=>pending.has(row.status));
let update=()=>{},wake=()=>{};
const current=()=>activeProjectId()||'local';
const historyKey='ink-workspace-activity-v1';
try{for(const row of JSON.parse(localStorage.getItem(historyKey)||'[]')){
  if(row.scheme&&row.status==='failed'&&row.error==='方案生成未完成，可以继续生成。')row.error='旧记录未保存具体失败原因。';
  rows.set(row.projectId+'|'+row.id,row);
}}catch{}
function store(row,submitted){
  const id=row.projectId+'|'+row.id;
  const previous=rows.get(id);
  if(previous&&Object.keys(row).every(k=>row[k]===previous[k]||k==='progress'&&sameProgress(row.progress,previous.progress)))return false;
  rows.set(id,{...previous,...row});
  if(!row.kind&&!pending.has(row.status)){
    const history=[...rows.values()].filter(r=>!r.kind&&!pending.has(r.status)).sort((a,b)=>b.time-a.time).slice(0,200);
    try{localStorage.setItem(historyKey,JSON.stringify(history))}catch{}
  }
  const from=(previous||submitted)?.status;
  if(from!==row.status&&(pending.has(from)||needsAttention.has(from))){
    if(row.status==='completed'&&
      !(row.kind==='program'&&[...rows.values()].some(task=>task.projectId===row.projectId&&task.station==='prompts'&&!task.kind&&pending.has(task.status)))){
      if((row.kind==='image'||row.kind==='video')&&row.filePath){
        const key=arrivalKey(row.projectId,row.kind,row.targetId,row.kind==='image'?row.filePath:row.id);
        if(!mediaArrivals.has(key))rememberArrival(key,true);
      }
      window.dispatchEvent(new CustomEvent('studio:generation-completed',{detail:row}));
    }else if(needsAttention.has(row.status))window.dispatchEvent(new CustomEvent('studio:generation-attention',{detail:row}));
  }
  update();
  window.dispatchEvent(new Event('studio:task-list-changed'));
  return true;
}
// The review window replays the same dock and return-to-station interaction.
export function addTaskPreview(container,station,targetId,name){
  if(!nativeMode||new URLSearchParams(location.search).get('preview')!=='tasks')return;
  const projectId=current(),id='preview:'+station+':'+targetId,key=projectId+'|'+id;
  const label=station==='assets'?'演示图片生成':'演示视频生成';
  const button=document.createElement('button');
  button.type='button';button.title='本地演示 · 30 秒';button.dataset.taskPreview=key;button.dataset.generating='';
  function sync(node){
    const running=rows.get(key)?.status==='running';
    node.disabled=running;node.classList.toggle('is-generating',running);
    node.setAttribute('aria-busy',String(running));node.textContent=running?'演示中…':label;
  }
  button.onclick=()=>{
    if(rows.get(key)?.status==='running')return;
    const row={id,projectId,station,targetId,title:name+' · '+label,status:'running',time:Date.now()};
    store(row);sync(button);window.dispatchEvent(new CustomEvent('studio:job-started',{detail:row}));
    setTimeout(()=>{
      store({...row,status:'completed'});
      for(const node of document.querySelectorAll('[data-task-preview]'))if(node.dataset.taskPreview===key)sync(node);
    },30000);
  };
  sync(button);container.prepend(button);
}
// Preserve both the service result and its error at the original button.
export function trackJob({station,title,key,projectId,targetId,scheme=false,presentation},action){
  projectId=projectId||current();
  const unique=key==null?null:JSON.stringify([projectId,station,key]);
  if(unique&&calls.has(unique))return calls.get(unique);
  const chain=scheme&&nativeMode?readSchemeJob(projectId):null;
  const recoveredKey=projectId+'|'+(chain?.takeId||chain?.id);
  const recovered=chain&&rows.get(recoveredKey);
  const resume=!!(recovered?.scheme&&pending.has(recovered.status));
  if(resume)rows.delete(recoveredKey);
  const id=crypto.randomUUID(),record={projectId,station,title,id,targetId,presentation,time:Date.now(),status:nativeMode?'submitting':'running',
    ...(scheme?{scheme:true,progress:{stage:'planning',completed:0}}:{}),
    ...(resume?{backendId:recovered.backendId,status:recovered.status,progress:recovered.progress}:{})};
  store(record);
  window.dispatchEvent(new CustomEvent('studio:job-started',{detail:record}));
  function reportProgress(progress,backendId){
    const removed=backendId&&rows.delete(projectId+'|'+backendId);
    if(!removed&&record.backendId===backendId&&sameProgress(record.progress,progress)&&record.status==='running')return;
    record.status='running';record.progress=progress;record.backendId=backendId;
    if(!store(record)&&removed)update();
  }
  const promise=Promise.resolve().then(()=>scheme?action(reportProgress):action()).then(result=>{
    const task=result?.promptTask||result;
    if(scheme)store({...record,status:'completed',progress:undefined});
    else if(nativeMode&&task?.id&&['planning','rendering','review'].includes(task.status)&&station==='video'){
      rows.delete(projectId+'|'+id);store({...record,id:task.id,kind:'previs',status:task.status==='review'?'completed':'running'},record);
    }else if(nativeMode&&task?.id&&task.status&&(mediaStations[task.kind]||station==='prompts')){
      rows.delete(projectId+'|'+id);
      store({...record,id:task.id,status:task.status,targetId:task.targetId||targetId,kind:task.kind||'program',error:task.error,filePath:task.filePath},record);
    }else store({...record,status:'completed'});
    return result;
  },error=>{
    const task=error?.blockingImageTask;
    if(task){
      rows.delete(projectId+'|'+id);
      const taskProject=task.projectId||projectId;
      rows.delete(taskProject+'|'+task.id);
      store({...record,projectId:taskProject,id:task.id,kind:'image',status:task.status,error:task.error,filePath:task.filePath},record);
    }else{
      const cancelled=error?.name==='AbortError';
      const detail=scheme&&!cancelled?schemeFailureDetails(error,error?.schemeRecovery):undefined;
      store({...record,status:cancelled?'cancelled':'failed',error:cancelled?'':detail?.summary||serviceMessage(error),...(scheme?{progress:undefined}:{})});
    }
    throw error;
  })
    .finally(()=>{if(unique)calls.delete(unique);if(nativeMode)wake();window.dispatchEvent(new Event('studio:progress'))});
  if(unique)calls.set(unique,promise);
  return promise;
}

function currentTasks(){
    const all=Array.from(rows.values()).filter(r=>r.projectId===current());
    return all.filter(r=>!((r.status==='submitting')&&r.targetId&&all.some(other=>other.id!==r.id&&other.kind&&other.targetId===r.targetId&&other.time>=r.time&&pending.has(other.status))))
      .sort((a,b)=>Number(pending.has(b.status))-Number(pending.has(a.status))||b.time-a.time);
}
function renderRows(list,entries,visit){
    const doc=list.ownerDocument,focusId=doc.activeElement?.dataset?.taskId;
    list.replaceChildren();
    if(!entries.length){const empty=doc.createElement('li');empty.className='session-tasks-empty';empty.textContent='暂无最近任务';list.append(empty)}
    for(const row of entries){
      const li=doc.createElement('li'),text=doc.createElement('div'),name=doc.createElement('strong'),status=doc.createElement('small'),view=doc.createElement('button');
      name.textContent=row.title;status.textContent=[stateNames[row.status]||row.status,row.error?serviceMessage(row.error):''].filter(Boolean).join(' · ');
      view.type='button';view.className='task-view';view.textContent='↗';view.title='查看'+row.title;view.dataset.taskId=row.id;view.setAttribute('aria-label',view.title);view.onclick=()=>visit(row);
      li.dataset.state=pending.has(row.status)?'running':row.status;text.append(name,status);li.append(text,view);list.append(li);
      if(view.dataset.taskId===focusId)view.focus({preventScroll:true});
    }
}
export function mountSessionTasks(host,visit,{expand=false}={}){
  const doc=host.ownerDocument,section=doc.createElement('details'),heading=doc.createElement('summary'),list=doc.createElement('ol');
  section.className='session-task-section';section.open=expand||!nativeMode;heading.textContent='最近任务';list.className='session-task-list';section.append(heading,list);host.append(section);
  const refresh=()=>{
    const tasks=currentTasks().filter(row=>!nativeMode||!row.kind||row.kind==='program'&&needsAttention.has(row.status)).sort((a,b)=>b.time-a.time);
    renderRows(list,tasks,visit);
  };
  const changed=()=>{if(section.open)refresh()};
  refresh();section.addEventListener('toggle',changed);window.addEventListener('studio:task-list-changed',changed);
  return ()=>{window.removeEventListener('studio:task-list-changed',changed);section.remove()};
}
export function mountTaskIndicator(){
  const dock=document.createElement('aside');
  dock.id='studio-task-dock';dock.setAttribute('aria-label','运行中的生成');dock.setAttribute('popover','manual');
  const motion=generationDock(dock,openTaskCenter);
  let timer,reading=false,again=false,initialized='',readPlan=false;
  const targetNames=new Map();
  let minimizedExit=null,restoreExit=()=>{};
  function showMinimize(exit){
    if(exit===minimizedExit)return;
    restoreExit();
    minimizedExit=exit;
    if(!exit){restoreExit=()=>{};return}
    const text=exit.textContent,title=exit.getAttribute('title'),label=exit.getAttribute('aria-label');
    const dismiss=()=>motion.dismiss(true);
    exit.textContent='−';
    exit.title='收起到右下角';exit.setAttribute('aria-label',exit.title);
    exit.addEventListener('click',dismiss,true);
    restoreExit=()=>{
      exit.textContent=text;
      if(title===null)exit.removeAttribute('title');else exit.setAttribute('title',title);
      if(label===null)exit.removeAttribute('aria-label');else exit.setAttribute('aria-label',label);
      exit.removeEventListener('click',dismiss,true);
    };
  }
  window.addEventListener('studio:open-task',e=>visit(e.detail));
  function attach(){
    const parent=[...document.querySelectorAll('dialog:modal')].at(-1)||document.body;
    if(parent!==dock.parentNode){motion.dismiss();parent.append(dock)}

    update();
  }
  new MutationObserver(changes=>{
    if(changes.some(c=>c.target.tagName==='DIALOG'))attach();
  }).observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
  attach();
  window.addEventListener('studio:job-started',event=>{if(event.detail)motion.began(event.detail)});
  window.addEventListener('studio:generation-completed',event=>{
    if(event.detail?.projectId===current())motion.completed(event.detail);
  });
  window.addEventListener('studio:generation-attention',event=>{
    if(event.detail?.projectId===current())motion.attention(event.detail);
  });
  async function openTaskCenter(row){
    const dialog=dock.parentElement?.closest('dialog');
    if(dialog&&!await closePage(dialog))return false;
    window.dispatchEvent(new CustomEvent('studio:open-task-center',{detail:row}));
    return true;
  }
  async function visit(row){
    const dialog=document.querySelector('dialog:modal');
    const next=row.station==='script'&&row.status==='completed'?'shots':row.station;
    if(dialog?.inert)return;
    if(document.body.classList.contains('at-archive')){
      if(dialog&&!await closePage(dialog))return;
      window.dispatchEvent(new CustomEvent('studio:task-view',{detail:row}));
      window.dispatchEvent(new CustomEvent('studio:visit',{detail:next}));
      return;
    }
    await navigateStation(next,{before:dialog?()=>closePage(dialog):undefined,task:row,notify:dialog?message=>{
      const status=dialog.querySelector('.script-status,[role=alert]');
      if(status){status.hidden=false;status.textContent=message}
    }:undefined});
  }
  update=()=>{
    const entries=currentTasks();
    motion.sync(entries,current());
    const dialog=dock.parentElement?.closest('dialog'),exit=dialog?.querySelector(':scope > .script-head > .exit');
    const station=dialog&&stationByTitle[dialog.getAttribute('aria-labelledby')];
    showMinimize(exit&&entries.some(r=>r.station===station&&pending.has(r.status))?exit:null);
  };
  function schedule(delay){
    clearTimeout(timer);
    if(nativeMode)timer=setTimeout(refresh,delay);
  }
  async function refresh(){
    if(reading){again=true;return}
    const projectId=activeProjectId();if(!projectId)return;
    const initial=projectId!==initialized;reading=true;
    let active=false,failed=false;
    try{
      const result=await invoke('workbench.projectActivity',{projectId});
      if(projectId!==activeProjectId())return;
      const tasks=result.tasks||[];
      if(initial&&tasks.length){
        const project=await getProject();
        if(projectId!==activeProjectId())return;
        targetNames.clear();
        for(const asset of project.assets||[])targetNames.set(asset.id,asset.name);
        for(const program of project.frame?.programs||[])for(const segment of program.segments)targetNames.set(segment.id,segment.title);
      }
      for(const [index,task] of tasks.entries()){
        if(!mediaStations[task.kind]||(task.projectId&&task.projectId!==projectId))continue;
        const id=projectId+'|'+task.id,existing=rows.get(id);
        if(!existing&&!pending.has(task.status)&&task.status!=='unknown'&&index>=12)continue;
        let t=task;
        if(['pending','unknown'].includes(t.status)&&t.remoteId&&Date.now()-(queryTimes.get(id)||0)>15000){
          queryTimes.set(id,Date.now());
          try{t=await invoke('tasks.query',{id:t.id})||t}catch(e){t={...t,error:serviceMessage(e)}}
        }
        if(projectId!==activeProjectId())return;
        active||=pending.has(t.status)||t.status==='unknown';
        store({projectId,id:t.id,kind:t.kind,targetId:t.targetId,station:mediaStations[t.kind],
          title:existing?.title||t.title||[targetNames.get(t.targetId),mediaNames[t.kind]].filter(Boolean).join(' · '),
          status:t.queuePaused&&t.status==='queued'?'paused':t.status,error:t.error||'',filePath:t.filePath,time:existing?.time||Date.parse(t.createdAt)||Date.now()});
      }
      const programRows=Array.from(rows.values()).filter(r=>r.projectId===projectId&&r.kind==='program'&&pending.has(r.status));
      if(initial||programRows.length||readPlan||[...rows.values()].some(r=>r.projectId===projectId&&r.kind==='previs'&&pending.has(r.status))){
        const s=await invoke('frame.state',{projectId}),t=s.promptTask;
        if(projectId!==activeProjectId())return;
        readPlan=false;
        const chain=readSchemeJob(projectId),scheme=savedSchemeActivity(s,chain);
        const localSchemes=[...rows.values()].filter(row=>row.projectId===projectId&&row.scheme&&!row.kind);
        const localScheme=localSchemes.find(row=>pending.has(row.status));
        let removed=false;
        function handledByScheme(task){
          const id=projectId+'|'+task.id,previous=rows.get(id);
          const owned=localScheme&&(task.id===localScheme.backendId||(scheme&&(task.id===chain.id||task.id===chain.takeId)));
          const finished=localSchemes.some(row=>row.backendId===task.id&&row.status==='completed');
          if(owned||finished){
            removed=rows.delete(id)||removed;
            return true;
          }
          if(!scheme||scheme.id!==task.id)return false;
          const status=scheme.status,working=pending.has(status);
          active||=working;
          // Finishing a whitebox render leaves adoption and later segments to the scheme.
          if(!working&&(!previous||status==='review'||(status==='completed'&&chain.settings.route==='previs'))){
            removed=rows.delete(id)||removed;
            return true;
          }
          const error=status==='failed'||status==='interrupted'?schemeFailureDetails(scheme.error,schemeRecovery(s,chain,chain.settings)).summary:'';
          store({projectId,id:task.id,backendId:task.id,kind:'program',scheme:true,station:'prompts',
            title:(chain.settings.route==='previs'?'白模方案':'图文方案')+' · 生成提示词',
            status,progress:working?scheme.progress:undefined,error,
            time:previous?.time||Date.parse(scheme.createdAt)||Date.now()});
          return true;
        }
        for(const task of s.previsTasks||[]){
          if(handledByScheme(task))continue;
          const running=['planning','rendering'].includes(task.status);
          if(!running&&!rows.has(projectId+'|'+task.id))continue;
          active||=running;
          store({projectId,id:task.id,kind:'previs',station:'video',targetId:task.segmentId,title:'白模与视频提示词',status:running?'running':task.status==='review'?'completed':task.status,error:task.error||'',time:Date.parse(task.createdAt)||Date.now()});
        }
        const hasLocalTask=t&&localSchemes.some(row=>row.backendId===t.id);
        if(t&&!handledByScheme(t)&&(t.status==='running'||rows.has(projectId+'|'+t.id)||needsAttention.has(t.status)&&!hasLocalTask)){
          const error=needsAttention.has(t.status)?schemeFailureDetails(t.error,schemeRecovery(s,chain,chain?.settings||{route:t.route||'direct'})).summary:t.error||'';
          store({projectId,id:t.id,kind:'program',station:'prompts',title:mediaNames.program,status:t.status,progress:t.status==='running'?promptProgress(t):undefined,error,time:Date.parse(t.createdAt)||Date.now()});
          active||=t.status==='running';
        }
        if(removed)update();
      }
      initialized=projectId;
    }catch{failed=true}finally{
      reading=false;schedule(again?0:failed?12000:active?4500:45000);again=false;
    }
  }
  wake=()=>{readPlan=true;schedule(0)};
  window.addEventListener('studio:project-changed',()=>{update();wake()});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)wake()});
  update();schedule(0);
}
