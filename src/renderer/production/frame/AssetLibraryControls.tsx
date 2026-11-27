import {useEffect, useState} from 'react';
import type {ProductionAsset, ProductionProject} from '../../../shared/production-types';
import type {FrameAssetLibraryDetail} from '../../../shared/frame-asset-library';
import {Button, Media, call, useDirty, useProductionActions} from '../shared';
import {ASSET_LIBRARY_PAGE_SIZE, useAssetLibraryPage,useAssetScopeActive} from './asset-library-resource';
import {assetFamilies} from './asset-family';

export interface AssetLibraryDraft {aliases:string;confirmed:boolean;}
export const assetLibraryDraft=(asset:ProductionAsset):AssetLibraryDraft=>({aliases:(asset.aliases||[]).join('、'),confirmed:!!asset.library?.settingConfirmedAt});

export function AssetLibraryControls({project,asset,draft,onDraftChange,onSelect,onChanged,disabled=false}:{project:ProductionProject;asset:ProductionAsset;draft:AssetLibraryDraft;onDraftChange:(draft:AssetLibraryDraft)=>void;onSelect:(id:string)=>void;onChanged:()=>void;disabled?:boolean}) {
  const subjectId=asset.library?.subjectId||(asset.library?.role==='legacy'?assetFamilies(project.assets).find(family=>family.members.some(item=>item.id===asset.id))?.root.id:undefined)||asset.id;
  const [offset,setOffset]=useState(0),[mode,setMode]=useState<'merge'|'split'|''>('');
  const family=useAssetLibraryPage({projectId:project.id,subjectId,offset,limit:ASSET_LIBRARY_PAGE_SIZE},true,project.updatedAt);
  const {aliases,confirmed}=draft;
  const locked=disabled;
  return <section className="asset-library-controls" aria-label="主体资产">
    {asset.library?.mergedIntoId&&<p role="status">此记录已合并，历史图片仍保留。<Button onClick={()=>onSelect(asset.library!.mergedIntoId!)}>打开统一主体</Button></p>}
    <div className="asset-library-tabs" role="group" aria-label="主体和图片历史">{family.page?.entries.filter(entry=>!entry.library.mergedIntoId).map(entry=><Button key={entry.id} disabled={locked} aria-pressed={entry.id===asset.id} onClick={()=>onSelect(entry.id)}>{entry.library.role==='subject'?'主体 · ':entry.library.role==='variant'?'历史 · ':''}{entry.name}</Button>)}</div>
    {family.page&&family.page.total>ASSET_LIBRARY_PAGE_SIZE&&<div className="button-row"><Button disabled={!offset||locked} onClick={()=>setOffset(value=>Math.max(0,value-ASSET_LIBRARY_PAGE_SIZE))}>上一页资产</Button><Button disabled={locked||offset+ASSET_LIBRARY_PAGE_SIZE>=family.page.total} onClick={()=>setOffset(value=>value+ASSET_LIBRARY_PAGE_SIZE)}>下一页资产</Button></div>}
    {asset.library?.role==='legacy'?<p className="frame-muted">历史素材：保留原始图片和归属，尚未确认主体身份。</p>:asset.library?.role==='variant'?<p className="frame-muted">历史角色图片</p>:<><label className="frame-field"><span>别名</span><textarea rows={2} value={aliases} placeholder="同一主体的不同称呼，用顿号分隔" disabled={locked} onChange={event=>onDraftChange({...draft,aliases:event.target.value})}/></label><label><input type="checkbox" checked={confirmed} disabled={locked} onChange={event=>onDraftChange({...draft,confirmed:event.target.checked})}/> 人工确认主体设定</label></>}
    {!!asset.library?.basis?.length&&<div className="asset-library-basis"><strong>固定设计基准</strong>{asset.library.basis.map(reference=>{const parent=project.assets.find(item=>item.id===reference.assetId),revision=parent?.revisions.find(item=>item.id===reference.revisionId);return <div key={reference.assetId} className="asset-library-selection">{(reference.imagePath||revision?.imagePath)&&<div className="asset-library-thumb"><Media projectId={project.id} path={reference.imagePath||revision!.imagePath} expandable/></div>}<span>{parent?.name||'原参考已缺失'}<small>{revision?`固定版本 ${revision.number}`:'固定历史版本'}{reference.imageHash?' · 已核对图片内容':''}</small></span></div>;})}</div>}
    {!asset.library?.mergedIntoId&&asset.library?.role!=='legacy'&&<div className="button-row"><details className="asset-library-menu"><summary>更多身份操作</summary><div className="button-row"><Button disabled={locked} onClick={()=>setMode('merge')}>合并同一主体</Button><Button disabled={locked} onClick={()=>setMode('split')}>拆分不同主体</Button></div></details></div>}
    {mode&&<IdentityOperation key={mode} mode={mode} project={project} asset={asset} subjectId={subjectId} onClose={()=>setMode('')} onChanged={()=>{setMode('');family.reload();onChanged();}}/>}
    {family.error&&<p role="alert">{family.error}</p>}
  </section>;
}

