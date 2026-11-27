import type {ProductionAsset, ProductionProject} from '../../../shared/production-types';
import type {FrameAssetBasis} from '../../../shared/frame-asset-library';
import type {ProductionRuntime} from '../contracts';
import {ensure} from '../../core/files';
import {captureFrameReferenceBindings} from './reference-bindings';

type BasisRuntime = Pick<ProductionRuntime, 'resolveAsset'>;

export async function captureFrameAssetBasis(runtime: BasisRuntime, project: ProductionProject, references: {assetId: string; revisionId: string}[]): Promise<FrameAssetBasis[]> {
  const bindings = await captureFrameReferenceBindings(runtime, project, references.map(reference => reference.assetId), Object.fromEntries(references.map(reference => [reference.assetId, reference.revisionId])));
  return bindings.map(({assetId, revisionId, imagePath, imageHash}) => ({assetId, revisionId, imagePath, imageHash}));
}

export async function validateFrameAssetBasis(runtime: BasisRuntime, project: ProductionProject, asset: ProductionAsset): Promise<void> {
  const basis = asset.library?.basis || [];
  if (!basis.length) return;
  const current = await captureFrameAssetBasis(runtime, project, basis);
  for (const reference of basis) {
    const actual = current.find(item => item.assetId === reference.assetId && item.revisionId === reference.revisionId);
    ensure(actual && (!reference.imagePath || actual.imagePath === reference.imagePath) && (!reference.imageHash || actual.imageHash === reference.imageHash), '变体固定基准图片内容已变化，请恢复原图或选择不同图片版本');
  }
}
