import type {ProductionProject,ProductionTask} from '../../../shared/production-types';
import {framePrevisBindingCurrent,framePrevisSourceSignature,framePrevisTaskSourceCurrent} from './previs-state';
import {frameProgramCurrent,frameProgramDependencySignature,frameProgramInputSignature,frameVideoTaskMatches,frozenFrameVideoSignature,frameSegmentSignature,frameHistoricalAdoptionSignature,frameSegmentVideo,frameScriptSignature,frameHash} from './state';
import {frameAssetAdoptedRevision} from '../../../shared/frame-asset-state';
import {projectSkillBinding} from '../skill-context';
import {recordedProgramCameraMatches} from './program-camera';
import {programCameraConstraints} from '../../../shared/frame-camera-constraints';
import {previsRenderRestorable,savedPrevisRouteBinding,type PrevisRestoreFiles} from './previs-restore';
import {promptHash} from '../prompt-compilation';
import {frameProgramSourceProject,frameStoryFingerprint,frameStoryProject,frameStoryValid} from './story-source';
import type {FrameStoryVersion} from '../../../shared/frame-story';
import type {FrameVideoSegment} from '../../../shared/frame-types';
import {resolveFrameSegmentReference} from './reference-bindings';
import {restoreFrameScriptReferenceId} from '../../../shared/frame-references';

/** A copied render is reusable only if its original dependencies and copied evidence still match. */
export function rebasePrevisTaskRestore(original:ProductionProject,restored:ProductionProject,task:Record<string,any>,files:Map<string,string>,originalTask:Record<string,any>=task,evidence:PrevisRestoreFiles={}):boolean {
  const oldProgram=original.frame?.programs.find(row=>row.id===originalTask.programId),program=restored.frame?.programs.find(row=>row.id===task.programId);
  const oldSegment=oldProgram?.segments.find(row=>row.id===originalTask.segmentId),segment=program?.segments.find(row=>row.id===task.segmentId);
  const source=originalTask.request?.context?.source;
  const sourceMatches=source&&source.episode_id===original.id&&source.project_id===(original.parentProjectId||original.id)&&source.program_id===oldProgram?.id&&source.program_revision===oldProgram?.revision&&source.input_signature===oldProgram?.inputSignature&&Array.isArray(source.segment_ids)&&source.segment_ids.length===1&&source.segment_ids[0]===originalTask.segmentId;
  const images=Array.isArray(task.images)?task.images:undefined;
  const imageRevision=(project:ProductionProject,segment:FrameVideoSegment,id:string)=>{
    const selected=resolveFrameSegmentReference(project,segment,id);
    if(selected?.binding?.creativeReference)return selected.revision.id;
    const asset=project.assets.find(row=>row.id===id);
    return asset&&frameAssetAdoptedRevision(asset)?.id;
  };
  const imagesMatch=images&&images.length===oldSegment?.referenceAssetIds.length&&images.every((image:any,index:number)=>{
    const previous=originalTask.images?.[index];
    return !!previous&&!!oldSegment&&!!segment&&previous.id===oldSegment.referenceAssetIds[index]&&image.id===segment.referenceAssetIds[index]&&
      !!previous.revisionId&&imageRevision(original,oldSegment,previous.id)===previous.revisionId&&!!image.revisionId&&imageRevision(restored,segment,image.id)===image.revisionId&&
      files.get(image.path)===image.hash&&files.get(image.sourcePath)===image.sourceHash;
  });
  const rendered=task.rendered;
  const planMatches=!originalTask.plan||frameHash(originalTask.plan.source)===frameHash(source);
  let current=!!oldProgram&&!!program&&!!oldSegment&&!!segment&&frameProgramCurrent(original,oldProgram)&&frameProgramCurrent(restored,program)&&framePrevisTaskSourceCurrent(original,oldProgram,oldSegment,originalTask.id,originalTask.sourceSignature,originalTask.request?.context?.segments?.[0]);
  // A completed render was created against its planning revision, then adopted in a later one.
  // Only the exact reviewed binding can vouch for that older source after a settings change.
  if(!current&&oldProgram&&program&&oldSegment&&segment&&originalTask.status==='completed'&&rendered&&originalTask.plan){
    const adopted=original.frame?.programs.find(row=>row.id===originalTask.adoptedProgramId);
    const copied=restored.frame?.programs.find(row=>row.id===task.adoptedProgramId);
    const binding=adopted?.segments.find(row=>row.id===originalTask.segmentId);
    const imported=copied?.segments.find(row=>row.id===task.segmentId);
    current=!!adopted?.cameraSettingsReview&&!!copied&&!!binding?.previs&&!!imported?.previs
      && binding.previs.taskId===originalTask.id&&imported.previs.taskId===task.id
      && binding.previs.videoHash===rendered.videoHash&&imported.previs.videoHash===rendered.videoHash
      && frameProgramCurrent(original,adopted)&&frameProgramCurrent(restored,copied)
      && recordedProgramCameraMatches(adopted,programCameraConstraints(original,adopted.notes))
      && framePrevisTaskSourceCurrent(original,adopted,binding,originalTask.id,originalTask.sourceSignature,originalTask.request?.context?.segments?.[0])
      && framePrevisBindingCurrent(restored,copied,imported)
      && oldProgram.dependencySignature===adopted.cameraSettingsReview.originalSignature
      && frameProgramDependencySignature(original,oldProgram)===frameProgramDependencySignature(original,adopted)
      && framePrevisSourceSignature(original,oldProgram,oldSegment)===framePrevisSourceSignature(original,adopted,binding)
      && framePrevisSourceSignature(restored,program,segment)===framePrevisSourceSignature(restored,copied,imported);
  }
  const compatible=current&&oldProgram&&program&&segment&&sourceMatches&&imagesMatch&&previsRenderRestorable(task,files,evidence)&&planMatches;
  if(!compatible){
    const warning='恢复的白模保留为历史：原来源、素材或产物不完整或已变化，请按当前内容制作新版。';
    task.warnings=[...new Set([...(Array.isArray(task.warnings)?task.warnings:[]),warning])];task.error=warning;return false;
  }
  if(task.revisionBaseline && evidence.baselinePath)task.revisionBaseline.filePath=evidence.baselinePath;
  task.sourceSignature=framePrevisSourceSignature(restored,program,segment);
  const nextSource={...task.request.context.source,project_id:restored.parentProjectId||restored.id,episode_id:restored.id,program_id:program.id,program_revision:program.revision,program_content_hash:frameHash(program.segments),input_signature:program.inputSignature,style_binding_hash:promptHash(projectSkillBinding(frameProgramSourceProject(restored,program)))};
  task.request.context.source=nextSource;
  if(task.plan)task.plan.source=structuredClone(nextSource);
  task.warnings=[...new Set([...(Array.isArray(task.warnings)?task.warnings:[]),'已核对备份来源和实际文件并迁移到本项目；恢复不会自动继续制作或提交视频。'])];
  return true;
}

