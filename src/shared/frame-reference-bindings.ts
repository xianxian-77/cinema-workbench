import type {FrameCreativeReference} from './frame-references';

export interface FrameReferenceBinding {
  creativeReference?: Pick<FrameCreativeReference,'id'|'type'>;
  selectionMode?: 'follow' | 'fixed';
  assetId: string;
  revisionId: string;
  imagePath: string;
  imageHash: string;
  name: string;
  description: string;
  prompt: string;
}

export interface FrameReferenceImpact {
  programId: string;
  segmentId: string;
  assetId: string;
  revisionId?: string;
  adoptedRevisionId?: string;
  status: 'fixed' | 'newer-adopted' | 'missing' | 'unbound' | 'legacy';
}
