import type {FrameCreativeReference,FrameCreativeReferenceSnapshot} from './frame-references';
import type {FrameCreativeSettings} from './frame-screenplay';
import type {FrameProductionRoute,FramePrevisBinding,FramePrevisTask} from './frame-previs';
import type {FrameReferenceBinding} from './frame-reference-bindings';
import type {FrameStoryVersion,FrameStoryAlignment} from './frame-story';
import type {FrameVideoPromptDocument} from './frame-video-prompt-document';
/** FRAME production state belongs to an episode; shared assets remain in ProductionProject.assets. */
export const frameStages = ['script', 'shots', 'assets', 'prompts', 'video', 'edit'] as const;
export type FrameStage = typeof frameStages[number];
export type FrameDensity = 'relaxed' | 'balanced' | 'brisk';
export interface FrameContentSettings {
  count: number; targetDurationSec: number | null; density: FrameDensity;
  durationSource?: 'script'|'manual';
  pacing: {stage_weights: number[]};
}
/**
 * The narrative stage count is derived from the saved pacing weights, never a literal.
 * A project may legitimately use a different number of narrative stages; validation
 * reads the shape from settings so no stage number is hard-coded.
 */
export function frameStageCount(settings: Pick<FrameContentSettings,'pacing'>): number {
  const weights = settings.pacing?.stage_weights;
  return Array.isArray(weights) && weights.length > 0 ? weights.length : 5;
}
/** Narrative stage labels follow the count so extra stages stay nameable. */
export function frameStageLabels(count: number): string[] {
  const base = ['建立','推进','变化','高潮','余韵'];
  return Array.from({length: Math.max(0, count)}, (_, index) => base[index] ?? `阶段${index + 1}`);
}
/**
 * A stage is delivered only when it can actually carry seconds.
 * A zero-weight stage is skipped at zero seconds instead of being rejected, and a
 * positive-weight stage whose share floors down to zero seconds is skipped too.
 * The result lists the original stage indices that must be delivered, in order, so
 * stage numbers keep their real position even after an earlier stage is skipped.
 */
export function frameDeliveredStages(settings: Pick<FrameContentSettings,'pacing'>, budgets?: number[]): number[] {
  const weights = settings.pacing?.stage_weights ?? [];
  return weights.flatMap((weight, index) => {
    if (!(weight > 0)) return [];
    if (budgets && !(budgets[index] > 0)) return [];
    return [index + 1];
  });
}
/** Number of pacing stages that receive time in this breakdown. */
export function frameDeliveredStageCount(settings: Pick<FrameContentSettings,'pacing'>, budgets?: number[]): number {
  return frameDeliveredStages(settings, budgets).length;
}
export interface FrameCreationConfig {
  settings: FrameContentSettings;
  /** Legacy archive data; new generation uses the story, notes and Skill. */
  creative?: FrameCreativeSettings;
  notes: string;
}
export interface FrameBreakdownDialogue {speaker: string; text: string; source_id: string;}
export interface FrameBreakdownEntity {id: string; name: string; aliases?: string[]; description: string; traits?: Record<string,string[]>; source_ids: string[]; parent_location_id?: string;}
export interface FrameBreakdownScene {
  id: string; heading: string; source_ids: string[]; location_id: string | null;
  character_ids: string[]; prop_ids: string[]; action: string; dialogue: FrameBreakdownDialogue[]; sound: string[];
}
export interface FrameBreakdownShot {
  id: string; scene_id: string; source_ids: string[]; duration_sec: number; visual: string;
  dialogue: FrameBreakdownDialogue[]; sound: string[]; continuity: string; stage?: number;
  start_state?: string; end_state?: string;
  location_id?: string | null; character_ids?: string[]; prop_ids?: string[];
  shot_size?: string; camera_angle?: string; camera_movement?: string;
}