/** Rebase only provenance that matched before the move; stale histories remain stale. */
export function rebaseFrameRestore(original:ProductionProject,restored:ProductionProject,originalTasks:ProductionTask[],tasks:ProductionTask[],taskIds:Map<string,string>,options:{objectIds?:Map<string,string>;fileHashes?:Map<string,string>}={}):void {
  if(!original.frame||!restored.frame)return;
  const episodeIds=new Map([[original.id,restored.id]]);
  const mapped=(id:string)=>restoreFrameScriptReferenceId(id,episodeIds,options.objectIds)||options.objectIds?.get(id)||id;
  const mappedTask=(id:string|undefined)=>id?(taskIds.get(id)||(tasks.some(task=>task.id===id)?id:undefined)):undefined;
  const originalBasis=original.frame.completedReferenceBasis,restoredBasis=restored.frame.completedReferenceBasis;
  if(originalBasis?.version===1&&originalBasis.projectId===original.id&&restoredBasis?.version===1){
    restoredBasis.projectId=restored.id;
    restoredBasis.assets=Object.fromEntries(Object.entries(restoredBasis.assets).map(([assetId,basis])=>[mapped(assetId),{...basis,revisionId:mapped(basis.revisionId),
      ...(basis.settings?{settings:{...basis.settings,...(basis.settings.assetRevisionIds?{assetRevisionIds:Object.fromEntries(Object.entries(basis.settings.assetRevisionIds).map(([id,revisionId])=>[mapped(id),mapped(revisionId)]))}:{})}}:{}),
    }]));
  }else delete restored.frame.completedReferenceBasis;
  const rebaseStory=(previous:FrameStoryVersion|undefined,story:FrameStoryVersion|undefined)=>{
    if(!story||!frameStoryValid(previous,original.id))return;
    story.projectId=restored.id;
    story.scriptSignature=frameScriptSignature(frameStoryProject(restored,story));
    story.fingerprint=frameStoryFingerprint(story);
  };
  for(const story of restored.frame.storyVersions||[])rebaseStory(original.frame.storyVersions?.find(item=>mapped(item.id)===story.id),story);
  for(const program of restored.frame.programs){
    const previous=original.frame.programs.find(item=>mapped(item.id)===program.id);
    rebaseStory(previous?.storySnapshot,program.storySnapshot);
  }
  delete restored.frame.promptTaskId;
  delete restored.frame.automation;
  {const legacy=restored.frame as unknown as Record<string,unknown>;delete legacy.confirmations;delete legacy.automaticChecks;delete legacy.segmentChecks;delete legacy.breakdownScriptSignature;}
  for(const settings of Object.values(restored.frame.assetReferences||{})){
    const legacy=settings as unknown as Record<string,unknown>;
    delete legacy.referenceBindingReviewSignature;
    delete legacy.referenceIdentityNotes;
  }
  const fileRetained=(filename:string|undefined,hash?:string)=>!!filename&&(!options.fileHashes||options.fileHashes.has(filename)&&(!hash||options.fileHashes.get(filename)===hash));
  const referencesRetained=(before:Pick<FrameVideoSegment,'referenceAssetIds'|'referenceBindings'>,after:Pick<FrameVideoSegment,'referenceAssetIds'|'referenceBindings'>)=>{
    if(frameHash(before.referenceAssetIds.map(mapped))!==frameHash(after.referenceAssetIds))return false;
    const checked=new Set<string>();
    const inspect=(id:string,root:boolean):boolean=>{
      if(checked.has(id))return true;
      checked.add(id);
      if(root&&before.referenceBindings!==undefined){
        const first=resolveFrameSegmentReference(original,before as FrameVideoSegment,id);
        const next=resolveFrameSegmentReference(restored,after as FrameVideoSegment,mapped(id));
        return !!first?.binding&&!!next?.binding&&next.revision.id===mapped(first.revision.id)&&next.binding.imageHash===first.binding.imageHash&&fileRetained(next.revision.imagePath,next.binding.imageHash);
      }
      const beforeAsset=original.assets.find(item=>item.id===id),afterAsset=restored.assets.find(item=>item.id===mapped(id));
      if(!beforeAsset||!afterAsset)return false;
      for(const field of ['adoptedRevisionId','referenceRevisionId'] as const){
        const revisionId=beforeAsset[field];
        if(!revisionId)continue;
        if(afterAsset[field]!==mapped(revisionId)||!fileRetained(afterAsset.revisions.find(item=>item.id===mapped(revisionId))?.imagePath))return false;
      }
      return [...(beforeAsset.parentAssetId?[beforeAsset.parentAssetId]:[]),...(original.frame?.assetReferences?.[id]?.assetIds||[])].every(dependency=>inspect(dependency,false));
    };
    return before.referenceAssetIds.every(id=>inspect(id,true));
  };
  for(const program of restored.frame.programs){
    const review=program.constraintReview as unknown as Record<string,unknown>|undefined;
    if(review)delete review.humanReviewedStages;
    const old=original.frame.programs.find(item=>mapped(item.id)===program.id);
    for(const segment of program.segments){
      segment.adoptedTaskId=mappedTask(segment.adoptedTaskId);
      segment.continuityTaskId=mappedTask(segment.continuityTaskId);
      if(segment.continuityFrames){
        segment.continuityFrames=Object.fromEntries(Object.entries(segment.continuityFrames).flatMap(([sourceId,frame])=>{
          const restoredId=mappedTask(sourceId);
          return restoredId&&fileRetained(frame.path,frame.imageHash)?[[restoredId,frame]]:[];
        }));
      }
    }
    if(old&&frameProgramCurrent(original,old)&&referencesRetained({referenceAssetIds:old.planningReferenceAssetIds||[],referenceBindings:old.planningReferenceBindings},{referenceAssetIds:program.planningReferenceAssetIds||[],referenceBindings:program.planningReferenceBindings})&&old.segments.every(segment=>{
      const copied=program.segments.find(row=>row.id===mapped(segment.id));
      return copied&&referencesRetained(segment,copied);
    })){
      program.inputSignature=frameProgramInputSignature(restored);
      if(old.dependencySignature)program.dependencySignature=frameProgramDependencySignature(restored,program);
    }
    if(old)for(const segment of program.segments){
      const previous=old.segments.find(row=>mapped(row.id)===segment.id);
      if(segment.previs&&previous&&referencesRetained(previous,segment)&&fileRetained(segment.previs.videoPath,segment.previs.videoHash)&&framePrevisBindingCurrent(original,old,previous)){
        segment.previs.sourceSignature=framePrevisSourceSignature(restored,program,segment);
        const saved=savedPrevisRouteBinding(segment);
        if(saved && saved.taskId===segment.previs.taskId && saved.videoHash===segment.previs.videoHash
          && saved.sourceSignature===previous.previs?.sourceSignature)saved.sourceSignature=segment.previs.sourceSignature;
      }
    }
  }
  for(const oldTask of originalTasks){
    if(oldTask.targetType!=='segment'||!oldTask.frame)continue;
    const task=tasks.find(item=>item.id===taskIds.get(oldTask.id));if(!task?.frame)continue;
    task.frame.previousTaskId=mappedTask(oldTask.frame.previousTaskId);
    if(oldTask.frame.importSourceTaskId)task.frame.importSourceTaskId=mappedTask(oldTask.frame.importSourceTaskId);
    if(oldTask.frame.previousSegmentId)task.frame.previousSegmentId=mapped(oldTask.frame.previousSegmentId);
    if (task.frame.revision && oldTask.frame.revision) {
      const sourceId = mappedTask(oldTask.frame.revision.sourceTaskId);
      if (sourceId) task.frame.revision.sourceTaskId = sourceId;
    }
    if(oldTask.frame.revision||oldTask.status!=='completed'||task.status!=='completed'||!fileRetained(task.filePath,oldTask.mediaValidation?.hash))continue;
    for(const oldProgram of original.frame.programs){
      const oldSegment=oldProgram.segments.find(item=>item.id===oldTask.targetId);
      if(!oldSegment||!frameVideoTaskMatches(original,oldProgram,oldSegment,oldTask))continue;
      if(oldSegment.adoptedTaskId===oldTask.id&&!frameSegmentVideo({...original,frame:{...original.frame,selectedProgramId:oldProgram.id}},oldSegment,originalTasks))continue;
      const program=restored.frame.programs.find(item=>item.id===mapped(oldProgram.id)),segment=program?.segments.find(item=>item.id===mapped(oldSegment.id));
      if(program&&segment&&referencesRetained(oldSegment,segment)){
        const wasFrozen=oldTask.frame.inputSignature===frozenFrameVideoSignature(original,oldProgram,oldSegment,oldTask.frame);
        const signature=wasFrozen?frozenFrameVideoSignature(restored,program,segment,task.frame):frameSegmentSignature(restored,program,segment);
        if(signature){task.frame.inputSignature=signature;break;}
      }
    }
  }
  for(const oldProgram of original.frame.programs){
    const program=restored.frame.programs.find(item=>item.id===mapped(oldProgram.id));
    if(!program)continue;
    const originalSelection={...original,frame:{...original.frame,selectedProgramId:oldProgram.id}};
    const restoredSelection={...restored,frame:{...restored.frame,selectedProgramId:program.id}};
    for(const oldSegment of oldProgram.segments){
      const segment=program.segments.find(item=>item.id===mapped(oldSegment.id)),history=oldSegment.adoptedHistorical;
      if(!segment||!history)continue;
      delete segment.adoptedHistorical;
      if(!referencesRetained(oldSegment,segment))continue;
      const before=frameSegmentVideo(originalSelection,oldSegment,originalTasks);
      const after=tasks.find(item=>item.id===segment.adoptedTaskId);
      const source=restored.frame.programs.find(item=>item.id===mapped(history.sourceProgramId));
      if(!before?.frame||!after?.frame||!source||after.status!=='completed'||!fileRetained(after.filePath,before.mediaValidation?.hash)||before.frame.inputSignature!==history.taskInputSignature||mappedTask(before.id)!==after.id||before.mediaValidation?.hash!==after.mediaValidation?.hash)continue;
      segment.adoptedHistorical={...history,taskInputSignature:after.frame.inputSignature,currentSignature:frameSegmentSignature(restoredSelection,program,segment),scopedSignature:frameHistoricalAdoptionSignature(restoredSelection,program,segment),sourceProgramId:source.id};
      if(!frameSegmentVideo(restoredSelection,segment,tasks))delete segment.adoptedHistorical;
    }
  }
  delete restored.lastExportTaskId;
}
