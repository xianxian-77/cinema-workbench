import type {FrameAssetLibraryEntry, FrameAssetMatch, FrameAssetRequirement, FrameAssetTraits} from './frame-asset-library';
import type {FrameReferenceBinding} from './frame-reference-bindings';
import type {FrameStoryVersion} from './frame-story';
import type {FrameVideoProgram} from './frame-types';
import type {FrameVideoPromptDocument} from './frame-video-prompt-document';

export interface FramePreservedRequirement {id: string; text: string; locked: boolean;}
export interface FramePreservationConflict {id: string; requirementId: string; detail: string; segmentIds: string[];}
export interface FrameStoryUpdateBudget {
  maxModelCalls: number;
  modelCalls: number;
  maxMediaSubmissions: number;
  mediaSubmissions: number;
}
export interface FrameStoryUpdateMedia {
  requirementId: string;
  assetId?: string;
  revisionId?: string;
  taskId?: string;
  requestId?: string;
  status: 'missing' | 'pending' | 'unknown' | 'failed' | 'ready';
  reason: string;
}
export interface FrameStoryUpdateMatchDecision {
  requirementId: string;
  subjectId?: string;
  revisionId?: string;
  candidateSubjectIds: string[];
  rationale: string;
  conflict: boolean;
  createSubject?: {name: string; description: string; prompt: string; aliases: string[]};
}
export type FrameStoryUpdatePhase = 'requirements' | 'candidates' | 'matching' | 'planning' | 'completed';
export interface FrameStoryUpdateTask {
  id: string;
  projectId: string;
  requestId: string;
  requestSignature: string;
  revision: number;
  runId?: string;
  status: 'pending' | 'running' | 'waiting' | 'paused' | 'interrupted' | 'failed' | 'completed';
  phase: FrameStoryUpdatePhase;
  source: FrameStoryVersion;
  styleConcept?: string;
  basedOnProgram?: FrameVideoProgram;
  expectedProgramId?: string;
  manualRequirements: FramePreservedRequirement[];
  budget: FrameStoryUpdateBudget;
  skillRules?: {text: string; hash: string;};
  requirements: FrameAssetRequirement[];
  requirementsExtracted?: boolean;
  matches: FrameAssetMatch[];
  candidateAssetIds: string[];
  candidateReferences: FrameReferenceBinding[];
  decisions: FrameStoryUpdateMatchDecision[];
  appliedDecisionIds: string[];
  media: FrameStoryUpdateMedia[];
  preservationConflicts: FramePreservationConflict[];
  plan?: FrameStoryUpdatePlan;
  planBasis?: string;
  planHistory?: Array<{basis: string; plan: FrameStoryUpdatePlan; createdAt: string}>;
  candidateProgramId?: string;
  historical: boolean;
  createdAt: string;
  updatedAt: string;
  error?: string;
}
export interface FrameStoryUpdateStartInput {
  projectId: string;
  storyId: string;
  requestId: string;
  expectedProgramId?: string;
  manualRequirements: FramePreservedRequirement[];
  budget: {maxModelCalls: number; maxMediaSubmissions: number;};
}
export interface FrameStoryUpdateControlInput {projectId: string; taskId: string; expectedRevision: number; allowIncomplete?: boolean;}
export interface FrameStoryUpdateReadInput {projectId: string; taskId: string;}
export interface FrameStoryUpdateListInput {projectId: string; storyId?: string; offset?: number; limit?: number;}
export interface FrameStoryUpdateSummary {
  id: string;
  revision: number;
  status: FrameStoryUpdateTask['status'];
  phase: FrameStoryUpdatePhase;
  storyId: string;
  basedOnProgramId?: string;
  candidateProgramId?: string;
  budget: FrameStoryUpdateBudget;
  historical: boolean;
  createdAt: string;
  updatedAt: string;
  error?: string;
}
export interface FrameStoryUpdateList {items: FrameStoryUpdateSummary[]; total: number; offset: number; limit: number;}
export interface FrameStoryUpdateMediaInput extends FrameStoryUpdateControlInput {
  requirementId: string;
  taskIdForMedia: string;
}
export interface FrameStoryUpdateGenerateInput extends FrameStoryUpdateControlInput {
  requirementId: string;
  reviewedPrompt: string;
}
export interface FrameStoryUpdatePlannedSegment {
  id: string;
  title: string;
  duration: number;
  prompt: string;
  promptDocument?: FrameVideoPromptDocument;
  sourceShotIds: string[];
  requirementIds: string[];
  continuityMode: 'previous' | 'independent';
  startState: string;
  endState: string;
}
export interface FrameStoryUpdatePlan {
  overview: string;
  segments: FrameStoryUpdatePlannedSegment[];
  preservationConflicts: FramePreservationConflict[];
}
export interface FrameStoryUpdateLibrary {
  entries: FrameAssetLibraryEntry[];
  requirements: FrameAssetRequirement[];
  matches: FrameAssetMatch[];
}
export interface FrameStoryUpdateExtractedRequirement {
  id: string;
  kind: 'character' | 'scene' | 'prop';
  name: string;
  traits: FrameAssetTraits;
  sourceIds: string[];
  quote: string;
  rationale: string;
}
