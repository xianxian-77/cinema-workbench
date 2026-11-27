import type {AssetRevision,ProductionAsset,ProductionProject} from './production-types';
import {frameAssetDependencyRevision,frameAssetInEpisode,frameAssetAdoptedRevision,frameAssetReferenceCurrent} from './frame-asset-state';

// Optional evidence retained by projects that supplied a creative development
// alongside the adopted script. Only its visual world and this asset's design affect review.
export interface PrevisCreativeDevelopment {
  visualWorld:string;
  characters:Array<{name:string;aliases:string[]}>;
  scenes:Array<{name:string;aliases:string[]}>;
  props:Array<{name:string;aliases:string[]}>;
}
type ReviewedRevision=AssetRevision & {reviewedFromRevisionId?:string;sourceCreativeDevelopment?:PrevisCreativeDevelopment};

function selectedDevelopment(project:ProductionProject):PrevisCreativeDevelopment|undefined {
  void project;
  return undefined;
}
function assetDesign(development:PrevisCreativeDevelopment|undefined,asset:ProductionAsset) {
  if(!development)return undefined;
  const designs=asset.kind==='character'?development.characters:asset.kind==='scene'?development.scenes:development.props;
  const names=new Set([asset.name,...(asset.aliases||[])].map(name=>name.trim().toLocaleLowerCase()));
  return {visualWorld:development.visualWorld,design:designs.find(row=>[row.name,...row.aliases].some(name=>names.has(name.trim().toLocaleLowerCase())))};
}


function frameAssetBelongsToEpisode(project: Pick<ProductionProject, 'id'>, asset: ProductionAsset): boolean {
  return asset.sourceEpisodeId ? asset.sourceEpisodeId === project.id : asset.purpose !== 'atmosphere';
}

function frameAssetLineage(asset:ProductionAsset):string {
  return asset.sourceKey||`frame:${asset.kind}:shared:${asset.id}`;
}

export function frameAssetEffectiveInEpisode(project: Pick<ProductionProject, 'id'> & Partial<Pick<ProductionProject,'assets'>>, asset: ProductionAsset): boolean {
  if(!frameAssetBelongsToEpisode(project,asset))return false;
  return !!asset.sourceEpisodeId||!project.assets?.some(item=>item.sourceEpisodeId===project.id&&frameAssetLineage(item)===frameAssetLineage(asset));
}

function frameAssetReferenceSelections(project:ProductionProject,assetId:string):Array<{assetId:string;revisionId?:string}>{
  const asset=project.assets.find(item=>item.id===assetId),settings=project.frame?.assetReferences?.[assetId];
  const ids=[...(asset?.parentAssetId?[asset.parentAssetId]:[]),...(settings?.assetIds||[])];
  return [...new Set(ids)].map(id=>{
    const reference=project.assets.find(item=>item.id===id);
    const pinned=settings?.assetRevisionIds?.[id];
    const preferred=reference?frameAssetDependencyRevision(reference)?.id:undefined;
    const revisionId=id===asset?.parentAssetId?preferred:pinned||preferred;
    return {assetId:id,revisionId:reference?.revisions.some(revision=>revision.id===revisionId)?revisionId:undefined};
  });
}

/** Reaffirm an existing image without making a different generation or changing its reference set. */
function frameReviewedImage(project:ProductionProject,asset:ProductionAsset,selected:AssetRevision,identity:{id:string;createdAt:string}):AssetRevision|undefined {
  if(!project.frame||!selected.imagePath)return;
  const ownIds=selected.sourceRevisionIds?.slice();
  for(const selection of frameAssetReferenceSelections(project,asset.id)){
    if(!ownIds||!selection.revisionId||ownIds.includes(selection.revisionId))continue;
    const dependency=project.assets.find(item=>item.id===selection.assetId);
    let current:ReviewedRevision|undefined=dependency?.revisions.find(item=>item.id===selection.revisionId);
    const visited=new Set<string>();
    while(current?.reviewedFromRevisionId&&!visited.has(current.id)){
      visited.add(current.id);
      const previous=dependency?.revisions.find(item=>item.id===current!.reviewedFromRevisionId);
      if(!previous||previous.imagePath!==current.imagePath)break;
      const index=ownIds.indexOf(previous.id);
      if(index>=0){ownIds[index]=selection.revisionId;break;}
      current=previous;
    }
  }
  const reviewed:ReviewedRevision={...selected,...identity,number:Math.max(0,...asset.revisions.map(item=>item.number))+1,
    reviewedFromRevisionId:selected.id,changeRequest:`核对沿用版本 ${selected.number}`,
    ...(selectedDevelopment(project)?{sourceCreativeDevelopment:selectedDevelopment(project)}:{}),...(ownIds?{sourceRevisionIds:ownIds}:{})};
  return frameAssetReferenceCurrent(project,asset,reviewed)?reviewed:undefined;
}

