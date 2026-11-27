import type {
  ProductionAsset,
  ProductionProject,
  ProductionShot,
} from "../../../shared/production-types";

export function shotAssets(
  project: ProductionProject,
  shot: ProductionShot,
): ProductionAsset[] {
  return shot.assetIds
    .map((id) => project.assets.find((asset) => asset.id === id))
    .filter((asset): asset is ProductionAsset => Boolean(asset));
}

export function shotReference(
  project: ProductionProject,
  shot: ProductionShot,
) {
  for (const asset of shotAssets(project, shot)) {
    const revision =
      asset.revisions.find(
        (item) => item.id === asset.adoptedRevisionId,
      ) || asset.revisions.at(-1);
    if (revision) return revision.imagePath;
  }
  return "";
}
