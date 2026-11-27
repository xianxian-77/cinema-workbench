import type {ProductionProject,ProductionShot} from './production-types';
import type {FrameBreakdownOutput,FrameContentSettings} from './frame-types';
import type {FrameCreativeReference,FrameCreativeReferenceSnapshot} from './frame-references';
import type {FrameCreativeSettings} from './frame-screenplay';
import type {FrameProductionRoute} from './frame-previs';

export interface FrameStoryMapping {
  scope:'scene'|'shot';
  previousIds:string[];
  nextIds:string[];
  relation:'unchanged'|'modified'|'moved'|'added'|'removed'|'split'|'merged'|'unresolved';
  source:'host'|'codex'|'human';
  basis:string;
  confirmedAt?:string;
}

export interface FrameStoryCreativeSource {
  styleGoal:string;
  aspectRatio?:ProductionProject['aspectRatio'];
  projectFramework?:ProductionProject['projectFramework'];
  skillId?:string;
  skillName?:string;
  skillVersion?:string;
  skillHash?:string;
  skillSnapshotPath?:string;
  skillBindings?:ProductionProject['skillBindings'];
  formatVersionId?:string;
  canvasSize?:{width:number;height:number};
  creativeReferences?:FrameCreativeReference[];
  scriptReferenceBasis?:FrameCreativeReferenceSnapshot[];
  creativeSettings?:FrameCreativeSettings;
  scriptSettings?:FrameContentSettings;
  scriptNotes?:string;
}

export interface FrameStoryVersion {
  version:1;
  id:string;
  projectId:string;
  createdAt:string;
  breakdownCandidateId?:string;
  scriptText:string;
  scriptSignature:string;
  sourceUnits:Array<{id:string;text:string}>;
  shots:ProductionShot[];
  breakdown?:FrameBreakdownOutput;
  creative:FrameStoryCreativeSource;
  fingerprint:string;
  basedOnStoryId?:string;
  mappings:FrameStoryMapping[];
  mappingRevision:number;
}

export interface FrameStoryAlignment {
  sourceStoryId?:string;
  latestStoryId?:string;
  status:'aligned'|'different'|'removed'|'unmapped'|'legacy';
  detail:string;
}

export interface FrameStoryFieldChange {
  path:string[];
  beforeJson?:string;
  afterJson?:string;
}

export interface FrameStoryChange {
  scope:'story'|'creative'|'scene'|'shot';
  previousIds:string[];
  nextIds:string[];
  relation:FrameStoryMapping['relation'];
  fields:FrameStoryFieldChange[];
}

export interface FrameStoryComparison {
  storyId:string;
  previousStoryId:string;
  changes:FrameStoryChange[];
}

export interface FrameStoryWorkspace {
  currentScriptSignature:string;
  stories:FrameStoryVersion[];
  selectedStoryId?:string;
  currentStatus:'complete'|'awaiting-breakdown';
  comparisons:FrameStoryComparison[];
}

export interface FrameStoryCaptureInput {projectId:string;expectedScriptSignature:string;}
export interface FrameStoryMappingInput {
  projectId:string;
  storyId:string;
  expectedMappingRevision:number;
  mappings:FrameStoryMapping[];
}
export interface FrameProgramSelectionInput {
  projectId:string;
  programId:string;
  /** Pass null to require that no scheme has been adopted. */
  expectedProgramId?:string|null;
  expectedRoute?:FrameProductionRoute;
  expectedStorySignature?:string;
}