/** Plan an explicit review of the adopted images bound to one previs segment. */
export function framePrevisReferenceReview(
  project:ProductionProject,
  ids:readonly string[],
  identity=(revision:AssetRevision)=>({id:`review-preview:${revision.id}`,createdAt:revision.createdAt}),
):{reviews:Array<{assetId:string;reviewedRevision:AssetRevision}>;blocked:Array<{id:string;name:string;reason:string}>} {
  const draft={...project,assets:project.assets.map(asset=>({...asset,revisions:[...asset.revisions]}))};
  const assets=new Map(draft.assets.map(asset=>[asset.id,asset]));
  const explicit=new Set(ids),visiting=new Set<string>(),finished=new Map<string,boolean>();
  const reviews:Array<{assetId:string;reviewedRevision:AssetRevision}>=[];
  const blocked=new Map<string,{id:string;name:string;reason:string}>();

  function block(id:string,reason:string):false {
    if(!blocked.has(id))blocked.set(id,{id,name:assets.get(id)?.name||id,reason});
    return false;
  }

  function eligible(id:string):boolean {
    const asset=assets.get(id);
    if(!asset)return block(id,'找不到参考资产');
    if(!frameAssetEffectiveInEpisode(draft,asset))return block(id,'不属于本集，或已被分集版本替换');
    if(!explicit.has(id)&&!frameAssetInEpisode(draft,asset))return block(id,'本段没有绑定这张表情或动作图');
    return true;
  }

  function check(id:string):boolean {
    if(!eligible(id))return false;
    const asset=assets.get(id)!;
    const selected=frameAssetAdoptedRevision(asset);
    if(!selected?.imagePath)return block(id,'缺少已采用的图片');

    let dependenciesReady=true;
    for(const reference of frameAssetReferenceSelections(draft,id)){
      const pinned=reference.assetId!==asset.parentAssetId&&draft.frame?.assetReferences?.[id]?.assetRevisionIds?.[reference.assetId];
      if(pinned){
        if(!eligible(reference.assetId))dependenciesReady=false;
        else if(!assets.get(reference.assetId)?.revisions.find(row=>row.id===pinned)?.imagePath){
          block(reference.assetId,'固定的参考图片版本缺失');
          dependenciesReady=false;
        }
      }else if(!visit(reference.assetId))dependenciesReady=false;
    }
    if(!dependenciesReady)return false;
    const original=(selected as ReviewedRevision).sourceCreativeDevelopment;
    const sameDesign=JSON.stringify(assetDesign(original,asset))===JSON.stringify(assetDesign(selectedDevelopment(project),asset));
    if(sameDesign&&frameAssetReferenceCurrent(draft,asset,selected))return true;
    if(original&&!sameDesign)return block(id,'已记录的创意设定发生变化，请重新核对资产');
    const reviewed=frameReviewedImage(draft,asset,selected,identity(selected));
    if(!reviewed)return block(id,'参考来源或图片版本已变化，请重新核对资产');
    if(selected.sourceRevisionIds===undefined){
      // Older images may lack dependency IDs. Record today's exact choices with this explicit review.
      const selections=frameAssetReferenceSelections(draft,id);
      reviewed.sourceRevisionIds=selections.flatMap(reference=>reference.revisionId?[reference.revisionId]:[]);
      reviewed.sourceAssetReferenceIds=selections.map(reference=>reference.assetId);
      reviewed.sourceCreativeReferencePoolIds=draft.frame?.assetReferences?.[id]?.creativeReferenceIds||[];
      reviewed.sourceReferenceNotes=draft.frame?.assetReferences?.[id]?.notes||'';
      if(!frameAssetReferenceCurrent(draft,asset,reviewed))return block(id,'参考来源已变化，请重新核对资产');
    }
    asset.revisions.push(reviewed);
    asset.adoptedRevisionId=reviewed.id;
    reviews.push({assetId:id,reviewedRevision:reviewed});
    return true;
  }

  function visit(id:string):boolean {
    if(visiting.has(id))return block(id,'参考资产存在循环依赖');
    const previous=finished.get(id);
    if(previous!==undefined)return previous;
    visiting.add(id);
    const ready=check(id);
    visiting.delete(id);
    finished.set(id,ready);
    return ready;
  }

  for(const id of explicit)visit(id);
  return {reviews,blocked:[...blocked.values()]};
}
