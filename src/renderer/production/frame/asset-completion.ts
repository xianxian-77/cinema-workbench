import type {ProductionProject} from '../../../shared/production-types';
import type {FrameState} from '../../../shared/frame-types';
import {frameAvailableAssets,frameAssetInEpisode,frameAssetIssues} from '../../../shared/frame-asset-state';

/** Capture the displayed image IDs when the user leaves the assets stage. */
export function captureAssetSelections(project:ProductionProject, previews:Record<string,string>):Record<string,string> {
  return Object.fromEntries(project.assets.flatMap(asset=>{
    if(asset.adoptedRevisionId || !frameAssetInEpisode(project,asset))return [];
    const revision=asset.revisions.find(row=>row.id===previews[asset.id] && row.imagePath) ?? asset.revisions.findLast(row=>!!row.imagePath);
    return revision?[[asset.id,revision.id]]:[];
  }));
}

/** Mirrors the concrete inputs visible before entering video; stage confirmations are not required. */
export function assetCompletion(project:ProductionProject,state:Pick<FrameState,'ready'|'signatures'>|undefined, selected:Record<string,string>=captureAssetSelections(project, {})) {
  const available=frameAvailableAssets({...project,assets:project.assets.map(a=>selected[a.id]?{...a,adoptedRevisionId:selected[a.id]}:a)});
  const issues=frameAssetIssues(project),missing=issues.map(item=>item.asset);
  let reason='';
  if(!state)reason='正在读取制作进度…';
  else if(!state.ready?.script)reason='请先填写或导入当前剧本。';
  else if(!state.ready?.shots)reason='请先采用一份分场镜头方案。';
  else if(!available.length)reason='先生成或导入一张可用图片。';
  else if(!state.signatures.assets)reason='资产状态尚未就绪，请刷新后重试。';
  return {reason,missing,issues};
}