function IdentityOperation({mode,project,asset,subjectId,onClose,onChanged}:{mode:'merge'|'split';project:ProductionProject;asset:ProductionAsset;subjectId:string;onClose:()=>void;onChanged:()=>void}) {
  const {act}=useProductionActions();
  const active=useAssetScopeActive(project.id+':'+subjectId+':'+mode);
  const [detail,setDetail]=useState<FrameAssetLibraryDetail>(),[name,setName]=useState(''),[description,setDescription]=useState(''),[prompt,setPrompt]=useState(''),[rationale,setRationale]=useState(''),[target,setTarget]=useState(''),[variantIds,setVariantIds]=useState<string[]>([]),[revisionIds,setRevisionIds]=useState<string[]>([]),[requirementIds,setRequirementIds]=useState<string[]>([]),[saving,setSaving]=useState(false),[message,setMessage]=useState('');
  const [offset,setOffset]=useState(0);
  const available=useAssetLibraryPage({projectId:project.id,...(mode==='split'?{subjectId}:{kind:asset.kind,subjectsOnly:mode==='merge'}),offset,limit:ASSET_LIBRARY_PAGE_SIZE});
  const [requirementOffset,setRequirementOffset]=useState(0);
  const usage=useAssetLibraryPage({projectId:project.id,offset:requirementOffset,limit:ASSET_LIBRARY_PAGE_SIZE},mode==='split');
  useEffect(()=>{let active=true;setDetail(undefined);void call('frame.library.detail',{projectId:project.id,assetId:subjectId}).then(value=>{if(active)setDetail(value);}).catch(error=>{if(active)setMessage(error instanceof Error?error.message:'主体读取失败');});return()=>{active=false;};},[project.id,subjectId]);
  useDirty('frame-asset-identity',!!(name||description||prompt||rationale||variantIds.length||revisionIds.length||requirementIds.length));
  const selectedImage=(id:string)=>{const reference=project.assets.find(item=>item.id===id);return reference?.revisions.find(item=>item.id===reference.adoptedRevisionId)?.imagePath;};
  const toggle=(values:string[],id:string)=>values.includes(id)?values.filter(value=>value!==id):[...values,id];
  const save=async()=>{
    if(!detail)return;
    setSaving(true);setMessage('');
    try{
      const common={projectId:project.id,expectedRevision:detail.expectedRevision};
      const result=mode==='merge'?await act('frame.library.merge',{...common,sourceIds:[subjectId],targetId:target,rationale})
        :await act('frame.library.split',{...common,sourceId:subjectId,name,description,prompt,variantIds,revisionIds,requirementIds,rationale});
      if(active()){if(result)onChanged();else setMessage('操作未保存，请核对后重试');}
    }catch(error){if(active())setMessage(error instanceof Error?error.message:'保存失败');}finally{if(active())setSaving(false);}
  };
  const selectedUses=usage.page?.requirements.filter(requirement=>usage.page?.matches.findLast(match=>match.requirementId===requirement.id)?.subjectId===subjectId)||[];
  return <div className="asset-library-form" aria-label={mode==='merge'?'合并同一主体':'拆分不同主体'}>
    <strong>{mode==='merge'?'合并到统一主体':'拆分为新主体'}</strong>
    {mode!=='merge'&&<><label className="frame-field"><span>新主体名称</span><input value={name} disabled={saving} onChange={event=>setName(event.target.value)}/></label><label className="frame-field"><span>设计说明</span><textarea rows={2} value={description} disabled={saving} onChange={event=>setDescription(event.target.value)}/></label><label className="frame-field"><span>设计提示词</span><textarea rows={2} value={prompt} disabled={saving} onChange={event=>setPrompt(event.target.value)}/></label></>}
    {mode==='merge'&&<><p className="frame-muted">「{detail?.asset.name}」将指向选择的统一主体，原图片和历史方案继续保留。</p><div className="asset-library-candidates">{available.page?.entries.filter(entry=>entry.library.role==='subject'&&!entry.library.mergedIntoId&&entry.id!==subjectId).map(entry=><label className="asset-library-selection" key={entry.id}><input type="radio" name="merge-subject" value={entry.id} checked={target===entry.id} disabled={saving} onChange={()=>setTarget(entry.id)}/>{selectedImage(entry.id)&&<Media path={selectedImage(entry.id)!} projectId={project.id}/>}<span>{entry.name}<small>{entry.description}</small></span></label>)}</div></>}
    {mode==='split'&&<><p className="frame-muted">选择属于新主体的状态、图片和使用记录。历史图片原件及旧方案继续保留。</p>{available.page?.entries.filter(entry=>entry.library.role==='variant').map(entry=><label className="asset-library-selection" key={entry.id}><input type="checkbox" checked={variantIds.includes(entry.id)} onChange={()=>setVariantIds(toggle(variantIds,entry.id))}/>{selectedImage(entry.id)&&<Media path={selectedImage(entry.id)!} projectId={project.id}/>}<span>{entry.name}</span></label>)}{detail?.asset.revisions.map(revision=><label className="asset-library-selection" key={revision.id}><input type="checkbox" checked={revisionIds.includes(revision.id)} onChange={()=>setRevisionIds(toggle(revisionIds,revision.id))}/><Media path={revision.imagePath} projectId={project.id}/><span>图片版本 {revision.number}</span></label>)}{selectedUses.map(requirement=><label className="asset-library-selection" key={requirement.id}><input type="checkbox" checked={requirementIds.includes(requirement.id)} onChange={()=>setRequirementIds(toggle(requirementIds,requirement.id))}/><span>{requirement.name}<small>{requirement.evidence.quote}</small></span></label>)}{usage.page&&usage.page.requirementTotal>ASSET_LIBRARY_PAGE_SIZE&&<div className="button-row"><Button disabled={!requirementOffset||saving} onClick={()=>setRequirementOffset(value=>Math.max(0,value-ASSET_LIBRARY_PAGE_SIZE))}>上一页使用记录</Button><Button disabled={saving||requirementOffset+ASSET_LIBRARY_PAGE_SIZE>=usage.page.requirementTotal} onClick={()=>setRequirementOffset(value=>value+ASSET_LIBRARY_PAGE_SIZE)}>下一页使用记录</Button></div>}</>}
    <label className="frame-field"><span>人工判断依据</span><textarea value={rationale} onChange={event=>setRationale(event.target.value)} rows={2}/></label>
    {available.page&&available.page.total>ASSET_LIBRARY_PAGE_SIZE&&<div className="button-row"><Button disabled={!offset||saving} onClick={()=>setOffset(value=>Math.max(0,value-ASSET_LIBRARY_PAGE_SIZE))}>上一页候选</Button><Button disabled={saving||offset+ASSET_LIBRARY_PAGE_SIZE>=available.page.total} onClick={()=>setOffset(value=>value+ASSET_LIBRARY_PAGE_SIZE)}>下一页候选</Button></div>}
    {(message||available.error)&&<p role="alert">{message||available.error}</p>}
    <div className="button-row"><Button disabled={saving||!detail||mode==='merge'&&(!target||!rationale.trim())||mode!=='merge'&&!name.trim()||mode==='split'&&(!rationale.trim()||!variantIds.length&&!revisionIds.length&&!requirementIds.length)} onClick={()=>void save()}>{saving?'保存中…':mode==='merge'?'确认合并':'确认拆分'}</Button><Button disabled={saving} onClick={onClose}>取消</Button></div>
  </div>;
}
