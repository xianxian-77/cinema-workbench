import type {FrameVideoPromptDocument} from './frame-video-prompt-document';

/** Direct uses assets plus video text; previs adds an optional motion reference. */
export type FrameProductionRoute = 'direct' | 'previs';
export interface FramePrevisCameraRevision {
  baseTaskId: string;
  shotId: string;
}
export interface FramePrevisBinding {
  taskId: string; revision: number; videoPath: string; videoHash: string;
  blendPath: string; fps: number; duration: number; frameStart: number; frameEnd: number;
  sourceSignature: string; promptHash: string; originalPrompt: string;
  originalPromptDocument?: FrameVideoPromptDocument;
  purpose: 'motion-camera';
  acceptedHistorical?: {
    sourceSignature: string;
    currentSignature: string;
    promptHash: string;
    duration: number;
    acceptedAt: string;
  };
}
export interface FramePrevisTask {
  id: string; projectId: string; programId: string; segmentId: string; revision: number;
  status: 'planning' | 'rendering' | 'review' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  phase: string; createdAt: string; updatedAt: string; sourceSignature: string;
  notes: string; error?: string; prompt?: string; videoPath?: string; blendPath?: string;
  promptDocument?: FrameVideoPromptDocument;
  videoHash?: string; fps?: number; duration?: number; frameStart?: number; frameEnd?: number;
  reportPath?: string; logPath?: string; previewPaths?: string[]; warnings?: string[];
  adoptedProgramId?: string;
  current?: boolean;
  /** Validity of this task as the selected segment’s adopted motion reference. */
  bindingCurrent?: boolean;
  cameraRevision?: FramePrevisCameraRevision;
  cameraShots?: Array<{id:string; startFrame:number; endFrame:number}>;
}
