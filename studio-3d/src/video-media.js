import {desktopCall} from './production-link.js';
import {boundImages} from './media-viewer.js';
import {frameProjectCreativeReferences,frameReferenceDisplayName,frameReferenceTypeLabel,frameScriptReferenceAssetId,frameScriptReferenceRevisionId} from '../../src/shared/frame-references.ts';
import {nativeAssetRevisionURL} from './native-assets.js';

function scriptImages(plan){
  if(!plan.project?.frame)return [];
  const refs=frameProjectCreativeReferences(plan.project);
  return refs.flatMap((reference,index)=>reference.imagePath?[{
    id:frameScriptReferenceAssetId(plan.projectId,reference.id),name:frameReferenceDisplayName(reference,refs,index),
    kind:frameReferenceTypeLabel(reference.type),alias:'',scriptReference:true,
    revisionId:reference.contentHash?frameScriptReferenceRevisionId(reference.contentHash):undefined,
    url:()=>nativeAssetRevisionURL(plan.projectId,reference),
  }]:[]);
}

export function segmentMedia(plan,segment){
  return boundImages(plan,segment.referenceAssetIds||[],segment.referenceBindings,(file,path)=>path?desktopCall('production.asset',{projectId:plan.projectId,path}):file,{requireBinding:Array.isArray(segment.referenceBindings)}).filter(item=>item.kind!=='氛围图');
}

export function selectableMedia(plan){
  const resolve=(file,path)=>path?desktopCall('production.asset',{projectId:plan.projectId,path}):file;
  const cast=boundImages(plan,plan.assets.map(asset=>asset.id),null,resolve).flatMap((item,index)=>{
    const asset=plan.assets[index];
    if(!item.revisionId||!item.url||asset.kind!=='角色'||asset.parentAssetId)return [];
    return [{...item,alias:'',kind:asset.kind}];
  });
  return [...cast,...scriptImages(plan)];
}

export function draftMedia(plan,ids,fixed,segment){
  const current=new Map(scriptImages(plan).map(item=>[item.id,item]));
  const bindings=Object.entries(fixed).map(([assetId,revisionId])=>segment?.referenceBindings?.find(b=>b.assetId===assetId&&b.revisionId===revisionId)||{assetId,revisionId});
  return boundImages(plan,ids,bindings,(file,path)=>path?desktopCall('production.asset',{projectId:plan.projectId,path}):file).map(item=>{
    const ref=current.get(item.id);
    if(item.url||!ref||item.revisionId&&item.revisionId!==ref.revisionId)return item;
    return {...ref,alias:item.alias};
  });
}

export function recordedMedia(plan,source,prepared){
  const resolve=path=>()=>desktopCall('production.asset',{projectId:plan.projectId,path});
  const paths=source.inputImagePaths||[],revisionIds=source.inputRevisionIds||[];
  const pics=prepared?(source.images||[]):Array.from({length:Math.max(paths.length,revisionIds.length)},(_,i)=>({
    path:paths[i],assetId:source.inputAssetReferenceIds?.[i],revisionId:revisionIds[i],
    role:paths[i]&&source.frame?.tailFramePath===paths[i]?'previous-tail':'asset'
  }));
  const bindings=plan.program?.segments.flatMap(segment=>segment.referenceBindings||[])||[];
  const images=pics.map((m,i)=>{
    const matches=plan.assets.filter(a=>m.assetId?a.id===m.assetId:a.revisions?.some(r=>m.revisionId?r.id===m.revisionId:!!m.path&&r.imagePath===m.path));
    const asset=matches.length===1?matches[0]:undefined;
    const revision=asset?.revisions?.find(r=>r.id===m.revisionId);
    const path=m.path||revision?.imagePath;
    const binding=bindings.find(b=>b.assetId===m.assetId&&b.revisionId===m.revisionId);
    return {alias:'@图片'+(i+1),name:m.role==='previous-tail'?'上一段尾帧':m.name||binding?.name||asset?.name||'参考图 '+(i+1),revisionNumber:revision?.number,url:path?resolve(path):null};
  });
  return images.concat((prepared?source.videos||[]:source.inputVideos||[]).map((m,i)=>({alias:'@视频'+(i+1),name:'动作参考 '+(i+1),video:true,url:m.path?resolve(m.path):null})));
}
