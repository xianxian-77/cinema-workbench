import {confirmWorkspaceAction} from '../../app/workspace-confirm';
import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import type {ProductionAction} from '../../../shared/production-commands';
import {useProductionActions, useProductionData, useProductionNavigation} from '../shared';
import {PlanChoice} from '../../app/PlanChoice';
import {useEffect,useMemo,useState} from 'react';
import {Box,Film,FolderOpen,LoaderCircle,Sparkles} from 'lucide-react';
import type {FrameProductionRoute,FramePrevisTask,FramePrevisCameraRevision} from '../../../shared/frame-previs';
import type {FrameState,FrameVideoSegment} from '../../../shared/frame-types';
import {Button,Media,stamp,text,useDirty} from '../shared';
import {stalePrevisBinding} from './model';
import {framePrevisReferenceReview} from '../../../shared/frame-previs-assets';

export const previsRunning=(task:FramePrevisTask)=>task.status==='planning'||task.status==='rendering';
const previsLabels:Record<FramePrevisTask['status'],string>={planning:'正在编制白模',rendering:'正在渲染白模',review:'白模已渲染 · 待核对',completed:'白模制作完成',failed:'白模制作失败',cancelled:'已停止，可继续',interrupted:'已中断，可继续'};
type Run=(action:ProductionAction,payload?:Record<string,unknown>)=>Promise<unknown>;

export function FrameRouteSelector({route,disabled,onChange}:{route:FrameProductionRoute;disabled:boolean;onChange:(route:FrameProductionRoute)=>void}) {
  return <section className="frame-panel"><h3>制作路线</h3><p className="frame-muted">沿用本集剧本、镜头、已采用参考图与完整项目 Skill。切换路线保留已有方案和生成历史。</p>
    <div className="frame-route-options" role="group" aria-label="制作路线">
      <PlanChoice type="button" disabled={disabled} active={route==='direct'} onClick={()=>onChange('direct')}><Film size={21}/><strong>图＋提示词方案</strong><span>编写提示词，结合正式参考图生成视频。</span></PlanChoice>
      <PlanChoice type="button" disabled={disabled} active={route==='previs'} onClick={()=>onChange('previs')}><Box size={21}/><strong>白模方案</strong><span>先预演空间、动作与运镜，再结合正式参考图生成视频。</span></PlanChoice>
    </div>
  </section>;
}

