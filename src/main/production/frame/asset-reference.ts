import type {AssetRevision,ProductionAsset,ProductionProject} from '../../../shared/production-types';
import type {ProductionRuntime} from '../contracts';

export async function ensureAssetReferenceImage(
  _runtime: Pick<ProductionRuntime,'getProject'|'saveProject'|'resolveAsset'|'projectRoot'>,
  _project: ProductionProject,
  _asset: ProductionAsset,
  revision: AssetRevision,
): Promise<string> {
  // Older projects may retain a derived crop. It is historical data only;
  // every downstream task must use the exact adopted asset image.
  return revision.imagePath;
}
