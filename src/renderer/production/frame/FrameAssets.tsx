import {EditButton, EditIcon} from '../../app/EditButton';
import {confirmWorkspaceAction} from '../../app/workspace-confirm';
import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {useProductionActions, useProductionData, useProductionEditing, useProductionNavigation} from '../shared';
import {useImageDrop} from '../../app/useImageDrop';
import {usePageVisibility} from '../../app/PageVisibility';
import {captureCompletion} from '../../app/completion-feedback';
import {AtmosphereComposer} from './AtmosphereComposer';
import {PlanChoice} from '../../app/PlanChoice';
import {RemovalButton} from '../../app/RemovalButton';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import {createPortal} from 'react-dom';
import { Aperture, ArrowLeft, ArrowRight, Check, Download, ImagePlus, Plus, Sparkles, Upload, UserRound, X } from 'lucide-react';
import type { ProductionAsset, ProductionProject, ProductionTask } from '../../../shared/production-types';
import { Button, Media, call, useDirty, useDialogFocus } from '../shared';
import type {FrameAssetLibraryDetail} from '../../../shared/frame-asset-library';
import {ASSET_LIBRARY_PAGE_SIZE,useAssetLibraryPage,useAssetScopeActive} from './asset-library-resource';
import {AssetLibraryControls,assetLibraryDraft} from './AssetLibraryControls';
import {AssetRequirementReview} from './AssetRequirementReview';
import { projectFrame } from './model';
import {frameAssetDependencyRevision,frameAssetReferenceChoices,frameAssetInEpisode,framePlanningCharacter} from '../../../shared/frame-asset-state';
import {frameEffectiveCreativeReferenceIds,frameProjectCreativeReferences,frameUnboundProjectReferenceIds} from '../../../shared/frame-references';
import {frameAtmosphereReferenceAssetIds} from '../../../shared/frame-atmosphere-references';
import {blocksGeneration, needsTaskResolution} from '../task-state';
import {TaskRow} from '../panels/TaskPanel';
import {FRAME_IMAGE_TASK_CONCURRENCY} from '../../../shared/frame-production';
import {withoutProjectScaleLock} from '../../../shared/project-framework';
import {assetFamilies} from './asset-family';
import {AssetGenerationMotion} from './AssetGenerationMotion';
import {AssetGenerationCanvas} from './AssetGenerationCanvas';
import {useAssetSubmissionFeedback} from './useAssetSubmissionFeedback';
import {readAssetPreviewSelection,setAssetPreviewSelection} from './asset-preview-selection';

const visibleAsset=(project:ProductionProject,asset:ProductionAsset)=>asset.kind==='character'&&asset.purpose!=='atmosphere'||asset.purpose==='atmosphere'&&!asset.atmospherePanel&&asset.sourceEpisodeId===project.id;
const imageOf=(asset:ProductionAsset,selectedId?:string)=>
  asset.revisions.find(item=>item.id===asset.adoptedRevisionId&&item.imagePath)||
  asset.revisions.find(item=>item.id===selectedId&&item.imagePath)||
  asset.revisions.findLast(item=>!!item.imagePath);
