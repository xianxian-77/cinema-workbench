import type { FrameProjectState, FrameVideoTaskInput } from "./frame-types";
import type {FrameCreativeReferenceSnapshot} from './frame-references';
import type {FrameAssetLibraryState, FrameAssetRecord} from './frame-asset-library';
export type AssetKind = "character" | "scene" | "prop";
export type ProjectAspectRatio = "16:9" | "9:16" | "1:1";
import type { OpenFilmEditState } from "./openfilm-types";
export const productionStages = [
  "script",
  "assets",
  "shots",
  "video",
  "edit",
] as const;
export type ProductionStage = (typeof productionStages)[number];
export type ProductionTaskStatus =
  | "queued"
  | "running"
  | "pending"
  | "unknown"
  | "failed"
  | "completed"
  | "cancelled";
export interface ScriptRevision {
  id: string;
  text: string;
  createdAt: string;
}
export interface FilmReference {
  id: string;
  name: string;
  kind: "url" | "file" | "text";
  value: string;
  confirmed: boolean;
  startSeconds: number;
  endSeconds?: number;
  frameIds?: string[];
}
export type EvidenceCertainty = "verified" | "inferred" | "unverified";
export type ReferenceFrameStatus = "pending" | "ready" | "failed";
export interface ReferenceFrame {
  id: string;
  referenceId: string;
  timecode: number;
  imagePath?: string;
  status: ReferenceFrameStatus;
  detail?: string;
  certainty: EvidenceCertainty;
  samplingBatchId?: string;
  sourceFrameId?: string;
  snapshotHash?: string;
}
export interface SamplingBatch {
  id: string;
  referenceId: string;
  jobId: string;
  sourceId: string;
  status: "pending" | "ready" | "limited" | "failed";
  detail: string;
  frameIds: string[];
  createdAt: string;
  snapshotHash?: string;
}
export interface AnalysisCard {
  id: string;
  frameId: string;
  lighting?: string;
  composition?: string;
  atmosphere?: string;
  performance?: string;
  reviewed: boolean;
  createdAt: string;
  certainty?: EvidenceCertainty;
  sourcePath?: string;
}
export interface PromptRevision {
  id: string;
  targetId: string;
  targetKind: "asset" | "shot";
  prompt: string;
  sourceFrameIds: string[];
  adopted: boolean;
  createdAt: string;
}
export interface AssetRevision {
  id: string;
  number: number;
  imagePath: string;
  /** Historical crop retained for old projects; current downstream generation uses imagePath. */
  referenceImagePath?: string;
  referenceImageHash?: string;
  /** Historical crop marker retained for old project compatibility. */
  referenceImagePolicy?: 'canonical-cell-v1';
  prompt: string;
  changeRequest: string;
  createdAt: string;
  sourceRevisionIds?: string[];
  /** Exact asset references used for this revision, including parent and extra adopted assets. */
  sourceAssetReferenceIds?: string[];
  /** Exact uploaded references used for this revision. */
  sourceCreativeReferenceIds?: string[];
  sourceCreativeReferencePoolIds?: string[];
  sourceCreativeReferenceSnapshots?: FrameCreativeReferenceSnapshot[];
  sourceReferenceNotes?: string;
  /** Legacy provenance fields remain readable for older project records. */
  sourceShotSignature?: string;
  storyboardReview?: {scale: true; continuity: true; checkedAt: string};
}
export interface ProductionAsset {
  library?: FrameAssetRecord;
  id: string;
  kind: AssetKind;
  name: string;
  description: string;
  prompt: string;
  revisions: AssetRevision[];
  adoptedRevisionId?: string;
  /** Clean single-image reference used downstream; falls back to the adopted revision for old projects. */
  referenceRevisionId?: string;
  selectedImageSource?: {revisionId:string;signature:string};
  draftRevisionId?: string;
  purpose?: AssetPurpose;
  parentAssetId?: string;
  sourceKey?: string;
  aliases?: string[];
  breakdownDescription?: string;
  breakdownDescriptionReview?: {candidateId:string;previous:string;current:string};
  /** Atmosphere images belong to the episode whose script informed their design. */
  sourceEpisodeId?: string;
  atmospherePanel?: {assetId:string;revisionId:string;rect:{left:number;top:number;width:number;height:number}};
  sourceShotId?: string;
  frameLayout?: 'single' | 'workboard';
  sourceFrameIds?: string[];
  promptVersion?: number;
  promptCompilation?: {fingerprint: string; prompt: string; guidanceHash?: string};
  /** Reference inputs used to author the current prompt; cleared when the user edits it manually. */
  promptPlan?: {fingerprint:string;prompt:string;imageBasis?:{revisionId?:string;creativeReferenceId?:string;explicitRevision?:boolean;hashes:string[];inputs?:{
    inputImagePaths:string[];revisionIds:string[];assetIds:string[];creativeIds:string[];creativePoolIds:string[];creativeReferences:FrameCreativeReferenceSnapshot[];notes:string;
    referenceLabels?:Array<{imageIndex:number;name:string;version?:number;kind:'role'|'scene'|'base'}>;
    skippedSceneReferenceNames?:string[];
  }}};
}
export type AssetPurpose = "identity" | "look" | "expression" | "action" | "environment" | "prop" | "color" | "effect" | "atmosphere";
export interface AutomationPolicy {
  mode: "manual" | "draft-auto";
  maxSubmissions: number;
  maxRetries: number;
}
export interface DraftCheckpoint { signature: string; policyHash: string; checkedAt: string; assessment: string; }
export interface ProductionShot {
  id: string;
  order: number;
  title: string;
  scriptSegment: string;
  duration: number;
  prompt: string;
  assetIds: string[];
  stale: boolean;
  videoPath?: string;
  adoptedTaskId?: string;
  draftTaskId?: string;
  scene?: string;
  timeOfDay?: string;
  dialogue?: string;
  action?: string;
  cameraMovement?: string;
  shotSize?: string;
  cameraAngle?: string;
  sound?: string[];
  narrativeStage?: number;
  sourceBreakdownShotId?: string;
  /** Visible incoming state, performed change, and outgoing state for the next shot. */
  continuity?: string;
  /** Evidence-based location candidates/ambiguities, not an added screenplay fact. */
  locationReferenceNotes?: string;
  /** Prop continuity candidates or deferred scene props; not asserted visible objects. */
  propReferenceNotes?: string;
  sourceFrameIds?: string[];
  promptVersion?: number;
  promptCompilation?: {fingerprint: string; prompt: string; guidanceHash?: string};
  reviewState?: "pending" | "reviewed";
}
export interface TimelineClip {
  id: string;
  shotId: string;
  videoPath: string;
  inSeconds: number;
  outSeconds: number;
  volume: number;
}
export interface ProductionProject {
  assetLibrary?: FrameAssetLibraryState;
  storageOrigin?: {channel: 'backup' | 'release'; versionId: string; versionLabel?: string; sourceProjectId: string; sourceGroupId: string; importedAt: string};
  initialSetup?: 'generate'|'import';
  initialScriptName?: string;
  canvasSize?: {width:number;height:number};
  formatVersionId?: string;
  formatVersions?: ProjectFormatVersion[];
  frameProductionPolicy?: AutomationPolicy;
  frame?: FrameProjectState;
  projectFramework?: import('./project-framework').ProjectFramework;
  id: string;
  parentProjectId?: string;
  episodeNumber?: number;
  episodeTitle?: string;
  sharedUpdatedAt?: string;
  archivedAt?: string;
  title: string;
  aspectRatio?: ProjectAspectRatio;
  brief: string;
  styleGoal: string;
  automationPolicy?: AutomationPolicy;
  draftCheckpoints?: Partial<Record<ProductionStage, DraftCheckpoint>>;
  draftReadyStages?: ProductionStage[];
  draftTimeline?: TimelineClip[];
  draftExportTaskId?: string;
  assetMethodSnapshot?: { name: string; path: string; hash: string; version: string };
  script: string;
  scriptRevisions: ScriptRevision[];
  references: FilmReference[];
  referenceFrames?: ReferenceFrame[];
  analysisCards?: AnalysisCard[];
  promptRevisions?: PromptRevision[];
  samplingBatches?: SamplingBatch[];
  versionSnapshots?: ProductionVersionSnapshot[];
  trainingJobId?: string;
  skillId?: string;
  skillName?: string;
  skillVersion?: string;
  skillSnapshotPath?: string;
  skillBindings?: ProjectSkillBinding[];
  skillHash?: string;
  assets: ProductionAsset[];
  shots: ProductionShot[];
  timeline: TimelineClip[];
  musicPath?: string;
  musicVolume: number;
  exportPreset?: "landscape" | "portrait" | "square";
  openFilm?: OpenFilmEditState;
  openFilmBrief?: import("./openfilm-types").OpenFilmEditBrief;
  lastExportTaskId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectFormatVersion {
  id: string;
  aspectRatio: ProjectAspectRatio;
  width: number;
  height: number;
  createdAt: string;
}

export interface ProjectSkillBinding {
  id: string;
  name: string;
  version: string;
  hash: string;
  role: 'project-style' | 'visual-reference' | 'asset-method';
  path: string;
  quality: import('./types').SkillQuality;
}

export interface ProductionVersionSnapshot {
  assetLibrary?: FrameAssetLibraryState;
  canvasSize?: {width:number;height:number};
  formatVersionId?: string;
  formatVersions?: ProjectFormatVersion[];
  frame?: FrameProjectState;
  projectFramework?: import('./project-framework').ProjectFramework;
  id: string;
  projectId: string;
  label: string;
  reason: string;
  createdAt: string;
  aspectRatio?: ProjectAspectRatio;
  script: string;
  scriptRevisions: ScriptRevision[];
  assets: ProductionAsset[];
  shots: ProductionShot[];
  timeline: TimelineClip[];
  musicPath?: string;
  musicVolume: number;
  exportPreset?: "landscape" | "portrait" | "square";
  openFilm?: OpenFilmEditState;
  openFilmBrief?: import("./openfilm-types").OpenFilmEditBrief;
  openFilmDocument?: import("./openfilm-types").OpenFilmDocument;
  lastExportTaskId?: string;
  skillId?: string;
  skillName?: string;
  skillVersion?: string;
  skillSnapshotPath?: string;
  skillBindings?: ProjectSkillBinding[];
  skillHash?: string;
  timelineSignature: string;
  summary: {
    assets: number;
    shots: number;
    clips: number;
  };
}
export interface ProductionVersionSnapshotListEntry {
  id: string;
  label: string;
  reason: string;
  createdAt: string;
  skillHash?: string;
  timelineSignature: string;
  summary: ProductionVersionSnapshot['summary'];
  diff: {changed: string[]; impact: string[]; isCurrent: boolean};
}
export interface ProductionVersionSnapshotPage {
  items: ProductionVersionSnapshotListEntry[];
  total: number;
  offset: number;
  hasMore: boolean;
}
export interface ProductionTask {
  imagePromptMode?: 'revision-edit' | 'reviewed';
  frozenImageInputs?: {path:string;hash:string}[];
  mediaValidation?: VideoMediaValidation;
  exportSettings?: {fps:number;width:number;height:number;duration:number;requireAudio:boolean};
  targetType?: "shot" | "segment";
  frame?: FrameVideoTaskInput;
  id: string;
  projectId: string;
  kind: "image" | "video" | "export";
  targetId: string;
  status: ProductionTaskStatus;
  remoteId?: string;
  progress?: number;
  filePath?: string;
  error?: string;
  prompt: string;
  inputRevisionIds: string[];
  /** User-uploaded asset references frozen for this submission; these are not asset image revisions. */
  inputCreativeReferenceIds?: string[];
  inputCreativeReferencePoolIds?: string[];
  inputCreativeReferenceSnapshots?: FrameCreativeReferenceSnapshot[];
  /** Exact adopted/pinned asset references frozen for this submission. */
  inputAssetReferenceIds?: string[];
  /** Per-asset reference instructions frozen for this submission. */
  inputReferenceNotes?: string;
  skillSnapshotPath?: string;
  sourcePrompt?: string;
  /** Actual project rules used to compile this submission; basePrompt supports clean retries. */
  skillApplication?: {
    status: "applied" | "unbound" | "user-specified"; projectId: string; binding: string;
    skillId?: string; skillName?: string; skillVersion?: string; skillHash?: string; rulesHash?: string; skills?: ProjectSkillBinding[];
    basePrompt: string; appliedAt: string;
    compilation?: "authored" | "compiled" | "cached"; compilerVersion?: string; fidelity?: "checked";
    cacheKey?: string; cacheSourceTaskId?: string; guidanceHash?: string; referenceSignature?: string;
    imageHashes?: string[]; scriptHash?: string; sourcePromptHash?: string;
  };
  sourceDuration?: number;
  sourceRequiresAudio?: boolean;
  sourceAspectRatio?: ProjectAspectRatio;
  sourceFormatVersionId?: string;
  sourceFrameIds?: string[];
  /** Legacy board-task provenance remains readable for older project records. */
  sourceShotSignature?: string;
  promptRevisionId?: string;
  exportSignature?: string;
  events?: ProductionTaskEvent[];
  batchId?: string;
  retryOfTaskId?: string;
  frameAutomationRunId?: string;
  automation?: { policy: AutomationPolicy; policyHash: string; draft: boolean; rootTaskId: string };
  budgetReservation?: { submission: number; reservedAt: string };
  assetMethodHash?: string;
  queuePaused?: boolean;
  pauseSources?: TaskPauseSource[];
  inputImagePaths?: string[];
  /** Frozen actual motion references; never treat these files as generated outputs. */
  inputVideos?: VideoReferenceInput[];
  changeRequest?: string;
  submissionState?: "not-submitted" | "submitting" | "submitted" | "unknown" | "confirmed-not-submitted";
  remoteResolution?: "not-submitted" | "failed" | "completed";
  /** Parameters used by the generation adapter; credentials are intentionally excluded. */
  executionSettings?: ProductionExecutionSettings;
  createdAt: string;
  updatedAt: string;
}

export type TaskPauseSource = 'user' | 'recovery' | `batch:${string}` | `frame:${string}`;

export interface ProductionExecutionSettings {
  image: Pick<ProductionSettings["image"], "baseUrl" | "model" | "quality" | "size" | "provider"> & {
    aspectRatio?: ProjectAspectRatio;
    dreaminaCanvasProjectId?: string;
    dreaminaCanvasTitle?: string;
    dreaminaCanvasCliPath?: string;
    dreaminaCreditCeiling?: number;
  };
  video: ProductionSettings["video"];
}
export interface ProductionTaskEvent {
  id: string;
  type: string;
  status: ProductionTaskStatus;
  message: string;
  createdAt: string;
}
export interface ProductionBatch {
  id: string;
  projectId: string;
  kind: "image" | "video";
  taskIds: string[];
  status: "queued" | "running" | "paused" | "completed" | "cancelled";
  concurrency: number;
  rejected?: Array<{ targetId: string; reason: string }>;
  createdAt: string;
  updatedAt: string;
}
export interface ProductionSettings {
  videoCodex?: import("./video-codex-settings").VideoCodexSettings;
  image: {
    provider?: "openai" | "grsai" | "teamorouter" | "dreamina";
    baseUrl: string;
    model: string;
    hasKey: boolean;
    quality: string;
    size: string;
    dreaminaCanvasCliPath?: string;
    dreaminaCreditCeiling?: number;
  };
  imageProfiles?: Partial<Record<NonNullable<ProductionSettings['image']['provider']>,ProductionSettings['image']>>;
  imageCredentialScopes?: string[];
  video: { cliPath: string; model: string; resolution: string; ratio: string };
  wechat: {
    enabled: boolean;
    baseUrl: string;
    connected: boolean;
    ownerId?: string;
  };
  movieSearchUrl: string;
}
export interface ProductionState {
  projects: ProductionProject[];
  archivedProjects?: ProductionProject[];
  pendingProjectCleanup?: number;
  tasks: ProductionTask[];
  settings: ProductionSettings;
  batches?: ProductionBatch[];
}
export interface ProductionProjectSummary {
  id: string;
  skillId?: string;
  skillVersion?: string;
  trainingJobId?: string;
  parentProjectId?: string;
  episodeNumber: number;
  episodeTitle: string;
  title: string;
  brief: string;
  aspectRatio: ProjectAspectRatio;
  automationPolicy: AutomationPolicy;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  shotCount: number;
  assetCount: number;
  readyAssetCount: number;
  coverPaths: string[];
  /** Existing images linked to this episode's shots, before generic asset covers. */
  storyboardPaths?: string[];
  nextStage: number;
  blockerCount: number;
  formatLocked: boolean;
}
export interface ProductionWorkbenchState {
  projects: ProductionProjectSummary[];
  archivedProjects: ProductionProjectSummary[];
  selectedProjectId: string | null;
  selectedProject: ProductionProject | null;
  selectionError?: string;
  pendingProjectCleanup: number;
  tasks: ProductionTask[];
  /** Lightweight cross-project home data; excludes prompts, keys and generated media bytes. */
  workspaceTasks?: WorkspaceTaskSummary[];
  workspaceTaskCounts?: WorkspaceTaskCounts;
  batches: ProductionBatch[];
  settings: ProductionSettings;
}
export type ProductionWorkbenchShell = Omit<ProductionWorkbenchState,'selectedProject'|'selectionError'|'tasks'|'batches'>;
export interface ProductionProjectDetail {
  selectedProject: ProductionProject | null;
  selectionError?: string;
  tasks: ProductionTask[];
  batches: ProductionBatch[];
}
export type ProductionProjectActivity = Pick<ProductionProjectDetail,'tasks'|'batches'>;
export type WorkspaceTaskSummary = Pick<ProductionTask,
  'id' | 'projectId' | 'kind' | 'targetId' | 'status' | 'createdAt' | 'updatedAt' |
  'remoteId' | 'submissionState' | 'remoteResolution' | 'queuePaused'> & {
    targetName?: string;
    events?: Pick<ProductionTaskEvent, 'status' | 'createdAt'>[];
  };
export type GenerationActivityTask = WorkspaceTaskSummary & {projectTitle: string};
export type WorkspaceTaskFilter = 'attention' | 'processing' | 'completed';
export type WorkspaceTaskCounts = Record<WorkspaceTaskFilter, number>;
export interface WorkspaceTaskPage {
  items: WorkspaceTaskSummary[];
  total: number;
  offset: number;
  hasMore: boolean;
}
export interface WorkspaceUsage {
  days: Array<{start: number; end: number; milliseconds: number; missing: number}>;
  ranges: Array<{task: WorkspaceTaskSummary; start: number; end: number}>;
  total: number;
  offset: number;
  hasMore: boolean;
}
export interface ProductionRequest {
  action: string;
  payload?: Record<string, unknown>;
}
export interface ImageGenerationInput {
  prompt: string;
  references: string[];
  outputDir: string;
  signal?: AbortSignal;
  executionSettings?: ProductionExecutionSettings["image"];
}
export interface VideoReferenceInput {
  path: string; hash: string; duration: number; fps: number; frameStart: number; frameEnd: number;
  purpose: 'motion-camera'; taskId: string; revision: number;
}
export interface VideoSubmissionInput {
  prompt: string;
  images: string[];
  videos?: VideoReferenceInput[];
  duration: number;
  outputDir: string;
  signal?: AbortSignal;
  executionSettings?: ProductionExecutionSettings["video"];
}
export interface VideoResult {
  status: "pending" | "completed" | "failed";
  remoteId: string;
  filePath?: string;
  error?: string;
}
export interface VideoMediaValidation {
  version: 1;
  hash: string;
  videoDuration: number;
  audioDuration?: number;
  videoStart?: number;
  audioStart?: number;
  audioEnd?: number;
  width: number;
  height: number;
  encodedWidth?: number;
  encodedHeight?: number;
  rotation?: number;
  hasAudio: boolean;
  decoded: true;
  playback: {inSeconds:number;outSeconds:number};
}
export interface ImageResult {
  status: "pending" | "completed" | "failed";
  remoteId?: string;
  filePath?: string;
  error?: string;
  progress?: number;
}
export interface ProductionAdapterOptions {
  dataDir: string;
  getSettings: () => ProductionSettings;
  getImageKey: (settings: Pick<ProductionSettings['image'],'provider'|'baseUrl'>) => Promise<string | undefined>;
  dreamina?: string;
  dreaminaCanvas?: string;
}
export interface ProductionAdapters {
  imageGenerate(input: ImageGenerationInput): Promise<string>;
  imageSubmit?(input: ImageGenerationInput): Promise<ImageResult>;
  imageQuery?(remoteId: string, outputDir: string, signal?: AbortSignal, executionSettings?: ProductionExecutionSettings["image"]): Promise<ImageResult>;
  imageProbe?(): Promise<{ready:boolean;detail:string}>;
  imageLogin?(): Promise<{detail:string;url?:string;deviceCode?:string;userCode?:string}>;
  imageLoginWait?(deviceCode:string): Promise<{detail:string;connected:boolean}>;
  videoSubmit(input: VideoSubmissionInput): Promise<VideoResult>;
  videoQuery(
    remoteId: string,
    outputDir: string,
    signal?: AbortSignal,
  ): Promise<VideoResult>;
  videoProbe(): Promise<{ ready: boolean; detail: string }>;
  videoLogin(): Promise<{ detail: string; url?: string; deviceCode?: string }>;
  videoLoginCheck(
    deviceCode: string,
  ): Promise<{ detail: string; connected: boolean }>;
}
export interface WechatReplyContext {
  projectId?: string;
  assetId?: string;
  revisionId?: string;
  shotId?: string;
  segmentId?: string;
  taskId?: string;
}
export interface WechatReply extends WechatReplyContext {
  videoRevision?: import('./assistant-conversations').AssistantChatVideoRevision;
  target?: import('./assistant-conversations').AssistantOutputTarget;
  textChunks?: string[];
  text: string;
  files?: string[];
  fileLabels?: string[];
  fileContexts?: WechatReplyContext[];
  deliveryId?: string;
}
export interface WechatLoginResult { url: string; qrCode: string; imageDataUrl: string; }
export interface WechatLoginStatus {
  connected: boolean; detail: string;
  status?: 'waiting' | 'scanned' | 'expired' | 'blocked' | 'cancelled' | 'connected';
}
export interface WechatBridge {
  login(): Promise<WechatLoginResult>;
  checkLogin(qrCode: string): Promise<WechatLoginStatus>;
  cancelLogin?(qrCode: string): void;
  start(): void;
  stop(): void;
  status(): { connected: boolean; detail: string };
  sendTo?(senderId: string, reply: WechatReply): Promise<void>;
}
