import {useEffect,useState} from 'react';
import type {FrameProgramWorkspace,FrameSegmentWorkspaceStatus,FrameState,FrameVideoProgram,FrameVideoSegment} from '../../../shared/frame-types';
import type {ProductionAction} from '../../../shared/production-commands';
import {Button,Media,call,useDirty,useProductionData} from '../shared';
import {usePageVisibility} from '../../app/PageVisibility';
import {framePlanningScriptReferences,frameScriptReferenceAssetId} from '../../../shared/frame-references';

type Run=(action:ProductionAction,payload?:Record<string,unknown>)=>Promise<unknown>;
export function useFrameWorkspace(program:FrameVideoProgram|undefined,_run:Run,dependencies:unknown){
  const {project}=useProductionData();
  const activePage=usePageVisibility();
  const [workspace,setWorkspace]=useState<FrameProgramWorkspace>();
  const [error,setError]=useState('');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let active=true;setWorkspace(undefined);setError('');
    if(program&&activePage)void call('frame.program.workspace',{projectId:project.id,programId:program.id}).then(value=>{
      if(!active)return;
      const next=value as FrameProgramWorkspace|undefined;
      if(next?.programId===program.id&&next.revision===program.revision&&Array.isArray(next.segments))setWorkspace(next);
      else setError('未能读取片段状态，请重新读取后核对。');
    }).catch(()=>{if(active)setError('未能读取片段状态，请重新读取后核对。');});
    return()=>{active=false;};
  },[program,dependencies,attempt,project.id,activePage]);
  return {workspace:workspace?.programId===program?.id&&workspace?.revision===program?.revision?workspace:undefined,error,reload:()=>setAttempt(value=>value+1)};
}

export function SegmentReview({program: _program,segment,status,run: _run,disabled: _disabled,reload: _reload}:{program:FrameVideoProgram;segment:FrameVideoSegment;status?:FrameSegmentWorkspaceStatus;run:Run;disabled:boolean;reload:()=>void}){
  return <section className="frame-panel segment-review" aria-label="本段内容状态">
    <strong>{status?.ready?'本段内容已准备完整，可生成视频':status?'本段仍有待处理内容':'正在读取本段状态…'}</strong>
    {!!status?.storyAlignment&&<p className="frame-muted">{status.storyAlignment.detail}</p>}
    {status?.blockers.map((issue,index)=><p key={index} className="frame-hint">{issue.message}</p>)}
    <p className="frame-muted">来源：{segment.sourceShotIds.length} 个镜头 · 固定图片：{segment.referenceAssetIds.length} 张</p>
  </section>;
}

