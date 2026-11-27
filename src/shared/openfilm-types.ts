export type OpenFilmAspectRatio = "16:9" | "9:16";
export const OPENFILM_SPEED_MIN = 0.25;
export const OPENFILM_SPEED_MAX = 4;
export const OPENFILM_EDIT_BRIEF_VERSION = 2;

export type OpenFilmClipStatus = "ready" | "stale" | "missing" | "locked";

export interface OpenFilmClipInfo {
  id: string;
  shotId?: string;
  sourceType?: "shot" | "segment";
  sourceId?: string;
  title: string;
  at: number;
  inSeconds: number;
  outSeconds: number;
  speed: number;
  durationSeconds: number;
  volume: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  locked: boolean;
  stale: boolean;
  status: OpenFilmClipStatus;
  src: string;
  sourceHash?: string;
  hasAudio?: boolean;
  speechProtected?: boolean;
}

export interface OpenFilmIssue {
  message: string;
  clipId?: string;
  shotId?: string;
  severity?: "error" | "warning";
}

export interface OpenFilmEditBrief {
  version: number;
  text: string;
  sourceSignature: string;
  generatedAt: string;
  editedAt?: string;
}

export interface OpenFilmProjectInfo {
  projectId: string;
  exists: boolean;
  videoGatePassed: boolean;
  hash?: string;
  aspectRatio: OpenFilmAspectRatio;
  duration: number;
  width?: number;
  height?: number;
  clips: OpenFilmClipInfo[];
  issues: OpenFilmIssue[];
  url?: string;
  updatedAt?: string;
  dependencyHash?: string;
  recoveryPoints?: string[];
  editPlan?: {summary:string;operations:Array<Record<string,unknown>>;createdAt:string};
  briefSourceSignature?: string;
  editBrief?: OpenFilmEditBrief & {stale:boolean};
}

export interface OpenFilmPrepareInput {
  projectId: string;
  /** Import the legacy single-track timeline when present. */
  importTimeline?: boolean;
}

export interface OpenFilmReadInput {
  projectId: string;
}

export type OpenFilmEditOperation =
  | { type: "trim"; clipId: string; inSeconds: number; outSeconds: number }
  | { type: "speed"; clipId: string; speed: number }
  | { type: "volume"; clipId: string; volume: number }
  | { type: "fade"; clipId: string; fadeInSeconds: number; fadeOutSeconds: number }
  | { type: "transition"; kind: "dissolve" | "crossfade" | "dip-black" | "dip-white" | "fade-in" | "fade-out"; fromClipId?: string; toClipId?: string; durationSeconds: number }
  | { type: "order"; clipIds: string[] }
  | { type: "music-volume"; volume: number }
  | { type: "sync-sources" }
  | { type: "restore"; recoveryId: string };

export interface OpenFilmSaveInput {
  projectId: string;
  expectedHash: string;
  operations: OpenFilmEditOperation[];
}

export interface OpenFilmInspectInput {
  projectId: string;
  expectedHash?: string;
}

export interface OpenFilmOpenInput {
  projectId: string;
}

export interface OpenFilmExportInput {
  projectId: string;
  expectedHash?: string;
  fps?: number;
}

export type OpenFilmMusicMode = "none" | "keep" | "generate";

export interface OpenFilmInspectResult extends OpenFilmProjectInfo {
  valid: boolean;
  images: string[];
  detail: string;
}

export interface OpenFilmEditState {
  projectPath: string;
  filmPath: string;
  hash: string;
  dependencyHash?: string;
  aspectRatio: OpenFilmAspectRatio;
  updatedAt: string;
}

export interface OpenFilmDocument {
  film: string;
  map: string;
  mapUnavailable?: 'missing' | 'invalid';
  resources?: Array<{relativePath:string;hash:string;snapshotPath:string}>;
}

