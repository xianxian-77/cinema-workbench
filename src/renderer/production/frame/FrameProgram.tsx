import {confirmWorkspaceAction} from '../../app/workspace-confirm';
import type {FrameStoryUpdateController} from './useStoryUpdate';
import {useFrameWorkspace,SegmentReview,SegmentInputs} from './FrameSegmentWorkspace';
import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import type {ProductionAction} from '../../../shared/production-commands';
import type {ProductionProject} from '../../../shared/production-types';
import {useProductionActions, useProductionData, useProductionEditing, useProductionNavigation} from '../shared';
import {ScriptDialog} from './ScriptDialog';
import {TaskRecovery} from '../panels/TaskPanel';
import {canQueryOriginalMedia} from '../../../shared/task-state';
import {PlanChoice} from '../../app/PlanChoice';
import {RemovalButton} from '../../app/RemovalButton';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Box, Clock3, Copy, Film, Image, Link2, RefreshCw, Scissors, SlidersHorizontal, Sparkles, Unlink } from 'lucide-react';import type { FrameStage, FrameState, FrameVideoProgram, FrameVideoSegment } from '../../../shared/frame-types';
import { Button, ProductionNavigationOverride, Media, stamp, statuses, useDirty } from '../shared';
import { frameTaskBlocked, frameVideoTaskLabel, projectFrame, segmentTasks, videoBlockReason } from './model';
import {framePlanningCharacter,framePlanningReferenceUsable,frameDefaultPlanningReferenceIds,frameUniqueSourceAssetIds} from '../../../shared/frame-asset-state';
import {frameProgramPlanningSettings} from '../../../shared/frame-planning';
import {frameAllowsReferenceDrafts} from '../../../shared/frame-references';
import {FramePrevis,FrameRouteSelector,previsRunning} from './FramePrevis';
import {frameProgramRoute,frameSegmentRoute} from '../../../shared/frame-routes';
import {videoSequenceStatus} from './media-activity';
import {ProgramProgress} from './ProgramProgress';
import {useProgramOutputMotion} from './useProgramProcessingMotion';
import {PromptReferenceShelf} from './PromptReferences';
import {PromptReferenceEditor} from './PromptReferenceEditor';
import {ProgramPlanningDialog} from './ProgramPlanningDialog';
import {onRequestedRetake, usePublishPlayingVideo} from '../../assistant/video-playback';
import {AtmosphereCropDialog} from './AtmosphereCropDialog';

type VideoPromptDraft={text:string;base:string};
type VideoDrafts=Record<string,VideoPromptDraft>;

type ProgramProps={state:FrameState;run:(action:ProductionAction,payload?:Record<string,unknown>)=>Promise<unknown>;onOpenStage?:(stage:FrameStage)=>void;storyUpdate?:FrameStoryUpdateController};export function FrameProgram(props:ProgramProps) {
  const {project} = useProductionData(), {focus} = useProductionNavigation(), editing = useProductionEditing(), actions = useProductionActions();
  const [selectedId,setSelectedId]=useState(focus?.kind==='frame-prompt'?focus.id:'');
  const [dismissedHistory,setDismissedHistory]=useState('');
  const [previewProgramId,setPreviewProgramId]=useState('');
  const currentProgram=props.state.program;
  const persistedFrame=projectFrame(project);
  const projectPrograms=props.state.frame.programs?.length?props.state.frame.programs:persistedFrame?.programs||[];
  const requestedProgram=focus?.kind==='frame-prompt'&&focus.programId?projectPrograms.find(program=>program.id===focus.programId):undefined;
  useEffect(()=>{if(focus?.kind==='frame-prompt'&&props.state.program?.segments.some(segment=>segment.id===focus.id))setSelectedId(focus.id);},[focus,props.state.program?.id]);
  const focusedTask=focus?.kind==='frame-prompt'&&focus.taskId?props.state.previsTasks?.find(task=>task.id===focus.taskId&&task.projectId===project.id):undefined;
  const sourceProgram=focusedTask&&(projectPrograms.find(program=>program.id===focusedTask.adoptedProgramId)||projectPrograms.find(program=>program.id===focusedTask.programId));
  const sourceSegment=sourceProgram?.segments.find(segment=>segment.id===focusedTask?.segmentId);
  const exactFocus=focusedTask&&sourceSegment?{...focus!,id:sourceSegment.id}:focus;
  useEffect(()=>{if(focusedTask)setSelectedId(focusedTask.segmentId);},[focusedTask?.id]);
  const currentSegment=props.state.program?.segments.find(segment=>segment.id===focusedTask?.segmentId);
  const historical=!!focusedTask&&(!currentSegment||(currentSegment.route||props.state.program?.route||'direct')!=='previs'||focusedTask.current===false);
  const detachedPreview=!!(focus?.kind==='frame-prompt'&&(
    focus.taskId&&!focusedTask&&dismissedHistory!==focus.taskId||
    focus.programId&&dismissedHistory!==focus.programId&&focus.programId!==props.state.program?.id
  ))||!!(historical&&sourceProgram&&sourceSegment&&dismissedHistory!==focusedTask!.id);
  const outputMotion=useProgramOutputMotion(props.state.promptTask,!detachedPreview);
  const previewProgram=projectPrograms.find(item=>item.id===previewProgramId);
  const previewIsCurrent=previewProgram?.id===currentProgram?.id;
  const previewDialog=previewProgram&&<ScriptDialog title={`方案 v${previewProgram.versionNumber??previewProgram.revision} · 预览`} className="program-history-preview" onClose={()=>setPreviewProgramId('')} footer={<Button primary disabled={!!actions.busy||previewIsCurrent} onClick={async()=>{if(previewIsCurrent)return;if(editing.hasUnsavedScope?.('frame-program')&&!window.confirm('当前有未保存修改，采用此方案会切换编辑版本，是否继续？'))return;if(await props.run('frame.program.select',{programId:previewProgram.id,expectedProgramId:currentProgram?.id}))setPreviewProgramId('');}}>{previewIsCurrent?'当前已采用':'采用此方案'}</Button>}>{previewProgram.segments.map(segment=><section key={segment.id}><h4>{segment.title} · {segment.duration} 秒</h4><pre className="frame-readable">{segment.prompt}</pre></section>)}</ScriptDialog>;

  if(focus?.kind==='frame-prompt'&&focus.taskId&&!focusedTask&&dismissedHistory!==focus.taskId)return <section className="frame-panel" role="status"><p>此白模版本已不存在</p><Button onClick={()=>setDismissedHistory(focus.taskId!)}>返回当前制作方案</Button></section>;
  if(focus?.kind==='frame-prompt'&&focus.programId&&dismissedHistory!==focus.programId&&focus.programId!==props.state.program?.id)return <section className="frame-panel" aria-label="历史制作方案预览"><div className="frame-toolbar"><h3>{requestedProgram?`制作方案 · v${requestedProgram.versionNumber??requestedProgram.revision}`:'此方案版本已不存在'}</h3><Button onClick={()=>setDismissedHistory(focus.programId!)}>返回当前制作方案</Button></div>{requestedProgram&&(focus.id?requestedProgram.segments.filter(segment=>segment.id===focus.id):requestedProgram.segments).map(segment=><section key={segment.id}><h4>{segment.title}</h4><pre className="frame-readable" tabIndex={0}>{segment.prompt}</pre></section>)}</section>;

  if(historical&&sourceProgram&&sourceSegment&&dismissedHistory!==focusedTask!.id)return <ProductionNavigationOverride focus={exactFocus}><section className="frame-panel" aria-label="历史白模预览"><div className="frame-toolbar"><div><h3>{sourceSegment.title} · 白模任务</h3><p className="frame-muted">正在查看任务对应的历史版本，当前制作路线与方案保持不变。</p></div><Button onClick={()=>setDismissedHistory(focusedTask!.id)}>返回当前制作方案</Button></div><FramePrevis key={focusedTask!.id} state={{...props.state,program:sourceProgram}} segment={sourceSegment} run={props.run} disabled readOnly/></section></ProductionNavigationOverride>;
  // A successful version switch owns a fresh draft, even when segment IDs are reused.
  return <div ref={outputMotion} className="program-motion-root">{previewDialog}<ProductionNavigationOverride focus={historical?undefined:exactFocus}><FrameProgramEditor key={`${project.id}:${props.state.program?.id||'new'}:${props.state.frame.productionRoute||'direct'}`} {...props} onPreview={setPreviewProgramId} selectedId={selectedId} onSelect={setSelectedId}/></ProductionNavigationOverride></div>;}

