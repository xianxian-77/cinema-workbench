import {previsReady,promptProgress,previsProgress} from './scheme-progress.js';
import {invoke,serviceMessage} from './production-link.js';
import {startProductionPlan} from './native-shots.js';
import {formatProgramError} from '../../src/shared/frame-program-error.ts';

const delay=()=>new Promise(resolve=>setTimeout(resolve,1600));
const matching=(a,b)=>a?.route===b.route&&(b.route==='direct'?a.continuity===b.continuity:
  a.minSpecialShotPercent===b.minSpecialShotPercent&&a.maxShotSeconds===b.maxShotSeconds);
const jobKey=projectId=>'studio-scheme-job:'+projectId;
const previsRunning=task=>task.status==='planning'||task.status==='rendering';

export function schemeTaskMatchesStory(state,task=state.promptTask){
  return !state.planningStorySignature||task?.planningStorySignature===state.planningStorySignature;
}

export function schemeRecovery(state,chain,settings){
  const task=state?.promptTask;
  if(!task||!settings)return;
  const take=chain?.id===task.id&&matching(chain.settings,settings)&&chain.takeId&&state.previsTasks?.find(item=>item.id===chain.takeId);
  if(take&&['failed','interrupted'].includes(take.status)){
    const index=state.program?.segments.findIndex(segment=>segment.id===take.segmentId)??-1;
    return {task:take,label:'继续白模制作',progress:state.program&&previsProgress(state.program,take),stage:index>=0?`第 ${index+1} 段白模`:'白模制作'};
  }
  if(!['failed','interrupted','cancelled'].includes(task.status)||(task.route||'direct')!==settings.route)return;
  const reason=task.resumeBlockedReason||(!schemeTaskMatchesStory(state,task)?'剧本、分场或制作参数已变化，旧任务不能按当前内容继续。':'')||
    (task.status==='cancelled'?'原任务已停止。':'')||
    (chain?.id!==task.id?'当前方案窗口没有此任务的续写记录。':'')||
    (!matching(chain?.settings,settings)?'片段承接或摄影设置已变化。':'');
  const progress=promptProgress(task),index=task.segmentIndex;
  const finalizing=task.phase==='finalizing'||progress.total&&progress.completed>=progress.total;
  const stage=task.workflow==='structured'?'图文提示词':finalizing?'整集汇总与校验':index>=0?`第 ${index+1} 段${task.phase==='repairing'?'校验':'提示词'}`:'整集规划';
  const label=reason||task.workflow==='structured'||settings.route==='direct'&&!task.completedSegments?'重新生成':finalizing?'继续整集校验':index>=0?`从第 ${index+1} 段继续`:'继续规划';
  return {task,reason,progress,stage,label};
}

export function schemeFailureDetails(error,recovery){
  const raw=error?serviceMessage(error):recovery?.task.error;
  const reasons=raw?formatProgramError(raw).reasons:[];
  if(recovery?.reason&&!reasons.includes(recovery.reason))reasons.push(recovery.reason);
  if(!reasons.length)reasons.push('没有保存具体失败原因。');
  const {completed,total,unit='段'}=recovery?.progress||{};
  const progress=total?`已保存 ${completed} / ${total} ${unit}`:recovery?.progress?`已保存 ${completed} ${unit}`:'';
  const summary=[recovery?.stage,reasons[0],progress,recovery?.label].filter(Boolean).join(' · ');
  return {summary,reasons,progress,raw};
}

export function schemeComplete(program){
  return !!program?.segments?.length&&program.segments.every(s=>s.prompt?.trim()&&((s.route||program.route)!=='previs'||s.previs));
}

export function schemeHasEditableDraft(program){
  return !!program?.segments?.some(segment=>(segment.route||program.route)!=='previs'&&segment.preparationIssue&&segment.preparationIssue.prompt===segment.prompt);
}

export function readSchemeJob(projectId){
  try{return JSON.parse(localStorage.getItem(jobKey(projectId))||'null')}catch{return null}
}

// Recover the count from the native task and current adopted program after a reload.
export function savedSchemeActivity(state,chain){
  const task=state.promptTask;
  if(!chain?.settings||!task||task.id!==chain.id||!schemeTaskMatchesStory(state,task))return;
  if(chain.settings.route==='previs'&&chain.takeId){
    const program=state.program,take=state.previsTasks?.find(t=>t.id===chain.takeId);
    if(!take||!program||(program.id!==take.programId&&program.id!==take.adoptedProgramId))return;
    return {id:take.id,createdAt:take.createdAt,status:previsRunning(take)?'running':take.status,progress:previsProgress(program,take)};
  }
  return {id:task.id,createdAt:task.createdAt,status:task.status,progress:promptProgress(task)};
}

