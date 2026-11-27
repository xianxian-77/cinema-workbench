import type { AssetRevision } from "../../shared/production-types";

export const ASSET_REVISIONS_PER_PAGE = 8;

export function sortedAssetRevisions(revisions: AssetRevision[]) {
  return [...revisions].sort((first, second) => second.number - first.number || second.createdAt.localeCompare(first.createdAt) || first.id.localeCompare(second.id));
}

export function assetRevisionPage(revisions: AssetRevision[], revisionId?: string) {
  const index = sortedAssetRevisions(revisions).findIndex((revision) => revision.id === revisionId);
  return index < 0 ? 1 : Math.floor(index / ASSET_REVISIONS_PER_PAGE) + 1;
}
