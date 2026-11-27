import {clipFiles,selectedClip} from './cut-sources.js';
import {openPrevisPrompt} from './video-prompt-generation.js';
import {nativeSegmentRows,nativeShotPlan} from './native-shots.js';
import {videoAtmospherePanel,adoptedAtmosphereDraft} from './video-atmosphere.js';
import {videoRobot} from './video-robot.js';
import {openVideoFrameCapture} from './video-frame-capture.js';
import {segmentMedia,recordedMedia,selectableMedia,draftMedia} from './video-media.js';
import {versionStrip,videoInputReader,readVideoPromptDraft} from './video-controls.js';
import {currentFrameVideoPromptDocument} from '../../src/shared/frame-video-prompt-document.ts';
import {pendingVideoReferenceFrames} from '../../src/shared/frame-captured-references.ts';
import {promptModules} from './prompt-sections.js';
import {mediaReferences} from './media-viewer.js';
import {trackJob,addTaskPreview,takeMediaArrival} from './task-indicator.js';
import {stationLink} from './station-link.js';
import {desktopCall,invoke} from './production-link.js';
import {generateSegment} from './native-shots.js';
import {rememberShot,recalledShot} from './video-inputs.js';
import {matchingSegmentIndex,programVersionLabel} from './video-history.js';
import {fadeMedia,showRetry} from './interaction-feedback.js';
import {blocksGeneration,canQueryOriginalMedia,needsTaskResolution,taskIsProcessing} from '../../src/shared/task-state';
import {framePreviousSegment,framePreviousVideoReady,frameVideoTaskInProgram} from '../../src/shared/frame-program';
import {historyButton,versionHistory} from './version-history.js';
import {loadWorkspace} from './native-workspace.js';

const submissions=new Map(),refreshEvent=new EventTarget();
const states={queued:'排队中',running:'生成中',pending:'等待结果',unknown:'待核实',failed:'失败',completed:'已完成',cancelled:'已取消'};
const videoTaskStatus=task=>needsTaskResolution(task)?'待核实':task.queuePaused?'已暂停':states[task.status]||task.status;
const referenceBlockers=new Set(['references-empty','reference-missing','reference-alias','reference-file','references-limit','atmosphere-sheet']);
export const mediaURL=(projectId,path)=>desktopCall('production.asset',{projectId,path});
async function projectTakes(projectId){
  const {tasks}=await invoke('workbench.projectActivity',{projectId});
  return tasks.filter(t=>(!t.projectId||t.projectId===projectId)&&t.kind==='video'&&t.targetType==='segment');
}
function completedTakeFiles(tasks){
  return JSON.stringify(tasks.filter(task=>task.status==='completed'&&task.filePath).map(task=>[task.id,task.filePath]));
}

const railMarks={
  running:['生成中','M3 1h8v2H9v2H7v2H5V5H3zm2 7h2v2h2v2H3v-2h2zM2 12h10v1H2z'],
  adopted:['已采用','M1 7h2v2h2V7h2V5h2V3h2V1h2v4h-2v2H9v2H7v2H5v2H3v-2H1z'],
  available:['已有视频','M2 2h10v10H2zm2 2v6l5-3z'],
  attention:['需处理','M5 1h3v7H5zm0 9h3v3H5z'],
};

export function markVideoSegment(button,state){
  const previous=button.querySelector('.video-segment-state');
  if(previous?.dataset.state===state)return;
  previous?.remove();
  if(!state)return;
  const [label,path]=railMarks[state],mark=document.createElement('span');
  mark.className='video-segment-state';mark.dataset.state=state;mark.title=label;mark.setAttribute('role','img');mark.setAttribute('aria-label',label);
  mark.innerHTML='<svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="'+path+'"/></svg>';
  button.append(mark);
}