export function FramePrevis({state,segment,run,disabled,readOnly=false,draftStore}:{state:FrameState;segment:FrameVideoSegment;run:Run;disabled:boolean;readOnly?:boolean;draftStore?:{read:()=>{notes?:string;cameraRevision?:FramePrevisCameraRevision}|null;write:(v:{notes:string;cameraRevision?:FramePrevisCameraRevision})=>void}}) {
  const {busy} = useProductionActions(), {project} = useProductionData(), {focus} = useProductionNavigation();
  const [notes,setNotes]=useState(()=>draftStore?.read()?.notes||''),[previewId,setPreviewId]=useState(focus?.kind==='frame-prompt'&&focus.id===segment.id?focus.taskId||'':''),[fileError,setFileError]=useState('');
  const [cameraRevision,setCameraRevision]=useState<FramePrevisCameraRevision|undefined>(()=>draftStore?.read()?.cameraRevision);
  useEffect(()=>{draftStore?.write({notes,cameraRevision});},[draftStore,notes,cameraRevision]);
  useEffect(()=>{if(focus?.kind==='frame-prompt'&&focus.id===segment.id&&focus.taskId)setPreviewId(focus.taskId);},[focus,segment.id]);
  useDirty('frame-program-previs',!!notes.trim()||!!cameraRevision);
  const tasks=(state.previsTasks||[]).filter(task=>task.projectId===project.id&&task.segmentId===segment.id).slice().sort((a,b)=>b.revision-a.revision||b.createdAt.localeCompare(a.createdAt));
  const selected=tasks.find(task=>task.id===previewId)||tasks[0];
  const running=tasks.find(previsRunning);
  const historical=!!selected&&selected.id!==tasks[0]?.id;
  const bound=tasks.find(task=>task.id===segment.previs?.taskId);
  const stale=stalePrevisBinding(state,segment);
  const current=selected?.current??(!!selected&&(selected.programId===state.program?.id||selected.adoptedProgramId===state.program?.id||selected===bound));
  const adopted=!!selected&&selected===bound&&(selected.bindingCurrent??current)&&!stale;
  const ready=!!selected&&['review','completed'].includes(selected.status)&&!!selected.videoPath&&!!selected.prompt&&!!selected.blendPath;
  const historicalAdoption=ready&&!current&&!adopted;
  const locked=disabled||!!busy||!!running;
  const notesTooLong=[...notes].length>FRAME_PRODUCT_CAPACITY.instructionChars;
  const {reviews,blocked}=useMemo(()=>{
    if(segment.referenceBindings!==undefined){
      return {reviews:[],blocked:segment.referenceAssetIds.flatMap(id=>{const binding=segment.referenceBindings?.find(item=>item.assetId===id),asset=project.assets.find(item=>item.id===id);return binding&&asset?.revisions.some(item=>item.id===binding.revisionId&&item.imagePath)?[]:[{id,name:asset?.name||id,reason:'本段固定的图片版本缺失，请重新选择。'}];})};
    }
    return framePrevisReferenceReview(project,segment.referenceAssetIds);
  },[project,segment.referenceAssetIds,segment.referenceBindings]);
  const reviewedImages=reviews.map(({assetId})=>project.assets.find(asset=>asset.id===assetId)!);
  const reuse=(segment.referenceBindings?.length||reviewedImages.length)>0&&blocked.length===0;
  const latestRendered=tasks.find(task=>['review','completed'].includes(task.status)&&task.current!==false);
  const cameraShots=ready&&current&&!reuse&&!blocked.length&&(selected===latestRendered||selected===bound)?selected.cameraShots:undefined;
  const cameraTarget=selected?.id===cameraRevision?.baseTaskId&&cameraShots?.find(shot=>shot.id===cameraRevision?.shotId);
  const canGenerate=!locked&&!notesTooLong&&!!state.program&&!blocked.length&&
    (cameraRevision?!!cameraTarget&&!!notes.trim():!historical);
  const generate=async()=>{
    if(!canGenerate)return;
    const reviewedReferences=reviewedImages.map(asset=>({assetId:asset.id,revisionId:asset.adoptedRevisionId!}));
    if(await run('frame.previs.generate',{segmentId:segment.id,notes,...(cameraRevision?{cameraRevision}:{}),...(reviewedReferences.length?{reviewedReferences}:{})})){
      setNotes('');setCameraRevision(undefined);setPreviewId('');
    }
  };
  const open=async(path:string)=>{try{await window.studio.call('system.open',{path});setFileError('');}catch(error){setFileError(text(error));}};
  return <section className="frame-previs" aria-label="白模预演">
    <div className="frame-toolbar previs-heading"><h3><Box size={18}/>白模预演</h3>{segment.previs&&<span className="frame-badge">{stale?'已失效的白模版本':'已绑定白模版本'} {segment.previs.revision}</span>}</div>
    {running&&<p role="status"><LoaderCircle size={15} className="spin"/> {previsLabels[running.status]} · {running.phase}</p>}
    {!!tasks.length&&<div className="frame-version-tabs" role="group" aria-label="白模版本">{tasks.map(task=><PlanChoice key={task.id} active={selected?.id===task.id} onClick={()=>{setPreviewId(task.id);setCameraRevision(undefined);}}>白模 {task.revision} · {previsLabels[task.status]}{task===bound&&!stale?' · 已采用':''}<small>{stamp(task.createdAt)}</small></PlanChoice>)}</div>}
    {selected&&<div className="frame-stack previs-result">
      {!running&&<p role="status">{previsLabels[selected.status]}</p>}
      {selected.error&&<p className="frame-hint" role="alert">{selected.error}</p>}
      {historical&&!readOnly&&<p className="frame-hint">{cameraShots?.length?'可从此版本修改单镜摄影机。整段修订请切回最新白模。':'正在查看历史版本。切回最新白模后可继续修改。'}</p>}
      {!current&&!adopted&&<p className="frame-hint">此白模与当前内容不匹配，仍可预览；人工核对画面仍适用时，可明确采用历史白模，系统会保留旧来源。</p>}
      {selected.videoPath&&<div className="frame-previs-preview"><Media path={selected.videoPath} projectId={project.id} video/></div>}
      {!!selected.warnings?.length&&<details className="previs-checks" open><summary>待核对 · {selected.warnings.length}</summary>{selected.warnings.map((warning,index)=><p key={index}>{warning}</p>)}</details>}
      {selected.prompt&&<label className="frame-field"><span>与此白模匹配的提示词</span><textarea className="previs-prompt" rows={4} readOnly value={selected.prompt}/></label>}
      <div className="button-row">
        {ready&&!readOnly&&<Button primary disabled={locked||!!cameraRevision||adopted||!!notes.trim()||!current&&!historicalAdoption} onClick={async()=>{
          if(historicalAdoption&&!await confirmWorkspaceAction('此白模来自旧剧本或旧方案，与当前内容不匹配。只有在你已人工核对动作、空间和画面仍适用于当前片段时才采用。是否采用历史白模？'))return;
          void run('frame.previs.adopt',{id:selected.id,...(historicalAdoption?{acceptHistorical:true}:{})});
        }}>{adopted?'已采用白模与提示词':historicalAdoption?'采用历史白模':'采用白模与提示词'}</Button>}
        {!readOnly&&['failed','cancelled','interrupted'].includes(selected.status)&&<Button disabled={locked||!current||!!notes.trim()} onClick={()=>void run('frame.previs.resume',{id:selected.id})}>继续本次白模任务</Button>}
        {selected.blendPath&&<Button onClick={()=>void open(selected.blendPath!)}><FolderOpen size={14}/>打开白模工程</Button>}
        {selected.reportPath&&<Button onClick={()=>void open(selected.reportPath!)}>查看检查记录</Button>}
        {selected.logPath&&<Button onClick={()=>void open(selected.logPath!)}>查看制作日志</Button>}
      </div>
      {fileError&&<p role="alert">{fileError}</p>}
    </div>}
    {!readOnly&&<div className="previs-compose">
    {(!!cameraShots?.length||cameraRevision)&&<label className="frame-field"><span>白模修改范围</span><select disabled={locked} value={cameraRevision?'camera':'segment'} onChange={event=>setCameraRevision(event.target.value==='camera'&&selected&&cameraShots?.length?{baseTaskId:selected.id,shotId:cameraShots[0].id}:undefined)}>
      <option value="segment">整段白模</option><option value="camera">仅指定镜头的摄影机</option>
    </select></label>}
    {cameraRevision&&cameraShots?.length&&<label className="frame-field"><span>要修改的镜头</span><select disabled={locked} value={cameraRevision.shotId} onChange={event=>setCameraRevision({...cameraRevision,shotId:event.target.value})}>
      {cameraShots.map((shot,index)=><option key={shot.id} value={shot.id}>镜 {index+1} · 第 {shot.startFrame}–{shot.endFrame} 帧 · {shot.id}</option>)}
    </select></label>}
    {cameraRevision&&!cameraTarget&&<p className="frame-hint" role="alert">白模版本或参考图已变化，请重新选择修改范围。</p>}
    <label className="frame-field"><span>白模制作与修改要求</span><textarea aria-label="白模制作与修改要求" rows={3} aria-invalid={notesTooLong} value={notes} onChange={event=>setNotes(event.target.value)} disabled={!!running} placeholder={cameraRevision?'例如：相机降至桌面高度，沿盒边向前推近。':'描述希望调整的时间点、动作、空间与运镜…'}/>{notesTooLong&&<small role="alert">最多 {FRAME_PRODUCT_CAPACITY.instructionChars} 字，全文已保留</small>}</label>
    {reuse&&<p className="frame-hint">本次沿用本段固定图片：{segment.referenceBindings?.map(binding=>{const revision=project.assets.find(asset=>asset.id===binding.assetId)?.revisions.find(item=>item.id===binding.revisionId);return `${binding.name} · v${revision?.number??'?'}`;}).join('、')||reviewedImages.map(asset=>'「'+asset.name+'」').join('、')}。</p>}
    {blocked.length>0&&<div className="frame-hint" role="alert"><p>请到资产阶段核对下列参考图，或在制作方案中改选本集可用的图片后重新规划。</p>{blocked.map(({id,name,reason})=><p key={id}>「{name}」{reason}</p>)}</div>}
    <div className="button-row"><Button primary disabled={!canGenerate} onClick={()=>void generate()}><Sparkles size={15}/>{cameraRevision?'修改所选镜头摄影机':reuse?'沿用本段图片并制作白模':tasks.length?'制作新版白模':'生成本段白模'}</Button>{running&&<Button onClick={()=>void run('frame.previs.cancel',{id:running.id})}>停止白模制作</Button>}</div></div>}
  </section>;
}