export function frameContinuityStates(continuity: string): {start:string;change:string;end:string}|undefined {
  const parts = continuity.split(/\s*(?:→|->)\s*/u).map(part => part.trim()).filter(Boolean);
  return parts.length >= 3 ? {start:parts[0],change:parts.slice(1,-1).join(' → '),end:parts.at(-1)!} : undefined;
}
export interface FrameBreakdownOutput {
  schema_version: '1.0'; title: string; logline: string; estimated_duration_sec: number;
  /** Event-based story synopsis; older candidates only stored a one-line logline. */
  synopsis?: string;
  characters: FrameBreakdownEntity[]; locations: FrameBreakdownEntity[]; props: FrameBreakdownEntity[];
  scenes: FrameBreakdownScene[]; shots: FrameBreakdownShot[]; notes: string[];
}
export interface FrameStageSheet {
  worldStyle: string;
  synopsis: {time: string; location: string; events: string; lighting: string; environment: string};
  locations: {name: string; space: string; details: string}[];
  props: {name: string; form: string; functionDetails: string}[];
  stages: {name: string; event: string; visual: string; performance: string; sourceIds: string[]}[];
}
export interface FrameBreakdownCandidate {
  creativeReferenceBasis?:FrameCreativeReferenceSnapshot[];
  id: string; title: string; createdAt: string; scriptSignature: string; sourceText: string;
  sourceUnits?: Array<{id: string; text: string}>;
  settings: FrameContentSettings; output: FrameBreakdownOutput; stageSheet?: FrameStageSheet; stageShotTimingSignature?: string;
}
export interface FrameContinuityFrame { path: string; seconds: number; mediaHash: string; imageHash: string; }
export interface FrameVideoSegment {
  preparationIssue?: {message:string;prompt:string};
  promptDocument?:FrameVideoPromptDocument;
  referenceBindings?: FrameReferenceBinding[];
  promptAuthorship?: 'manual' | 'generated';
  sourceDialogue?: Array<{speaker:string;text:string}>;
  id: string; title: string; order: number; duration: number; prompt: string;
  sourceShotIds: string[]; referenceAssetIds: string[]; sourceUnitIds?: string[];
  sourceRanges?: Array<{unitId:string;start:number;end:number}>;
  sourceOrigins?: Array<{unitId:string;start:number;end:number}>;
  sourceAbsoluteRanges?: Array<{unitId:string;start:number;end:number}>;
  sourceCoordinateSystem?: {version:1;sourceHash:string;offsetUnit:'utf16';interval:'half-open'};
  textReview?: Record<string,unknown>;
  startState?: string; endState?: string;
  continuityMode?: 'previous' | 'independent';
  adoptedTaskId?: string;
  /** Last usable video retained for a following segment after this segment's prompt changes. */
  continuityTaskId?: string;
  continuityFrames?: Record<string, FrameContinuityFrame>;
  adoptedPlayback?: {inSeconds:number;outSeconds:number;mediaHash:string};
  continuityPlayback?: {inSeconds:number;outSeconds:number;mediaHash:string};
  /** Explicit user acceptance of a completed video produced by an older program revision. */
  adoptedHistorical?: {
    taskInputSignature:string;
    currentSignature:string;
    scopedSignature?:string;
    sourceProgramId:string;
    sourceProgramRevision:number;
    acceptedAt:string;
  };
  route?: FrameProductionRoute;
  previs?: FramePrevisBinding;
  /** Internal execution outline, prior to final video wording. */
  executionPlan?: Record<string,unknown>;
  promptCompilation?: {fingerprint: string; prompt: string; guidanceHash?: string};
}
export type FrameSchemeSettings =
  | {route:'direct'; continuity:'independent'|'previous'}
  | {route:'previs'; maxShotSeconds?:number; minSpecialShotPercent?:number};