function FrameProgramEditor({state,run,onOpenStage,selectedId,onSelect,onPreview,storyUpdate}:ProgramProps & {selectedId:string;onSelect:(id:string)=>void;onPreview:(id:string)=>void}) {
  const {busy} = useProductionActions(), {project} = useProductionData(), {hasUnsavedScope} = useProductionEditing();
  const {goToStage} = useProductionNavigation();
  const [planningExpanded,onPlanningExpandedChange]=useState(false);
  const [revisionMode,setRevisionMode]=useState<'all'|'current'|null>(null);
  const [revisionInstructions,setRevisionInstructions]=useState('');
  const [revisionSubmitting,setRevisionSubmitting]=useState(false);
  const savedSettings=state.program?frameProgramPlanningSettings(state.program):state.frame.routePlanning?.[state.frame.productionRoute||'direct'];
  const savedNotes=savedSettings?.notes??state.promptTask?.notes??'';
  const [notes,setNotes]=useState(savedNotes);
  const [baseNotes,setBaseNotes]=useState(savedNotes);
  const validReference=(id:string)=>project.assets.some(asset=>asset.id===id&&framePlanningReferenceUsable(project,asset));
  const storedRoles=savedSettings?.referenceAssetIds.filter(id=>{
    const asset=project.assets.find(item=>item.id===id);
    return !id.startsWith('script-ref:')&&(!asset||framePlanningCharacter(asset));
  });
  const storedReferenceIds=storedRoles?.length||!savedSettings?.referenceAssetIds.length?storedRoles??frameDefaultPlanningReferenceIds(project):frameDefaultPlanningReferenceIds(project);
  const availableSavedIds=frameUniqueSourceAssetIds(project,storedReferenceIds.filter(validReference));
  // Keep every unavailable selection visible to the settings transaction, even when
  // a valid same-source image represents its gallery card. Saving must not revive hidden stale IDs.
  const savedReferenceIds=[...new Set(storedReferenceIds.filter(id=>!validReference(id)||availableSavedIds.includes(id)))];
  const savedReferenceKey=JSON.stringify(savedReferenceIds);
  const [referenceIds,setReferenceIds]=useState<string[]>(savedReferenceIds);
  const [baseReferenceIds,setBaseReferenceIds]=useState(referenceIds);
  const referencesChanged=JSON.stringify(referenceIds)!==JSON.stringify(baseReferenceIds);
  // Refresh clean fields from the saved configuration, preserving unsaved edits.
  // Only server changes trigger these effects; marking a save clean must not restore old props.
  useEffect(()=>{if(notes===baseNotes){setNotes(savedNotes);setBaseNotes(savedNotes);}},[savedNotes]);
  useEffect(()=>{if(!referencesChanged){setReferenceIds(savedReferenceIds);setBaseReferenceIds(savedReferenceIds);}},[savedReferenceKey]);
  const settingsChanged=notes!==baseNotes||referencesChanged;
  const route=frameProgramRoute(project);
  const allowDrafts=frameAllowsReferenceDrafts(project,route);
  const invalidReferences=referenceIds.length>FRAME_PRODUCT_CAPACITY.referenceSelectionItems||!allowDrafts&&referenceIds.some(id=>!validReference(id));
  const missingReferences=referenceIds.length===0&&!allowDrafts;
  const [copied,setCopied]=useState(false);
  const program=state.program;
  const workspaceState=useFrameWorkspace(program,run,project.assets);
  const [dragId,setDragId]=useState('');
  const [segmentInputsDirty,setSegmentInputsDirty]=useState(false);
  const segments=program?.segments||[];
  const selected=segments.find(item=>item.id===selectedId)||segments[0];
  const [draft,setDraft]=useState(selected?.prompt||'');
  const [base,setBase]=useState(selected?.prompt||'');
  const task=state.promptTask;
  const promptRunning=task?.status==='running';
  const running=promptRunning||!!state.previsTasks?.some(previsRunning);
  const persistedFrame=projectFrame(project);
  const projectPrograms=state.frame.programs?.length?state.frame.programs:persistedFrame?.programs||[];
  const routePrograms=projectPrograms.filter(item=>(item.route||'direct')===route).slice().sort((first,second)=>(second.versionNumber??second.revision)-(first.versionNumber??first.revision)||second.createdAt.localeCompare(first.createdAt));
  const segmentRoute=frameSegmentRoute(project,selected);
  const canReviseSegment = !!selected?.prompt.trim() && segmentRoute !== 'previs' &&
    selected.referenceAssetIds.length > 0 && selected.referenceAssetIds.every(id => {
      const asset = project.assets.find(item => item.id === id);
      if (!asset) return false;
      if (selected.referenceBindings === undefined) return asset.revisions.some(revision => revision.id === asset.adoptedRevisionId && !!revision.imagePath);
      const binding = selected.referenceBindings.find(item => item.assetId === id);
      return !!binding && asset.revisions.some(revision => revision.id === binding.revisionId && revision.imagePath === binding.imagePath && !!revision.imagePath);
    });
  const scriptReady=!!project.script.trim();
  const breakdownReady=state.breakdownAvailable??(project.shots.length>0);
  const planningPrerequisites=scriptReady&&breakdownReady;
  const missingPrerequisite=!scriptReady?{label:'剧本',id:'script' as const,message:'请先填写或导入剧本。'}:{label:'分场',id:'shots' as const,message:'请先生成并采用一份分场。'};
  const currentPlanningReferenceIds=referenceIds;
  const regenerateProgram=()=>{if(storyUpdate?.shouldUpdate){storyUpdate.open();return Promise.resolve(undefined);}return run('frame.program.generate',{notes,referenceAssetIds:currentPlanningReferenceIds});};
  const changed=!!selected&&draft!==selected.prompt;
  const promptConflict=!!selected&&changed&&draft!==base&&base!==selected.prompt;
  const promptTooLong=[...draft].length>FRAME_PRODUCT_CAPACITY.promptChars;
  const notesTooLong=notes.length>FRAME_PRODUCT_CAPACITY.instructionChars;
  const needsPlanningInputs=!program||route==='previs';
  // Existing direct segments retain their own reference bindings and revision requirements.
  // Only new planning needs a non-empty pool and valid planning notes.
  const planningAction=canReviseSegment?undefined:invalidReferences?'检查参考素材':missingReferences?'选择参考素材':needsPlanningInputs&&notesTooLong?'调整补充要求':undefined;
  useDirty('frame-program',changed||settingsChanged||!!revisionInstructions.trim());
  useEffect(()=>{setDraft(selected?.prompt||'');setBase(selected?.prompt||'');},[selected?.id,program?.id]);
  useEffect(()=>{if(draft===base&&selected?.prompt!==base){setDraft(selected?.prompt||'');setBase(selected?.prompt||'');}},[selected?.prompt,draft,base]);
  const switchSegment=(id:string)=>{if(id!==selected?.id&&(!(changed||segmentInputsDirty||hasUnsavedScope?.('frame-program-previs'))||window.confirm('当前片段有未保存修改，确定切换片段吗？'))){onSelect(id);const segment=segments.find(s=>s.id===id);setDraft(segment?.prompt||'');setBase(segment?.prompt||'');}};
  const removeProgram=async(programId:string,revision:number)=>{
    const hasDraft=changed||settingsChanged||hasUnsavedScope?.('frame-program');
    const effects=`移除制作方案 v${revision}？方案会归档，历史视频与任务继续保留。当前版本被移除时，会自动采用同路线可用的上一版。`;
    if(await confirmWorkspaceAction(effects+(hasDraft?'\n当前未保存的提示词或设置会丢失。':'')))void run('frame.program.remove',{programId});
  };
  return <div className="frame-stack program-desk"><aside className="program-tools"><FrameRouteSelector route={route} disabled={!!busy} onChange={next=>{if(next===route)return;if(!(changed||settingsChanged||hasUnsavedScope?.('frame-program'))||window.confirm('当前有未保存的修改，确定切换制作路线吗？'))void run('frame.route.set',{route:next});}}/>{!!routePrograms.length&&<details className="program-version-history"><summary>方案历史 · {routePrograms.length}</summary><div className="frame-version-tabs" role="group" aria-label="制作方案历史">{routePrograms.map(item=><div className="program-version-row" key={item.id}><PlanChoice active={item.id===program?.id} disabled={!!busy||running} onClick={()=>onPreview(item.id)}>方案 v{item.versionNumber??item.revision} · {item.segments.length} 段{item.id===program?.id?' · 当前':''}<small>{stamp(item.createdAt)}</small></PlanChoice><RemovalButton label={`移除方案 v${item.versionNumber??item.revision}`} disabled={!!busy||running} onClick={()=>removeProgram(item.id,item.versionNumber??item.revision)}/></div>)}</div></details>}<section className="frame-panel program-command-panel">
    <h3>制作工具</h3><div className="program-tool-buttons">
    <Button onClick={()=>onPlanningExpandedChange(true)}><SlidersHorizontal size={16}/>规划设置{settingsChanged?' · 未保存':''}</Button>
    {planningExpanded&&<ProgramPlanningDialog project={project} notes={notes} referenceIds={referenceIds} running={running} blocked={!!busy} hasProgram={!!program} manualRequirementsBlocked={changed||segmentInputsDirty||!!hasUnsavedScope?.('frame-program-previs')} validReference={validReference} onClose={()=>onPlanningExpandedChange(false)} manualRequirements={program?.manualRequirements} onSave={async(nextNotes,nextReferenceIds,manualRequirements)=>{
      const nextChanged=nextNotes!==baseNotes||JSON.stringify(nextReferenceIds)!==JSON.stringify(baseReferenceIds)||JSON.stringify(manualRequirements)!==JSON.stringify(program?.manualRequirements||[]);
      const nextPlanningIds=JSON.stringify(nextReferenceIds)!==JSON.stringify(baseReferenceIds)||!savedSettings?nextReferenceIds:storedReferenceIds;
      if(program&&nextChanged&&!await run('frame.program.save',{programId:program.id,expectedRevision:program.revision,notes:nextNotes,planningReferenceAssetIds:nextPlanningIds,manualRequirements}))return false;
      setNotes(nextNotes);setReferenceIds([...nextReferenceIds]);
      if(program){setBaseNotes(nextNotes);setBaseReferenceIds([...nextReferenceIds]);}
      return true;
    }}/>}

    <div className="program-actions">
      {storyUpdate?.shouldUpdate?<Button primary disabled={!!busy||running||storyUpdate.busy||changed||settingsChanged} onClick={storyUpdate.open}><Sparkles size={16}/>{storyUpdate.primaryLabel}</Button>:planningAction?<Button primary disabled={!!busy||running||changed} onClick={()=>onPlanningExpandedChange(true)}><SlidersHorizontal size={16}/>{planningAction}</Button>:<>
      {program&&route!=='previs'&&(!canReviseSegment?<Button primary disabled={!!busy||running||!planningPrerequisites||missingReferences||invalidReferences||notesTooLong||changed||segmentInputsDirty} onClick={()=>void regenerateProgram()}><Sparkles size={16}/>重新生成制作方案</Button>:<Button disabled={!!busy||running||changed||settingsChanged||segmentInputsDirty} onClick={()=>setRevisionMode('all')}><RefreshCw size={16}/>重新生成整段</Button>)}
      {program&&canReviseSegment&&<Button primary disabled={!!busy||running||changed||settingsChanged||segmentInputsDirty} onClick={()=>setRevisionMode('current')}><Sparkles size={16}/>修改当前片段</Button>}
      {needsPlanningInputs&&<Button primary disabled={!!busy||running||!planningPrerequisites||missingReferences||invalidReferences||notesTooLong||changed} onClick={async()=>{if(await run('frame.program.generate',{notes,referenceAssetIds:referenceIds})){setBaseNotes(notes);setBaseReferenceIds(referenceIds);}}}><Sparkles size={16}/>{route==='previs'?(program?'重新规划白模片段':'规划白模片段'):'生成制作方案'}</Button>}
      </>}
    </div>
    {!planningPrerequisites&&(!program||!canReviseSegment||needsPlanningInputs)&&<div className="program-prerequisite"><p className="frame-hint" role="status">{missingPrerequisite.message}</p><Button disabled={!!busy} onClick={()=>onOpenStage?onOpenStage(missingPrerequisite.id):goToStage(missingPrerequisite.id==='script'?0:2)}>前往{missingPrerequisite.label}</Button></div>}
  </div></section></aside>
  <div className="program-main">
  {workspaceState.error&&<div role="alert" className="frame-panel">{workspaceState.error}<Button onClick={workspaceState.reload}>重新读取片段状态</Button></div>}
  <details className="frame-overview"><summary>更多</summary><div className="button-row">{!program&&<Button disabled={!!busy||running||!planningPrerequisites} onClick={()=>void run('frame.program.createDraft',{route:route==='previs'?'previs':'direct',expectedProgramId:state.frame.selectedProgramId})}>创建空白方案</Button>}{program&&<Button disabled={!!busy||running||changed||settingsChanged||segmentInputsDirty} onClick={()=>void run('frame.segment.save',{programId:program.id,expectedRevision:program.revision,patch:{}})}>新增片段</Button>}</div></details>
  {task&&task.status!=='completed'&&<ProgramProgress project={project} task={task} busy={!!busy||running} run={run} animateOutput={false}/>}
  {program&&<section className="frame-panel program-output"><header className="program-output-bar"><span className="script-window-dots" aria-hidden="true"><i/><i/><i/></span><h3>{segments.length} 个视频片段 · {segments.reduce((sum,s)=>sum+s.duration,0)} 秒</h3></header>
    <div className="program-edit-layout"><nav className="program-segment-index" aria-label="提示词片段"><h4>片段</h4>{segments.map((segment,index)=><PlanChoice key={segment.id} draggable={!busy&&!running&&!changed&&!settingsChanged&&!segmentInputsDirty} onDragStart={()=>setDragId(segment.id)} onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();if(!program||!dragId||dragId===segment.id||busy||running||changed||settingsChanged||segmentInputsDirty)return;const ordered=segments.map(item=>item.id).filter(id=>id!==dragId);ordered.splice(ordered.indexOf(segment.id),0,dragId);setDragId('');void run('frame.program.reorderSegments',{programId:program.id,expectedRevision:program.revision,segmentIds:ordered});}} active={selected?.id===segment.id} onClick={()=>switchSegment(segment.id)}><span className="program-segment-number">{String(index+1).padStart(2,'0')}</span><span className="program-segment-name">{segment.title}</span><small>{segment.duration} 秒 · {workspaceState.workspace?.segments.find(item=>item.segmentId===segment.id)?.ready?'已核对':'待核对'}</small></PlanChoice>)}</nav><div className="program-segment-paper">
    {selected&&<><header className="program-segment-heading"><div><h3>{selected.title}</h3><span><Clock3 size={13}/>{selected.duration} 秒</span></div></header><div className="program-segment-controls"><div><span>片段承接</span><div className="program-control-choices" role="group" aria-label="片段承接">{([{value:'previous',label:'接续上一段',Icon:Link2},{value:'independent',label:'独立片段',Icon:Unlink}] as const).map(({value,label,Icon})=><PlanChoice key={value} active={(selected.continuityMode||'previous')===value} disabled={!!busy||running} onClick={()=>{if(value===(selected.continuityMode||'previous'))return;if(!(changed||settingsChanged||hasUnsavedScope?.('frame-program'))||window.confirm('当前有未保存的修改，确定切换片段承接方式吗？'))void run('frame.segment.save',{programId:program.id,expectedRevision:program.revision,segmentId:selected.id,patch:{continuityMode:value}});}}><Icon size={14}/>{label}</PlanChoice>)}</div></div><details><summary>更多</summary><RemovalButton label="移除此片段" disabled={!!busy||running||changed||settingsChanged||segmentInputsDirty} onClick={async()=>{if(await confirmWorkspaceAction('移除此片段？历史版本和视频仍保留。'))void run('frame.segment.remove',{programId:program.id,expectedRevision:program.revision,segmentId:selected.id});}}>移除此片段</RemovalButton><div><span>本段路线</span><div className="program-control-choices" role="group" aria-label="本段路线">{([{value:'direct',label:'图片',Icon:Image},{value:'previs',label:'白模',Icon:Box}] as const).map(({value,label,Icon})=><PlanChoice key={value} active={segmentRoute===value} disabled={!!busy} onClick={()=>{if(value===segmentRoute)return;if(!(changed||settingsChanged||hasUnsavedScope?.('frame-program'))||window.confirm('当前有未保存的修改，确定切换本段路线吗？'))void run('frame.route.set',{route:value,segmentId:selected.id});}}><Icon size={14}/>{label}</PlanChoice>)}</div></div></details></div><SegmentInputs key={program.id+selected.id} program={program} segment={selected} run={run} disabled={!!busy||running||changed||settingsChanged} onDirty={setSegmentInputsDirty}/><SegmentReview program={program} segment={selected} status={workspaceState.workspace?.segments.find(item=>item.segmentId===selected.id)} run={run} disabled={!!busy||running||changed||settingsChanged||segmentInputsDirty} reload={workspaceState.reload}/>    {!!program.constraintReview?.constraints.length&&<details className="frame-overview" aria-label="原稿明确要求"><summary>原稿要求 · {program.constraintReview.constraints.length} 项</summary><p>这些是剧本中明确提出的制作条件，供画面与成片检查使用。</p>{program.constraintReview.constraints.map(item=><p key={item.id}>{item.source.text}</p>)}</details>}
    {program.overview&&<details className="frame-overview"><summary>方案概览</summary><p>{program.overview}</p></details>}
{segmentRoute==='previs'&&<FramePrevis key={`${program.id}:${selected.id}`} state={state} segment={selected} run={run} disabled={changed||settingsChanged||segmentInputsDirty||promptRunning}/>}{segmentRoute!=='previs'&&!selected.prompt&&<div className="button-row"><Button primary disabled={!!busy||running||changed||settingsChanged||segmentInputsDirty} onClick={()=>void run('frame.segment.generate',{segmentId:selected.id})}><Sparkles size={15}/>编写本段提示词</Button></div>}{(segmentRoute!=='previs'||!!selected.prompt||changed)&&<><label className="frame-field"><span>完整视频提示词</span><PromptReferenceEditor project={project} referenceAssetIds={selected.referenceAssetIds} referenceBindings={selected.referenceBindings} value={draft} onChange={value=>{setDraft(value);setCopied(false);}} invalid={promptTooLong}/><small role={promptTooLong?"alert":undefined}>{[...draft].length} / {FRAME_PRODUCT_CAPACITY.promptChars}{promptTooLong?" · 超出字数，输入已保留":""}</small></label>{promptConflict&&<div><p role="status">本段已有新稿，未保存草稿仍保留。</p><details className="frame-overview"><summary>查看已保存稿</summary><pre className="program-saved-text">{selected.prompt}</pre></details><div className="button-row"><Button disabled={!!busy} onClick={()=>setBase(selected.prompt)}>保留草稿继续编辑</Button><Button disabled={!!busy} onClick={()=>{setDraft(selected.prompt);setBase(selected.prompt);}}>使用已保存稿</Button></div></div>}<div className="program-segment-bottom"><PromptReferenceShelf project={project} referenceAssetIds={selected.referenceAssetIds} referenceBindings={selected.referenceBindings}/><div className="button-row"><Button onClick={async()=>{try{await navigator.clipboard.writeText(draft);setCopied(true);}catch{setCopied(false);}}}><Copy size={14}/>{copied?'已复制':'复制'}</Button><Button primary disabled={!!busy||!changed||!draft.trim()||promptTooLong||promptConflict||running||segmentInputsDirty} onClick={async()=>{if(await run('frame.segment.save',{programId:program.id,expectedRevision:program.revision,segmentId:selected.id,expectedPrompt:base,patch:{prompt:draft}}))setBase(draft);}}>保存修改</Button></div></div></>}{segmentRoute==='previs'&&!selected.prompt&&<p className="frame-muted">先生成并核对白模，再采用匹配的完整提示词。</p>}</>}
  </div></div></section>}
  {!program&&(!task||task.status==='completed')&&<div className="frame-empty program-output">{route==='previs'?'规划后在这里制作、预览和采用每段白模。':'生成后在这里切换、编辑和确认每段提示词。'}</div>}
  </div>
  {revisionMode&&program&&<ScriptDialog title={revisionMode==='all'?'重新生成整段':'修改当前片段'} className="program-revision-dialog" onClose={()=>setRevisionMode(null)} footer={<button type="button" className="script-primary" disabled={revisionSubmitting||!revisionInstructions.trim()||[...revisionInstructions].length>FRAME_PRODUCT_CAPACITY.instructionChars} onClick={async()=>{
    setRevisionSubmitting(true);
    try{const result=await run(revisionMode==='all'?'frame.program.rewritePrompts':'frame.segment.generate',{programId:program.id,...(revisionMode==='current'?{segmentId:selected!.id}:{}),instructions:revisionInstructions.trim()});if(result!==undefined){setRevisionInstructions('');setRevisionMode(null);}}
    finally{setRevisionSubmitting(false);}
  }}><Sparkles size={16}/>{revisionSubmitting?'正在生成…':revisionMode==='all'?'生成整段':'生成修改稿'}</button>}>
    <div className="program-revision-target"><Film size={24}/><div><strong>{revisionMode==='all'?project.title:selected?.title}</strong><span>{revisionMode==='all'?`全部 ${segments.length} 个片段`:'仅修改当前片段'} · 方案 v{program.versionNumber??program.revision}</span></div></div>
    <label className="frame-field"><span>修改要求</span><textarea rows={7} value={revisionInstructions} onChange={event=>setRevisionInstructions(event.target.value)} disabled={revisionSubmitting} placeholder="希望调整哪些画面、动作或节奏…" aria-invalid={[...revisionInstructions].length>FRAME_PRODUCT_CAPACITY.instructionChars}/><small>{[...revisionInstructions].length} / {FRAME_PRODUCT_CAPACITY.instructionChars}</small></label>
  </ScriptDialog>}
  </div>;
}

