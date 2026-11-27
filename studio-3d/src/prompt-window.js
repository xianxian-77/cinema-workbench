import {saveOnClose} from './page-close.js';
import {trackJob} from './task-indicator.js';
import {nativeMode,invoke,activeProjectId} from './production-link.js';
import {nativeShotPlan,saveNativeShots} from './native-shots.js';
import {stationLink} from './station-link.js';
import {generateScheme,schemeComplete,schemeHasEditableDraft,schemeTaskMatchesStory,readSchemeJob,savedSchemeActivity,schemeFailureDetails,schemeRecovery} from './scheme-generation.js';
import {promptProgress,progressLabels} from './scheme-progress.js';
import {textDraft} from './text-draft.js';
import {beginEditor,revealEditor} from './editor-motion.js';
import {openStore,stored,defaults,sample} from './studio-data.js';
import {snapshot,chosenBreakdown,signature} from './board-data.js';
import {cabinetEntries,libraryKey,referenceChoices} from './asset-window.js';
import {stations} from './stations.js';
import {showRetry} from './interaction-feedback.js';

const example=stations.find(s=>s.id==='prompts').rows;
function el(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n}
function button(text,click){const b=el('button',text);b.type='button';b.onclick=click;return b}
function done(tx){return new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)})}
function module(title,cls){const m=el('section',null,'prompt-module '+cls);m.append(el('h3',title));return m}
export async function readShotPlan(db){
    if(nativeMode){
      try{return await nativeShotPlan()}catch(e){return {shots:[],assets:[],records:[],scope:'',error:e.message||'无法读取制作方案。'}}
    }
    let source,book,library={},saved=[],error='';
    try{if(db){const tx=db.transaction('studio','readonly'),store=tx.objectStore('studio');
      const a=store.get('script'),b=store.get('breakdown-versions'),c=store.get(libraryKey);await done(tx);
      source=a.result;book=b.result;library=c.result||{};
    }else error='本机存储不可用。'}catch{error='无法读取项目数据。'}
    const base=source||{body:sample,refs:[],duration:90,density:'均衡',weights:[...defaults]};
    const current=chosenBreakdown(book,base);
    const sourceKey=current?.id||(source?JSON.stringify([source.body,signature(source)]):'demo');
    const chosenRoute=db&&await stored(db,false,null,'workstation-route');
    const route=chosenRoute||'direct';
    const key=route==='previs'?JSON.stringify([sourceKey,'previs']):sourceKey;
    const rows=current?.rows||((source?.result||!source)&&!error?snapshot(base,1).rows:[]);
    try{if(db&&rows.length){const tx=db.transaction('studio','readonly'),request=tx.objectStore('studio').getAll(IDBKeyRange.bound(['shot-prompt',key,0],['shot-prompt',key,rows.length-1]));await done(tx);saved=request.result;}}
    catch{error='无法读取已保存的提示词。'}
    let assets=[];try{assets=referenceChoices(await cabinetEntries(source,library))}catch(err){error=err.message}
    const records=rows.map((s,i)=>({text:chosenRoute?'':!source&&example[i]?example[i][0].split(' / ')[1]+'。'+example[i][1]:[s.camera,s.action||s.source,s.sound].filter(Boolean).join('\n')||s.scene,
      mode:i===0?'independent':'previous',refs:assets.filter(a=>(s.scene+' '+s.source).includes(a.name)).map(a=>a.id)}));
    for(const r of saved){
      const base=records[r.index];if(!base)continue;
      records[r.index]={...base,...r,mode:r.index===0?'independent':r.mode??base.mode};
    }
    return {route,chosenRoute,scope:key,shots:rows,assets,records,error,demo:!source};
}