export function productionVideo(area,status,plan){
  let index=recalledShot(plan.scope,plan.shots.length),tasks=plan.videoTasks,chosen=plan.viewTaskId||null,timer,ended=false,busy=false,reader,media,atmosphere;
  const arrivals=new Set(),failures=new Map(),atmosphereDrafts=new Map();
  const history=versionHistory({title:'制作方案历史',className:'program-history'});
  const pid=plan.projectId;let inspect=!!chosen,readSequence=0,viewSequence=0,reloadPending=false,openPrompt,closeTaskReview;
  const segmentKey=(program,segment)=>JSON.stringify([pid,program.id,segment.id]);
  const programChanged=state=>state.program?.id!==plan.program?.id||state.program?.revision!==plan.program?.revision;
  const segmentTasks=(list,program,segmentId)=>program?list.filter(task=>task.targetId===segmentId&&frameVideoTaskInProgram(task,program.id)):[];
  function updateRail(){
    const program=plan.program;if(!program)return;
    const states=new Map();
    const ready=Array.isArray(plan.state.readySegmentIds)?new Set(plan.state.readySegmentIds):null;
    const adopted=new Set(program.segments.filter(segment=>!ready||ready.has(segment.id)).map(segment=>segment.adoptedTaskId).filter(Boolean));
    for(const task of tasks){
      if(task.projectId&&task.projectId!==pid)continue;
      const previous=states.get(task.targetId);
      if(blocksGeneration(task)&&frameVideoTaskInProgram(task,program.id)){
        if(previous!=='running')states.set(task.targetId,taskIsProcessing(task)?'running':'attention');
      }else if(task.status==='completed'&&task.filePath&&!['running','attention','adopted'].includes(previous)){
        states.set(task.targetId,adopted.has(task.id)?'adopted':'available');
      }
    }
    for(const button of area.querySelectorAll('.video-index [data-segment-id]')){
      const id=button.dataset.segmentId;
      const blocked=plan.state.segmentPlanBlockers?.some(item=>item.segmentId===id&&item.blockers.length);
      markVideoSegment(button,submissions.has(segmentKey(program,{id}))?'running':states.get(id)||(blocked?'attention':undefined));
    }
  }
  function hasActiveJobs(){
    if(!plan.program)return false;
    const ids=new Set(plan.program.segments.map(segment=>segment.id));
    return tasks.some(task=>ids.has(task.targetId)&&blocksGeneration(task)&&frameVideoTaskInProgram(task,plan.program.id));
  }
  function previousReady(state,segment,list){
    const aspectRatio=state.program?.storySnapshot?.creative?.aspectRatio??plan.project.aspectRatio;
    return framePreviousVideoReady(state,segment,list,aspectRatio);
  }
  function element(tag,text,cls){const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e}
  function card(title,cls){const e=element('section',null,'video-module '+cls);e.append(element('h3',title));return e}
  function button(title,handler){const b=element('button',title);b.type='button';b.onclick=handler;return b}
  async function openTaskReview(segment,original){
    if(ended||closeTaskReview)return;
    const dialog=element('dialog',null,'pixel-confirm media-task-recovery');
    dialog.setAttribute('aria-label','原视频任务');
    dialog.innerHTML='<header><strong>原视频任务</strong><button type="button" aria-label="关闭核对">×</button></header><section><strong></strong><p></p><div></div><output role="status"></output></section>';
    const exit=dialog.querySelector('button'),title=dialog.querySelector('section strong'),info=dialog.querySelector('p');
    const host=dialog.querySelector('section div'),notice=dialog.querySelector('output');
    let task=original,view,processing=false;
    title.textContent=segment.title;
    const render=()=>{
      info.textContent=task.status==='pending'&&!task.queuePaused&&task.error?task.error:[videoTaskStatus(task),task.error].filter(Boolean).join(' · ');
      view?.render(task,act,processing);
    };
    async function act(action,payload){
      if(processing||!dialog.open)return;
      processing=true;exit.disabled=true;notice.textContent='';render();
      try{
        const result=await invoke(action,payload);
        const latest=(await projectTakes(pid)).find(item=>item.id===original.id);
        if(dialog.open){
          if(latest)task=latest;
          else dialog.close();
          await reload();
        }
        return result;
      }catch(error){if(dialog.open)notice.textContent=error.message||String(error);}
      finally{processing=false;exit.disabled=false;if(dialog.open)render();}
    }
    closeTaskReview=()=>dialog.close();
    exit.onclick=closeTaskReview;dialog.oncancel=event=>{if(processing)event.preventDefault()};
    dialog.onclose=()=>{view?.dispose();dialog.remove();closeTaskReview=undefined};
    (area.closest('dialog')||document.body).append(dialog);dialog.showModal();render();
    try{
      const ui=await loadWorkspace();
      if(dialog.open){view=ui.mountTaskRecovery(host,{label:'核对视频任务',initialConfirmOpen:false});render();}
    }catch(error){if(dialog.open)notice.textContent=error.message||String(error);}
  }
  function mediaButton(icon,label,handler){
    const paths={
      capture:'M2 8V2h6 M16 2h6v6 M22 16v6h-6 M8 22H2v-6 M7 8h10v8H7z',
      generate:'M3 9h18v12H3z M3 9l-1-5 18-3 1 5z M7 4l3 3 M13 3l3 3 M10 12l5 3-5 3z',
      adopt:'M2 3h19v7 M2 3v16h8 M5 7h2 M10 7h2 M15 7h2 M10 16l4 4 8-9',
    };
    const action=button('',handler);
    action.className='video-action-icon';action.title=label;action.setAttribute('aria-label',label);
    action.innerHTML='<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="miter" aria-hidden="true"><path d="'+paths[icon]+'"/></svg>';
    return action;
  }
  function work(fn,retry=fn){
    return async value=>{if(busy||ended)return;busy=true;readSequence++;area.inert=true;status.textContent='';
      try{await fn(value)}catch(e){if(!ended)showRetry(status,e,()=>work(retry)(value))}
      finally{busy=false;if(!ended){area.inert=false;draw();if(reloadPending){reloadPending=false;void reload()}}}
    };
  }
  function applyVideoSnapshot(list,state,announce=false){
    if(ended)return false;
    const relevant=(items,st)=>{
      const selected=st.program?.segments[index],id=selected?.id;
      const takes=items.filter(task=>task.targetId===id);
      return JSON.stringify([id,takes.map(task=>[task.id,task.status,task.filePath,task.error,blocksGeneration(task),needsTaskResolution(task),taskIsProcessing(task),canQueryOriginalMedia(task),
        st.adoptableVideoTaskIds?.includes(task.id)]),selected?.adoptedTaskId,st.readySegmentIds?.includes(id),st.readySegmentPlanIds?.includes(id),
        st.segmentPlanBlockers?.find(item=>item.segmentId===id)?.blockers,selected&&previousReady(st,selected,items)]);
    };
    const changed=plan.program?.revision!==state.program?.revision||relevant(list,state)!==relevant(tasks,plan.state);
    const completed=new Set(tasks.filter(t=>t.status==='completed'&&t.filePath).map(t=>t.id));
    for(const item of list)if(item.status==='completed'&&item.filePath&&!completed.has(item.id))arrivals.add(item.id);
    tasks=list;plan.state=state;plan.program=state.program;updateRail();
    if(announce&&!ended&&(changed||list.some(item=>item.status==='completed'&&item.filePath&&!completed.has(item.id))))window.dispatchEvent(new Event('studio:progress'));
    return changed;
  }
  async function refresh(current=()=>true){
    const read=++readSequence;
    const [list,state]=await Promise.all([projectTakes(pid),invoke('frame.state',{projectId:pid})]);
    if(ended||read!==readSequence||!current())return false;
    if(programChanged(state))return refreshVersion(current);
    return applyVideoSnapshot(list,state,true);
  }
  async function poll(){
    timer=undefined;
    if(ended)return;
    try{
      if(!busy){
        const previous=tasks,program=plan.program,read=readSequence;
        const list=await projectTakes(pid);
        if(ended||busy||read!==readSequence||tasks!==previous||plan.program!==program)return;
        const state=completedTakeFiles(list)===completedTakeFiles(previous)?plan.state:await invoke('frame.state',{projectId:pid});
        if(ended||busy||read!==readSequence||tasks!==previous||plan.program!==program)return;
        if(programChanged(state)){
          if(await refreshVersion(()=>!busy&&tasks===previous&&plan.program===program)){draw();return}
        }else if(applyVideoSnapshot(list,state,true)){draw();return}
      }
    }
    catch(e){if(!ended&&!busy&&!status.querySelector('button'))status.textContent=e.message}
    finally{if(!ended&&timer===undefined&&hasActiveJobs())timer=setTimeout(poll,3000);}
  }
  async function refreshVersion(current=()=>true){
    const read=++readSequence,latest=await nativeShotPlan();
    if(ended||read!==readSequence||latest.projectId!==pid||!current())return false;
    const previous=plan.program?.segments[index],programId=plan.program?.id;
    Object.assign(plan,latest);
    const exact=plan.shots.findIndex(s=>s.id===previous?.id);
    index=exact>=0?exact:matchingSegmentIndex(previous,plan.program?.segments,index);
    if(programId!==plan.program?.id||plan.shots[index]?.id!==previous?.id){chosen=null;inspect=false}
    applyVideoSnapshot(latest.videoTasks,latest.state);if(!ended)window.dispatchEvent(new Event('studio:progress'));
    return true;
  }
  async function switchProgram(programId){
    if(ended||programId===plan.program?.id)return;
    await invoke('frame.program.select',{projectId:pid,programId,expectedProgramId:plan.program?.id??null,
      expectedRoute:plan.state.frame?.productionRoute||plan.program?.route||'direct'});
    await refreshVersion();
    if(!ended&&plan.program?.id!==programId)throw Error('制作方案已变化，请重新打开历史版本。');
    if(!ended)draw();
  }
  async function selectSegment(targetIndex){
    if(ended||targetIndex===index||!plan.shots[targetIndex])return;
    const view=++viewSequence;
    rememberShot(plan.scope,targetIndex);index=targetIndex;chosen=null;inspect=false;status.textContent='';draw();
    const current=()=>!ended&&!busy&&view===viewSequence;
    try{if(await refresh(current)&&current())draw()}
    catch(error){if(current())status.textContent=error.message}
  }
  function applyAtmosphere(program,segment,panels,referenceRevisionIds){
    const key=segmentKey(program,segment),draft=atmosphereDrafts.get(key);
    function cropBindings(project,segment){
      const crops=new Set(project.assets.filter(asset=>asset.purpose==='atmosphere').map(asset=>asset.id));
      return JSON.stringify(segment.referenceAssetIds.filter(id=>crops.has(id)).map(id=>[id,segment.referenceBindings?.find(binding=>binding.assetId===id)]));
    }
    const before=cropBindings(plan.project,segment);
    const selection=()=>JSON.stringify([draft?.panels,[...draft?.excluded||[]].sort(),[...draft?.versions||[]].sort()]);
    const submittedSelection=selection();
    let saved=false;
    async function apply(expectedRevision=program.revision){
      const expectedSegmentEditSignature=plan.state.segmentEditSignatures?.[segment.id];
      const state=await invoke('frame.segment.save',{projectId:pid,programId:program.id,expectedRevision,segmentId:segment.id,...(expectedSegmentEditSignature?{expectedSegmentEditSignature}:{}),patch:{},atmospherePanels:panels,...(Object.keys(referenceRevisionIds).length?{referenceRevisionIds}:{})});
      saved=true;
      atmosphereDrafts.delete(key);
      if(draft&&state.program)atmosphereDrafts.set(key,adoptedAtmosphereDraft(draft,panels));
      await refreshVersion();
    }
    async function retry(){
      await refreshVersion();
      if(ended||saved)return;
      const current=plan.program?.segments[index];
      if(plan.program?.id!==program.id||current?.id!==segment.id){status.textContent='方案或片段已切换，未应用原片段的裁图';return;}
      if(cropBindings(plan.project,current)!==before){status.textContent='本段已应用的裁图有更新，请核对后再应用';return;}
      if(atmosphereDrafts.get(key)!==draft||selection()!==submittedSelection){status.textContent='裁图选择已变化，请重新应用';return;}
      await apply(plan.program.revision);
    }
    void work(apply,retry)();
  }
  function releasePreview(){
    if(!media)return;
    const {node}=media;media=undefined;
    node.pause();node.removeAttribute('src');node.load();
  }
  function preview(take,frame,label){
    if(media?.id===take.id&&media.path===take.filePath){frame.append(media.node);return}
    const animate=Boolean(media),node=element('video');
    releasePreview();
    node.controls=true;node.playsInline=true;node.preload='metadata';node.setAttribute('aria-label',label);
    media={id:take.id,path:take.filePath,node};frame.append(node);
    if(animate)fadeMedia(node);
    const load=()=>mediaURL(pid,take.filePath).then(url=>{
      if(!ended&&media?.node===node)node.src=url;
    }).catch(e=>{if(!ended&&media?.node===node)showRetry(status,e,load)});
    void load();
  }
  function operate(key,segment,title,fn){
    return async event=>{
      if(submissions.has(key)||ended)return;
      const b=event.currentTarget;
      const pending=title==='生成视频'?'正在提交…':title==='生成视频提示词'?'正在生成…':'正在处理…';
      if(b.classList.contains('video-action-icon')){
        b.title=pending;b.setAttribute('aria-label',pending);
      }else b.textContent=pending;
      b.disabled=true;b.classList.add('is-generating');b.setAttribute('aria-busy','true');
      submissions.set(key,title);updateRail();
      failures.delete(key);status.textContent='';
      b.closest('.video-module')?.querySelector('.video-job-error')?.remove();
      try{
        await trackJob({key:'video:'+key,projectId:pid,station:'video',targetId:segment.id,title:segment.title+' · '+title},fn);
      }catch(error){
        if(!ended)failures.set(key,{error,title});
      }
      finally{submissions.delete(key);refreshEvent.dispatchEvent(new CustomEvent('update',{detail:{pid,key,title}}))}
    };
  }
  async function reload(job){
    if(ended)return;
    if(busy){reloadPending=true;return}
    try{
      const changed=!job||job.title==='生成视频提示词'?await refreshVersion(()=>!busy):await refresh(()=>!busy);
      if(ended||busy)return;
      updateRail();
      const segment=plan.program?.segments[index];
      if(changed||job&&segment&&job.key===segmentKey(plan.program,segment))draw();
      else if(timer===undefined&&hasActiveJobs())timer=setTimeout(poll,3000);
    }catch(error){if(!ended&&!busy)status.textContent=error.message}
  }
  const onUpdate=e=>{if(e.detail.pid===pid)void reload(e.detail)};refreshEvent.addEventListener('update',onUpdate);
  function renderVersionPreview(view,item){
    const segments=item.segments||[];
    const header=element('header',null,'program-history-summary');
    header.append(element('h3',item.label+' · '+item.title));
    const total=segments.reduce((seconds,segment)=>seconds+(Number(segment.duration)||0),0);
    header.append(element('p',[segments.length+' 段',total>0?Number(total.toFixed(2))+' 秒':undefined].filter(Boolean).join(' · ')));
    view.append(header);
    if(!segments.length){view.append(element('p','此版本没有片段。','program-history-empty'));return}
    const list=element('ol',null,'program-history-segments');
    for(const [i,segment] of segments.entries()){
      const line=element('li'),detail=element('details'),summary=element('summary');
      summary.append(element('span',String(i+1).padStart(2,'0')),
        element('strong',segment.title||'片段 '+(i+1)),
        element('small',segment.duration>0?segment.duration+' 秒':''));
      detail.open=segments.length===1;
      detail.append(summary);
      const promptDocument=currentFrameVideoPromptDocument(segment);
      if(promptDocument){
        const preview=element('div',null,'video-prompt-preview');
        preview.setAttribute('role','region');preview.setAttribute('aria-label','提示词预览');detail.append(preview);
        promptModules(preview,segment.prompt,mediaReferences([]),{promptDocument});
      }else detail.append(element('p',segment.prompt?.trim()||'尚未生成视频提示词。'));
      line.append(detail);list.append(line);
    }
    view.append(list);
  }
  function programHistoryLaunch(){
    const versions=plan.project?.frame?.programs||[];
    if(!versions.some(item=>item.id!==plan.program?.id))return;
    const ordered=[...versions].sort((left,right)=>(right.versionNumber??right.revision)-(left.versionNumber??left.revision));
    const routeOf=item=>item.route==='previs'?'previs':'direct';
    const showRoutes=!plan.program||versions.some(item=>routeOf(item)!==routeOf(plan.program));
    const launch=historyButton('制作方案历史',()=>history.open({
      trigger:launch,selectedId:plan.program?.id,
      versions:ordered.map(item=>{
        const route=routeOf(item),title=programVersionLabel(item,versions.filter(version=>routeOf(version)===route));
        return {...item,label:'V'+(item.versionNumber??item.revision),title:[showRoutes?(route==='previs'?'白模方案':'图文方案'):'',title,item.scriptText!==plan.project.script?'基于旧稿':''].filter(Boolean).join(' · ')};
      }),
      renderPreview:renderVersionPreview,
      onSelect:item=>switchProgram(item.id),
    }));
    return launch;
  }
  function draw(){
    clearTimeout(timer);timer=undefined;reader?.dispose();atmosphere=undefined;
    openPrompt=undefined;area.replaceChildren();
    const launch=programHistoryLaunch();
    if(!plan.shots.length){releasePreview();if(launch)area.append(launch);area.append(stationLink('前往分镜架生成方案','prompts'));return}
    const segment=plan.program.segments[index],key=segmentKey(plan.program,segment),working=submissions.get(key);
    const grid=element('div',null,'video-layout'),rail=card('片段','video-index'),desk=element('div',null,'video-desk');grid.append(rail,desk);area.append(grid);
    plan.shots.forEach((shot,i)=>{
      const b=button('',()=>selectSegment(i));
      b.dataset.segmentId=shot.id;b.setAttribute('aria-pressed',String(index===i));b.append(element('small',String(i+1).padStart(2,'0')),element('span',shot.scene));rail.append(b);
    });
    updateRail();
    const center=element('div',null,'video-review-column');
    const monitor=card('片段回看','video-monitor'),inputs=element('section',null,'video-module video-input'),actions=element('div',null,'video-monitor-actions');
    const generateActions=element('div',null,'video-generate-actions'),takeActions=element('div',null,'video-take-actions');
    actions.append(generateActions,takeActions);
    inputs.setAttribute('aria-label','视频生成设置与记录');
    if(launch)monitor.append(launch);
    const list=segmentTasks(tasks,plan.program,segment.id),activeJobs=list.filter(blocksGeneration);
    const retryControls=new Map();
    const completed=clipFiles(tasks,segment),used=completed.find(take=>take.id===segment.adoptedTaskId)||selectedClip(clipFiles(list,segment));
    if(chosen&&!completed.some(take=>take.id===chosen)){chosen=null;inspect=false}
    const selected=completed.find(t=>t.id===chosen)||used||completed.at(-1);
    const actual=inspect&&selected;
    const program=plan.program;
    const candidates=actual?[]:selectableMedia(plan);
    const issues=plan.state.segmentPlanBlockers?.find(item=>item.segmentId===segment.id)?.blockers||[];
    const submissionPlan={...plan,program};
    const localDraft=readVideoPromptDraft(segment.id,program.id);
    const failedDraft=!!localDraft?.issue;
    const hasLocalDraft=typeof localDraft?.value==='string'||!!localDraft?.comparisons?.length||typeof readVideoPromptDraft(segment.id)?.value==='string';
    videoRobot(monitor,pid,selected,()=>{if(!ended)work(refresh)()},selected?`${segment.title} · V${completed.indexOf(selected)+1}`:'');
    const frame=element('div',null,'video-screen');monitor.append(frame);
    if(selected){
      preview(selected,frame,'回看 '+segment.title+' · V'+(completed.indexOf(selected)+1));
      const pick=mediaButton('capture','自定义取帧',()=>openVideoFrameCapture({
        owner:area.closest('dialog'),trigger:pick,source:media?.id===selected.id?media.node:undefined,
        projectId:pid,program,segment,take:selected,onSaved:result=>work(async()=>{
          if(await refreshVersion())status.textContent=result?'取帧已保存到氛围参考。':'已恢复自动尾帧。';
        })(),
      }));
      pick.classList.add('video-capture-action');
      frame.append(pick);
    }
    else{releasePreview();const slate=element('span',segment.title,'video-slate');if(activeJobs.some(taskIsProcessing))slate.classList.add('media-building');frame.append(slate)}
    const unresolved=activeJobs.find(needsTaskResolution),generating=activeJobs.some(taskIsProcessing);
    const latest=unresolved||activeJobs[0]||list[0];
    const start=mediaButton('generate',working?'正在提交…':unresolved?'等待核实':activeJobs.length?videoTaskStatus(latest):failedDraft?'用已保存稿生成':'生成视频',operate(key,segment,'生成视频',async()=>{
      const targetIndex=submissionPlan.shots.findIndex(shot=>shot.id===segment.id);
      if(targetIndex<0)throw Error('找不到当前片段，请重新选择。');
      const task=await generateSegment(submissionPlan,targetIndex);
      if(task?.status==='failed')throw Error(task.error||'视频未生成。');
      return task;
    }));
    const ready=plan.state.readySegmentPlanIds?.includes(segment.id)??!!segment.prompt.trim();
    const needsPrevious=!previousReady(plan.state,segment,tasks);
    const canSubmit=!working&&!activeJobs.length&&ready&&!needsPrevious;
    const verifyFiles=!actual&&canSubmit&&Array.isArray(plan.state.segmentPlanBlockers);
    start.dataset.generating='';start.disabled=!canSubmit||verifyFiles;start.classList.toggle('is-generating',!!working||generating);start.setAttribute('aria-busy',String(!!working||generating||verifyFiles));
    const videoRetryButtons=[];
    function showOperationFailure(host,error,retry){
      const checksFiles=retry===start&&verifyFiles;
      showRetry(host,error,retry&&(!retry.disabled||checksFiles)?()=>retry.click():undefined);
      if(checksFiles){
        const control=host.querySelector('.inline-feedback-retry');
        control.disabled=start.disabled;
        videoRetryButtons.push(control);
      }
    }
    function setVideoReady(ready){
      start.disabled=!ready;
      for(const control of videoRetryButtons)control.disabled=!ready;
    }
    const appendReferenceActions=(host,blockers)=>{
      if(!blockers.some(issue=>referenceBlockers.has(issue.code)))return;
      if(candidates.length||segment.referenceAssetIds.length)host.append(button('编辑本段参考图',()=>openEditablePrompt(true)));
      if(!candidates.length)host.append(stationLink('前往资产柜','assets'));
    };
    if(!actual){
      generateActions.append(start);retryControls.set('生成视频',start);
      const predecessor=needsPrevious&&framePreviousSegment(program,segment);
      if(predecessor&&!working&&!activeJobs.length){
        const prior=button('查看上一段',async()=>{
          await selectSegment(plan.shots.findIndex(shot=>shot.id===predecessor.id));
          area.querySelector('.video-index [aria-pressed=true]')?.focus({preventScroll:true});
        });
        prior.title=predecessor.title;
        generateActions.append(element('small','请先完成并采用上一段有效视频'),prior);
      }
      if(!working&&!activeJobs.length&&issues.some(issue=>referenceBlockers.has(issue.code))){
        const feedback=element('div',null,'video-job-error');
        showRetry(feedback,issues.filter(issue=>referenceBlockers.has(issue.code)).map(issue=>issue.message).join('；'));
        appendReferenceActions(feedback,issues);generateActions.append(feedback);
      }
      if(verifyFiles){
        const feedback=element('div',null,'video-job-error');feedback.setAttribute('role','status');
        generateActions.append(feedback);
        const current=()=>!ended&&start.isConnected&&plan.program?.id===program.id&&plan.program?.revision===program.revision&&plan.program.segments[index]?.id===segment.id;
        async function verify(){
          setVideoReady(false);
          feedback.textContent='正在检查本段参考图…';start.setAttribute('aria-busy','true');
          try{
            const result=await invoke('frame.program.workspace',{projectId:pid,programId:program.id,segmentId:segment.id});
            if(!current())return;
            if(result.programId!==program.id||result.revision!==program.revision){
              showRetry(feedback,'方案已变化，请刷新后查看当前片段。',()=>void reload(),'刷新');return;
            }
            const selected=result.segments.find(item=>item.segmentId===segment.id);
            if(!selected)throw Error('未收到当前片段的素材检查结果。');
            if(selected.blockers.length){
              showRetry(feedback,selected.blockers.map(issue=>issue.message).join('；'),verify,'重新检查');
              appendReferenceActions(feedback,selected.blockers);
            }
            else{feedback.textContent='';setVideoReady(true);}
          }catch(error){
            if(current())showRetry(feedback,error,verify,'重新检查');
          }finally{if(current())start.setAttribute('aria-busy','false');}
        }
        void verify();
      }
    }
    if(completed.length){
      const isCurrent=t=>!Array.isArray(plan.state.adoptableVideoTaskIds)||plan.state.adoptableVideoTaskIds.includes(t.id);
      const previewTake=t=>{chosen=t.id;inspect=true;status.textContent='';draw()};
      monitor.append(versionStrip(completed,segment.adoptedTaskId,selected?.id,async t=>({url:await mediaURL(pid,t.filePath)}),()=>false,previewTake,{
        isCurrent,previewOnly:true,
        takeArrival:id=>takeMediaArrival(pid,'video',segment.id,id,arrivals.delete(id)),
      }));
      if(selected&&selected.id!==segment.adoptedTaskId){
        const current=isCurrent(selected);
        takeActions.append(mediaButton('adopt',current?'采用此视频':'采用历史视频',work(async()=>{
          await invoke('frame.video.adopt',{projectId:pid,programId:program.id,expectedRevision:program.revision,segmentId:segment.id,taskId:selected.id,...(!current?{acceptHistorical:true}:{})});
          chosen=selected.id;
          await refresh();
        })));
      }
    }
    if(generateActions.childElementCount||takeActions.childElementCount)monitor.append(actions);
    if(latest&&(activeJobs.length||latest.status==='failed')){
      const feedback=element('div',null,'video-job-feedback');feedback.setAttribute('role','status');
      const retry=retryControls.get('生成视频');
      const recoverFile=latest.status==='failed'&&canQueryOriginalMedia(latest);
      if(recoverFile)feedback.append(element('small',latest.error||'视频文件未通过验收。'));
      else if(latest.status==='failed'&&!activeJobs.length&&!failures.has(key))
        showOperationFailure(feedback,latest.error||'视频生成未完成。',retry);
      else if(activeJobs.length){
        feedback.append(element('small',latest.status==='pending'&&!latest.queuePaused&&latest.error?latest.error:[videoTaskStatus(latest),latest.error].filter(Boolean).join(' · ')));
      }
      if(canQueryOriginalMedia(latest)||needsTaskResolution(latest)||latest.queuePaused)feedback.append(button('查看原任务',()=>void openTaskReview(segment,latest)));
      monitor.append(feedback);
    }
    let savedProgram=program,savedSegment=segment,savedEditSignature=plan.state.segmentEditSignatures?.[segment.id];
    const currentMedia=actual?[]:segmentMedia(plan,segment);
    const referenceVersionIds=segment=>Object.fromEntries(segment.referenceAssetIds.map(id=>[id,
      Array.isArray(segment.referenceBindings)?segment.referenceBindings.find(item=>item.assetId===id)?.revisionId??null
        :plan.project.assets.find(item=>item.id===id)?.adoptedRevisionId??null,
    ]));
    const recordedVersion=actual?'V'+(completed.indexOf(selected)+1):'';
    reader=videoInputReader(inputs,grid,actual?`${recordedVersion} 生成时的提示词（只读）`:'本段视频提示词',actual?selected.prompt:segment.prompt,actual?null:{
      duration:segment.duration,maxDuration:plan.state.maxSegmentDurationSec,
      text:segment.prompt,promptDocument:currentFrameVideoPromptDocument(segment),identity:segment.id,programId:program.id,
      referenceVersionIds:referenceVersionIds(segment),name:segment.title,items:currentMedia,candidates,
      referenceAssetIds:[...segment.referenceAssetIds],
      referenceRevisionIds:Object.fromEntries((segment.referenceBindings||[]).filter(binding=>binding.selectionMode==='fixed').map(binding=>[binding.assetId,binding.revisionId])),
      referenceMedia:(ids,fixed)=>draftMedia(plan,ids,fixed,savedSegment),
      onClose:()=>{if(!ended)draw()},
      async save(prompt,referenceAssetIds=savedSegment.referenceAssetIds,referenceRevisionIds={},options={}){
        const referencesChanged=referenceAssetIds.length!==savedSegment.referenceAssetIds.length||referenceAssetIds.some((id,index)=>id!==savedSegment.referenceAssetIds[index]);
        const durationChanged=options.duration!==undefined&&options.duration!==savedSegment.duration;
        const state=await invoke('frame.segment.save',{projectId:pid,programId:savedProgram.id,expectedRevision:savedProgram.revision,
          segmentId:segment.id,...(savedEditSignature?{expectedSegmentEditSignature:savedEditSignature}:{}),patch:{prompt,...(options.promptDocument?{promptDocument:options.promptDocument}:{}),
            ...(durationChanged?{duration:options.duration}:{}),...(referencesChanged?{referenceAssetIds}:{})},...(Object.keys(referenceRevisionIds).length?{referenceRevisionIds}:{})});
        const updated=state.program?.segments.find(item=>item.id===segment.id);
        if(!updated)throw Error('未能读取保存后的片段。');
        const result={prompt:updated.prompt,promptDocument:currentFrameVideoPromptDocument(updated),duration:updated.duration,referenceVersionIds:referenceVersionIds(updated)};
        const previousId=savedProgram.id;
        savedProgram=state.program;savedSegment=updated;savedEditSignature=state.segmentEditSignatures?.[segment.id];
        if(ended||![previousId,state.program.id].includes(plan.program?.id)||
          (plan.program.id===state.program.id&&plan.program.revision>state.program.revision))return result;
        const selectedId=plan.program.segments[index]?.id;
        const target=state.program.segments.findIndex(shot=>shot.id===updated.id);
        if(target<0)return result;
        readSequence++;plan.state=state;plan.program=state.program;
        Object.assign(plan,nativeSegmentRows(state.program));
        const selectedIndex=plan.shots.findIndex(shot=>shot.id===selectedId);
        index=selectedIndex<0?target:selectedIndex;
        const versions=plan.project.frame.programs||[];
        plan.project.frame.programs=versions.some(item=>item.id===state.program.id)?versions.map(item=>item.id===state.program.id?state.program:item):[...versions,state.program];
        if(index===target){chosen=null;status.textContent='';if(!options.silent)draw()}
        window.dispatchEvent(new Event('studio:progress'));
        return result;
      }
    },actual?recordedMedia(plan,selected,false):currentMedia);
    const inputReader=inputs.querySelector('.video-input-reader');
    const edit=inputReader.querySelector('button[aria-label="编辑视频提示词"]');
    async function openEditablePrompt(showAssets=false){
      if(ended||busy)return;
      if(failedDraft)await work(refreshVersion)();
      if(!ended&&plan.program?.id===program.id&&plan.program.segments[index]?.id===segment.id)openPrompt?.(showAssets);
    }
    if(edit){
      openPrompt=reader.openEditor;
      if(hasLocalDraft){
        const label=failedDraft?'打开草稿重试':'编辑本地草稿';
        edit.title=label;
        if(failedDraft){
          edit.setAttribute('aria-label',label);
          edit.onclick=()=>openEditablePrompt();
        }
      }
    }
    if(!actual)inputReader.before(element('small',segment.duration+' 秒 · '+(index&&segment.continuityMode!=='independent'?'接续上一段':'独立片段')));
    if(selected){
      const modes=element('div',null,'video-input-modes');
      modes.setAttribute('role','group');modes.setAttribute('aria-label','视频输入查看方式');
      const mode=(label,showRecord)=>{
        const control=button(label,()=>{
          if(inspect===showRecord)return;
          inspect=showRecord;draw();
          area.querySelector('.video-input-modes button[aria-pressed=true]')?.focus();
        });
        control.setAttribute('aria-pressed',String(inspect===showRecord));
        return control;
      };
      modes.append(mode('本段生成设置',false),mode('这版视频记录',true));
      inputs.prepend(modes);
    }
    if(!actual){
      for(const {code,message} of issues)if(working||activeJobs.length||!referenceBlockers.has(code))inputReader.append(element('p',message,'video-job-error'));
      const white=(segment.route||program.route)==='previs';
      const label=white&&segment.previs?'查看白模与提示词':segment.prompt?'重新生成提示词':'生成视频提示词';
      const make=button(working==='生成视频提示词'?'生成中…':label,white
        ?work(()=>openPrevisPrompt(area.closest('dialog'),pid,segment.id,refreshVersion))
        :operate(key,segment,'生成视频提示词',()=>invoke('frame.segment.generate',{projectId:pid,programId:program.id,segmentId:segment.id,adopt:true})));
      make.dataset.generating='';make.disabled=!!working;
      make.classList.toggle('is-generating',working==='生成视频提示词');make.setAttribute('aria-busy',String(working==='生成视频提示词'));
      inputReader.append(make);
      retryControls.set('生成视频提示词',make);
    }
    const failure=failures.get(key);
    if(failure){
      const feedback=element('p',null,'video-job-error');feedback.setAttribute('role','status');
      const retry=retryControls.get(failure.title);
      showOperationFailure(feedback,failure.error,retry);
      (failure.title==='生成视频提示词'?inputs:monitor).append(feedback);
    }
    addTaskPreview(generateActions,'video',segment.id,segment.title);
    center.append(monitor);
    if(!actual){
      const draft=atmosphereDrafts.get(key)||{};atmosphereDrafts.set(key,draft);
      atmosphere=videoAtmospherePanel(plan.project,segment,{draft,disabled:!!working,onApply:(panels,revisions)=>applyAtmosphere(program,segment,panels,revisions),onStaleChange:()=>{if(!ended&&!busy)draw()},onAsset:asset=>{
        if(ended)return;
        const assets=plan.project.assets,at=assets.findIndex(item=>item.id===asset.id);
        if(at<0)assets.push(asset);else assets[at]=asset;
      }});
      if(atmosphere)center.append(atmosphere);
    }
    desk.append(center,inputs);
    if(hasActiveJobs())timer=setTimeout(poll,3000);
  }
  const syncGallery=event=>atmosphere?.refreshGallery(event);
  window.addEventListener('storage',syncGallery);
  draw();
  if(pendingVideoReferenceFrames(plan.project).length){
    void invoke('frame.video.recoverReferences',{projectId:pid}).then(()=>{
      // Another open window may have recovered the references after this window read its project.
      if(!ended)void reload();
    }).catch(error=>console.warn('读取历史取帧时出错',error));
  }
  return ()=>{window.removeEventListener('storage',syncGallery);refreshEvent.removeEventListener('update',onUpdate);ended=true;closeTaskReview?.();reader?.dispose();releasePreview();history.dialog.close();history.dialog.remove();clearTimeout(timer);area.inert=false};
}
