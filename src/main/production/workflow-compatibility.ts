import {withoutProjectScaleLock} from '../../shared/project-framework';
import {projectAspectRatio} from '../../shared/project-format';
import {automationPolicy} from './draft-core';
import {stripPromptNegative} from './asset-method';
import type {ProductionProject, ProductionStage, ProductionTask, ProductionVersionSnapshot} from '../../shared/production-types';
import type {FrameProjectState} from '../../shared/frame-types';
import {migrateFrameAssetLibrary} from './frame/asset-library';
import {frameTimelineSignature, isFrameTimelineSignature} from './timeline-validation';

export function invalidateWorkflowAfter(project: ProductionProject, from: ProductionStage): void {
  if (project.frame && (project.openFilm || from !== 'edit')) return;
  delete project.lastExportTaskId;
  delete project.draftExportTaskId;
}

function normalizeFrameCompatibility(frame: FrameProjectState): void {
  const legacy=frame as unknown as Record<string,unknown>;
  delete legacy.confirmations;delete legacy.automaticChecks;delete legacy.segmentChecks;delete legacy.breakdownScriptSignature;
  delete legacy.scriptCandidates;delete legacy.selectedScriptId;delete legacy.breakdownRecovery;delete legacy.breakdownAdoption;
  for(const settings of Object.values(frame.assetReferences||{})){
    const reference=settings as unknown as Record<string,unknown>;
    delete reference.referenceBindingReviewSignature;
    delete reference.referenceIdentityNotes;
  }
  for(const program of frame.programs){
    const review=program.constraintReview as unknown as Record<string,unknown>|undefined;
    if(review){delete review.humanReviewedStages;review.status='advisory';for(const check of Array.isArray(review.checks)?review.checks:[])if(check&&typeof check==='object'&&check.status==='pending_human')check.status='unresolved';}
  }
}

export function restoreWorkflowCompatibility(project: ProductionProject, target: ProductionVersionSnapshot, exportTask: ProductionTask | undefined): void {
  const exportValid = !target.openFilm && Boolean(exportTask?.kind === 'export' && exportTask.status === 'completed' && exportTask.filePath && exportTask.exportSignature && (
    exportTask.exportSignature === target.timelineSignature || target.frame && isFrameTimelineSignature(exportTask.exportSignature) && exportTask.exportSignature === frameTimelineSignature(target)
  ));
  project.lastExportTaskId = exportValid ? target.lastExportTaskId : undefined;
  delete project.draftTimeline;
  delete project.draftExportTaskId;
  delete project.draftCheckpoints;
  delete project.draftReadyStages;
  project.frame = structuredClone(target.frame);
  if (!project.frame) return;
  delete project.frame.promptTaskId;
  delete project.frame.automation;
  normalizeFrameCompatibility(project.frame);
}

export function normalizeProductionProject(stored: ProductionProject): ProductionProject {
    const normalized:ProductionProject={
      ...stored,
      aspectRatio: projectAspectRatio(stored),
      automationPolicy: automationPolicy(stored.automationPolicy),
      references: stored.references || [],
      referenceFrames: stored.referenceFrames || [],
      analysisCards: stored.analysisCards || [],
      promptRevisions: stored.promptRevisions || [],
      samplingBatches: stored.samplingBatches || [],
      versionSnapshots: stored.versionSnapshots || [],
      scriptRevisions: stored.scriptRevisions || [],
      assets: (stored.assets || []).map((asset) => {
        const {frameLayout,...assetWithoutLayout}=asset;
        const normalizedLayout=frameLayout==='single'||frameLayout==='workboard'
          ? frameLayout
          : asset.kind==='scene'||asset.purpose==='atmosphere'
            ? 'single' as const
            : asset.kind==='character'
              ? undefined
              : 'workboard' as const;
        const prompt=withoutProjectScaleLock(stripPromptNegative(asset.prompt || ""));
        return {
          ...assetWithoutLayout,
          ...(normalizedLayout?{frameLayout:normalizedLayout}:{}),
          prompt,
          revisions: (asset.revisions || []).map((revision) => {
            const current={...revision};
            delete (current as typeof current&{historicalAcceptance?:unknown}).historicalAcceptance;
            return {
              ...current,
              prompt: stripPromptNegative(revision.prompt || ""),
            };
          }),
        };
      }),
      shots: (stored.shots || []).map((shot) => {
        const normalized={...shot,id:shot.id,order:shot.order,title:shot.title,scriptSegment:shot.scriptSegment,duration:shot.duration,prompt:shot.prompt,
          assetIds:shot.assetIds||[],stale:shot.stale,videoPath:shot.videoPath,adoptedTaskId:shot.adoptedTaskId,sourceFrameIds:shot.sourceFrameIds||[],reviewState:shot.reviewState||"pending"};
        return normalized;
      }),
      timeline: stored.timeline || [],
    };
    if(normalized.frame){
      normalized.scriptRevisions=[];
      normalizeFrameCompatibility(normalized.frame);
    }
    migrateFrameAssetLibrary(normalized);
    return normalized;
}