// The service owns every job. Remember its identity so reopening the window can
// continue a partially rendered plan without repeating the completed segments.
export async function generateScheme(plan,settings,refs,reportProgress=()=>{}){
  const projectId=plan.projectId,key=jobKey(projectId),call=(action,data)=>invoke(action,{projectId,...data});
  const read=()=>call('frame.state',{});
  const saved=readSchemeJob(projectId);
  let chain=saved&&matching(saved.settings,settings)?saved:null,state=await read(),job;
  if(state.frame.productionRoute&&state.frame.productionRoute!==settings.route)throw Error('当前制作路线已切换。');
  if(chain&&chain.id===state.promptTask?.id){
    job=state.promptTask;
    if(job.status==='cancelled'||job.resumeBlockedReason||!schemeTaskMatchesStory(state,job))chain=null;
    else if(['failed','interrupted'].includes(job.status)){
      job=await call('frame.program.resume',{id:job.id});
      if(job.id!==chain.id){chain={id:job.id,settings,basedOn:state.program?.id??null};localStorage.setItem(key,JSON.stringify(chain));}
    }
  }else chain=null;
  if(!chain){
    const basedOn=state.frame.selectedProgramId||state.program?.id||null;
    job=await startProductionPlan(plan,null,refs,settings);
    if(!schemeTaskMatchesStory(state,job)){
      // The native command can prepare shots from the adopted scene sheet before it starts the job.
      state=await read();
      if(state.promptTask?.id!==job.id||!schemeTaskMatchesStory(state,job))
        throw Error('上一次方案仍在后台处理，结束后可按当前剧本和分场生成。');
    }
    chain={id:job.id,settings,basedOn};localStorage.setItem(key,JSON.stringify(chain));
  }
  reportProgress(promptProgress(job),job.id);
  while(job.status==='running'){
    await delay();state=await read();job=state.promptTask;
    if(job?.id!==chain.id)throw Error('当前生成任务已切换。');
    if(job.status==='running')reportProgress(promptProgress(job),job.id);
  }
  if(job.status!=='completed')throw Object.assign(Error(job.error||'没有保存具体失败原因。'),{schemeRecovery:schemeRecovery(state,chain,settings)});
  const savedInHistory=(message='当前采用的方案已变化，新结果已保存到制作方案历史。')=>{
    if(readSchemeJob(projectId)?.id===chain.id)localStorage.removeItem(key);
    return Object.assign(Error(message),{savedInHistory:true});
  };
  const checkStory=state=>{
    if(!schemeTaskMatchesStory(state,job))throw savedInHistory('当前剧本或分场已变化，生成结果已保存在方案历史。');
  };
  state=await read();checkStory(state);
  // The service may have adopted the take just before the renderer was closed.
  const adopted=chain.takeId&&state.previsTasks?.find(t=>t.id===chain.takeId&&t.adoptedProgramId===state.program?.id);
  if(adopted&&state.program?.segments.some(s=>s.id===adopted.segmentId&&s.previs?.taskId===adopted.id&&previsReady(s))){
    chain.programId=state.program.id;delete chain.takeId;localStorage.setItem(key,JSON.stringify(chain));
  }
  const expected=chain.programId||job.programId;
  if(!expected)throw Error('生成任务没有返回可采用的制作方案。');
  if(state.program?.id!==expected){
    const current=state.program?.id??null,route=state.frame.productionRoute??state.program?.route??'direct';
    if(route!==settings.route||current!==(chain.basedOn??null)||chain.programId)
      throw savedInHistory();
    try{await call('frame.program.select',{programId:expected,expectedProgramId:current,expectedRoute:route,...(state.planningStorySignature?{expectedStorySignature:state.planningStorySignature}:{})})}
    catch(error){
      const latest=await read();checkStory(latest);
      if((latest.program?.id??null)!==current||(latest.frame.productionRoute??latest.program?.route??'direct')!==route)throw savedInHistory();
      throw error;
    }
    state=await read();checkStory(state);
    if(state.program?.id!==expected)throw savedInHistory();
  }
  if(settings.route==='previs'){
    for(const id of state.program.segments.map(s=>s.id)){
      const segment=state.program.segments.find(s=>s.id===id);
      if(previsReady(segment))continue;
      let take=state.previsTasks?.find(t=>t.programId===state.program.id&&t.segmentId===id&&t.id===chain.takeId);
      reportProgress(previsProgress(state.program,take||{segmentId:id,status:'planning'}),take?.id||job.id);
      if(take&&['failed','interrupted'].includes(take.status))take=await call('frame.previs.resume',{id:take.id});
      if(!take||take.status==='cancelled')take=await call('frame.previs.generate',{segmentId:id});
      chain.takeId=take.id;localStorage.setItem(key,JSON.stringify(chain));
      while(previsRunning(take)){
        reportProgress(previsProgress(state.program,take),take.id);
        await delay();state=await read();checkStory(state);
        if(state.program?.id!==(chain.programId||job.programId))throw Error('已切换方案，白模结果保留在任务中心。');
        const latest=state.previsTasks?.find(t=>t.id===take.id);
        if(!latest)throw Error('找不到白模任务。');take=latest;
      }
      if(take.status!=='review'&&take.status!=='completed')throw Object.assign(Error(take.error||'白模尚未完成。'),{schemeRecovery:schemeRecovery(state,chain,settings)});
      reportProgress(previsProgress(state.program,take),take.id);
      checkStory(await read());state=await call('frame.previs.adopt',{id:take.id});
      chain.programId=state.program.id;delete chain.takeId;localStorage.setItem(key,JSON.stringify(chain));
    }
  }
  if(!schemeComplete(state.program)&&!(settings.route==='direct'&&schemeHasEditableDraft(state.program)))throw Error('方案尚有片段缺少提示词。');
  localStorage.removeItem(key);return state.program;
}