export function promptWindow(onExit){
  const d=el('dialog',null,'script-window workstation-frame prompt-window');
  d.setAttribute('aria-labelledby','prompt-title');
  d.innerHTML='<header class="script-head"><h2 id="prompt-title">方案选择</h2><button class="exit" aria-label="关闭方案选择">×</button></header><div class="script-content"></div><p class="script-status" role="status"></p>';
  document.body.append(d);
  const area=d.querySelector('.script-content'),status=d.querySelector('.script-status');
  const requesting=new Set();
  let db,plan,poll,scope,records=[],sequence=0,busy=false,route=null;
  const pending=new Set(),ready=()=>openStore().catch(()=>null);
  const activeOrigin=()=>plan?.projectId||scope;
  const backendRunning=(state=plan?.state)=>state?.promptTask?.status==='running'||!!(state&&plan?.projectId&&savedSchemeActivity(state,readSchemeJob(plan.projectId))?.status==='running');
  const routeLocked=()=>requesting.has(activeOrigin())||backendRunning();
  const titles={direct:'图文方案',previs:'白模方案'};
  const designs={previs:'M16 1 30 9v15l-14 8L2 24V9zm0 3L6 10l10 6 10-6zm-11 9v10l9 5V18zm13 5v10l9-5V13z',
    direct:'M2 3h23v4h5v22H7v-4H2zm3 3v16h17V6zm20 4v15H10v1h17V10zM7 19l4-6 4 4 3-5 2 7zm1-11h4v4H8z'};
  async function selectRoute(next){
    if(busy||next===route)return;
    const token=++sequence;busy=true;area.inert=true;status.textContent='';
    try{
      if(nativeMode){
        if(!plan.projectId)throw Error(plan.error||'项目读取失败。');
        const selected=plan.state.frame.productionRoute||plan.program?.route||'direct';
        if(selected!==next){
          if(!await persist())return;
          await invoke('frame.route.set',{projectId:plan.projectId,route:next});
        }
        plan=await nativeShotPlan();
        ({scope,records}=plan);pending.clear();
        for(const row of db&&await stored(db,false,null,['pending-prompts',scope])||[]){if(records[row.i]){records[row.i]=row.record;pending.add(row.i)}}
      }else if(db){
        await stored(db,true,next,'workstation-route');plan=await readShotPlan(db);
        ({scope,records}=plan);pending.clear();
        window.dispatchEvent(new Event('studio:progress'));
      }
      if(token!==sequence||!d.open)return;
      route=next;render();
    }catch(e){status.textContent=e.message}finally{
      busy=false;area.inert=false;
      if(token===sequence&&d.open)area.querySelector('[data-scheme="'+next+'"]')?.focus({preventScroll:true});
    }
  }
  function showSchemeProgress(progress){
    const line=area.querySelector('.scheme-progress');
    if(!line)return;
    const labels=progress&&progressLabels(progress);
    line.hidden=!labels;
    const text=labels?[labels.stage,labels.count].filter(Boolean).join(' · '):'';
    if(line.textContent!==text)line.textContent=text;
  }
  function restoreProgress(state){
    if(state?.promptTask?.status==='running'&&!schemeTaskMatchesStory(state)){
      const line=area.querySelector('.scheme-progress');
      if(line){line.hidden=false;line.textContent='上一次方案仍在后台处理，结束后可按当前剧本和分场生成。'}
      return;
    }
    const activity=state&&savedSchemeActivity(state,readSchemeJob(plan.projectId));
    const progress=activity?.status==='running'?activity.progress:state?.promptTask?.status==='running'?promptProgress(state.promptTask):undefined;
    showSchemeProgress(progress);
  }
  function watchBackend(){
    clearTimeout(poll);
    if(!d.open||!backendRunning()||requesting.has(activeOrigin()))return;
    const projectId=plan.projectId,turn=sequence;
    poll=setTimeout(async()=>{
      const current=()=>turn===sequence&&d.open&&projectId===activeProjectId();
      try{
        const state=await invoke('frame.state',{projectId});
        if(!current())return;
        if(backendRunning(state)){plan.state=state;restoreProgress(state);watchBackend();return}
        const next=await readShotPlan(db);
        if(!current())return;
        if(next.error)throw Error(next.error);
        plan=next;({scope,records}=next);status.textContent='';render();
      }catch(error){
        if(current()){status.textContent=error.message;watchBackend()}
      }
    },1600);
  }
  function render(){
    area.replaceChildren();watchBackend();
    d.dataset.route=route||'choose';
    const cards=el('div',null,'scheme-choices');
    cards.setAttribute('role','group');cards.setAttribute('aria-label','制作路线');
    for(const id of ['previs','direct']){
      const b=button('',()=>selectRoute(id));b.dataset.scheme=id;b.setAttribute('aria-pressed',String(id===route));
      b.innerHTML='<svg viewBox="0 0 32 34" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="'+designs[id]+'"/></svg>';
      b.append(el('strong',titles[id]),el('small',id==='previs'?'用白模预演空间与运镜':'用分镜和参考图编排片段'));cards.append(b);
    }
    area.append(cards);
    if(route)planning();
  }

  function planning(){
    const selected=route,origin=plan.projectId||scope,originPlan=plan,conn=db,revision=sequence;
    const pref=textDraft('scheme-settings',selected),saved=pref.read()||plan.program?.schemeSettings||{};
    const source=plan.project?.frame?.scriptSettings||{};
    const board=el('div',null,'scheme-config'),fields=module(selected==='previs'?'摄影设置':'片段承接','scheme-fields'),actions=module('制作方案','scheme-submit');
    const options={route:selected};
    if(selected==='previs'){
      const parameters=el('div',null,'scheme-parameters');fields.append(parameters);
      for(const [key,label,min,max,unit] of [['minSpecialShotPercent','特殊镜头占比',0,100,'%'],['maxShotSeconds','最长镜头时长',1,120,'秒']]){
        const control=el('label',label),input=el('input');input.type='number';input.min=min;input.max=max;input.step='any';
        input.placeholder='不限';input.value=saved[key]??source[key]??'';if(input.value!=='')options[key]=Number(input.value);
        input.oninput=()=>{if(input.value==='')delete options[key];else options[key]=Number(input.value);pref.write(options)};
        control.append(input,el('small',unit));parameters.append(control);
      }
    }else{
      options.continuity=saved.continuity||'previous';
      const modes=el('div',null,'scheme-options');modes.setAttribute('role','group');modes.setAttribute('aria-label','片段承接');fields.append(modes);
      for(const [id,name] of [['previous','尾帧沿用'],['independent','单片段生成']]){
        const b=button(name,()=>{options.continuity=id;pref.write(options);for(const n of modes.children)n.setAttribute('aria-pressed',String(n===b))});
        b.setAttribute('aria-pressed',String(options.continuity===id));modes.append(b);
      }
    }
    const waiting=routeLocked(),refs=new Set(),resolution=el('div',null,'scheme-resolution');let choices,video;
    const complete=plan.state?.programMatchesPlanningStory!==false&&(plan.projectId?schemeComplete(plan.program):plan.records.length>0&&plan.records.every(r=>r.text?.trim()));
    const recovery=()=>plan.projectId?schemeRecovery(plan.state,readSchemeJob(plan.projectId),options):undefined;
    const startLabel=()=>recovery()?.label||(complete?'重新生成':'生成');
    const showFailure=(error,stopped=recovery())=>{
      const detail=schemeFailureDetails(error,stopped);
      showRetry(status,[stopped?.stage,detail.reasons[0],detail.progress].filter(Boolean).join(' · '));
      if(detail.reasons.length>1||detail.raw&&detail.raw!==detail.reasons[0]){
        const disclosure=el('details');disclosure.append(el('summary','查看具体原因'));
        const reasons=el('ul');for(const reason of detail.reasons)reasons.append(el('li',reason));
        disclosure.append(reasons);
        status.append(disclosure);
      }
    };
    const updateRecovery=()=>{if(waiting||requesting.has(origin))return;start.textContent=startLabel();if(recovery())showFailure(undefined);};
    fields.addEventListener('change',updateRecovery);
    fields.addEventListener('click',updateRecovery);
    const start=button(waiting?'生成中…':startLabel(),async()=>{
      for(const input of fields.querySelectorAll('input'))if(!input.reportValidity())return;
      if(routeLocked())return;requesting.add(origin);fields.inert=true;start.disabled=true;start.setAttribute('aria-busy','true');start.textContent='生成中…';start.classList.add('is-generating');status.textContent='';resolution.replaceChildren();
      const stillHere=()=>d.open&&sequence===revision&&route===selected&&(!originPlan.projectId||activeProjectId()===origin);
      try{
        await trackJob({station:'prompts',title:titles[selected]+' · 生成提示词',projectId:plan.projectId,key:'scheme:'+origin,scheme:true},async reportProgress=>{
          if(originPlan.projectId){await generateScheme(originPlan,{...options},choices?[...refs]:undefined,(progress,id)=>{
            reportProgress(progress,id);
            if(d.open&&route===selected&&activeOrigin()===origin)showSchemeProgress(progress);
          });return}
          if(!conn||!originPlan.shots.length)throw Error('请先生成分场。');
          reportProgress({stage:'writing',completed:0,total:originPlan.shots.length,current:1,unit:'段'});
          const tx=conn.transaction('studio','readwrite'),store=tx.objectStore('studio');
          for(const [i,shot] of originPlan.shots.entries()){
            const text=['【本段剧情】',shot.action||shot.source||shot.scene,'【镜头与画面】',shot.camera||shot.scene,'【声音】',shot.sound||'现场环境声'].join('\n');
            store.put({...originPlan.records[i],index:i,mode:i&&options.continuity!=='independent'?'previous':'independent',text},['shot-prompt',originPlan.scope,i]);
          }
          await done(tx);
        });
        if(stillHere()){
          const updated=await readShotPlan(conn);
          if(stillHere()){plan=updated;({scope,records}=plan);status.textContent=updated.error}
        }
      }catch(e){
        if(stillHere()){
          const refreshed=e.schemeRecovery?.task?.id?await invoke('frame.state',{projectId:origin}).catch(()=>undefined):undefined;
          if(!stillHere())return;
          if(refreshed)plan.state=refreshed;
          showFailure(e,e.schemeRecovery||recovery());
          if(e.chooseRefs&&!choices){choices=el('div',null,'prompt-ref-list');choices.setAttribute('role','group');choices.setAttribute('aria-label','参考素材');fields.append(choices);
            for(const asset of originPlan.assets.filter(a=>a.active)){const b=button(asset.name,()=>{if(!refs.delete(asset.id))refs.add(asset.id);b.setAttribute('aria-pressed',String(refs.has(asset.id)));start.disabled=!refs.size});b.setAttribute('aria-pressed','false');choices.append(b)}
          }
          if(e.station)resolution.append(stationLink('前往'+({script:'剧本',shots:'分场',assets:'资产柜'}[e.station]),e.station));
        }
        if(stillHere())return;
      }finally{
        requesting.delete(origin);
        if(d.open&&route===selected&&activeOrigin()===origin)showSchemeProgress();
        fields.inert=false;start.disabled=!!choices&&!refs.size;start.classList.remove('is-generating');
        start.textContent=startLabel();start.removeAttribute('aria-busy');
        watchBackend();window.dispatchEvent(new Event('studio:progress'));
      }
      if(stillHere())render();
      else if(d.open&&activeOrigin()===origin){
        const turn=sequence,updated=await readShotPlan(conn);
        if(d.open&&turn===sequence&&activeOrigin()===origin){plan=updated;({scope,records}=updated);render()}
      }
    });
    const hasDraft=schemeHasEditableDraft(plan.program);
    const hasEarlierVideoWork=hasDraft||schemeComplete(plan.program)||plan.project?.frame?.programs?.some(program=>schemeComplete(program)||schemeHasEditableDraft(program))||plan.videoTasks?.some(task=>task.status==='completed'&&task.filePath);
    if(complete||hasEarlierVideoWork){
      video=stationLink('前往视频生成 →','video');
      if(complete)video.className='generate';
    }
    if(complete&&video)actions.append(video);
    start.className=!complete||waiting?'generate':'scheme-regenerate';start.dataset.generating='';start.disabled=waiting;start.classList.toggle('is-generating',waiting);start.setAttribute('aria-busy',String(waiting));fields.inert=waiting;actions.append(start);
    if(!complete&&video)actions.append(video);
    const progressLine=el('small',null,'scheme-progress');progressLine.setAttribute('role','status');progressLine.hidden=true;actions.append(progressLine);
    actions.append(resolution);
    const review=[...new Set(plan.program?.qualityWarnings||[])];
    if(hasDraft||review.length){
      const issues=el('details');issues.append(el('summary',hasDraft?'方案已保存 · 有片段待处理':'方案核对提醒'));
      const details=new Set(review);
      for(const [index,segment] of (plan.program?.segments||[]).entries())if(segment.preparationIssue?.prompt===segment.prompt&&!review.some(warning=>warning.includes(segment.preparationIssue.message)))details.add(`第 ${index+1} 段：${segment.preparationIssue.message}`);
      const list=el('ul');for(const reason of details)list.append(el('li',reason));
      issues.append(list);actions.append(issues);
    }
    board.append(fields,actions);area.append(board);
    if(waiting)restoreProgress(plan.state);
    else if(recovery())showFailure(undefined);
  }
  async function persist(onLeave=false){
    if(!pending.size)return true;
    if(!db)return false;busy=true;d.inert=true;
    try{
      if(plan.projectId){
        const key=['pending-prompts',scope];
        const stash=()=>stored(db,true,[...pending].map(i=>({i,record:records[i]})),key);
        await stash();
        try{await saveNativeShots(plan,pending,records)}catch(error){
          // Successful segments were removed from pending by the native writer.
          await stash();if(onLeave)return true;throw error;
        }
        await stored(db,true,[],key);
      }else{const tx=db.transaction('studio','readwrite'),store=tx.objectStore('studio');
      for(const i of pending)store.put({...records[i],index:i},['shot-prompt',scope,i]);
      await done(tx);pending.clear()}status.textContent='';return true;
    }catch(e){status.textContent=e.message||'保存失败。';return false}finally{busy=false;d.inert=false}
  };
  const close=saveOnClose(d,()=>!busy&&persist(true),status);
  d.querySelector('.exit').onclick=close;d.oncancel=e=>{e.preventDefault();close()};d.onclose=()=>{sequence++;clearTimeout(poll);onExit()};
  return {get visible(){return d.open},async open(remainsAtStation,x,y){
    const opening=beginEditor(d,x,y);if(!opening)return;
    const stillHere=()=>opening()&&remainsAtStation();
    await opening.painted;if(!stillHere())return;
    const turn=++sequence;db=await ready();const next=await readShotPlan(db);
    const drafts=db&&next.projectId?await stored(db,false,null,['pending-prompts',next.scope]):null;
    if(turn!==sequence||!stillHere() )return;
    plan=next;({scope,records}=plan);
    const previous=next.state?.frame?.productionRoute||next.program?.route||next.chosenRoute;
    route=routeLocked()||next.program||previous?(previous==='previs'?'previs':'direct'):null;
    pending.clear();
    for(const row of drafts||[]){if(records[row.i]){records[row.i]=row.record;pending.add(row.i)}}
    status.textContent=plan.error;render();revealEditor(d);d.querySelector('.exit').focus({preventScroll:true});
  }};
}