export function FrameVideos({state,run}:ProgramProps) {
  const {busy} = useProductionActions(), {project, tasks} = useProductionData(), {focus} = useProductionNavigation();
  const [selectedId,setSelectedId]=useState(focus?.id||'');
  const [dismissedTask,setDismissedTask]=useState('');
  const [drafts,setDrafts]=useState<VideoDrafts>({});
  const changeDraft=useCallback((key:string,next:VideoPromptDraft|undefined,expected?:VideoPromptDraft,savedPrompt?:string)=>setDrafts(previous=>{
    let replacement=next;
    if(expected&&previous[key]!==expected){
      const newer=previous[key];
      if(savedPrompt===undefined||!newer||newer.base!==expected.base)return previous;
      replacement={...newer,base:savedPrompt};
    }
    if(replacement&&replacement.text!==replacement.base)return {...previous,[key]:replacement};
    if(!Object.hasOwn(previous,key))return previous;
    const remaining={...previous};delete remaining[key];return remaining;
  }),[]);
  useDirty('frame-video-prompt',Object.keys(drafts).length>0);
  const taskId=focus?.kind==='shot'&&focus.taskId!==dismissedTask?focus.taskId:undefined;
  const exactTask=taskId?tasks.find(task=>task.id===taskId&&task.projectId===project.id&&task.kind==='video'):undefined;
  const programs=[...(state.program?[state.program]:[]),...state.frame.programs,...(projectFrame(project)?.programs||[])];
  const exactProgram=exactTask?.frame?programs.find(item=>item.id===exactTask.frame!.programId):undefined;
  const exactSegmentId=exactTask?.frame?.segmentId??exactTask?.targetId;
  const exactSegment=exactProgram?.segments.find(item=>item.id===exactSegmentId);
  const program=exactProgram||state.program;
  const segments=program?.segments||[];
  useEffect(()=>{if(exactTask)setSelectedId(exactTask.frame?.segmentId||exactTask.targetId);else if(focus?.id)setSelectedId(focus.id);},[focus,exactTask?.id]);
  const selected=segments.find(s=>s.id===selectedId)||segments[0];
  const historical=!!exactProgram&&exactProgram.id!==state.program?.id;
  if(taskId&&(!exactTask||exactTask.frame&&!exactSegment))return <section className="frame-panel" aria-label="历史视频">
    <Button onClick={()=>setDismissedTask(taskId)}>返回当前视频</Button>
    {exactTask?.filePath?<><Media projectId={project.id} path={exactTask.filePath} video/><p>原方案片段已不在工作台。</p>{exactTask.prompt&&<pre className="program-saved-text">{exactTask.prompt}</pre>}</>:<p role="status">对应的视频文件尚不可用。</p>}
  </section>;
  return <div className="frame-stack video-desk"><section className="frame-panel video-desk-index"><div className="frame-toolbar"><div><h3>{historical?'历史视频':'视频生成'}</h3><small>制作方案 v{program?.versionNumber??program?.revision??1}</small></div>{historical?<Button onClick={()=>setDismissedTask(taskId!)}>返回当前视频</Button>:<span className="video-sequence-mode" title="按各片段独立设置的承接方式制作。">{segments.some((segment,index)=>index>0&&segment.continuityMode!=='independent')?'按段接续 →':'独立片段'}</span>}</div><div className="frame-version-tabs video-sequence" role="group" aria-label="视频片段">{segments.map(segment=>{const status=videoSequenceStatus({...state,program},segment,tasks);return <PlanChoice active={selected?.id===segment.id} key={segment.id} onClick={()=>setSelectedId(segment.id)}><span>{String(segment.order).padStart(2,'0')} · {segment.title}</span>{!historical&&<small data-state={status.tone}><i aria-hidden="true"/>{status.label}</small>}</PlanChoice>;})}</div></section>
    {selected?<FrameVideoCard key={program?.id+':'+selected.id} segment={selected} state={{...state,program}} run={run} busy={!!busy} readOnly={historical} taskId={exactSegmentId===selected.id?taskId:undefined} draft={drafts[`${program?.id}:${selected.id}`]} onDraft={changeDraft}/>:<div className="frame-empty">先完成制作方案</div>}
  </div>;
}
function FrameVideoCard({segment,state,run,busy,readOnly=false,taskId,draft,onDraft}:{segment:FrameVideoSegment;state:FrameState;run:ProgramProps['run'];busy:boolean;readOnly?:boolean;taskId?:string;draft?:VideoPromptDraft;onDraft:(key:string,next:VideoPromptDraft|undefined,expected?:VideoPromptDraft,savedPrompt?:string)=>void}) {
  const {project, tasks} = useProductionData();
  const history=segmentTasks(tasks.filter(task=>task.projectId===project.id&&(!readOnly||task.frame?.programId===state.program?.id)),segment.id);
  const currentHistory=segmentTasks(history,segment.id,state.program?.id);
  const [cropOpen,setCropOpen]=useState(false);
  const [previewId,setPreviewId]=useState(taskId||segment.adoptedTaskId||'');
  const [requestedPreview,setRequestedPreview]=useState<{id:string;sourceTaskId:string}>();
  useEffect(()=>{if(taskId)setPreviewId(taskId);},[taskId]);
  const preview=history.find(t=>t.id===previewId)||history.find(t=>t.id===segment.adoptedTaskId)||history.find(t=>t.status==='completed'&&t.filePath);
  const requestedTask=requestedPreview && history.find(task=>task.id===requestedPreview.id);
  useEffect(()=>onRequestedRetake(retake=>{
    if(retake.projectId===project.id && retake.segmentId===segment.id && retake.sourceTaskId===preview?.id)
      setRequestedPreview({id:retake.newTaskId, sourceTaskId:retake.sourceTaskId});
  }),[project.id,segment.id,preview?.id]);
  useEffect(()=>{
    if (!requestedPreview) return;
    if (preview?.id !== requestedPreview.sourceTaskId) {
      setRequestedPreview(undefined);
    } else if (requestedTask?.status==='completed' && requestedTask.filePath) {
      setPreviewId(requestedTask.id);
      setRequestedPreview(undefined);
    } else if (requestedTask?.status==='failed' || requestedTask?.status==='cancelled') {
      setRequestedPreview(undefined);
    }
  },[requestedPreview, requestedTask?.status, requestedTask?.filePath, requestedTask?.id, preview?.id]);
  const persistedFrame=projectFrame(project);
  const projectPrograms=state.frame.programs?.length?state.frame.programs:persistedFrame?.programs||[];
  const sourceProgram=preview?.frame?projectPrograms.find(item=>item.id===preview.frame!.programId):state.program;
  const sourceSegment=sourceProgram?.segments.find(item=>item.id===segment.id);
  const recordedRoute=sourceSegment?.route||sourceProgram?.route;
  const imageSource=recordedRoute==='direct'||!!(sourceSegment?.referenceAssetIds.length||preview?.inputRevisionIds.length||preview?.inputImagePaths?.length);
  const canRevise=preview?.status==='completed'&&preview.filePath&&preview.prompt?.trim()&&preview.frame?.segmentId===segment.id&&
    !preview.inputVideos?.length&&recordedRoute!=='previs'&&imageSource;
  usePublishPlayingVideo(project.id, segment.id, canRevise?preview?.id:undefined,
    preview ? `${segment.title} · 视频版本 ${history.length-history.indexOf(preview)}` : '');
  const workspaceState=useFrameWorkspace(state.program,run,project.assets);
  const workspaceStatus=workspaceState.workspace?.segments.find(item=>item.segmentId===segment.id);
  const submittingRef=useRef(false);
  const [submitting,setSubmitting]=useState(false);
  const [promptSaveState,setPromptSaveState]=useState<'saved'|'saving'|'error'>('saved');
  const localBlock=videoBlockReason({...state,readySegmentPlanIds:workspaceStatus?.ready?[segment.id]:[]},segment,tasks);
  const block=workspaceState.error||(!workspaceStatus?'正在读取片段状态':workspaceStatus.blockers.map(item=>item.message).join('；')||localBlock);
  const generateHint=readOnly?'返回当前视频后生成':block;
  const readyIds=(state as FrameState & {readySegmentIds?:string[]}).readySegmentIds;
  const stale=!!segment.adoptedTaskId&&!!readyIds&&!readyIds.includes(segment.id);
  const adoptable=!state.adoptableVideoTaskIds||!!preview&&state.adoptableVideoTaskIds.includes(preview.id);
  const completePreview=preview?.status==='completed'&&!!preview.filePath;
  const missingAdoptionSource=!adoptable&&(!sourceSegment||!preview?.frame?.inputSignature);
  const differentRoute=!!sourceSegment&&frameSegmentRoute(project,segment)!==(sourceSegment.route||sourceProgram?.route||'direct');
  const historicalAdoption=completePreview&&!adoptable&&!missingAdoptionSource&&!differentRoute;
  const adoptionHint=readOnly?'返回当前视频后采用':missingAdoptionSource?'输入已变，原方案记录缺失':differentRoute&&!adoptable?'历史视频来自另一种制作路线':undefined;
  const pending=currentHistory.find(frameTaskBlocked);
  const failed=!pending&&['failed','cancelled'].includes(currentHistory[0]?.status)?currentHistory[0]:undefined;
  const activeOrFailed=pending||failed;
  const currentSegment=state.program?.segments.find(item=>item.id===segment.id);
  const editable=!readOnly&&!!currentSegment;
  const source=editable?currentSegment:preview?.frame?sourceSegment:segment;
  const inputProgram=editable?state.program:sourceProgram;
  const prompt=editable?currentSegment!.prompt:preview?.prompt??source?.prompt??'';
  const recordedLabels=preview?.inputRevisionIds.map((id,index)=>{
        const owners=project.assets.filter(asset=>asset.revisions.some(revision=>revision.id===id));
        const asset=owners.length===1?owners[0]:undefined;
        const revision=asset?.revisions.find(item=>item.id===id);
        return asset&&revision?`${asset.name} · v${revision.number}`:`参考图 ${index+1}`;
      })||[];
  const referenceLabels=!editable&&preview?.frame && (recordedLabels.length || !source)
    ? recordedLabels
    : (source?.referenceAssetIds||[]).map(id=>{
        const asset=project.assets.find(item=>item.id===id);
        const binding=source?.referenceBindings?.find(item=>item.assetId===id);
        const revision=asset?.revisions.find(item=>item.id===(binding?.revisionId??asset.adoptedRevisionId));
        const name=binding?.name||asset?.name||'缺失素材';
        return revision?`${name} · v${revision.number}`:name;
      });
  const hasContinuityTail=!editable&&preview?.frame ? !!preview.frame.tailFramePath
    : !!source&&source.continuityMode!=='independent'&&(inputProgram?.segments.findIndex(item=>item.id===segment.id)??0)>0;
  const draftKey=`${state.program?.id}:${segment.id}`;
  const promptDraft=editable&&draft?draft.text:prompt;
  const changePromptDraft=(value:string)=>{onDraft(draftKey,value===prompt?undefined:{text:value,base:draft?.base??prompt});setPromptSaveState('saved');};
  const promptChanged=editable&&!!draft&&promptDraft!==prompt;
  const promptConflict=promptChanged&&draft.base!==prompt;
  useEffect(()=>{if(editable&&draft?.text===prompt)onDraft(draftKey,undefined,draft);},[draft,draftKey,editable,onDraft,prompt]);
  const promptTooLong=[...promptDraft].length>FRAME_PRODUCT_CAPACITY.promptChars;
  const draftSave=useRef<Promise<FrameVideoProgram|undefined>|undefined>(undefined);
  const savePromptDraft=async():Promise<FrameVideoProgram|undefined>=>{
    if(!state.program)return undefined;
    if(!editable||!promptChanged)return state.program;
    if(promptTooLong||promptConflict)return undefined;
    if(draftSave.current)return draftSave.current;
    setPromptSaveState('saving');
    const {id,revision}=state.program;
    const save=Promise.resolve().then(async()=>{
      try{
        const saved=await run('frame.segment.save',{programId:id,expectedRevision:revision,segmentId:segment.id,expectedPrompt:draft.base,patch:{prompt:promptDraft}});
        const program=(saved as FrameState|undefined)?.program;
        const savedSegment=program?.segments.find(item=>item.id===segment.id);
        if(!program||!savedSegment){setPromptSaveState('error');return undefined;}
        onDraft(draftKey,undefined,draft,savedSegment.prompt);setPromptSaveState('saved');
        return program;
      }catch{setPromptSaveState('error');return undefined;}
      finally{draftSave.current=undefined;}
    });
    draftSave.current=save;
    return save;
  };
  const applyCrops=async(atmospherePanels:NonNullable<ProductionProject['assets'][number]['atmospherePanel']>[])=>{
    if(!state.program||!editable||promptTooLong||promptConflict||draftSave.current)return false;
    const result=await run('frame.segment.save',{programId:state.program.id,expectedRevision:state.program.revision,segmentId:segment.id,
      ...(promptChanged?{expectedPrompt:draft.base}:{}),patch:promptChanged?{prompt:promptDraft}:{},atmospherePanels}) as FrameState|undefined;
    if(!result?.program)return false;
    if(draft)onDraft(draftKey,undefined,draft);
    return true;
  };
  return <section className="video-result-desk" aria-label={segment.title+' · 视频'}>
    {workspaceState.error&&<p role="alert">{workspaceState.error}<Button onClick={workspaceState.reload}>重新读取片段状态</Button></p>}
    <div className="video-output-window">
      <header className="video-window-bar"><span className="script-window-dots" aria-hidden="true"><i/><i/><i/></span><h3>{segment.title}</h3><span>{segment.duration} 秒</span></header>
      <div className="frame-video-preview">{preview?.filePath?<Media path={preview.filePath} projectId={project.id} video/>:<div className="frame-empty"><Film size={40}/><p>{activeOrFailed?(frameVideoTaskLabel(activeOrFailed)||statuses[activeOrFailed.status]):'视频将在这里显示'}</p></div>}</div>
      {history.length>0&&<div className="frame-history video-output-history" aria-label="视频历史">{history.map((task,index)=><PlanChoice key={task.id} disabled={!task.filePath} active={preview?.id===task.id} onClick={()=>setPreviewId(task.id)}>版本 {history.length-index} · {frameVideoTaskLabel(task)||statuses[task.status]}{segment.adoptedTaskId===task.id?' · 已采用':''}<small>{stamp(task.createdAt)}</small></PlanChoice>)}</div>}
      <footer className="video-output-actions">
        <button type="button" className="button primary" disabled={readOnly||busy||submitting||(editable&&promptTooLong)||promptConflict||!!block} title={generateHint||undefined} aria-description={generateHint||undefined} onClick={async()=>{
          if(!state.program||submittingRef.current)return;
          submittingRef.current=true;setSubmitting(true);
          try{
            const program=await savePromptDraft();
            if(!program)return;
            await run('frame.video.generate',{programId:program.id,expectedRevision:program.revision,segmentId:segment.id,regenerate:!!currentSegment?.adoptedTaskId});
          }finally{submittingRef.current=false;setSubmitting(false);}
        }}><Sparkles size={14}/>{submitting?'正在提交…':preview?'再次生成本段':'生成本段视频'}</button>
        {preview&&<button type="button" className="button secondary" title={adoptionHint} aria-description={adoptionHint} disabled={readOnly||busy||!completePreview||segment.adoptedTaskId===preview.id&&!stale||!adoptable&&!historicalAdoption} onClick={()=>{
        if(historicalAdoption&&!window.confirm('采用这个历史视频作为当前片段的结果？'))return;
        void run('frame.video.adopt',{programId:state.program?.id,expectedRevision:state.program?.revision,segmentId:segment.id,taskId:preview.id,...(historicalAdoption?{acceptHistorical:true}:{})});
      }}>{segment.adoptedTaskId===preview.id&&!stale?'已采用':!adoptable?(historicalAdoption?'采用历史结果':'当前不可采用'):'采用此视频'}</button>}
      </footer>
    </div>
    <aside className="video-source-window" aria-label="视频来源">
      <header><Film size={17}/><h3>{editable?'当前方案': '历史视频输入'}{inputProgram?` · v${inputProgram.versionNumber??inputProgram.revision}`:''}</h3></header>
      <VideoPromptField prompt={promptDraft} editable={editable} tooLong={promptTooLong} dirty={promptChanged} saveState={promptSaveState} onChange={changePromptDraft} onSave={savePromptDraft}/>
      {editable&&<div className="button-row" data-video-keep-draft><Button disabled={busy||promptTooLong||promptConflict||!promptChanged||promptSaveState==='saving'} onClick={()=>void savePromptDraft()}>保存提示词</Button>{project.assets.some(asset=>asset.purpose==='atmosphere'&&asset.sourceEpisodeId===project.id&&asset.revisions.some(revision=>revision.imagePath))&&<Button onClick={()=>setCropOpen(true)}><Scissors size={15}/>氛围裁图</Button>}</div>}
      {promptConflict&&<div data-video-keep-draft><p role="status">本段已有新稿，未保存草稿仍保留。</p><details className="frame-overview"><summary>查看已保存稿</summary><pre className="program-saved-text">{prompt}</pre></details><div className="button-row"><Button disabled={busy} onClick={()=>onDraft(draftKey,{text:promptDraft,base:prompt},draft)}>保留草稿继续编辑</Button><Button disabled={busy} onClick={()=>onDraft(draftKey,undefined,draft)}>使用已保存稿</Button></div></div>}
      {cropOpen&&editable&&<AtmosphereCropDialog project={project} selectedIds={segment.referenceAssetIds} run={run} apply={applyCrops} onClose={()=>setCropOpen(false)} applyDisabled={busy||promptTooLong||promptConflict||promptSaveState==='saving'}/>}
      <div className="frame-chips" aria-label={editable?'当前参考素材':'历史参考素材'}>{source?.previs&&(source.route||inputProgram?.route)==='previs'&&<span>白模运动参考 · 版本 {source.previs.revision}</span>}{referenceLabels.map((label,index)=><span key={index}>{label}</span>)}{hasContinuityTail&&<span>＋上一段已采用视频尾帧</span>}</div>
      {editable&&preview&&(preview.prompt!==prompt||recordedLabels.length>0)&&<details className="frame-overview"><summary>该视频的原提示词</summary>{preview.prompt&&<pre className="program-saved-text">{preview.prompt}</pre>}{recordedLabels.length>0&&<div className="frame-chips" aria-label="该视频的参考素材">{recordedLabels.map((label,index)=><span key={index}>{label}</span>)}</div>}</details>}
    </aside>
    {(pending||activeOrFailed?.error||failed&&canQueryOriginalMedia(failed))&&<div className="video-result-status">{(pending||failed&&canQueryOriginalMedia(failed))&&activeOrFailed&&<TaskRecovery key={activeOrFailed.id} task={activeOrFailed} act={run} busy={busy}/>}{activeOrFailed?.error&&<p role="alert">{activeOrFailed.error}</p>}</div>}
  </section>;
}