const downloadImage=async(projectId:string,asset:ProductionAsset,revision:ProductionAsset['revisions'][number]) => window.studio.call('production.download',{projectId,path:revision.imagePath,name:`${asset.name}-v${revision.number}`});
const activeImageTask=(task:ProductionTask)=>['queued','running','pending'].includes(task.status)&&!task.queuePaused;
const processingImageTask=(task:ProductionTask)=>['running','pending'].includes(task.status)&&!task.queuePaused;
function assetTaskState(tasks:ProductionTask[], assetId:string) {
  const matches=tasks.filter(task=>task.kind==='image'&&task.targetId===assetId).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  const blocking=matches.find(activeImageTask)||matches.find(blocksGeneration);
  const failed=!blocking&&matches[0]?.status==='failed'?matches[0]:undefined;
  return {blocking,failed};
}
const sameTaskState=(left?:ProductionTask,right?:ProductionTask)=>left===right||!!left&&!!right&&left.id===right.id&&left.status===right.status&&left.queuePaused===right.queuePaused&&left.submissionState===right.submissionState&&left.remoteResolution===right.remoteResolution;
const sameFocusedTask=(left?:ProductionTask,right?:ProductionTask)=>sameTaskState(left,right)&&left?.filePath===right?.filePath;
const assetKinds={character:'角色',atmosphere:'氛围图'} as const;
export function FrameAssets({ready}:{ready:boolean}) {
  const submitFeedback=useAssetSubmissionFeedback();
  const {act, isActing, activeAction, busy} = useProductionActions(), {project, tasks} = useProductionData(), {hasUnsavedScope} = useProductionEditing(), {focus} = useProductionNavigation();
  const [kind,setKind]=useState<ProductionAsset['kind'] | 'atmosphere'>('character');
  const [categoryMotion,setCategoryMotion]=useState('');  const [editingId,setEditingId]=useState('');
  const [creating,setCreating]=useState(false);
  const [createPending,setCreatePending]=useState(false),createLock=useRef(false);
  const [name,setName]=useState('');
  const [description,setDescription]=useState('');
  const [batchBusy,setBatchBusy]=useState(false);
  const [batchProgress,setBatchProgress]=useState('');
  const [extractBusy,setExtractBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [atmosphereCount,setAtmosphereCount]=useState<1|2>(1);
  const [atmosphereNotes,setAtmosphereNotes]=useState('');
  const [submittedAtmosphereNotes,setSubmittedAtmosphereNotes]=useState('');
  const atmosphereBatches=useRef(new Set<string>());
  const [atmosphereProgress,setAtmosphereProgress]=useState<Record<string,string>>({});
  const atmosphereScopeActive=useAssetScopeActive(project.id);
  const [recoveryTaskId,setRecoveryTaskId]=useState('');
  const [editorSubmittedTaskId,setEditorSubmittedTaskId]=useState('');
  const [taskDetails,setTaskDetails]=useState(false);
  const [categoryPending,startCategoryTransition]=useTransition();
  const [libraryOffset,setLibraryOffset]=useState(0),[libraryEpoch,setLibraryEpoch]=useState(0),[requirementsOpen,setRequirementsOpen]=useState(false);
  const simple=project.frame?.assetWorkflow==='simple';
  const modernLibrary=!simple&&!!project.assetLibrary;
  const createScopeActive=useAssetScopeActive(project.id+':'+kind);
  useEffect(()=>{setCreatePending(false);},[project.id,kind]);
  const library=useAssetLibraryPage({projectId:project.id,kind:kind==='atmosphere'?undefined:kind,subjectsOnly:true,offset:libraryOffset,limit:ASSET_LIBRARY_PAGE_SIZE},modernLibrary&&kind!=='atmosphere',project.updatedAt+':'+libraryEpoch);
  const [assetDetail,setAssetDetail]=useState<(FrameAssetLibraryDetail&{projectId:string})>(),[detailError,setDetailError]=useState('');
  useEffect(()=>{let active=true;setAssetDetail(previous=>previous?.projectId===project.id&&previous.asset.id===editingId?previous:undefined);setDetailError('');if(editingId&&modernLibrary&&project.assets.find(asset=>asset.id===editingId)?.purpose!=='atmosphere')void call('frame.library.detail',{projectId:project.id,assetId:editingId}).then(value=>{if(active)setAssetDetail({...value,projectId:project.id});}).catch(error=>{if(active)setDetailError(error instanceof Error?error.message:'资产详情读取失败');});return()=>{active=false;};},[project.id,editingId,modernLibrary,project.updatedAt,libraryEpoch]);
  const refreshLibrary=()=>{setLibraryEpoch(value=>value+1);library.reload();};
  const extractRequirements=async()=>{
    if(extractBusy)return;
    setExtractBusy(true);setNotice('');
    try{
      const updated=await act('frame.asset.requirements.extract',{projectId:project.id});
      if(updated){
        if(!simple){setRequirementsOpen(true);refreshLibrary();}
        setNotice(simple?'角色已整理到资产页。':'已从剧本提取角色需求；可同时继续分场或准备角色图片。');
      }
    }catch(error){setNotice(error instanceof Error?error.message:'角色需求提取失败，请重试');}
    finally{setExtractBusy(false);}
  };
  const recoveryTask=tasks.find(task=>task.id===recoveryTaskId);
  useEffect(()=>{if(recoveryTaskId&&(!recoveryTask||!taskDetails&&!blocksGeneration(recoveryTask)))setRecoveryTaskId('');},[recoveryTaskId,recoveryTask,taskDetails]);
  const atmosphereReferenceIds=useMemo(()=>frameAtmosphereReferenceAssetIds(project),[project]);
  const atmosphereReferences=useMemo(()=>project.assets.filter(a=>atmosphereReferenceIds.has(a.id)&&framePlanningCharacter(a)&&a.revisions.some(revision=>revision.id===a.adoptedRevisionId&&revision.imagePath)).slice(0,FRAME_PRODUCT_CAPACITY.referenceSelectionItems),[project,atmosphereReferenceIds]);
  const categoryAssets=useMemo(()=>project.assets.filter(a=>visibleAsset(project,a)&&(kind==='atmosphere'?a.purpose==='atmosphere':a.kind==='character'&&a.purpose!=='atmosphere')),[project,kind]);
  const families=useMemo(()=>assetFamilies(categoryAssets),[categoryAssets]);
  const roots=useMemo(()=>modernLibrary&&kind!=='atmosphere'?(library.page?.entries.flatMap(entry=>{const asset=project.assets.find(item=>item.id===entry.id);return asset&&asset.purpose!=='atmosphere'?[asset]:[];})||[]):kind==='character'?families.map(family=>family.root):categoryAssets,[modernLibrary,kind,library.page,project.assets,families,categoryAssets]);
  const rawEditing=project.assets.find(a=>a.id===editingId&&visibleAsset(project,a));
  const editing=modernLibrary&&rawEditing?.purpose!=='atmosphere'?(assetDetail?.projectId===project.id&&assetDetail.asset.id===editingId?assetDetail.asset:undefined):rawEditing;
  const deferredTasks=useDeferredValue(tasks);
  const editingTaskState=editing?assetTaskState(tasks,editing.id):undefined;
  const focusedImage=editing&&focus?.kind==='asset'&&focus.id===editing.id&&focus.taskId?tasks.find(task=>task.id===focus.taskId&&task.targetId===editing.id&&task.projectId===project.id):undefined;
  const editorSubmittedTask=editorSubmittedTaskId?tasks.find(task=>task.id===editorSubmittedTaskId&&task.targetId===editing?.id):undefined;
  useEffect(()=>{setAtmosphereNotes('');setSubmittedAtmosphereNotes('');setAtmosphereCount(1);setNotice('');setEditingId('');setCreating(false);setEditorSubmittedTaskId('');setLibraryOffset(0);setRequirementsOpen(false);},[project.id]);
  useEffect(()=>{setEditorSubmittedTaskId('');},[editingId]);
  useEffect(()=>{if(focus?.kind!=='asset')return;const asset=project.assets.find(a=>a.id===focus.id&&visibleAsset(project,a));if(asset){setKind(asset.purpose==='atmosphere'?'atmosphere':asset.kind);setEditingId(asset.id);}},[focus,project.id]);
  const blocked=(id:string)=>!!assetTaskState(deferredTasks,id).blocking;
  const acting=(id:string)=>!!isActing?.('frame.asset.plan',{projectId:project.id,assetId:id})||!!isActing?.('frame.asset.generate',{projectId:project.id,assetId:id})||!!isActing?.('assets.generate',{projectId:project.id,assetId:id});
  const allMissing=project.assets.filter(a=>a.kind==='character'&&frameAssetInEpisode(project,a)&&a.purpose!=='atmosphere'&&a.purpose!=='expression'&&a.purpose!=='action'&&!a.revisions.length&&!blocked(a.id)&&!acting(a.id));
  const canSwitch=()=>!hasUnsavedScope?.('frame-asset')||window.confirm('当前资产有未保存的修改，确定切换吗？');
  const deferHeavyUI=project.assets.length>=10;
  const openAsset=(id:string)=>deferHeavyUI?startCategoryTransition(()=>setEditingId(id)):setEditingId(id);
  const selectCategory=(id:ProductionAsset['kind']|'atmosphere')=>{
    if(!canSwitch())return;
    if(kind!==id)setCategoryMotion(id);
    const update=()=>{setKind(id);setEditingId('');setCreating(false);setLibraryOffset(0);};
    if(deferHeavyUI)startCategoryTransition(update);else update();
  };
  useDirty('frame-asset-create',creating&&!!(name||description));
  useDirty('frame-atmosphere-design',atmosphereNotes!==submittedAtmosphereNotes);
  const designAtmosphere=async()=>{
    const projectId=project.id;
    if(atmosphereBatches.current.has(projectId))return;
    atmosphereBatches.current.add(projectId);
    const progress=(message:string)=>setAtmosphereProgress(previous=>({...previous,[projectId]:message}));
    setNotice('');progress('正在设计氛围图…');
    try{
      const prepared=await act('frame.atmosphere.prepare',{projectId,count:atmosphereCount,notes:atmosphereNotes});
      if(!prepared)return;
      if(atmosphereScopeActive())setSubmittedAtmosphereNotes(atmosphereNotes);
      const ids=[...new Set(prepared.assetIds)];
      let submitted=0,unknown=0;
      for(const [index,assetId] of ids.entries()){
        progress(`正在提交第 ${index+1} / ${ids.length} 张…`);
        try{
          const task=await act('frame.asset.generate',{projectId,assetId});
          if(task&&needsTaskResolution(task))unknown++;
          else if(task&&task.status!=='failed'&&task.status!=='cancelled')submitted++;
        }catch{ /* The prepared asset stays in the gallery for individual recovery. */ }
      }
      if(atmosphereScopeActive()){
        const added=ids.length===atmosphereCount?`${ids.length}`:`${ids.length} / ${atmosphereCount}`;
        setNotice([`已新增 ${added} 张氛围图，已提交 ${submitted} 张。`,unknown?`${unknown} 张需核对提交状态。`:'',ids.length>submitted+unknown?'未提交的图片可在下方单独生成。':''].join(''));
      }
    }catch(error){if(atmosphereScopeActive())setNotice(error instanceof Error?error.message:'氛围图设计失败，请重试');}
    finally{
      atmosphereBatches.current.delete(projectId);
      setAtmosphereProgress(previous=>{const next={...previous};delete next[projectId];return next;});
    }
  };
  const create=async(upload=false)=>{
    if(kind==='atmosphere'||createLock.current)return;
    createLock.current=true;setCreatePending(true);setNotice('');
    let assetId:string|undefined;
    try{
      let source:string|undefined;
      if(upload){const files=await window.studio.call('dialog.files',{kind:'images'});source=files[0];if(!source||!createScopeActive())return;}
      if(simple){
        const existing=new Set(project.assets.map(asset=>asset.id));
        const result=await act('frame.asset.create',{projectId:project.id,kind:'character',name:name.trim()||'自定义角色',description,prompt:description});
        if(!result||!createScopeActive())return;
        assetId=result.assets.findLast(asset=>!existing.has(asset.id)&&asset.kind==='character'&&asset.name===(name.trim()||'自定义角色'))?.id;
      }else{
        const current=await call('frame.library.read',{projectId:project.id,limit:1});
        if(!createScopeActive())return;
        const result=await act('frame.library.saveSubject',{projectId:project.id,expectedRevision:current.expectedRevision,kind,name:name.trim()||'自定义素材',prompt:description,description,aliases:[]});
        if(!result||!createScopeActive())return;
        assetId=result.createdAssetId;
      }
      if(!assetId){setNotice('主体已保存，请刷新资产列表核对新增项。');refreshLibrary();return;}
      if(source&&!await act('assets.upload',{projectId:project.id,assetId,path:source})&&createScopeActive())setNotice('主体已创建，图片尚未上传，可在详情中重试。');
    }catch(error){if(createScopeActive())setNotice(assetId?'主体已创建，图片上传失败，可在详情中重试。':error instanceof Error?error.message:'主体创建失败，填写内容已保留，请重试。');}
    finally{
      createLock.current=false;
      if(createScopeActive()){
        setCreatePending(false);
        if(assetId){setName('');setDescription('');setCreating(false);refreshLibrary();setEditingId(assetId);}
      }
    }
  };
  const selectedPreviews=readAssetPreviewSelection(project.id);
  const card=(asset:ProductionAsset|undefined,label:string)=>{
    const cover=asset&&imageOf(asset,selectedPreviews[asset.id]);
    const {blocking,failed}=asset?assetTaskState(deferredTasks,asset.id):{};
    const planning=!!asset&&acting(asset.id);
    const unresolved=!!blocking&&!activeImageTask(blocking)&&needsTaskResolution(blocking);
    const paused=!!blocking?.queuePaused;
    const queued=!!blocking&&blocking.status==='queued'&&!blocking.queuePaused;
    const generating=planning||!!blocking&&processingImageTask(blocking);
    const generationKind=asset&&activeAction?.({projectId:project.id,assetId:asset.id})==='frame.asset.plan'?'prompt':'image';
    const generationText=generationKind==='prompt'?'提示词生成中':'图片生成中';
    const placeholder=planning?generationText:unresolved?'结果未确认，请核对后恢复生成':paused?'任务已暂停':queued?'排队中，等待前面的资产完成':blocking?'生成中，稍后查询结果':failed?'上次生成失败，可重新生成':'参考图 / 提示词';
    // 已有修订说明这张卡已经有过可用提示词：卡片按钮是"再生成一版"，
    // 直接复用当前提示词提交，不该静默退化成打开编辑器。
    // 上一次生成失败时同样是"重新生成"：失败的那次已经写好了提示词，
    // 直接重跑生成即可，没必要再走一遍方案编写。
    // 已有提示词或上次失败时直接重跑生成；其它情况先编写角色方案。
    const reusable=!!asset&&(asset.revisions.length>0||!!failed);
    const generateAction=reusable?'assets.generate':'frame.asset.generate';
    const generateLabel=reusable?'重新生成图片':'生成图片';
    return <article className={`frame-asset-card asset-gallery-card${failed?' is-failed':''}${generating?' is-generating':''}`} aria-busy={generating} key={asset?.id||label}>
      {generating&&<AssetGenerationMotion kind={generationKind} paused={!!editing}/>}
      <header><span className="asset-window-dots" aria-hidden="true"><i/><i/><i/></span><strong>{label}</strong>{asset?.revisions.some(revision=>revision.id===asset.adoptedRevisionId&&revision.imagePath)&&<span className="asset-adopted-mark" title="已采用" aria-label="已采用"><Check size={14}/></span>}</header>
      {asset&&<><button className="frame-image-button" title={`编辑${asset.name}`} aria-label={`编辑${asset.name}`} onClick={()=>{if(canSwitch())openAsset(asset.id);}} draggable onDragStart={event=>event.dataTransfer.setData('application/x-frame-asset',JSON.stringify({projectId:project.id,assetId:asset.id}))}>{cover?<Media path={cover.imagePath} projectId={project.id}/>:!generating&&<span><ImagePlus size={32}/>{failed?'':placeholder}</span>}{generating&&<AssetGenerationCanvas kind={generationKind} overlay={!!cover} paused={!!editing}/>}<i className="asset-cover-edit"><EditIcon/></i></button>
      <footer className="asset-card-footer">
        {generating||queued?<span className="asset-generation-label" role="status"><i aria-hidden="true"/>{queued?'排队中':generationText}</span>:<span/>}
        <div className="asset-card-actions">
          {cover&&<button type="button" className="asset-tool-icon" aria-label={`下载${asset.name}图片`} title="下载图片" onClick={async()=>{try{const saved=await downloadImage(project.id,asset,cover);if(saved)setNotice(`图片已保存到 ${saved}`);}catch(error){setNotice(error instanceof Error?error.message:'图片下载失败，请重试');}}}><Download size={17} aria-hidden="true"/></button>}
          {blocking&&(unresolved||paused)?<Button disabled={!!busy} onClick={()=>{setTaskDetails(false);setRecoveryTaskId(blocking.id);}}>{unresolved?'核对后恢复生成':'查看暂停任务'}</Button>:<button type="button" className="button asset-generate-action" data-local-generation title={reusable?'当前提示词和参考保持不变，只重新生成一张':undefined} disabled={!!busy||planning||!ready||!!blocking||asset.purpose==='expression'||asset.purpose==='action'} onClick={async event=>{const done=submitFeedback(event.currentTarget,event.currentTarget.closest('article')?.querySelector<HTMLElement>('.frame-image-button')||null);try{done(!!await act(generateAction,{projectId:project.id,assetId:asset.id,...(reusable?{reroll:true}:{})}));}catch(error){done(false);setNotice(error instanceof Error?error.message:'生图提交失败，请重试');}}}>{generating?'处理中':generateLabel}</button>}
        </div>
      </footer></>}
    </article>;
  };
  const generateAll=async()=>{
    setBatchBusy(true);setNotice('');setBatchProgress('正在创建批量任务…');
    try{
      const queue=[...allMissing];
      const batch=await act('tasks.batch',{projectId:project.id,kind:'image',targetIds:queue.map(asset=>asset.id),concurrency:FRAME_IMAGE_TASK_CONCURRENCY});
      if(!batch)return;
      const accepted=batch.taskIds.length,rejected=batch.rejected?.length||0;
      setNotice(rejected?`已提交 ${accepted} 项；${rejected} 项保留，可稍后继续生成。`:`已提交 ${accepted} 项资产生成任务，后台最多同时处理 ${FRAME_IMAGE_TASK_CONCURRENCY} 项。`);
    }finally{setBatchBusy(false);setBatchProgress('');}
  };
  return <div className="frame-stack asset-desk">
    <div className="frame-toolbar"><div className="asset-index asset-category-index" role="group" aria-label="资产分类">{Object.entries(assetKinds).map(([id,label])=><button type="button" key={id} className="asset-category-tab" data-category={id} data-responding={categoryMotion===id||undefined} aria-pressed={kind===id} onClick={()=>selectCategory(id as ProductionAsset['kind'] | 'atmosphere')}>
      <span className="asset-category-symbol" aria-hidden="true" onAnimationEnd={()=>setCategoryMotion(current=>current===id?'':current)}>{id==='character'?<UserRound size={20} strokeWidth={1.6}/>:<Aperture size={20} strokeWidth={1.6}/>}</span>
      <span>{label}</span><span className="asset-category-check" aria-hidden="true">{kind===id&&<Check size={12} strokeWidth={2.3}/>}</span>
    </button>)}</div>{kind!=='atmosphere'&&roots.length>0&&<div className="button-row">{!creating&&<Button onClick={()=>setCreating(true)}><Plus size={15}/>新建资产</Button>}<Button disabled={!!busy||batchBusy||!ready||!allMissing.length} onClick={()=>void generateAll()}><Sparkles size={15}/>{batchBusy?batchProgress:`生成缺失资产${allMissing.length?` · ${allMissing.length}`:''}`}</Button></div>}</div>    {notice&&<p className="frame-hint" role="status">{notice}</p>}
    {kind==='character'&&(simple||modernLibrary)&&<Button disabled={!!busy||extractBusy||!ready} onClick={()=>void extractRequirements()}>{extractBusy?'正在从剧本提取…':'从剧本提取角色'}</Button>}
    {modernLibrary&&<><Button onClick={()=>setRequirementsOpen(value=>!value)}>{requirementsOpen?'收起资产需求':'核对资产需求'}</Button>{requirementsOpen&&<AssetRequirementReview projectId={project.id} onChanged={refreshLibrary}/>}</>}
    {library.error&&<p role="alert">{library.error}<Button onClick={library.reload}>重试读取</Button></p>}{library.loading&&kind!=='atmosphere'&&<p role="status">正在读取资产…</p>}
    {detailError&&<p role="alert">{detailError}<Button onClick={refreshLibrary}>重试详情</Button></p>}
    {!ready&&<p className="frame-hint">请先填写或导入剧本。已有资产和历史仍可查看。</p>}
    {kind==='atmosphere'&&<AtmosphereComposer count={atmosphereCount} notes={atmosphereNotes} references={atmosphereReferences.map(a=>a.name)} busy={!!atmosphereProgress[project.id]} disabled={!!busy||!ready||!!isActing?.('frame.atmosphere.prepare',{projectId:project.id})} progress={atmosphereProgress[project.id]||''} onCount={setAtmosphereCount} onNotes={setAtmosphereNotes} onGenerate={()=>void designAtmosphere()}/>}
    {creating&&kind!=='atmosphere'&&<section className="frame-panel"><h3>新建角色</h3><label className="frame-field"><span>名称</span><input value={name} onChange={e=>setName(e.target.value)} maxLength={120}/></label><label className="frame-field"><span>用途与画面描述</span><textarea rows={3} value={description} onChange={e=>setDescription(e.target.value)}/></label><div className="button-row"><Button disabled={!!busy||createPending} onClick={()=>void create(true)}><Upload size={14}/>上传图片</Button><Button disabled={!!busy||createPending||!name.trim()} onClick={()=>void create()}>创建资产</Button><Button disabled={createPending} onClick={()=>setCreating(false)}>收起</Button></div></section>}
    {!!roots.length&&<div className={`frame-asset-grid asset-gallery${kind==='atmosphere'?' frame-atmosphere-grid':''}`} aria-label={kind==='character'?'角色资产':undefined} aria-busy={categoryPending||undefined} data-backgrounded={editing?'true':undefined}>{roots.map(asset=>card(asset,asset.name))}</div>}
    {modernLibrary&&kind!=='atmosphere'&&library.page&&library.page.total>ASSET_LIBRARY_PAGE_SIZE&&<div className="asset-library-pagination"><Button disabled={!libraryOffset||library.loading} onClick={()=>setLibraryOffset(value=>Math.max(0,value-ASSET_LIBRARY_PAGE_SIZE))}>上一页资产</Button><span>{libraryOffset+1}–{Math.min(libraryOffset+ASSET_LIBRARY_PAGE_SIZE,library.page.total)} / {library.page.total}</span><Button disabled={library.loading||libraryOffset+ASSET_LIBRARY_PAGE_SIZE>=library.page.total} onClick={()=>setLibraryOffset(value=>value+ASSET_LIBRARY_PAGE_SIZE)}>下一页资产</Button></div>}
    {kind!=='atmosphere'&&!roots.length&&!creating&&!library.loading&&!library.error&&(<section className={'asset-empty-window asset-empty-'+kind}><header><span className="asset-window-dots" aria-hidden="true"><i/><i/><i/></span><span>角色</span></header><div className="asset-empty-body"><div className="asset-empty-art" aria-hidden="true"><i/><i/><span><UserRound size={62} strokeWidth={1.4}/></span></div><button className="asset-empty-add" onClick={()=>setCreating(true)}><Plus size={18}/>添加角色</button></div></section>)}
    {editing&&<FrameAssetEditor key={editing.id} asset={editing} project={project} libraryRevision={assetDetail?.expectedRevision} focus={focus} blocking={editingTaskState?.blocking} focusedImage={focusedImage} submittedTask={editorSubmittedTask} onSubmittedTask={setEditorSubmittedTaskId} ready={ready} onLibraryChanged={refreshLibrary} onSelectAsset={id=>{if(canSwitch())openAsset(id);}} onClose={()=>{if(canSwitch())setEditingId('');}} onRemoved={name=>setNotice(`资产「${name}」已从当前作品移除；历史图片与版本仍保留。`)} onRecover={id=>{if(canSwitch()){setEditingId('');setTaskDetails(false);setRecoveryTaskId(id);}}}/>}
    {recoveryTask&&(taskDetails||blocksGeneration(recoveryTask))&&<AssetTaskRecovery key={recoveryTask.id} task={recoveryTask} details={taskDetails} onClose={()=>setRecoveryTaskId('')}/>}
  </div>;
}
function AssetTaskRecovery({task,details,onClose}:{task:ProductionTask;details?:boolean;onClose:()=>void}) {
  const ref=useDialogFocus<HTMLDivElement>(true,onClose);
  return <div className="frame-editor-backdrop" onClick={event=>{if(event.target===event.currentTarget)onClose();}}><div className="frame-editor" role="dialog" aria-modal="true" aria-labelledby="frame-asset-recovery-title" ref={ref} tabIndex={-1}>
    <header className="frame-toolbar"><h3 id="frame-asset-recovery-title">{details?'图片任务详情':'恢复图片生成'}</h3><button className="frame-icon-button" aria-label="关闭任务核对" onClick={onClose}><X size={18}/></button></header>
    <TaskRow task={task} initialConfirmOpen={needsTaskResolution(task)}/>
  </div></div>;
}
const FrameAssetEditor=memo(function FrameAssetEditor({asset,project,libraryRevision,focus,blocking,focusedImage,submittedTask,onSubmittedTask,ready,onClose,onRemoved,onRecover,onLibraryChanged,onSelectAsset}:{asset:ProductionAsset;project:ProductionProject;libraryRevision?:string;focus:ReturnType<typeof useProductionNavigation>['focus'];blocking?:ProductionTask;focusedImage?:ProductionTask;submittedTask?:ProductionTask;onSubmittedTask:(id:string)=>void;ready:boolean;onClose:()=>void;onRemoved:(name:string)=>void;onRecover:(id:string)=>void;onLibraryChanged:()=>void;onSelectAsset:(id:string)=>void}) {
  const pageVisible=usePageVisibility();
  const submitFeedback=useAssetSubmissionFeedback();
  const {act, isActing, actionError, busy} = useProductionActions();  const operationError=actionError?.('frame.asset.plan',{projectId:project.id,assetId:asset.id})||'';
  const saved=projectFrame(project)?.assetReferences?.[asset.id];
  const projectCreativeReferenceIds=new Set(frameProjectCreativeReferences(project).map(reference=>reference.id));
  const availableCreativeReferences=projectFrame(project)?.creativeReferences?.filter(reference=>projectCreativeReferenceIds.has(reference.id)||reference.scope==='asset'&&reference.ownerAssetId===asset.id)||[];
  const unboundProjectReferences=asset.purpose==='atmosphere'?[]:frameUnboundProjectReferenceIds(project,asset.kind,asset);
  const basePrompt=withoutProjectScaleLock(asset.prompt);
  const currentPrompt=basePrompt;
  const [prompt,setPrompt]=useState(currentPrompt);
  const [assetName,setAssetName]=useState(asset.name);
  const [description,setDescription]=useState(asset.description);
  const [libraryDraft,setLibraryDraft]=useState(()=>assetLibraryDraft(asset)),[libraryExpectedRevision,setLibraryExpectedRevision]=useState(libraryRevision);
  const editorActive=useAssetScopeActive(project.id+':'+asset.id);
  const [nameBase,setNameBase]=useState(asset.name),[descriptionBase,setDescriptionBase]=useState(asset.description);
  useEffect(()=>{if(assetName===nameBase){setAssetName(asset.name);setNameBase(asset.name);}},[asset.name]);
  useEffect(()=>{if(description===descriptionBase){setDescription(asset.description);setDescriptionBase(asset.description);}},[asset.description]);
  const [notes,setNotes]=useState(saved?.notes||'');
  const [references,setReferences]=useState(saved?.assetIds||[]);
  const defaultCreativeReferences=frameEffectiveCreativeReferenceIds(project,asset);
  const [creativeReferences,setCreativeReferences]=useState(defaultCreativeReferences);
  const [creativeReferencesTouched,setCreativeReferencesTouched]=useState(false);
  const creativeReferenceSource=JSON.stringify([defaultCreativeReferences,availableCreativeReferences.map(reference=>reference.id)]);
  useEffect(()=>{
    if(generationBase==='text')return;
    const available=new Set(availableCreativeReferences.map(reference=>reference.id));
    setCreativeReferences(current=>creativeReferencesTouched?current.filter(id=>available.has(id)):defaultCreativeReferences);
  },[creativeReferenceSource]);
  const [importingImage,setImportingImage]=useState(false);
  const [uploadingReference,setUploadingReference]=useState(false);
  const [generationBase,setGenerationBase]=useState('');
  const textModeDraft=useRef<{references:string[];creativeReferences:string[];notes:string;prompt:string}|null>(null);
  const draftRevision=useRef(0);
  const [step,setStep]=useState<1|2|3>(1);
  const flowPanel=useRef<HTMLDivElement>(null),previousStep=useRef(step);
  useEffect(()=>{
    if(previousStep.current===step)return;
    previousStep.current=step;
    const panel=flowPanel.current;
    (panel?.querySelector<HTMLTextAreaElement>('textarea')||panel?.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus({preventScroll:true});
  },[step]);
  const [previewReferenceId,setPreviewReferenceId]=useState('');
  const [saving,setSaving]=useState(false);
  const baseList=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const list=baseList.current,choice=list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if(!list||!choice)return;
    const bounds=list.getBoundingClientRect(),item=choice.getBoundingClientRect();
    if(item.right>bounds.right)list.scrollLeft+=item.right-bounds.right+5;
    else if(item.left<bounds.left)list.scrollLeft-=bounds.left-item.left+5;
  },[generationBase,creativeReferences.length]);
  const defaultRevision=imageOf(asset,readAssetPreviewSelection(project.id)[asset.id]);
  const [revisionId,setRevisionId]=useState('');
  const showRevision=useCallback((item:ProductionAsset['revisions'][number])=>{
    setRevisionId(item.id);
    setPreviewReferenceId('');
    if(item.imagePath)setAssetPreviewSelection(project.id,asset.id,item.id);
  },[project.id,asset.id]);
  const [message,setMessage]=useState('');
  const ref=useDialogFocus<HTMLDivElement>(pageVisible,onClose);
  const taskRevision=focusedImage?.filePath?asset.revisions.find(item=>item.imagePath===focusedImage.filePath):undefined;
  const linkedRevision=focus?.kind==='asset'&&focus.id===asset.id&&focus.revisionId
    ? asset.revisions.find(item=>item.id===focus.revisionId) : taskRevision;
  const linkedRevisionId=linkedRevision?.id;
  const linkedImagePath=linkedRevision?.imagePath;
  useEffect(()=>{if(linkedRevision)showRevision(linkedRevision);},[focus,linkedRevisionId,linkedImagePath,showRevision]);
  const revision=asset.revisions.find(r=>r.id===revisionId)||defaultRevision;
  /**
   * 提示词草稿的"基准"来自服务端保存值。
   * 用户一旦编辑过（touched），服务端再更新 basePrompt 也不能覆盖输入框，
   * 只能提示内容已变化，让用户自己核对。
   */
  const [promptBase,setPromptBase]=useState(basePrompt);
  const [promptTouched,setPromptTouched]=useState(false);
  useEffect(()=>{
    // 服务端基准变化：未被用户编辑过就同步；有编辑就保留草稿并提示重新核对。
    if(prompt===promptBase){setPrompt(basePrompt);setPromptBase(basePrompt);setPromptTouched(false);return;}
    if(promptTouched)return;
    setPrompt(basePrompt);setPromptBase(basePrompt);
  },[basePrompt]);
  const promptChangedOnServer=promptTouched&&promptBase!==basePrompt;
  const notesTooLong=[...notes].length>FRAME_PRODUCT_CAPACITY.instructionChars;
  const sameIds=(left:string[],right:string[])=>[...left].sort().join('\0')===[...right].sort().join('\0');
  const libraryEditable=!!project.assetLibrary&&!!libraryRevision&&asset.purpose!=='atmosphere'&&asset.library?.role==='subject';
  const libraryModified=libraryEditable&&JSON.stringify(libraryDraft)!==JSON.stringify(assetLibraryDraft(asset));
  const modified=libraryModified||assetName!==asset.name||description!==asset.description||prompt!==basePrompt||notes!==(saved?.notes||'')||!sameIds(references,saved?.assetIds||[])||!sameIds(creativeReferences,defaultCreativeReferences);
  useEffect(()=>{if(!modified)setLibraryExpectedRevision(libraryRevision);},[libraryRevision,modified]);
  useDirty('frame-asset-editor',modified);
  const planning=!!isActing?.('frame.asset.plan',{projectId:project.id,assetId:asset.id})||!!isActing?.('frame.asset.generate',{projectId:project.id,assetId:asset.id});
  const save=async(skipPrompt=generationBase==='text'&&!prompt.trim(),confirmCurrentReferences=false)=>{
    const name=assetName.trim();if(!name){setMessage('资产名称不能为空');return false;}
    const patch={...(name!==asset.name?{name}:{}),...(description!==asset.description?{description}:{}),...(!skipPrompt&&prompt!==basePrompt?{prompt}:{})};
    setSaving(true);
    try{
      if(libraryEditable&&(Object.keys(patch).length||libraryModified)){
        const common={projectId:project.id,expectedRevision:libraryExpectedRevision!,assetId:asset.id,name,description,prompt:!skipPrompt&&prompt!==basePrompt?prompt:asset.prompt};
        const result=await act('frame.library.saveSubject',{...common,kind:asset.kind,aliases:[...new Set(libraryDraft.aliases.split(/[,，、\n]/).map(value=>value.trim()).filter(Boolean))],confirmed:libraryDraft.confirmed});
        if(!result||!editorActive())return false;
        setLibraryExpectedRevision(result.expectedRevision);
        setLibraryDraft({...libraryDraft,aliases:[...new Set(libraryDraft.aliases.split(/[,，、\n]/).map(value=>value.trim()).filter(Boolean))].join('、')});
        onLibraryChanged();
      }else if(Object.keys(patch).length&&!await act('assets.update',{projectId:project.id,assetId:asset.id,patch,expected:{description:asset.description,prompt:asset.prompt}}))return false;
      if(!editorActive())return false;
      const persistCreativeReferences=creativeReferencesTouched||generationBase==='text'||confirmCurrentReferences;
      const result=await act('frame.asset.updateReferences',{projectId:project.id,assetId:asset.id,referenceAssetIds:references,
        ...(persistCreativeReferences?{creativeReferenceIds:creativeReferences}:{}),notes});
      if(result&&editorActive()){textModeDraft.current=null;setCreativeReferencesTouched(false);}
      return !!result&&editorActive();
    }catch(error){if(editorActive())setMessage(error instanceof Error?error.message:'资产修改保存失败，填写内容已保留');return false;}
    finally{if(editorActive())setSaving(false);}
  };
  const remove=async()=>{
    if(inputLocked||!await confirmWorkspaceAction(`从当前作品移除「${asset.name}」？相关镜头引用会断开，剧本、历史图片和已生成版本仍保留；下一集也不再显示此资产。`))return;
    setSaving(true);setMessage('');
    try{if(await act('frame.asset.remove',{projectId:project.id,assetId:asset.id})){onRemoved(asset.name);onClose();}}
    catch(error){setMessage(error instanceof Error?error.message:'资产移除失败，原资产已保留。');}
    finally{setSaving(false);}
  };
  const importImages=async(paths:string[])=>{
    if(busy||planning||importingImage)return;
    if(libraryEditable&&modified){setMessage('请先保存当前修改，再导入或采用图片。');return;}
    setImportingImage(true);setMessage('');
    try{for(const path of paths){const result=await act('assets.upload',{projectId:project.id,assetId:asset.id,path});if(!result)break;const uploaded=result.assets.find(item=>item.id===asset.id)?.revisions.at(-1);if(uploaded){draftRevision.current+=1;showRevision(uploaded);setGenerationBase('revision:'+uploaded.id);setStep(2);}}}finally{setImportingImage(false);}
  };
  const outputDrop=useImageDrop({disabled:!!busy||planning||importingImage||libraryEditable&&modified,onError:setMessage,onFiles:files=>importImages(files.map(item=>item.path))});
  const baseRevision=generationBase.startsWith('revision:')?asset.revisions.find(item=>item.id===generationBase.slice(9)):undefined;
  const baseReference=generationBase.startsWith('reference:')&&creativeReferences.includes(generationBase.slice(10))?project.frame?.creativeReferences?.find(item=>item.id===generationBase.slice(10)):undefined;
  const hasBase=generationBase==='new'||generationBase==='text'||!!baseRevision||!!baseReference;
  const previewReference=project.frame?.creativeReferences?.find(item=>item.id===previewReferenceId);
  const generating=!!isActing?.('assets.generate',{projectId:project.id,assetId:asset.id});
  const working=planning||generating||!!blocking&&processingImageTask(blocking);
  const inputLocked=!!busy||planning||generating||importingImage||uploadingReference||saving;
  const taskLocked=!!blocking;
  const canPlan=asset.purpose==='atmosphere'||asset.kind==='character';
  const legacy=asset.purpose==='expression'||asset.purpose==='action'||asset.library?.role==='variant';
  const baseName=baseReference?.name||(baseRevision?`版本 ${baseRevision.number}`:generationBase==='text'?'纯文生成':'全新生成');
  const basePath=baseReference?.imagePath||baseRevision?.imagePath;
  const selectedAssetReferences=frameAssetReferenceChoices({...project,frame:{...project.frame!,assetReferences:{...project.frame?.assetReferences,[asset.id]:{...saved,assetIds:references,notes}}}},asset);
  const submittedImagePaths=[
    baseRevision?.imagePath,baseReference?.imagePath,
    ...(!baseReference?creativeReferences.map(id=>project.frame?.creativeReferences?.find(item=>item.id===id)?.imagePath):[]),
    ...selectedAssetReferences.map(choice=>project.assets.find(item=>item.id===choice.assetId)?.revisions.find(item=>item.id===choice.revisionId)?.imagePath),
  ].filter((imagePath):imagePath is string=>!!imagePath);
  const submittedImageCount=new Set(submittedImagePaths).size;
  const uploadReference=async()=>{
    const paths=await window.studio.call('dialog.files',{kind:'images'});
    if(!paths.length)return;
    if(creativeReferences.length+paths.length>FRAME_PRODUCT_CAPACITY.referenceSelectionItems){setMessage(`本资产最多关联 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张上传参考图`);return;}
    setUploadingReference(true);setMessage('');
    try{
      for(const path of paths){
        const result=await act('frame.asset.reference.upload',{projectId:project.id,assetId:asset.id,path});
        if(!result)break;
        draftRevision.current+=1;
        setCreativeReferences(current=>current.includes(result.referenceId)?current:[...current,result.referenceId]);
        setCreativeReferencesTouched(true);
        if(generationBase==='text'){textModeDraft.current=null;setGenerationBase('new');}
      }
    }catch(error){setMessage(error instanceof Error?error.message:'参考图上传失败，请重试');}
    finally{setUploadingReference(false);}
  };
  const chooseBase=(value:string)=>{
    draftRevision.current+=1;
    if(value==='text'&&generationBase!=='text'){
      textModeDraft.current={references,creativeReferences,notes,prompt};
      setReferences([]);setCreativeReferences([]);setNotes('');setPrompt('');
    }else if(generationBase==='text'&&value!=='text'){
      const previous=textModeDraft.current;
      if(previous){setReferences(previous.references);setCreativeReferences(previous.creativeReferences.filter(id=>availableCreativeReferences.some(reference=>reference.id===id)));setNotes(previous.notes);setPrompt(previous.prompt);}
      textModeDraft.current=null;
    }
    setGenerationBase(value);setPreviewReferenceId(value.startsWith('reference:')?value.slice(10):'');setMessage('');setStep(2);
  };
  useEffect(()=>{if(step!==1&&!hasBase&&!importingImage)setStep(1);},[hasBase,step,importingImage]);
  useEffect(()=>{
    if(!submittedTask)return;
    if(submittedTask.status==='completed'){
      const result=asset.revisions.find(item=>item.imagePath===submittedTask.filePath);
      if(result){showRevision(result);onSubmittedTask('');setMessage('图片已生成');}
    }else if(['failed','cancelled'].includes(submittedTask.status))onSubmittedTask('');
  },[submittedTask,asset.revisions,onSubmittedTask,showRevision]);
  const selectedBase=baseReference?{baseCreativeReferenceId:baseReference.id}:baseRevision?{revisionId:baseRevision.id,useRevisionAsBase:true}:generationBase==='new'||generationBase==='text'?{useRevisionAsBase:false}:{};
  const plan=async()=>{
    if(!hasBase||inputLocked||!ready||legacy)return;
    const submittedRevision=draftRevision.current;
    setMessage('');
    if(!await save(generationBase==='text',true))return;
    const updated=await act('frame.asset.plan',{projectId:project.id,assetId:asset.id,notes,...selectedBase});
    const planned=updated?.assets.find(a=>a.id===asset.id);
    if(!planned)return;
    if(draftRevision.current!==submittedRevision){setMessage('要求已更新，可重新编写或直接编辑提示词。');return;}
    const clean=withoutProjectScaleLock(planned.prompt);setPrompt(clean);setPromptBase(clean);setPromptTouched(false);
    if(asset.purpose==='atmosphere'&&updated){const refs=projectFrame(updated)?.assetReferences?.[asset.id];setReferences(refs?.assetIds||[]);setNotes(refs?.notes||'');}
    setStep(3);
  };
  const generate=async(source:HTMLButtonElement)=>{
    if(!hasBase||inputLocked||!ready||legacy||!prompt.trim())return;
    setMessage('');
    // Capture the button before an asynchronous save can move focus or update the layout.
    if(!await save(undefined,true))return;
    const done=submitFeedback(source,ref.current?.querySelector<HTMLElement>('.frame-editor-preview')||null);
    try{const task=await act('assets.generate',{projectId:project.id,assetId:asset.id,...selectedBase,changeRequest:baseRevision||baseReference?notes:''});done(!!task);if(task?.id)onSubmittedTask(task.id);}catch(error){done(false);setMessage(error instanceof Error?error.message:'生图提交失败，请重试');}  };
  const baseSummary=hasBase&&<div className="asset-flow-base-summary" aria-label={'已选基图：'+baseName}>
    {basePath?<Media path={basePath} projectId={project.id}/>:<ImagePlus size={20}/>}
    <span>{baseName}</span><button type="button" disabled={inputLocked} onClick={()=>setStep(1)}>更换</button>
  </div>;
  const referenceChips=<>
    {!!references.length&&<div className="frame-reference-list">{references.map(id=>{
      const reference=project.assets.find(item=>item.id===id);
      const pinned=id===asset.parentAssetId?undefined:saved?.assetRevisionIds?.[id];
      const image=reference&&frameAssetDependencyRevision(reference,pinned);
      const version=image?`${pinned?'固定':'采用'} v${image.number}`:!reference?'素材缺失':pinned?'固定版本缺失':'尚未采用图片';
      return <div className="asset-reference-item" key={id}>
        {image&&<Media path={image.imagePath} projectId={project.id}/>}
        <span className="asset-reference-copy"><span>{reference?.name||'缺失素材'}</span><small>{version}</small></span>
        <RemovalButton label={`移除参考 ${reference?.name||'缺失素材'} · ${version}`} iconSize={13} disabled={inputLocked} onClick={()=>{draftRevision.current+=1;setReferences(current=>current.filter(item=>item!==id));}}/>
      </div>;
    })}</div>}
    {!!creativeReferences.length&&<div className="asset-creative-references">{creativeReferences.map(id=>{const item=projectFrame(project)?.creativeReferences?.find(reference=>reference.id===id);return <div className="asset-creative-reference" key={id}>
      <div className="asset-creative-reference-thumb">{item?<Media path={item.imagePath} projectId={project.id} expandable/>:<ImagePlus size={20}/>}</div>
      <span title={item?.note}>{item?.name||'参考图缺失'}<small>{item?.note||'参考用途未填写'}</small></span>
      <RemovalButton label={'移除参考图 '+(item?.name||'上传参考图')} title="移除参考图" disabled={inputLocked} onClick={()=>{draftRevision.current+=1;setCreativeReferencesTouched(true);setCreativeReferences(current=>current.filter(value=>value!==id));}}/>
    </div>;})}</div>}
    {asset.purpose!=='atmosphere'&&availableCreativeReferences.some(item=>!creativeReferences.includes(item.id))&&<div className="asset-creative-references" aria-label="可添加的参考图">{availableCreativeReferences.filter(item=>!creativeReferences.includes(item.id)).map(item=><div className="asset-creative-reference" key={item.id}>
      <div className="asset-creative-reference-thumb"><Media path={item.imagePath} projectId={project.id} expandable/></div>
      <span title={item.note}>{item.name}<small>{item.scope==='asset'?'本资产专用':'项目参考'} · {item.note||'参考用途未填写'}</small></span>
      <button type="button" className="asset-reference-add" disabled={inputLocked||creativeReferences.length>=FRAME_PRODUCT_CAPACITY.referenceSelectionItems} aria-label={'添加参考图 '+item.name} title={creativeReferences.length>=FRAME_PRODUCT_CAPACITY.referenceSelectionItems?'已达到本资产参考图上限':'添加参考图'} onClick={()=>{draftRevision.current+=1;setCreativeReferencesTouched(true);setCreativeReferences(current=>[...current,item.id]);if(generationBase==='text'){textModeDraft.current=null;setGenerationBase('new');}}}><Plus size={16}/></button>
    </div>)}</div>}
  </>;
  return createPortal(<div className="frame-editor-backdrop asset-editor-backdrop" hidden={!pageVisible} style={pageVisible?undefined:{display:'none'}} onClick={e=>{if(e.target===e.currentTarget)onClose();}}><div className="frame-editor asset-editor asset-editor-flow" data-step={step} role="dialog" aria-modal="true" aria-labelledby="frame-asset-editor-title" ref={ref} tabIndex={-1}>
    <header className="asset-editor-title"><div><span aria-hidden="true" className="asset-window-dots"><i/><i/><i/></span><h3 id="frame-asset-editor-title">{assetName||asset.name}</h3></div><div className="asset-editor-title-actions"><button className="frame-icon-button" aria-label="关闭资产编辑" onClick={onClose}><X size={18}/></button></div></header>
    <div className="frame-editor-grid">
      <div className="asset-preview-column">
        <div className="asset-section-heading"><strong>画面</strong><div className="asset-preview-tools">{revision&&!previewReference&&<button type="button" className="asset-tool-icon" title="下载图片" aria-label="下载图片" onClick={async()=>{setMessage('');try{const saved=await downloadImage(project.id,asset,revision);if(saved)setMessage(`图片已保存到 ${saved}`);}catch(error){setMessage(error instanceof Error?error.message:'图片下载失败，请重试');}}}><Download size={17} aria-hidden="true"/></button>}<button type="button" className="asset-tool-icon" title={libraryEditable&&modified?'请先保存当前修改，再导入图片':importingImage?'导入中…':'导入已有成图'} aria-label="导入已有成图" aria-busy={importingImage} disabled={!!busy||planning||generating||importingImage||libraryEditable&&modified} onClick={async()=>{await importImages(await window.studio.call('dialog.files',{kind:'images'}));}}><Upload size={17} aria-hidden="true"/></button></div></div>
        <div {...outputDrop} className="frame-editor-preview">{previewReference?<Media path={previewReference.imagePath} projectId={project.id} expandable/>:revision?<Media path={revision.imagePath} projectId={project.id} expandable downloadName={`${asset.name}-v${revision.number}`}/>:!working&&<div className="asset-flow-empty"><ImagePlus size={56} strokeWidth={1.2}/><span>从右侧开始创作</span></div>}{working&&<><AssetGenerationCanvas kind={planning?'prompt':'image'} overlay={!!(previewReference||revision)}/><AssetGenerationMotion kind={planning?'prompt':'image'}/></>}</div>
        <div className="asset-preview-label">{previewReference&&<strong>{previewReference.name}</strong>}{revision&&!previewReference&&<div className="asset-preview-version-actions"><Button className="asset-base-action" disabled={inputLocked} onClick={()=>chooseBase('revision:'+revision.id)}>基于此版本修改</Button><Button className="asset-adopt-action" disabled={!!busy||asset.adoptedRevisionId===revision.id||libraryEditable&&modified} onClick={async()=>{const done=captureCompletion();if(await act('assets.adopt',{projectId:project.id,assetId:asset.id,revisionId:revision.id,useSelectedVersion:true})){setMessage('已采用此版本');done();}}}><Check size={14}/>{asset.adoptedRevisionId===revision.id?'已采用':'采用此版本'}</Button></div>}</div>
        {libraryEditable&&modified&&<p className="frame-muted">请先保存当前修改，再导入或采用图片。</p>}
        {!!asset.revisions.length&&<div className="frame-history asset-version-strip" role="group" aria-label="图片历史版本">
          {asset.revisions.slice().reverse().map(item=><PlanChoice key={item.id} active={!previewReference&&revision?.id===item.id}
            aria-label={`预览版本 ${item.number}`} aria-description={item.id===asset.adoptedRevisionId?'已采用':undefined}
            onClick={()=>showRevision(item)}><Media path={item.imagePath} projectId={project.id}/></PlanChoice>)}
        </div>}
      </div>
      <div className="asset-edit-column">
        <nav className="asset-flow-steps" aria-label="图片创作步骤">{(['选择基图','修改要求','确认生图'] as const).map((name,index)=><button key={name} type="button" aria-label={name} aria-current={step===index+1?'step':undefined} disabled={index>0&&!hasBase||inputLocked} onClick={()=>setStep((index+1) as 1|2|3)}><span aria-hidden="true">{index+1}</span><strong>{name}</strong></button>)}</nav>
        <div className="asset-flow-panel" key={step} ref={flowPanel}>
          {step===1?<section className="asset-base-picker" aria-label="生成基图">
            {project.assetLibrary&&asset.library&&libraryRevision&&asset.purpose!=='atmosphere'&&<AssetLibraryControls key={asset.id} project={project} asset={asset} draft={libraryDraft} onDraftChange={value=>{draftRevision.current+=1;setLibraryDraft(value);}} onChanged={onLibraryChanged} onSelect={onSelectAsset} disabled={inputLocked}/>}
            <div className="asset-identity-fields"><label className="frame-field"><span>资产名称</span><input disabled={inputLocked} value={assetName} maxLength={120} onChange={event=>setAssetName(event.target.value)}/></label><label className="frame-field"><span>资产描述</span><textarea disabled={inputLocked} rows={3} value={description} onChange={event=>setDescription(event.target.value)}/></label></div>
            {asset.purpose==='atmosphere'&&references.length>0&&<div className="asset-first-frame-refs"><strong>第一帧参考资产 · {references.length}</strong><div className="asset-reference-list">{references.map(id=>{const reference=project.assets.find(item=>item.id===id);const pinned=id===asset.parentAssetId?undefined:saved?.assetRevisionIds?.[id];const image=reference&&frameAssetDependencyRevision(reference,pinned);return <div key={id} className="asset-reference-readonly">{image&&<Media path={image.imagePath} projectId={project.id}/>}<span><strong>{reference?.name||'缺失资产'}</strong><small>{image?`采用 v${image.number}`:'缺少采用图片'}</small></span></div>;})}</div></div>}
            <h4 className="asset-base-heading">选择生成方式</h4>
            <div ref={baseList} role="group" aria-label="选择生成基图" className="asset-flow-base-options">
              {revision?.imagePath&&<PlanChoice className="asset-base-image" aria-label={`基于版本 ${revision.number}`} active={baseRevision?.id===revision.id} disabled={inputLocked} onClick={()=>chooseBase('revision:'+revision.id)}>
                <Media path={revision.imagePath} projectId={project.id}/><span>用这张图修改</span>
              </PlanChoice>}
              {creativeReferences.map(id=>{
                const item=project.frame?.creativeReferences?.find(reference=>reference.id===id);
                return item?.imagePath&&<PlanChoice className="asset-base-image" key={id} aria-label={'基于参考图 '+item.name} active={baseReference?.id===id} disabled={inputLocked} onClick={()=>chooseBase('reference:'+id)}>
                  <Media path={item.imagePath} projectId={project.id}/><span>{item.name}</span>
                </PlanChoice>;
              })}
              <div className="asset-base-modes">
                <PlanChoice aria-label="全新生成" active={generationBase==='new'} disabled={inputLocked} onClick={()=>chooseBase('new')}>全新生成</PlanChoice>
                {!asset.parentAssetId&&<PlanChoice aria-label="纯文生成" active={generationBase==='text'} disabled={inputLocked} onClick={()=>chooseBase('text')}>纯文生成</PlanChoice>}
              </div>
            </div>
          </section>:<>
            {baseSummary}
            {step===2?<section className="asset-flow-notes">
              <h4>{generationBase==='new'||generationBase==='text'?'想生成什么画面？':'这张图，想怎么改？'}</h4>
              <label className="frame-field"><span>修改与保留要求 <small>选填</small></span><textarea rows={6} placeholder={generationBase==='new'||generationBase==='text'?'写下人物身份、姿态、服装与想要的画面…':'例如：背景改成浅灰，保留角色外形与构图…'} value={notes} onChange={e=>{draftRevision.current+=1;setNotes(e.target.value);}}/>{notesTooLong&&<small role="alert">超过 {FRAME_PRODUCT_CAPACITY.instructionChars} 字，全文已保留，请分批整理。</small>}</label>
              {canPlan&&<EditButton className="asset-flow-skip" label="直接编辑提示词" disabled={inputLocked} onClick={()=>{setMessage('');setStep(3);}}/>}
              {baseReference&&<p className="frame-hint">本次只用选中的上传参考图作为基图；其他已关联的上传参考图不会传入。</p>}
              {!!unboundProjectReferences.length&&<p className="frame-hint" role="status">剧本参考图已变化，请在下方选择用于「{asset.name}」的图片；编写或生成时使用当前显示的选择，已有资产图片保留。</p>}
              <p className="asset-input-summary" role="status">本次生图将传入 {submittedImageCount} 张图片{baseReference&&creativeReferences.length>1?'；上传参考图只使用选中的基图':''}</p>
            </section>:<section className="frame-field asset-prompt">
              <div className="asset-section-heading"><label htmlFor="asset-prompt-input">提示词</label>{canPlan&&<Button className="asset-plan-action" disabled={inputLocked||notesTooLong||!ready||legacy} onClick={()=>void plan()}><Sparkles size={14}/>{asset.purpose==='atmosphere'?'重新设计氛围图':'编写提示词'}</Button>}</div>
              <textarea id="asset-prompt-input" rows={10} placeholder="描述你想要的画面…" value={prompt} onChange={e=>{draftRevision.current+=1;setPromptTouched(true);setPrompt(e.target.value);}}/>
              {promptChangedOnServer&&<small role="status">内容已变化，请重新核对。</small>}
            </section>}
            {asset.purpose!=='atmosphere'||references.length>0?<details className="asset-flow-references" open><summary>已关联参考素材 · {references.length+creativeReferences.length} 项</summary>{referenceChips}{asset.purpose!=='atmosphere'&&<Button disabled={inputLocked||creativeReferences.length>=FRAME_PRODUCT_CAPACITY.referenceSelectionItems} onClick={()=>void uploadReference()}><Upload size={14}/>{uploadingReference?'上传中…':'上传本资产参考图'}</Button>}</details>:null}
          </>}
        </div>
      </div>
    </div>
    {operationError&&<div className="asset-editor-notice" role="alert">{operationError.includes('生成内容不符合契约')?'返回的提示词不完整，请重新编写。':operationError}</div>}
    {!operationError&&(message||!ready||taskLocked)&&<div className="asset-editor-notice" role="status">{message||(!ready?'请先填写或导入剧本':taskLocked?'图片仍在生成；文字、提示词和参考可以继续编辑并保存。':'')}{blocking&&(needsTaskResolution(blocking)||blocking.queuePaused)&&<Button disabled={!!busy} onClick={()=>onRecover(blocking.id)}>核对已有任务</Button>}{blocking?.remoteId&&!blocking.queuePaused&&!needsTaskResolution(blocking)&&!['completed','failed','cancelled'].includes(blocking.status)&&<Button disabled={!!busy} onClick={()=>void act('tasks.query',{id:blocking.id})}>查询生成状态</Button>}</div>}
    <footer className="asset-editor-footer">
      <div className="asset-editor-secondary-actions"><RemovalButton title="移除资产" label="从当前作品移除资产" disabled={inputLocked||legacy} onClick={()=>void remove()}/><Button className="asset-flow-save" disabled={inputLocked||notesTooLong||!assetName.trim()||!modified} onClick={async()=>{setSaving(true);const done=captureCompletion();try{if(await save()){setMessage('已保存修改');done();}}catch(error){setMessage(error instanceof Error?error.message:'资产修改保存失败，原内容已保留');}finally{setSaving(false);}}}>保存修改</Button></div>
      <div className="asset-flow-actions">
        {step>1&&<Button className="asset-flow-back" disabled={inputLocked} onClick={()=>setStep(step===3?2:1)}><ArrowLeft size={15}/>上一步</Button>}
        {step===1?null:step===2?(canPlan?<Button primary disabled={inputLocked||notesTooLong||!ready||legacy} onClick={()=>void plan()}><Sparkles size={15}/>{asset.purpose==='atmosphere'?'重新设计氛围图':'编写提示词'}<ArrowRight size={15}/></Button>:<EditButton label="编辑提示词" disabled={inputLocked||notesTooLong||!ready||legacy} onClick={()=>setStep(3)}/>):<button type="button" className="button primary asset-generate-action" data-local-generation disabled={inputLocked||taskLocked||notesTooLong||!hasBase||!ready||legacy||!prompt.trim()} onClick={event=>void generate(event.currentTarget)}>{generating||taskLocked?'图片生成中…':'生成图片'}</button>}
      </div>
    </footer>
  </div></div>,document.body);
},(previous,next)=>previous.asset===next.asset&&previous.project===next.project&&previous.libraryRevision===next.libraryRevision&&previous.ready===next.ready&&previous.focus===next.focus&&sameTaskState(previous.blocking,next.blocking)&&sameFocusedTask(previous.focusedImage,next.focusedImage)&&sameFocusedTask(previous.submittedTask,next.submittedTask));
