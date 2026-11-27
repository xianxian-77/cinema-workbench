import {confirmWorkspaceAction} from '../../app/workspace-confirm';
import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {useProductionActions, useProductionData, useProductionNavigation} from '../shared';
import {ProductionMeadow} from '../ProductionMeadow';
import {PlanChoice} from '../../app/PlanChoice';
import {RemovalButton} from '../../app/RemovalButton';
import {createFrameSourceEvidence,frameSourceUnits} from '../../../shared/frame-source';
import {useEffect, useMemo, useState} from 'react';
import {FileText, Clapperboard, ArrowRight, Clock3} from 'lucide-react';
import type {FrameBreakdownCandidate,FrameBreakdownShot} from '../../../shared/frame-types';
import type {ProductionProject} from '../../../shared/production-types';
import {frameStageCount} from '../../../shared/frame-types';

import {Button, useDirty} from '../shared';
import {ScriptDialog} from './ScriptDialog';
import {ScriptToolArtwork} from './WorkspaceTool';
import {projectFrame} from './model';
import {ShotDesk,type DeskShot} from './ShotDesk';
import {contentSettings,contentSettingsProblem} from './use-content-settings';
import {pacingDeliveredStages} from './pacing';
import {useShotActionRevision} from './ShotActionRevision';
import {StageBreakdownSheet} from './StageBreakdownSheet';

export {FrameScript} from './FrameScreenplayWorkspace';

