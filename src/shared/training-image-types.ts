import type {ProductionExecutionSettings} from './production-types';

/** Stable validation identity is independent of a temporary trial directory. */
export interface TrainingImageSource {
  projectId?: string;
  projectTitle?: string;
  episodeTitle?: string;
  skillId: string;
  skillName?: string;
  skillVersion?: string;
  skillHash?: string;
  requestKey: string;
  /** Auto: training:<jobId>:case:<index>. Manual: manual. */
  identity?: string;
}
export interface TrainingImageRequest {
  prompt: string;
  references: string[];
  outputDir: string;
  signal: AbortSignal;
  meta: TrainingImageSource;
}
export type TrainingImageStatus = 'preparing' | 'paused' | 'submitting' | 'pending' | 'unknown' | 'failed' | 'completed' | 'cancelled';
export interface TrainingImageTask {
  id: string;
  status: TrainingImageStatus;
  scope: string;
  source: TrainingImageSource;
  actualPrompt: string;
  referencePaths: string[];
  referenceHashes: string[];
  inputHash: string;
  executionSettings: ProductionExecutionSettings['image'];
  outputDir: string;
  filePath?: string;
  remoteId?: string;
  error?: string;
  progress?: number;
  queuePaused?: boolean;
  resolution?: 'not-submitted' | 'failed' | 'completed';
  reconciliation?: {resolution: 'not-submitted' | 'failed' | 'completed'; note: string; at: string};
  retryOfTaskId?: string;
  budgetReservation?: {ledgerKind: 'submission-ledger' | 'training-image-ledger'; ledgerId: string; submission: number; reservedAt: string};
  createdAt: string;
  updatedAt: string;
}
