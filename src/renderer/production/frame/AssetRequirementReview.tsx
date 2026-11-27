import {useEffect, useState} from 'react';
import type {FrameAssetLibraryDetail, FrameAssetRequirement} from '../../../shared/frame-asset-library';
import {Button, Media, call, useProductionActions} from '../shared';
import {ASSET_LIBRARY_PAGE_SIZE, useAssetLibraryPage,useAssetScopeActive} from './asset-library-resource';

export interface AssetRequirementReviewProps {projectId:string;storyId?:string;onChanged?:()=>void;hideWhenEmpty?:boolean;}

export function AssetRequirementReview({projectId,storyId,onChanged,hideWhenEmpty=false}:AssetRequirementReviewProps) {
  const [offset,setOffset]=useState(0),[open,setOpen]=useState('');
  const {page,error,loading,reload}=useAssetLibraryPage({projectId,storyId,offset,limit:ASSET_LIBRARY_PAGE_SIZE});
  useEffect(()=>{setOffset(0);setOpen('');},[projectId,storyId]);
  const pending=page?.requirements.filter(item=>item.status!=='resolved')||[];
  const changed=()=>{reload();setOpen('');onChanged?.();};
  if(hideWhenEmpty&&page?.requirementTotal===0&&!error&&!loading)return null;
  return <section className="asset-requirement-review" aria-label="资产需求核对">
    <div className="frame-toolbar"><strong>资产需求核对</strong></div>
    {error&&<p role="alert">{error}<Button onClick={reload}>重试读取</Button></p>}
    {loading&&<p role="status">正在读取需求…</p>}
    {page&&!pending.length&&<p className="frame-muted">本页需求均已匹配。共 {page.requirementTotal} 项需求。{page.requirementTotal>ASSET_LIBRARY_PAGE_SIZE?'请继续翻页核对其余需求。':''}</p>}
    {pending.map(requirement=><div className="asset-requirement-row" key={requirement.id}>
      <div><strong>{requirement.name}</strong><span className="frame-muted">{requirement.status==='missing-media'?' · 缺少图片':requirement.status==='needs-review'?' · 待人工确认':' · 待匹配'}</span></div>
      <Button onClick={()=>setOpen(open===requirement.id?'':requirement.id)}>{open===requirement.id?'收起':'核对匹配'}</Button>
      {open===requirement.id&&<RequirementMatch key={requirement.id} projectId={projectId} requirement={requirement} onChanged={changed}/>}
    </div>)}
    {page&&page.requirementTotal>ASSET_LIBRARY_PAGE_SIZE&&<div className="button-row"><Button disabled={!offset||loading} onClick={()=>setOffset(value=>Math.max(0,value-ASSET_LIBRARY_PAGE_SIZE))}>上一页需求</Button><span>{offset+1}–{Math.min(offset+ASSET_LIBRARY_PAGE_SIZE,page.requirementTotal)} / {page.requirementTotal}</span><Button disabled={loading||offset+ASSET_LIBRARY_PAGE_SIZE>=page.requirementTotal} onClick={()=>setOffset(value=>value+ASSET_LIBRARY_PAGE_SIZE)}>下一页需求</Button></div>}
  </section>;
}

function RequirementMatch({projectId,requirement,onChanged}:{projectId:string;requirement:FrameAssetRequirement;onChanged:()=>void}) {
  const {act}=useProductionActions();
  const active=useAssetScopeActive(projectId+':'+requirement.id);
  const [offset,setOffset]=useState(0),[subjectId,setSubjectId]=useState(''),[revisionId,setRevisionId]=useState(''),[rationale,setRationale]=useState(''),[detail,setDetail]=useState<FrameAssetLibraryDetail>(),[message,setMessage]=useState(''),[saving,setSaving]=useState(false);
  const [subjectName,setSubjectName]=useState('');
  const subjects=useAssetLibraryPage({projectId,kind:requirement.kind,subjectsOnly:true,offset,limit:ASSET_LIBRARY_PAGE_SIZE});
  useEffect(()=>{let active=true;setDetail(undefined);setRevisionId('');if(subjectId)void call('frame.library.detail',{projectId,assetId:subjectId}).then(value=>{if(active){setDetail(value);setRevisionId(value?.asset.adoptedRevisionId||'');}}).catch(error=>{if(active)setMessage(String(error));});return()=>{active=false;};},[projectId,subjectId]);
  const confirm=async()=>{
    if(!detail||!subjectId)return;
    setSaving(true);setMessage('');
    try{
      const result=await act('frame.library.match',{projectId,expectedRevision:detail.expectedRevision,requirementId:requirement.id,subjectId,...(revisionId?{revisionId}:{}),rationale});
      if(active()){if(result)onChanged();else setMessage('未保存匹配，请核对提示后重试');}
    }catch(error){if(active())setMessage(error instanceof Error?error.message:'保存失败');}finally{if(active())setSaving(false);}
  };
  const currentDetail=detail?.asset.id===subjectId?detail:undefined;
  const preview=currentDetail?.asset.revisions.find(item=>item.id===revisionId);
  return <div className="asset-match-form">
    <blockquote>{requirement.evidence.quote}<small>{requirement.evidence.rationale}</small></blockquote>
    <label className="frame-field"><span>对应主体</span><select aria-label="对应主体" value={subjectId} onChange={event=>{setSubjectId(event.target.value);setSubjectName(event.target.selectedOptions[0].text);setMessage('');}}><option value="">选择项目主体</option>{subjectId&&!subjects.page?.entries.some(item=>item.id===subjectId)&&<option value={subjectId}>{subjectName}</option>}{subjects.page?.entries.filter(item=>item.library.role==='subject'&&!item.library.mergedIntoId).map(item=><option key={item.id} value={item.id}>{item.name}{requirement.candidateSubjectIds.includes(item.id)?' · 候选':''}</option>)}</select></label>
    {subjects.page&&subjects.page.total>ASSET_LIBRARY_PAGE_SIZE&&<div className="button-row"><Button disabled={!offset} onClick={()=>setOffset(value=>Math.max(0,value-ASSET_LIBRARY_PAGE_SIZE))}>上一页主体</Button><Button disabled={offset+ASSET_LIBRARY_PAGE_SIZE>=subjects.page.total} onClick={()=>setOffset(value=>value+ASSET_LIBRARY_PAGE_SIZE)}>下一页主体</Button></div>}
    {currentDetail&&<label className="frame-field"><span>固定图片版本</span><select aria-label="固定图片版本" value={revisionId} onChange={event=>setRevisionId(event.target.value)}><option value="">暂不选图，保留缺图状态</option>{currentDetail.asset.revisions.map(item=><option key={item.id} value={item.id}>版本 {item.number}{item.id===currentDetail.asset.adoptedRevisionId?' · 已采用':''}</option>)}</select></label>}
    {preview&&<div className="asset-match-preview"><Media path={preview.imagePath} projectId={projectId} expandable eager/></div>}
    <label className="frame-field"><span>核对依据</span><textarea value={rationale} onChange={event=>setRationale(event.target.value)} rows={2}/></label>
    {message&&<p role="alert">{message}</p>}{subjects.error&&<p role="alert">{subjects.error}</p>}
    <Button disabled={saving||!currentDetail||!rationale.trim()} onClick={()=>void confirm()}>{saving?'保存中…':'确认此匹配'}</Button>
  </div>;
}
