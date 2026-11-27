import type {ProductionProject} from '../../../shared/production-types';
import type {FrameVideoProgram,FrameVideoSegment} from '../../../shared/frame-types';
import {projectSkillBinding} from '../skill-context';
import {promptHash} from '../prompt-compilation';
import {frameAssetAdoptedRevision} from '../../../shared/frame-asset-state';
import {frameHash} from './hash';
import {projectFormat} from '../../../shared/project-format';
import {framePreviousSegment,frameSegmentDependencySource} from './dependencies';
import {projectCameraConstraints} from '../../../shared/frame-camera-constraints';
import {resolveFrameSegmentReference} from './reference-bindings';
import {frameProgramSourceProject} from './story-source';
import {currentFrameVideoPromptDocument} from '../../../shared/frame-video-prompt-document';
export function framePrevisFormat(project:ProductionProject) {
  const {width,height,aspectRatio:standardRatio}=projectFormat(project);
  let divisor=width,remainder=height;
  while(remainder){[divisor,remainder]=[remainder,divisor%remainder];}
  const x=width/divisor,y=height/divisor;
  const scale=Math.min(1,1280/Math.max(width,height),720/Math.min(width,height));
  // Prefer an exact aspect ratio when an even-sized multiple fits the preview budget.
  const evenMultiple=2*Math.floor(divisor*scale/2+1e-9);
  const resolution=evenMultiple?{width:x*evenMultiple,height:y*evenMultiple}:
    {width:2*Math.round(width*scale/2),height:2*Math.round(height*scale/2)};
  return {aspectRatio:`${x}:${y}`,standardRatio,resolution};
}
export function framePrevisSourcePrompt(segment:FrameVideoSegment):string {
  return segment.previs?.promptHash===promptHash(segment.prompt)?segment.previs.originalPrompt:segment.prompt;
}

export function framePrevisSourcePromptDocument(segment:FrameVideoSegment) {
  const binding=segment.previs;
  if(binding&&binding.promptHash===promptHash(segment.prompt)){
    return currentFrameVideoPromptDocument({prompt:binding.originalPrompt,promptDocument:binding.originalPromptDocument});
  }
  return currentFrameVideoPromptDocument(segment);
}

function segmentStorySource(segment:FrameVideoSegment) {
  return {title:segment.title,startState:segment.startState,endState:segment.endState,
    continuity:segment.continuityMode||'previous',ranges:segment.sourceRanges,origins:segment.sourceOrigins,
    absolute:segment.sourceAbsoluteRanges,coordinates:segment.sourceCoordinateSystem,...(segment.sourceDialogue?{dialogue:segment.sourceDialogue}:{})};
}

function previsSourceFields(project:ProductionProject,program:FrameVideoProgram,segment:FrameVideoSegment,legacy=false) {
  project=frameProgramSourceProject(project,program);
  const previous=framePreviousSegment(program,segment);
  const {aspectRatio,standardRatio}=framePrevisFormat(project);
  const camera=projectCameraConstraints(project);
  return {script:project.script,programScript:program.scriptText,input:legacy&&!program.dependencySignature?program.inputSignature:frameSegmentDependencySource(project,segment,program),
    ...(aspectRatio!==standardRatio?{previsAspectRatio:aspectRatio}:{}),
    ...(Object.keys(camera).length?{camera}:{}),
    previous:previous?{id:previous.id,prompt:previous.prompt,plan:previous.executionPlan,previs:previous.previs?.videoHash}:null,
    style:projectSkillBinding(project),shots:legacy&&segment.referenceBindings===undefined?project.shots:segment.sourceShotIds.map(id=>project.shots.find(shot=>shot.id===id)||null),notes:program.notes,
    segment:{id:segment.id,duration:segment.duration,sourceShotIds:segment.sourceShotIds,sourceUnitIds:segment.sourceUnitIds,
      prompt:framePrevisSourcePrompt(segment),plan:segment.executionPlan},
    references:segment.referenceAssetIds.map(id=>{
      if(segment.referenceBindings!==undefined){
        const selected=resolveFrameSegmentReference(project,segment,id),binding=selected?.binding;
        return [id,binding?.revisionId,binding?.description,binding?.prompt,binding?.imagePath,binding?.imageHash,!!selected];
      }
      const asset=project.assets.find(row=>row.id===id),revision=asset?frameAssetAdoptedRevision(asset):undefined;
      return [id,revision?.id,asset?.description,asset?.prompt,revision?.imagePath,project.frame?.assetReferences?.[id]];
    })};
}
/** Adopting an unchanged sibling does not change the source of this render. */
export function framePrevisSourceSignature(project:ProductionProject,program:FrameVideoProgram,segment:FrameVideoSegment):string {
  const previous=framePreviousSegment(program,segment);
  return 'v3:'+frameHash([previsSourceFields(project,program,segment),segmentStorySource(segment),previous?.endState]);
}

export function framePrevisTaskSourceCurrent(project:ProductionProject,program:FrameVideoProgram,segment:FrameVideoSegment,taskId:string,sourceSignature:string,frozenSegment?:FrameVideoSegment):boolean {
  const current=framePrevisSourceSignature(project,program,segment);
  const matches=(signature:string)=>{
    if(signature===current)return true;
    const legacy=previsSourceFields(project,program,segment,true);
    if(signature==='v2:'+frameHash([legacy,segmentStorySource(segment),framePreviousSegment(program,segment)?.endState]))return true;
    if(!/^[a-f0-9]{64}$/.test(signature)||signature!==frameHash(legacy))return false;
    // Old hashes omitted the segment’s excerpt and continuity states. Prove them from the
    // recorded request, or the earliest adopted revision when evaluating a project without its task store.
    const earliest=project.frame?.programs.filter(row=>row.segments.some(item=>item.id===segment.id&&item.previs?.taskId===taskId))
      .sort((a,b)=>a.revision-b.revision)[0];
    const recorded=earliest?.segments.find(item=>item.id===segment.id);
    const original=frozenSegment||recorded;
    if(!original||frameHash(segmentStorySource(original))!==frameHash(segmentStorySource(segment)))return false;
    if(earliest&&recorded)return framePreviousSegment(earliest,recorded)?.endState===framePreviousSegment(program,segment)?.endState;
    return true;
  };
  if(matches(sourceSignature))return true;
  const binding=segment.previs;
  return binding?.taskId===taskId&&binding.sourceSignature===sourceSignature&&binding.promptHash===promptHash(segment.prompt)
    && !!program.dependencySignature&&program.cameraSettingsReview?.originalSignature===program.dependencySignature
    && program.cameraSettingsReview.previs.some(row=>row.segmentId===segment.id&&row.taskId===taskId&&row.originalSignature===sourceSignature&&matches(row.currentSignature));
}
export function framePrevisBindingCurrent(project:ProductionProject,program:FrameVideoProgram,segment:FrameVideoSegment):boolean {
  const binding=segment.previs;
  if(!binding||binding.purpose!=='motion-camera'||binding.promptHash!==promptHash(segment.prompt)||binding.duration!==segment.duration)return false;
  if(framePrevisTaskSourceCurrent(project,program,segment,binding.taskId,binding.sourceSignature))return true;
  const accepted=binding.acceptedHistorical;
  return !!accepted&&accepted.sourceSignature===binding.sourceSignature&&accepted.promptHash===binding.promptHash&&accepted.duration===segment.duration
    &&framePrevisTaskSourceCurrent(project,program,segment,binding.taskId,accepted.currentSignature);
}