export function FrameShots({breakdownAvailable,onNext}:{breakdownAvailable?:boolean;onNext?:()=>Promise<void>}) {
  const actions=useProductionActions(),{act,busy}=actions,{project} = useProductionData(), {focus} = useProductionNavigation();
  const frame=projectFrame(project),candidates=frame?.breakdownCandidates||[];
  const draftScope=project.id,draftKey='frame-breakdown-draft:'+draftScope;
  const readDraft=()=>{try{const saved=JSON.parse(localStorage.getItem(draftKey)||'{}');return {instructions:typeof saved.instructions==='string'?saved.instructions:''}}catch{return {}}};
  const [regenerateOpen,setRegenerateOpen]=useState(false),[requirements,setRequirements]=useState(()=>({scope:draftScope,...readDraft()})),[regenerateError,setRegenerateError]=useState('');
  const currentDraft=requirements.scope===draftScope?requirements:readDraft(),instructions=currentDraft.instructions||'';
  const setInstructions=(value:string)=>{const next={...currentDraft,instructions:value};setRequirements({scope:draftScope,...next});try{localStorage.setItem(draftKey,JSON.stringify(next))}catch{}};
  useDirty('frame-breakdown-requirements',!!instructions.trim());
  const settings=contentSettings({...(frame?.scriptSettings || frame?.breakdownSettings),count:1},'breakdown');
  const hasScript=!!project.script.trim();
  const currentCandidates=candidates;
  const selected=candidates.find(candidate=>candidate.id===frame?.selectedBreakdownId);
  const adoptedCurrent=(!!selected?.stageSheet||project.shots.length>0)&&(breakdownAvailable??!selected?.stageSheet);
  const defaultPreview=adoptedCurrent?'current':currentCandidates.at(-1)?.id||'';
  const scope=project.id;
  const [selection,setSelection]=useState(()=>({scope,id:focus?.kind==='breakdown'&&candidates.some(item=>item.id===focus.id)?focus.id:defaultPreview}));
  const previewId=selection.scope===scope&&(selection.id==='current'?adoptedCurrent:candidates.some(item=>item.id===selection.id))?selection.id:defaultPreview;
  const setPreviewId=(id:string)=>setSelection({scope,id});
  useEffect(()=>{if(focus?.kind==='breakdown'&&candidates.some(item=>item.id===focus.id))setPreviewId(focus.id);},[focus]);
  const preview=candidates.find(candidate=>candidate.id===previewId);
  const showAdopted=adoptedCurrent&&(previewId==='current'||!!preview&&preview.id===selected?.id);
  const displayedCandidate=showAdopted?selected:preview;
  const stageSheet=displayedCandidate?.stageSheet;
  const stageFormat=!!stageSheet||breakdownAvailable!==undefined&&!candidates.length&&!project.shots.length;
  const adoptPreview=async()=>{
    if(!preview)return;
    const updated=await act('frame.script.breakdown.select',{projectId:project.id,candidateId:preview.id});
    if(updated)setPreviewId(preview.id);
  };
  const removeBreakdown=async()=>{
    const candidate=preview||(stageSheet&&showAdopted?selected:undefined);
    if(!candidate||!await confirmWorkspaceAction(`移除拆解方案「${candidate.title}」？原始方案会归档；${candidate.stageSheet?'':'当前镜头继续作为历史保留，但'}需要选择其他方案或重新拆解后才能继续。`))return;
    await act('frame.script.breakdown.remove',{projectId:project.id,candidateId:candidate.id});
  };
  const shotRevision=useShotActionRevision(showAdopted&&!stageSheet);
  const adoptedSource=selected?.sourceText||(adoptedCurrent?project.script:'');
  const evidenceSource=showAdopted?adoptedSource:preview?.sourceText||'';
  const evidenceTitles=JSON.stringify(showAdopted?[project.title]:[preview?.title||'']);
  const readEvidence=useMemo(()=>createFrameSourceEvidence(evidenceSource,JSON.parse(evidenceTitles) as string[]),[evidenceSource,evidenceTitles]);
  const rows=useMemo(()=>stageSheet?[]:showAdopted?adoptedRows(project.shots,selected,readEvidence):preview?candidateRows(preview,readEvidence):[],[stageSheet,showAdopted,project.shots,selected,readEvidence,preview]);
  // The desk offers the stages the main process actually delivers. A zero-weight
  // stage is skipped at zero seconds, so it never carries a scene or a shot and
  // must not appear as an empty stage cell. The stage numbers keep their real
  // position, so the fifth stage is still stage 5 with its own label.
  const displayedSettings=displayedCandidate?.settings||settings;
  const deliveredStages=stageSheet?[]:pacingDeliveredStages(displayedSettings.pacing.stage_weights,displayedSettings.targetDurationSec??(rows.length?rows.reduce((sum,row)=>sum+row.duration,0):null));
  const breakdownBase=preview||(showAdopted&&selected&&currentCandidates.includes(selected)?selected:undefined);
  const runBreakdown=async(withNotes=false)=>{
    const problem=contentSettingsProblem(settings,'breakdown');
    if(problem){setRegenerateError(problem);return;}
    const base=withNotes?breakdownBase:undefined;
    const request={...settings,expectedText:project.script,...(withNotes?{instructions,...(base?{baseCandidateId:base.id}:{})}:{})};
    setRequirements({scope:draftScope,instructions});try{localStorage.setItem(draftKey,JSON.stringify({instructions}))}catch{}
    const updated=await act('frame.script.breakdown',{projectId:project.id,...request});
    if(updated){
      setPreviewId(projectFrame(updated)?.breakdownCandidates?.at(-1)?.id||'current');
      setRegenerateOpen(false);setRequirements({scope:draftScope,instructions:''});try{localStorage.removeItem(draftKey)}catch{}
      setRegenerateError('');
    }else{
      setRegenerateError(actions.actionError?.('frame.script.breakdown',{projectId:project.id})||'未能完成拆解，修改要求和已有方案已保留。');
    }
  };
  const hasResult=!!stageSheet||rows.length>0;
  const generate=<Button primary={!hasResult} disabled={!!busy||!hasScript} onClick={()=>{
    if(currentCandidates.length){setRegenerateError('');setRegenerateOpen(true);}else void runBreakdown();
  }}><Clapperboard size={16}/>{currentCandidates.length?'重新':''}生成{stageFormat?'分场':'镜头'} · 1 案</Button>;
  const isAdopted=showAdopted;
  const sheetActions=<>{isAdopted&&onNext?<Button primary disabled={!!busy} onClick={onNext}>进入资产<ArrowRight size={15}/></Button>:preview&&<Button primary disabled={!!busy||isAdopted} onClick={adoptPreview}>{isAdopted?'已采用此方案':'采用此拆解方案'}</Button>}{(preview||stageSheet&&showAdopted&&selected)&&<RemovalButton label="移除此拆解方案" disabled={!!busy} onClick={()=>void removeBreakdown()}>移除此拆解方案</RemovalButton>}</>;
  return <section className="shot-workspace"><header className="shot-head"><Clapperboard size={25}/><h2>{stageFormat?'分场':'镜头拆解'}</h2>{hasResult&&<div className="shot-title-meadow"><strong>{(stageSheet?displayedCandidate:selected)?.title||project.title}</strong><ProductionMeadow/></div>}{generate}</header>
  {regenerateError&&!regenerateOpen&&<p className="script-feedback" role="alert">{regenerateError}</p>}
  {(currentCandidates.length>0||adoptedCurrent||hasResult)&&<div className="shot-selection-row">{(currentCandidates.length>0||adoptedCurrent)&&<div className="frame-version-tabs shot-versions" role="group" aria-label="分场版本">{adoptedCurrent&&!currentCandidates.some(c=>c.id===selected?.id)&&<PlanChoice active={previewId==='current'} onClick={()=>setPreviewId('current')}>当前分场</PlanChoice>}{currentCandidates.map((c,i)=><PlanChoice key={c.id} active={previewId===c.id||previewId==='current'&&c.id===selected?.id} onClick={()=>setPreviewId(c.id===selected?.id&&adoptedCurrent?'current':c.id)}>方案 {i+1}{c.id===frame?.selectedBreakdownId&&(!c.stageSheet||adoptedCurrent)&&<span className="shot-adopted-label">已采用</span>}</PlanChoice>)}</div>}{hasResult&&<p className="shot-preview-state" role="status" data-adopted={isAdopted}>{isAdopted?'当前采用':'预览 · 未采用'}</p>}</div>}
  {stageSheet?<StageBreakdownSheet sheet={stageSheet} actions={sheetActions}/>:!rows.length?<article className="shot-sheet shot-manuscript"><div className="shot-bar"><i/><i/><i/><FileText size={14}/><span>当前剧本正文</span></div>
    <div className="shot-manuscript-body"><div className="shot-document-heading"><h3>{selected?.title||project.title}</h3><ProductionMeadow/></div>{project.script&&<pre aria-label="当前剧本文字" tabIndex={0}>{project.script}</pre>}{!hasScript&&<p>请先填写或导入剧本。</p>}</div>
    <footer className="shot-foot"><span className="shot-settings"><Clock3 size={14}/>{settings.targetDurationSec?settings.targetDurationSec+' 秒':'自动时长'} <i/> {({relaxed:'舒缓',balanced:'均衡',brisk:'紧凑'})[settings.density]}</span></footer></article>:<>
    <ShotDesk key={scope+previewId} rows={rows} stageCount={frameStageCount(displayedSettings)} stages={deliveredStages} actionControl={shotRevision.control}>
    {sheetActions}</ShotDesk></>}
    {regenerateOpen&&<ScriptDialog title={stageSheet?'重新生成分场':'重新拆解镜头'} busy={!!busy} onClose={()=>setRegenerateOpen(false)} footer={<Button primary disabled={!!busy||[...instructions].length>FRAME_PRODUCT_CAPACITY.instructionChars} onClick={()=>void runBreakdown(true)}><Clapperboard size={16}/>{busy?'正在拆解…':'开始拆解'}<ArrowRight size={15}/></Button>}>
      <div className="breakdown-revision"><div className="breakdown-revision-source"><Clapperboard size={20}/><strong>{breakdownBase?.title||selected?.title||project.title}</strong><span>{breakdownBase?`方案 ${currentCandidates.indexOf(breakdownBase)+1}`:'当前剧本'}</span></div>
      <label className="revision-note"><span className="revision-note-heading"><span>本次调整 <small>选填</small></span><ScriptToolArtwork kind="revise"/></span><textarea autoFocus aria-label="拆解修改要求" rows={6} value={instructions} disabled={!!busy} onChange={e=>setInstructions(e.target.value)} placeholder={stageSheet?'例如：保留开场；补充结尾对视时的角色姿态…':'例如：保留开场；增加结尾对视的反应镜头…'}/><span className={'revision-count '+([...instructions].length>FRAME_PRODUCT_CAPACITY.instructionChars?'is-over-limit':'')}>{[...instructions].length} / {FRAME_PRODUCT_CAPACITY.instructionChars}</span><i className="revision-fold" aria-hidden="true"/></label>
      {regenerateError&&<p className="script-feedback" role="alert">{regenerateError}</p>}</div>
    </ScriptDialog>}
    {shotRevision.dialog}
  </section>;
}

