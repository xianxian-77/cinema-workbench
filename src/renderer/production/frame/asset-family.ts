import type {ProductionAsset} from '../../../shared/production-types';

/** Keep every visible asset reachable, including orphaned imports and nested variants. */
export function assetFamilies(assets:ProductionAsset[]) {
  const byId=new Map(assets.map(asset=>[asset.id,asset]));
  const groups=new Map<string,{root:ProductionAsset;members:ProductionAsset[]}>();
  for(const asset of assets){
    let root=asset;const seen=new Set<string>();
    const parentOf=(value:ProductionAsset)=>value.library?.mergedIntoId||value.library?.subjectId||value.parentAssetId;
    while(parentOf(root)&&byId.has(parentOf(root)!)&&!seen.has(root.id)){
      seen.add(root.id);root=byId.get(parentOf(root)!)!;
    }
    if(seen.has(root.id))root=assets.find(item=>seen.has(item.id))!;
    if(!groups.has(root.id))groups.set(root.id,{root,members:[]});
    groups.get(root.id)!.members.push(asset);
  }
  return [...groups.values()];
}