const VideoPromptField = memo(function VideoPromptField({prompt,editable,tooLong,dirty,saveState,onChange,onSave}:{prompt:string;editable:boolean;tooLong:boolean;dirty:boolean;saveState:'saved'|'saving'|'error';onChange:(value:string)=>void;onSave:()=>Promise<unknown>}) {
  return <label className="frame-field video-source-prompt"><span>{editable?'本段完整提示词':'该视频的提示词'}</span><textarea className="video-prompt-editor" readOnly={!editable} value={prompt} onChange={event=>onChange(event.target.value)} onKeyDown={event=>{if(editable&&event.key==='Tab')void onSave();}} onBlur={event=>{if(!(event.relatedTarget as HTMLElement|undefined)?.closest('.video-output-actions,.video-desk-index,.video-output-history,[data-video-keep-draft]'))void onSave();}} aria-label={editable?'本段完整提示词':'该视频的提示词'} aria-invalid={editable&&tooLong||undefined}/>{editable&&<small role={tooLong||saveState==='error'?'alert':undefined}>{[...prompt].length} / {FRAME_PRODUCT_CAPACITY.promptChars}{promptTooLongText(tooLong)}{saveState==='saving'?' · 正在保存':saveState==='error'?' · 保存失败，草稿已保留':dirty?' · 未保存':' · 已保存'}</small>}</label>;
});
const promptTooLongText=(tooLong:boolean)=>tooLong?' · 超出字数，修改未提交':'';
