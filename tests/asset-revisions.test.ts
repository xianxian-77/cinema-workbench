import { test } from "node:test";
import assert from "node:assert/strict";
import type { AssetRevision } from "../src/shared/production-types";
import { ASSET_REVISIONS_PER_PAGE, assetRevisionPage, sortedAssetRevisions } from "../src/renderer/production/asset-revisions";
import { paginateItems } from "../src/shared/task-center-state";

const revisions: AssetRevision[] = Array.from({ length: 29 }, (_, index) => ({ id: `revision-${index + 1}`, number: index + 1, imagePath: `image-${index + 1}.png`, prompt: "", changeRequest: "", createdAt: "2026-10-30T00:00:00Z" }));

test("资产版本按新到旧稳定排序，分页不修改完整版本或来源", () => {
  const unordered = [revisions[4], revisions[1], ...revisions.filter((revision) => ![2, 5].includes(revision.number))];
  const original = [...unordered];
  const ordered = sortedAssetRevisions(unordered);
  assert.deepEqual(ordered.map((revision) => revision.number), Array.from({ length: 29 }, (_, index) => 29 - index));
  assert.deepEqual(unordered, original);
  assert.deepEqual([1, 2, 3, 4].map((page) => paginateItems(ordered, page, ASSET_REVISIONS_PER_PAGE).items.length), [8, 8, 8, 5]);
  assert.deepEqual(paginateItems(ordered, 4, ASSET_REVISIONS_PER_PAGE).items.map((revision) => revision.id), ["revision-5", "revision-4", "revision-3", "revision-2", "revision-1"]);
});

test("版本定位采用相同顺序和页容量，包含页边界及已移除版本", () => {
  for (const [revisionId, page] of [["revision-29", 1], ["revision-22", 1], ["revision-21", 2], ["revision-13", 3], ["revision-1", 4]] as const) assert.equal(assetRevisionPage(revisions, revisionId), page);
  assert.equal(assetRevisionPage(revisions, "removed"), 1);
  assert.equal(assetRevisionPage([], "revision-1"), 1);
  const tied = [revisions[0], { ...revisions[0], id: "another", createdAt: "2026-10-31T00:00:00Z" }, { ...revisions[0], id: "earlier" }];
  assert.deepEqual(sortedAssetRevisions(tied).map((revision) => revision.id), ["another", "earlier", "revision-1"]);
});

test("清理或新增版本后只收缩越界页，不强制跳回旧定位页", () => {
  const ordered = sortedAssetRevisions(revisions);
  const shortened = paginateItems(ordered.slice(0, 9), 4, ASSET_REVISIONS_PER_PAGE);
  assert.equal(shortened.page, 2);
  assert.equal(shortened.items.length, 1);
  assert.equal(paginateItems(ordered.slice(0, 0), 4, ASSET_REVISIONS_PER_PAGE).page, 1);
  const extended = [{ ...revisions[0], id: "revision-30", number: 30 }, ...ordered];
  assert.equal(paginateItems(extended, 3, ASSET_REVISIONS_PER_PAGE).page, 3);
});