export function SegmentInputs({program,segment,run,disabled,onDirty}:{program:FrameVideoProgram;segment:FrameVideoSegment;run:Run;disabled:boolean;onDirty:(dirty:boolean)=>void}){
  const {project}=useProductionData();
  const saved={title:segment.title,duration:segment.duration,shotIds:segment.sourceShotIds,imageOrder:segment.referenceAssetIds,
    revisions:Object.fromEntries(segment.referenceAssetIds.map(id=>[id,segment.referenceBindings===undefined?(project.assets.find(asset=>asset.id===id)?.adoptedRevisionId||''):(segment.referenceBindings.find(binding=>binding.assetId===id)?.revisionId||'')]))};
  const savedKey=JSON.stringify(saved);
  const [draft,setDraft]=useState<{base:string;value:typeof saved;revisionChoices:Set<string>}|undefined>();
  const [saving,setSaving]=useState(false);
  const [saveFailed,setSaveFailed]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const {title,duration,shotIds,revisions,imageOrder}=draft?.value??saved;
  const dirty=!!draft;
  const conflict=!!draft&&draft.base!==savedKey;
  const locked=disabled||saving;
  const edit=(update:(value:typeof saved)=>typeof saved,revisionChoice?:string)=>{
    setSaveFailed(false);
    setDraft(previous=>{
      const value=update(previous?.value??saved),base=previous?.base??savedKey;
      if(JSON.stringify(value)===base)return undefined;
      const revisionChoices=new Set(previous?.revisionChoices);
      if(revisionChoice)revisionChoices.add(revisionChoice);
      return {base,value,revisionChoices};
    });
  };
  const moveImage=(index:number,direction:number)=>edit(value=>{
    const next=[...value.imageOrder],other=index+direction;
    [next[index],next[other]]=[next[other],next[index]];
    return {...value,imageOrder:next};
  });
  const save=async()=>{
    if(!draft||locked||conflict)return;
    setSaving(true);setSaveFailed(false);
    try{
      const result=await run('frame.segment.save',{programId:program.id,expectedRevision:program.revision,segmentId:segment.id,
        patch:{title,duration,sourceShotIds:shotIds,referenceAssetIds:imageOrder},
        referenceRevisionIds:Object.fromEntries(imageOrder.filter(id=>!!revisions[id]&&draft.revisionChoices.has(id)).map(id=>[id,revisions[id]]))}) as FrameState|undefined;
      if(result?.program?.segments.some(item=>item.id===segment.id))setDraft(undefined);
      else setSaveFailed(true);
    }catch{setSaveFailed(true);}
    finally{setSaving(false);}
  };
  useDirty('frame-program-segment-inputs',dirty);
  useEffect(()=>{onDirty(dirty);return()=>onDirty(false);},[dirty,onDirty]);
  const shots=program.storySnapshot?.shots||project.shots;
  const scriptImages=new Map(framePlanningScriptReferences(project).map(reference=>[frameScriptReferenceAssetId(project.id,reference.id),reference.name]));
  for(const binding of segment.referenceBindings||[])if(binding.creativeReference&&!scriptImages.has(binding.assetId))scriptImages.set(binding.assetId,binding.name);
  return <details className="frame-overview" aria-label="本段来源与固定图片" onToggle={event=>setExpanded(event.currentTarget.open)}><summary>本段来源与固定图片{dirty?' · 未保存':''}</summary>{expanded&&<>
    <label className="frame-field"><span>片段名称</span><input value={title} disabled={locked} onChange={event=>{const title=event.target.value;edit(value=>({...value,title}));}}/></label>
    <label className="frame-field"><span>时长（秒）</span><input type="number" value={duration} disabled={locked} onChange={event=>{const duration=Number(event.target.value);edit(value=>({...value,duration}));}}/></label>
    <fieldset disabled={locked}><legend>来源镜头</legend>{shots.map(shot=><label key={shot.id}><input type="checkbox" checked={shotIds.includes(shot.id)} onChange={event=>{const checked=event.target.checked;edit(value=>({...value,shotIds:checked?[...value.shotIds,shot.id]:value.shotIds.filter(id=>id!==shot.id)}));}}/>{shot.title}</label>)}</fieldset>
    {segment.referenceAssetIds.map(id=>{
      const asset=project.assets.find(item=>item.id===id),binding=segment.referenceBindings?.find(item=>item.assetId===id),fixed=asset?.revisions.find(item=>item.id===binding?.revisionId),adopted=asset?.revisions.find(item=>item.id===asset.adoptedRevisionId);
      if(binding?.creativeReference&&binding.imagePath)return null;
      if(segment.referenceBindings!==undefined&&(!binding||!fixed?.imagePath))return <p key={id} role="alert">{asset?.name||binding?.name||id}：本段固定图片缺失，请明确重新选择图片版本后保存。</p>;
      if(fixed&&adopted&&fixed.id!==adopted.id)return <p key={id}>{asset?.name}：本段固定 v{fixed.number}，资产现采用 v{adopted.number}。本段继续使用固定图片，可在下方手动换图。</p>;
      return null;
    })}
    <fieldset disabled={locked}><legend>固定图片版本（按此顺序输入）</legend><ol>{imageOrder.map((id,index)=><li key={id}>{project.assets.find(asset=>asset.id===id)?.name||scriptImages.get(id)||id}<button type="button" disabled={locked||index===0} aria-label={`上移参考图片 ${index+1}`} onClick={()=>moveImage(index,-1)}>上移</button><button type="button" disabled={locked||index===imageOrder.length-1} aria-label={`下移参考图片 ${index+1}`} onClick={()=>moveImage(index,1)}>下移</button></li>)}</ol>{project.assets.filter(asset=>asset.revisions.some(revision=>revision.imagePath)&&(asset.purpose!=='atmosphere'||imageOrder.includes(asset.id))).map(asset=>{
      const revision=asset.revisions.find(item=>item.id===revisions[asset.id]);
      return <div key={asset.id}><label>{asset.name}<select aria-label={asset.name+'固定图片版本'} value={revisions[asset.id]||''} onChange={event=>{const id=event.target.value;edit(value=>{
        const nextRevisions={...value.revisions};
        if(id)nextRevisions[asset.id]=id;
        else delete nextRevisions[asset.id];
        const imageOrder=id?value.imageOrder.includes(asset.id)?value.imageOrder:[...value.imageOrder,asset.id]:value.imageOrder.filter(item=>item!==asset.id);
        return {...value,revisions:nextRevisions,imageOrder};
      },asset.id);}}><option value="">不使用</option>{asset.revisions.filter(item=>item.imagePath).map(item=><option key={item.id} disabled={asset.purpose==='atmosphere'&&!asset.atmospherePanel} value={item.id}>v{item.number}{item.id===asset.adoptedRevisionId?' · 当前采用，跟随选用':' · 历史版本，固定使用'}</option>)}</select></label>{revision?.imagePath&&<div style={{width:100}}><Media projectId={project.id} path={revision.imagePath}/></div>}</div>;
    })}</fieldset>
    {scriptImages.size>0&&<fieldset disabled={locked}><legend>剧本参考图</legend>{[...scriptImages].map(([id,name])=><label key={id}><input type="checkbox" checked={imageOrder.includes(id)} onChange={event=>{const selected=event.target.checked;edit(value=>({...value,imageOrder:selected?[...value.imageOrder,id]:value.imageOrder.filter(item=>item!==id)}));}}/>{name}</label>)}</fieldset>}
    {conflict&&<p role="status">本段来源或图片已更新，未保存修改仍保留。</p>}
    {saveFailed&&<p role="alert">保存失败，未保存修改仍保留。</p>}
    <div className="button-row"><Button disabled={locked||!dirty||conflict||!title.trim()||!Number.isFinite(duration)} onClick={()=>void save()}>保存本段来源与图片</Button>{dirty&&<Button disabled={locked} onClick={()=>{setDraft(undefined);setSaveFailed(false);}}>还原已保存来源与图片</Button>}</div>
  </>}</details>;
}
