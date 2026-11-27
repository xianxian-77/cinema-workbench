import type {ProductionProject} from '../../../shared/production-types';
import {framePrevisReferenceReview} from '../../../shared/frame-previs-assets';
import {ensure} from '../../core/files';
import {frameProgramDependencySignature} from './dependencies';
import type {FrameVideoProgram,FrameVideoSegment} from '../../../shared/frame-types';
import {frameAssetWorkScope} from '../../../shared/frame-production';
import {resolveFrameSegmentReference} from './reference-bindings';

interface PrevisReviewContext {
  uid():string;
  timestamp():string;
}

/** Called with a fresh project under the submission lock, before preparing a white-model task. */
export function reviewPrevisInputs(runtime:PrevisReviewContext,project:ProductionProject,program:FrameVideoProgram,ids:string[],approved:unknown,segment?:FrameVideoSegment) {
  if(segment?.referenceBindings!==undefined){
    for(const id of ids)ensure(resolveFrameSegmentReference(project,segment,id),'白模片段的固定参考图片缺失，请明确刷新引用');
    if(approved!==undefined){
      ensure(Array.isArray(approved)&&approved.every(item=>item&&typeof item==='object'&&ids.includes(item.assetId)&&segment.referenceBindings!.some(binding=>binding.assetId===item.assetId&&binding.revisionId===item.revisionId)),'白模审核图片与片段固定版本不一致，请重新核对');
    }
    return [];
  }
  const {reviews,blocked}=framePrevisReferenceReview(project,ids,()=>({id:runtime.uid(),createdAt:runtime.timestamp()}));
  ensure(!blocked.length,blocked.map(item=>`「${item.name}」${item.reason}`).join('；'));
  if(!reviews.length){
    ensure(approved===undefined||Array.isArray(approved)&&!approved.length,'图片版本已变化，请重新核对白模参考图');
    return [];
  }
  const assets=new Map(project.assets.map(asset=>[asset.id,asset]));
  ensure(Array.isArray(approved)&&approved.length===reviews.length&&reviews.every(({assetId})=>
    approved.some(item=>item?.assetId===assetId&&item.revisionId===assets.get(assetId)?.adoptedRevisionId)),
    `请核对并沿用已采用图片：${reviews.map(row=>assets.get(row.assetId)!.name).join('、')}`);
  for(const {assetId,reviewedRevision} of reviews){
    const asset=assets.get(assetId)!;
    asset.revisions.push(reviewedRevision);
    asset.adoptedRevisionId=reviewedRevision.id;
  }
  // Only the selected, previously current program is upgraded. Its images and order stayed the same.
  program.dependencySignature=frameProgramDependencySignature(project,program);
  return reviews.map(row=>assets.get(row.assetId)!);
}

export function checkPrevisReviewIdle(assets:ProductionProject['assets'],group:readonly string[],blockingImageIds:ReadonlySet<string>,busyScopes?:Pick<ReadonlySet<string>,'has'>){
  for(const asset of assets)ensure(!blockingImageIds.has(asset.id)&&!group.some(id=>busyScopes?.has(frameAssetWorkScope(id,asset.id))),`「${asset.name}」正在处理，请稍后核对`);
}
