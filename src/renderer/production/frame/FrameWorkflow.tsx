import {usePageVisibility} from '../../app/PageVisibility';
import {useCachedResource} from '../../app/task-cache';
import {frameResource, releaseFrameResource} from '../read-resources';
import type {ProductionAction} from '../../../shared/production-commands';
import {useProductionActions, useProductionData, useProductionEditing, useProductionNavigation} from '../shared';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {createPortal} from 'react-dom';
import { ArrowRight, CircleAlert, LoaderCircle } from 'lucide-react';
import type { FrameStage } from '../../../shared/frame-types';
import {needsTaskResolution} from '../../../shared/task-state';
import { Button, type ProductionFocus } from '../shared';
import { EditingPanel } from '../EditingPanel';
import { FrameScript, FrameShots } from './FrameScript';
import { FrameAssets } from './FrameAssets';
import { FrameProgram, FrameVideos } from './FrameProgram';
import { frameNavigation, frameStageForFocus, frameStageUnlocked, frameAvailableStage } from './model';
import {previsRunning} from './FramePrevis';
import {ProductionMeadow} from '../ProductionMeadow';
import {BackgroundGenerationContext,GenerationWait,type BackgroundGenerationEntry} from '../GenerationWait';
import {QuestRail} from './QuestRail';
import {FrameAutomationBudget} from './FrameAutomationBudget';
import {useStoryUpdate} from './useStoryUpdate';
import {StoryUpdatePanel} from './StoryUpdatePanel';
import './frame.css';
import './reference-design-mode.css';
import './quest-rail.css';
import './screenplay-workspace.css';
import './shots-desk.css';
import './shot-action-revision.css';
import './atmosphere.css';

// Per-episode navigation survives visits to project references; no project content is stored here.
const rememberedStages = new Map<string, FrameStage>();

