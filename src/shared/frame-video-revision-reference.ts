import type {ProductionProject, ProductionTask} from './production-types';

/** Index in the source video's frozen asset inputs. A continuity tail has no asset revision. */
export interface FrameVideoReferenceReplacement {
  index: number;
  revisionId: string;
}

export function videoRevisionReferences(project: Pick<ProductionProject, 'assets'>, task: Pick<ProductionTask, 'inputRevisionIds'>) {
  return task.inputRevisionIds.flatMap((id, index) => {
    const owners = project.assets.filter(asset => asset.revisions.some(revision => revision.id === id));
    if (owners.length !== 1) return [];
    const asset = owners[0];
    const alternatives = asset.revisions.filter(revision => revision.id !== id && revision.imagePath);
    return alternatives.length ? [{index, asset, alternatives}] : [];
  });
}