export interface FrameVideoProgram {
  planningStorySignature?:string;
  storySnapshot?:FrameStoryVersion;
  storyUpdateTaskId?:string;
  manualRequirements?:Array<{id:string;text:string;locked:boolean}>;
  preservationConflicts?:Array<{id:string;requirementId:string;detail:string;segmentIds:string[]}>;
  schemeSettings?:FrameSchemeSettings;
  planningReferenceBindings?: FrameReferenceBinding[];
  /** Proof recorded by white-model projects that reviewed a camera-only settings change. */
  cameraSettingsReview?: {originalSignature:string;currentSignature:string;previs:Array<{segmentId:string;taskId:string;originalSignature:string;currentSignature:string}>};
  constraintReview?: {scope:'text_only';status:'advisory';constraints:Array<{id:string;kind:string;source:{unit_id:string;text:string;origin:string};value:string|number;scope:'program'|'source';unit_ids:string[]}>;checks:Array<{constraint_id:string;status:'text_checked'|'unresolved';detail:string}>};
  basedOnProgramId?: string;
  versionNumber?: number;
  id: string; revision: number; inputSignature: string; scriptText: string;
  dependencySignature?: string;
  notes: string; createdAt: string; overview?: string; segments: FrameVideoSegment[];
  /** Complete pool used to plan this version; segment references remain independent. */
  planningReferenceAssetIds?: string[];
  /** Saved defaults for the next planning run; do not alter this version's video inputs. */
  planningSettings?: FrameProgramPlanningSettings;
  /** Advisory findings preserve usable results, never gate confirmation. */
  qualityWarnings?: string[];
  route?: FrameProductionRoute;
}
export interface FrameProgramPlanningSettings {notes: string; referenceAssetIds: string[];}
export interface FrameProjectState {
  assetWorkflow?: 'simple';
  characterExtractionWarnings?: string[];
  storyVersions?:FrameStoryVersion[];
  selectedStoryId?:string;
  /** Historical completions for the desktop progress display. Never authorizes a stage. */
  clearedStages?: FrameStage[];
  version: 1;
  automation?: {id:string;status:'running'|'paused'|'completed';stage:string;detail:string;startedAt:string;updatedAt:string;maxSubmissions:number;maxRetries:number;retryExhausted?:boolean;submissionBaseline:number;maxModelCalls:number;modelCallBaseline:number;budgetScope?:'run';olderModelCalls?:number;olderSubmissions?:number;inputSignature:string;attempts:Record<string,number>;taskIds:string[];previsAdoption?:'automatic-draft'|'manual';pendingPrompt?:{taskId:string;previousProgramId?:string};};
  programs: FrameVideoProgram[];
  selectedProgramId?: string; promptTaskId?: string;
  productionRoute?: FrameProductionRoute;
  lastProgramByRoute?: Partial<Record<FrameProductionRoute,string>>;
  routePlanning?: Partial<Record<FrameProductionRoute,FrameProgramPlanningSettings>>;
  scriptSettings?: FrameContentSettings; breakdownSettings?: FrameContentSettings;
  breakdownCandidates?: FrameBreakdownCandidate[]; selectedBreakdownId?: string;
  creativeReferences?: FrameCreativeReference[];
  /** Remember which assets used an uploaded image so removing and re-adding the same bytes restores its prior owners. */
  referenceAssetHistory?: Record<string,{contentHash:string;type:FrameCreativeReference['type'];assetIds:string[];updatedAt:string}>;
  /** Preserve completed-content hashes when future project reference inputs change; episode and adopted image identities bound its scope. */
  completedReferenceBasis?: {version:1;projectId:string;scriptReferences:FrameCreativeReferenceSnapshot[];assets:Record<string,{revisionId:string;settings?:NonNullable<FrameProjectState['assetReferences']>[string];references:FrameCreativeReferenceSnapshot[]}>};
  creativeSettings?: FrameCreativeSettings;
  scriptNotes?: string;
  creationDefaults?: FrameCreationConfig;
  assetReferences?: Record<string, {
    assetIds: string[];
    notes: string;
    optionalAssetIds?: string[];
    creativeReferenceIds?: string[];
    excludedProjectCreativeReferenceIds?: string[];
    /** Pin each selected asset reference to the exact reviewed revision. */
    assetRevisionIds?: Record<string,string>;
  }>;
}
export interface FrameVideoTaskInput {
  automaticSubmission?: {runId:string;authorizedAt:string};
  programId: string; segmentId: string; inputSignature: string;
  importSourceTaskId?: string;
  previousTaskId?: string; tailFramePath?: string;
  previousSegmentId?: string;
  previousPlayback?: FrameVideoSegment['adoptedPlayback'];
  previousReferenceFrame?: FrameContinuityFrame;
  /** Inputs needed to prepare an image-and-prompt task independently of its editable plan. */
  directInputs?: {
    prompt: string;
    previous?: {duration:number;requiresAudio:boolean;playback:{inSeconds:number;outSeconds:number};hash:string};
  };
  tailFrameTimeSec?: number; tailFrameSkippedBlackFrames?: number;
  /** A manual take records its own inputs and the source task it was revised from. */
  revision?: {
    sourceTaskId: string;
    requestId: string;
    imageHashes: string[];
    referenceReplacement?: {index: number; revisionId: string};
  };
}
export interface FramePromptTask {
  workflow?:'structured';
  /** Original story used for this job, even when a frozen historical job can still resume. */
  planningStorySignature?:string;
  id: string; projectId: string;
  status: 'running' | 'interrupted' | 'failed' | 'cancelled' | 'completed';
  phase: string; segmentIndex: number;
  inputSignature: string; notes: string; createdAt: string; updatedAt: string;
  completedSegments: number; totalSegments?: number; error?: string; programId?: string;
  /** Number of planned video segments per adopted scene, in story order. */
  sceneSegmentCounts?: number[];
  /** Ordered scene numbers for each segment of a mixed-scene plan. Empty means unmapped. */
  segmentSceneIndices?:number[][];
  /** Read-only current-state check; omitted while running or completed and never persisted on the task. */
  resumeBlockedReason?: string;
  partialSegments?: FrameVideoSegment[];
  route?: FrameProductionRoute;
  /** A current task started by explicitly adopting saved segments from a historical task. */
  adoptedFromTaskId?: string;
  acceptedHistoricalSegments?: number;
  reusedHistoricalSegments?: number;
}
export interface FrameState {
  planningStorySignature?:string;
  programMatchesPlanningStory?:boolean;
  breakdownAvailable?: boolean;
  maxSegmentDurationSec?: number;
  automationUsage?: {submissions:number;modelCalls:number;projectSubmissions:number;projectSubmissionLimit:number};
  frame: FrameProjectState;
  signatures: Partial<Record<FrameStage, string>>;
  ready?: Record<FrameStage,boolean>;
  program?: FrameVideoProgram;
  readySegmentIds: string[];
  readySegmentPlanIds?: string[];
  segmentEditSignatures?: Record<string,string>;
  segmentPlanBlockers?: Array<Pick<FrameSegmentWorkspaceStatus,'segmentId'|'blockers'>>;
  adoptableVideoTaskIds?: string[];
  promptTask?: FramePromptTask;
  previsTasks?: FramePrevisTask[];
}

export interface FrameSegmentPatch {
  title?: string;
  duration?: number;
  prompt?: string;
  promptDocument?:FrameVideoPromptDocument;
  sourceShotIds?: string[];
  referenceAssetIds?: string[];
  startState?: string;
  endState?: string;
  continuityMode?: 'previous' | 'independent';
}
export interface FrameSegmentWorkspaceStatus {
  storyAlignment?:FrameStoryAlignment;
  segmentId: string;
  signature: string;
  ready: boolean;
  blockers: Array<{code: string; message: string; assetId?: string}>;
}
export interface FrameProgramWorkspace {
  programId: string;
  revision: number;
  segments: FrameSegmentWorkspaceStatus[];
}
