import type {ProductionProject} from '../../../shared/production-types';
import type {FrameVideoProgram,FrameVideoSegment} from '../../../shared/frame-types';
import type {FrameStoryAlignment,FrameStoryVersion} from '../../../shared/frame-story';
import {frameHash} from './hash';
import {frameCreativeReferenceSnapshots,frameProjectCreativeReferences} from '../../../shared/frame-references';

export function frameStoryFingerprint(story:Pick<FrameStoryVersion,'projectId'|'breakdownCandidateId'|'scriptText'|'scriptSignature'|'sourceUnits'|'shots'|'breakdown'|'creative'>):string {
  return frameHash(['frame-story-v3',story.projectId,story.breakdownCandidateId,story.scriptText,story.scriptSignature,story.sourceUnits,story.shots,story.breakdown,story.creative]);
}

export function frameStoryValid(story:FrameStoryVersion|undefined,projectId:string):story is FrameStoryVersion {
  if(!story||story.version!==1||story.projectId!==projectId)return false;
  if(story.fingerprint===frameStoryFingerprint(story))return true;
  // Validate historical bytes without changing the fingerprint used by saved plans.
  const legacy=story as FrameStoryVersion&{scriptCandidateId?:string;scriptReviewed?:boolean;breakdownReviewed?:boolean};
  const fields=[story.projectId,legacy.scriptCandidateId,story.breakdownCandidateId,story.scriptText,story.scriptSignature,story.sourceUnits,story.shots,story.breakdown,story.creative];
  return story.fingerprint===frameHash(['frame-story-v2',...fields])||story.fingerprint===frameHash(['frame-story-v1',...fields,legacy.scriptReviewed,legacy.breakdownReviewed]);
}

export function frameStoryProject(project:ProductionProject,story:FrameStoryVersion):ProductionProject {
  const references={assets:project.assets,frame:{creativeReferences:story.creative.creativeReferences,assetReferences:project.frame?.assetReferences}};
  const scriptReferenceBasis=story.creative.scriptReferenceBasis
    ??frameCreativeReferenceSnapshots(references,frameProjectCreativeReferences(references).map(reference=>reference.id));
  const currentBasis=project.frame?.completedReferenceBasis;
  return {...project,...structuredClone(story.creative),skillId:story.creative.skillId,skillName:story.creative.skillName,skillVersion:story.creative.skillVersion,
    skillHash:story.creative.skillHash,skillSnapshotPath:story.creative.skillSnapshotPath,skillBindings:structuredClone(story.creative.skillBindings),
    aspectRatio:story.creative.aspectRatio,formatVersionId:story.creative.formatVersionId,canvasSize:structuredClone(story.creative.canvasSize),
    projectFramework:structuredClone(story.creative.projectFramework),script:story.scriptText,shots:structuredClone(story.shots),frame:project.frame?{...project.frame,
    selectedBreakdownId:story.breakdownCandidateId,
    completedReferenceBasis:{version:1,projectId:project.id,scriptReferences:structuredClone(scriptReferenceBasis),assets:currentBasis?.version===1&&currentBasis.projectId===project.id?currentBasis.assets:{}},
    creativeReferences:structuredClone(story.creative.creativeReferences),creativeSettings:structuredClone(story.creative.creativeSettings),
    scriptSettings:structuredClone(story.creative.scriptSettings),scriptNotes:story.creative.scriptNotes}:undefined};
}

export function frameProgramSourceProject(project:ProductionProject,program:FrameVideoProgram):ProductionProject {
  if(frameStoryValid(program.storySnapshot,project.id))return frameStoryProject(project,program.storySnapshot);
  return program.scriptText?{...project,script:program.scriptText}:project;
}

export function frameProgramStoryAlignment(project:ProductionProject,program:FrameVideoProgram,segment?:FrameVideoSegment):FrameStoryAlignment {
  const story=program.storySnapshot,latest=project.frame?.storyVersions?.find(item=>item.id===project.frame?.selectedStoryId);
  if(!frameStoryValid(story,project.id))return {status:'legacy',detail:'历史方案尚未固定完整故事，请核对来源后绑定'};
  const base={sourceStoryId:story.id,...(latest?{latestStoryId:latest.id}:{})};
  if(story.scriptText===project.script&&frameHash(story.shots)===frameHash(project.shots))return {...base,status:'aligned',detail:'方案来源与当前故事一致'};
  if(!latest||latest.scriptText!==project.script)return {...base,status:'different',detail:'当前剧本已变化或分场待更新；本方案继续使用自己的故事版本'};
  if(segment){
    const relations=latest.basedOnStoryId===story.id?latest.mappings.filter(mapping=>mapping.scope==='shot'&&mapping.previousIds.some(id=>segment.sourceShotIds.includes(id))):[];
    if(relations.length&&segment.sourceShotIds.every(id=>relations.some(mapping=>mapping.previousIds.includes(id)&&mapping.relation==='removed')))return {...base,status:'removed',detail:'最新故事已不再使用本段来源，历史方案及素材保留'};
    if(!segment.sourceShotIds.every(id=>relations.some(mapping=>mapping.previousIds.includes(id)&&mapping.relation!=='unresolved'&&mapping.confirmedAt)))return {...base,status:'unmapped',detail:'本段与最新故事尚未建立明确对应；不影响按原故事制作'};
  }
  return {...base,status:'different',detail:'方案固定于历史故事；查看差异后可按新稿更新'};
}