function adoptedRows(shots:ProductionProject['shots'],candidate:FrameBreakdownCandidate|undefined,readEvidence:ReturnType<typeof createFrameSourceEvidence>):DeskShot[]{
  const units=new Map<string,string>();
  for(const unit of candidate?.sourceUnits||frameSourceUnits(candidate?.sourceText||''))if(!units.has(unit.id))units.set(unit.id,unit.text);
  type SourceMatch={shot:FrameBreakdownShot;count:number};
  const sourcesById=new Map<string,SourceMatch>(),sourcesByEvidence=new Map<string,SourceMatch>();
  const indexSource=(index:Map<string,SourceMatch>,key:string,shot:FrameBreakdownShot)=>{const match=index.get(key);if(match)match.count++;else index.set(key,{shot,count:1});};
  for(const shot of candidate?.output.shots||[]){
    const evidenceKey=JSON.stringify([shot.visual,shot.source_ids.map(id=>units.get(id)||'').join('\n').trim()]);
    indexSource(sourcesById,shot.id,shot);
    indexSource(sourcesByEvidence,evidenceKey,shot);
  }
  return shots.map(shot=>{
    const matches=shot.sourceBreakdownShotId?sourcesById.get(shot.sourceBreakdownShotId):sourcesByEvidence.get(JSON.stringify([shot.action||shot.prompt,shot.scriptSegment.trim()]));
    const sourceShot=matches?.count===1?matches.shot:undefined;
    const evidence=readEvidence([shot.scriptSegment]);
    const sound=shot.sound??sourceShot?.sound;
    return {id:shot.id,stage:shot.narrativeStage??sourceShot?.stage,groupId:sourceShot?.scene_id||`legacy-shot:${shot.id}`,scene:shot.scene||'未标注场景',title:shot.title,source:evidence.text||'',action:shot.action||shot.prompt,duration:shot.duration,dialogue:shot.dialogue?[shot.dialogue]:[],camera:[shot.shotSize??sourceShot?.shot_size,shot.cameraAngle??sourceShot?.camera_angle,shot.cameraMovement].filter(Boolean).join(' · '),sound:sound?.join('；'),warning:evidence.text?'':evidence.metadata.length?'此镜头仅引用了标题或场次信息，缺少正文依据。':'此镜头缺少正文引用。',metadata:evidence.metadata.map(item=>item.text)};
  });
}

