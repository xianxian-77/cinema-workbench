import type {AssetKind, ProductionAsset} from './production-types';

export type FrameAssetTraits = Record<string, string[]>;
export interface FrameAssetBasis {assetId: string; revisionId: string; imagePath?: string; imageHash?: string;}
export interface FrameAssetEvidence {
  projectId: string;
  storyId: string;
  sourceIds: string[];
  quote: string;
  rationale: string;
}
export interface FrameAssetRecord {
  role: 'subject' | 'variant' | 'legacy';
  traits: FrameAssetTraits;
  subjectId?: string;
  mergedIntoId?: string;
  relation?: 'variant' | 'contains' | 'reference';
  evidence?: FrameAssetEvidence;
  basis?: FrameAssetBasis[];
  settingConfirmedAt?: string;
}
export interface FrameAssetRequirement {
  id: string;
  kind: AssetKind;
  name: string;
  traits: FrameAssetTraits;
  evidence: FrameAssetEvidence;
  status: 'pending' | 'resolved' | 'missing-media' | 'needs-review';
  candidateSubjectIds: string[];
}
export interface FrameAssetMatch {
  id: string;
  requirementId: string;
  subjectId: string;
  variantId?: string;
  revisionId?: string;
  rationale: string;
  source: 'human' | 'model';
  confirmedAt?: string;
  createdAt: string;
  inheritedFromMatchId?: string;
}
export interface FrameAssetIdentityOperation {
  id: string;
  type: 'merge' | 'split';
  sourceIds: string[];
  targetId: string;
  requirementIds: string[];
  variantIds: string[];
  revisionMappings: {sourceAssetId: string; sourceRevisionId: string; assetId: string; revisionId: string}[];
  affectedProgramIds: string[];
  before: {assetId: string; library?: FrameAssetRecord; aliases?: string[]}[];
  rationale: string;
  createdAt: string;
}
export interface FrameAssetLibraryState {
  schemaVersion: 1;
  requirements: FrameAssetRequirement[];
  matches: FrameAssetMatch[];
  operations: FrameAssetIdentityOperation[];
}
export interface FrameAssetLibraryEntry {
  id: string;
  kind: AssetKind;
  name: string;
  aliases: string[];
  description: string;
  library: FrameAssetRecord;
  adoptedRevisionId?: string;
  revisionCount: number;
}
export interface FrameAssetLibraryView {
  createdAssetId?: string;
  ownerProjectId: string;
  expectedRevision: string;
  entries: FrameAssetLibraryEntry[];
  requirements: FrameAssetRequirement[];
  matches: FrameAssetMatch[];
  operations: FrameAssetIdentityOperation[];
  total: number;
  requirementTotal: number;
  operationTotal: number;
  offset: number;
}
export interface FrameAssetLibraryReadInput {
  projectId: string;
  storyId?: string;
  subjectId?: string;
  kind?: AssetKind;
  subjectsOnly?: boolean;
  offset?: number;
  limit?: number;
}
export interface FrameAssetLibraryWriteInput {projectId: string; expectedRevision: string;}
export interface FrameAssetSubjectInput extends FrameAssetLibraryWriteInput {
  assetId?: string;
  requirementId?: string;
  creativeReferenceIds?: string[];
  kind: AssetKind;
  name: string;
  description: string;
  prompt: string;
  aliases: string[];
  confirmed?: boolean;
  evidence?: FrameAssetEvidence;
}
export interface FrameAssetRequirementsInput extends FrameAssetLibraryWriteInput {
  storyId: string;
  requirements: Omit<FrameAssetRequirement, 'status'>[];
}
export interface FrameAssetMatchInput extends FrameAssetLibraryWriteInput {
  requirementId: string;
  subjectId?: string;
  revisionId?: string;
  candidateSubjectIds?: string[];
  rationale: string;
  conflict?: boolean;
}
export interface FrameAssetMergeInput extends FrameAssetLibraryWriteInput {
  sourceIds: string[];
  targetId: string;
  rationale: string;
}
export interface FrameAssetSplitInput extends FrameAssetLibraryWriteInput {
  sourceId: string;
  name: string;
  description: string;
  prompt: string;
  variantIds: string[];
  revisionIds: string[];
  requirementIds: string[];
  rationale: string;
}
export interface FrameAssetLibraryDetail {
  expectedRevision: string;
  asset: ProductionAsset;
  canonicalSubjectId?: string;
  needsReview: boolean;
}