export function FrameWorkflow({initialStage,meadowFooter}:{initialStage?:FrameStage;meadowFooter?:HTMLElement|null}) {
  const {act, busy} = useProductionActions(), {project, tasks} = useProductionData(), {hasUnsaved} = useProductionEditing(), {focus} = useProductionNavigation();
  const reportBackgroundGeneration=useContext(BackgroundGenerationContext);
  const [stage,setStage]=useState<FrameStage>(()=>rememberedStages.get(project.id)||initialStage||'script');
  const initialStageRef=useRef(initialStage);
  const restoredStage=useRef(rememberedStages.has(project.id));
  const defaultStageResolved=useRef(false);
  const handledFocus=useRef<ProductionFocus | null | undefined>(undefined);
  useEffect(()=>{rememberedStages.set(project.id,stage);},[project.id,stage]);
  const pageActive = usePageVisibility();
  const cache = useMemo(() => frameResource(project.id), [project.id]);
  const snapshot = useCachedResource(cache, pageActive);
  const [localError, setError] = useState('');
  useEffect(() => {setError('');}, [stage, project.id]);
  const state = snapshot.value || undefined, error = localError || snapshot.error;
  const refresh = useCallback(() => {setError(''); return cache.refresh().catch(() => undefined);}, [cache]);
  useEffect(() => () => releaseFrameResource(project.id, cache), [project.id, cache]);
  const heading=useRef<HTMLElement>(null);
  useLayoutEffect(()=>{heading.current?.scrollIntoView({block:'nearest'});},[project.id,stage]);
  const taskVersion=useMemo(()=>stage==='video'?tasks.filter(task=>task.kind==='video').map(task=>[
    task.id,task.status,task.filePath||'',task.submissionState||'',task.remoteResolution||'',
    task.frame?.programId||'',task.frame?.segmentId||'',task.frame?.inputSignature||''
  ].join(':')).join('|'):'',[tasks,stage]);
  useEffect(()=>{cache.invalidate();},[cache,project.updatedAt,taskVersion]);
  const previsActive=useMemo(()=>!!state?.previsTasks?.some(previsRunning),[state?.previsTasks]);
  const backgroundEntries=useMemo<BackgroundGenerationEntry[]>(()=>[
    ...(state?.promptTask?.status==='running'?[{id:`frame-prompt:${state.promptTask.id}`,title:'正在生成制作方案',projectId:project.id,project:project.title,action:'frame.program.generate'}]:[]),
    ...(state?.previsTasks||[]).filter(previsRunning).map(task=>({id:`frame-previs:${task.id}`,title:[state?.program?.segments.find(segment=>segment.id===task.segmentId)?.title,'正在制作预演'].filter(Boolean).join(' · '),projectId:project.id,project:project.title})),
  ],[state?.promptTask?.id,state?.promptTask?.status,state?.previsTasks,state?.program,project.id,project.title]);
  const backgroundSource=`frame:${project.id}`;
  useEffect(()=>{if(pageActive)reportBackgroundGeneration?.(backgroundSource,backgroundEntries);},[reportBackgroundGeneration,backgroundSource,backgroundEntries,pageActive]);
  useEffect(()=>()=>reportBackgroundGeneration?.(backgroundSource,[]),[reportBackgroundGeneration,backgroundSource]);
  useEffect(()=>{
    if(!pageActive)return;
    if(!previsActive&&state?.promptTask?.status!=='running'&&state?.frame.automation?.status!=='running')return;
    const timer=window.setInterval(()=>{if(document.visibilityState!=='hidden')void refresh();},2000);return()=>window.clearInterval(timer);
  },[refresh,pageActive,state?.promptTask?.status,state?.frame.automation?.status,previsActive]);
  useEffect(()=>{
    if(!focus){handledFocus.current=undefined;return;}
    if(handledFocus.current===focus || !state)return;
    const target=frameStageForFocus(focus,state?.program?.segments.map(segment=>segment.id)||[],tasks.find(task=>task.id===focus.taskId)?.kind);
    if(target)setStage(frameAvailableStage(state,target));handledFocus.current=focus;
  },[focus,state,tasks]);
  useEffect(()=>{if(initialStageRef.current!==initialStage){initialStageRef.current=initialStage;if(initialStage&&!focus)setStage(frameAvailableStage(state,initialStage));}},[initialStage,focus,state]);
  useEffect(()=>{
    if(!state||defaultStageResolved.current)return;
    defaultStageResolved.current=true;
    if(!restoredStage.current&&!focus&&initialStage==='video'&&state.ready?.assets&&!state.ready?.prompts&&!state.readySegmentPlanIds?.length)setStage('prompts');
  },[state,focus,initialStage]);
  const run=async(action:ProductionAction,payload:Record<string,unknown>={})=>{
    const result=await act(action,{projectId:project.id,...payload});
    if(result!==undefined)await cache.refreshAfterMutation().catch(()=>undefined);
    return result;
  };
  const simpleAssets=project.frame?.assetWorkflow==='simple';
  const storyUpdate=useStoryUpdate(state,!simpleAssets&&pageActive&&stage==='prompts',run);
  useEffect(()=>{if(state&&!frameStageUnlocked(state,stage))setStage(frameAvailableStage(state,stage));},[state,stage]);
  const navigate=(next:FrameStage)=>{if(!frameStageUnlocked(state,next)||busy)return;if(next===stage){heading.current?.scrollIntoView({block:'nearest'});return;}if(hasUnsaved()&&!window.confirm('当前阶段有未保存的修改，确定离开吗？'))return;defaultStageResolved.current=true;setStage(next);};
  const index=frameNavigation.findIndex(item=>item.id===stage);
  const current=frameNavigation[index];
  const automation=state?.frame.automation,usage=state?.automationUsage;
  const automationStage=automation?.stage==='previs'?'白模预演':frameNavigation.find(item=>item.id===automation?.stage)?.label||automation?.stage||'待核对';
  const unresolved=useMemo(()=>tasks.filter(task=>task.projectId===project.id&&needsTaskResolution(task)),[tasks,project.id]);
  const whiteReview=useMemo(()=>state?.previsTasks?.some(task=>task.current&&['review','completed'].includes(task.status)&&state.program?.segments.find(segment=>segment.id===task.segmentId)?.previs?.taskId!==task.id)??false,[state?.previsTasks,state?.program?.segments]);
  const retryExhausted=automation?.retryExhausted===true;
  const modelBudgetExhausted=!!automation&&!!usage&&usage.modelCalls>=automation.maxModelCalls;
  const submissionBudgetExhausted=!!automation&&!!usage&&(usage.submissions>=automation.maxSubmissions||usage.projectSubmissions>=usage.projectSubmissionLimit);
  const automationNext=unresolved.length?'先在任务队列查询原请求或人工核对结果；结果不明时不要重新生成。':whiteReview?'先在制作方案预览白模并采用准确版本，再继续自动制作。':retryExhausted?'已达到重试上限，可追加额度后继续原轮次。':modelBudgetExhausted?'文字额度已用完，已有产物仍可继续处理；需要文字调用时会暂停。':submissionBudgetExhausted?'生成提交额度已用完，仍可继续核对已有产物；后续需要新提交时会暂停，可按需追加额度。':'先核对下方暂停原因及当前阶段的产物；处理后可继续原任务，累计次数会保留。';
  return <div className="frame-workflow frame-horizontal">
    {!reportBackgroundGeneration&&!busy&&backgroundEntries.length>0&&<GenerationWait persistAcrossPages minimizeOnPageLeave title={backgroundEntries.at(-1)!.title} entries={backgroundEntries}/>}
    <QuestRail railRef={heading} state={state} stage={stage} busy={!!busy} onSelect={navigate}/>
    <main className="frame-main" data-stage={stage}>

      {stage!=='shots'&&<header className={`frame-page-heading ${stage==='script'?'is-script-heading':stage==='assets'?'is-asset-heading':stage==='prompts'?'is-program-heading':''}`}><div><h2>{current.label}</h2>{(stage==='assets'||stage==='prompts')&&<ProductionMeadow/>}{stage!=='assets'&&stage!=='prompts'&&<p>{current.detail}</p>}</div></header>}
      {(state?.frame.automation?.status==='running'||state?.frame.automation?.status==='paused')&&
        <div className="frame-run-controls" role="status" aria-label="自动制作进度">
          <div>
            <strong>自动制作{automation?.status==='paused'?'已暂停':'进行中'} · 当前阶段：{automationStage}</strong>
            <p>{automation?.detail||'尚未记录具体进度，请重新读取。'}</p>
            {usage&&automation?<p>本轮生成提交：已用 {usage.submissions} / {automation.maxSubmissions} 次，剩余 {Math.max(0,automation.maxSubmissions-usage.submissions)} 次；文字调用：已记录 {usage.modelCalls} / {automation.maxModelCalls} 次，剩余 {Math.max(0,automation.maxModelCalls-usage.modelCalls)} 次。当前集累计提交：{usage.projectSubmissions} / {usage.projectSubmissionLimit} 次。</p>:<p>预算用量暂未读取，请刷新后核对；本轮上限：生成提交 {automation?.maxSubmissions} 次、文字调用 {automation?.maxModelCalls} 次。</p>}
            <p>次数不是金额上限，文字用量不含尚未记录的进行中调用。</p>
            {automation?.status==='paused'&&<>
              <p>{automationNext}</p>
              <Button disabled={!!busy} onClick={()=>navigate(automation.stage==='previs'?'prompts':frameNavigation.find(item=>item.id===automation.stage)?.id||stage)}>查看当前阶段</Button>
              {unresolved.length>0&&<Button onClick={()=>window.dispatchEvent(new CustomEvent('production:open-task-queue'))}>查看原任务</Button>}
            </>}
          </div>
          <div><Button disabled={!!busy||automation?.status==='paused'&&retryExhausted} onClick={()=>{
            if(automation?.status==='paused'&&hasUnsaved()){setError('请先保存当前修改，再继续自动制作。');return;}
            void run(state.frame.automation?.status==='running'?'frame.automation.pause':'frame.automation.resume');
          }}>{state.frame.automation.status==='running'?'暂停自动制作':'继续自动制作'}</Button>
          {automation?.status==='paused'&&usage&&<FrameAutomationBudget key={automation.id} run={automation} usage={usage} retryExhausted={retryExhausted} busy={!!busy} onContinue={async budget=>{
            if(hasUnsaved()){setError('请先保存当前修改，再继续自动制作。');return false;}
            return await run('frame.automation.resume',{budget})!==undefined;
          }}/>}</div>
        </div>}
      {error&&<div className="production-message error" role="alert"><CircleAlert size={16}/>{error}{!localError&&<Button onClick={()=>void refresh()}>重试读取</Button>}</div>}
      {!state?<div className="frame-empty" role="status"><LoaderCircle className="spin"/>正在读取本集制作进度…</div>:<>
        <div key={stage} className="frame-stage-content">
          {stage==='script'&&<FrameScript onAdopted={()=>{void refresh().then(()=>{defaultStageResolved.current=true;});}}/>}
          {stage==='shots'&&<FrameShots breakdownAvailable={state.breakdownAvailable} onNext={async()=>{if(hasUnsaved()){setError('请先保存当前修改，再进入资产。');return;}setStage('assets');}}/>}
          {stage==='assets'&&<FrameAssets ready={!project.archivedAt}/>}
          {stage==='prompts'&&<>{!simpleAssets&&<StoryUpdatePanel view={storyUpdate}/>}<FrameProgram state={state} run={run} onOpenStage={navigate} storyUpdate={simpleAssets?undefined:storyUpdate}/></>}
          {stage==='video'&&<FrameVideos state={state} run={run} onOpenStage={navigate}/>}
          {stage==='edit'&&<EditingPanel/>}
        </div>
        {(stage==='assets'||stage==='prompts'||stage==='video')&&<footer className={`frame-stage-footer${stage==='prompts'?' is-program-footer':''}`}><Button primary disabled={!!busy} onClick={()=>navigate(stage==='assets'?'prompts':stage==='prompts'?'video':'edit')}>进入{stage==='assets'?'方案选择':stage==='prompts'?'视频生成':'剪辑'}<ArrowRight size={15}/></Button></footer>}
      </>}

    </main>
    {stage!=='script' && stage!=='shots' && stage!=='assets' && stage!=='prompts' && meadowFooter && createPortal(<ProductionMeadow/>,meadowFooter)}
  </div>;
}