function candidateRows(candidate:FrameBreakdownCandidate,readEvidence:ReturnType<typeof createFrameSourceEvidence>):DeskShot[]{
  const {output}=candidate,units=new Map((candidate.sourceUnits||frameSourceUnits(candidate.sourceText)).map(u=>[u.id,u.text]));
  const scenes=new Map<string,FrameBreakdownCandidate['output']['scenes'][number]>();
  for(const scene of output.scenes)if(!scenes.has(scene.id))scenes.set(scene.id,scene);
  return output.shots.map(shot=>{
    const scene=scenes.get(shot.scene_id);
    const evidence=readEvidence(shot.source_ids.flatMap(id=>units.has(id)?[units.get(id)!]:[]));
    const missing=shot.source_ids.filter(id=>!units.has(id));
    return {id:shot.id,stage:shot.stage,groupId:shot.scene_id,scene:scene?.heading||shot.scene_id,title:shot.visual,source:evidence.text||'',action:shot.visual,duration:shot.duration_sec,dialogue:shot.dialogue.map(d=>d.speaker+'：'+d.text),camera:[shot.shot_size,shot.camera_angle,shot.camera_movement].filter(Boolean).join(' · '),sound:shot.sound.join('；'),warning:missing.length?'原文段落 '+missing.join('、')+' 未找到。':evidence.text?'':evidence.metadata.length?'缺少正文依据。':'此镜头缺少正文引用。',metadata:evidence.metadata.map(m=>m.text)};
  });
}
