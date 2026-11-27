import type {ProductionProject} from '../../../shared/production-types';
import {frameHash} from './hash';
import type {FrameVideoProgram} from '../../../shared/frame-types';
import {frameProgramCurrent} from './state';
import {frameScriptDependencySource,frameStoryShotInputs} from './dependencies';
import {framePlanningSourceText,frameProductionContext} from './production-context';

export function frameProgramInputSemanticSignature(project:ProductionProject,assetIds:string[]):string {
  const context=frameProductionContext(project),ids=new Set(assetIds);
  return frameHash(['frame-program-semantic-input-v1',frameScriptDependencySource({...project,script:framePlanningSourceText(project)}),project.frame?.selectedBreakdownId,project.frame?.selectedStoryId,
    {...context,asset_story_review:context.asset_story_review.filter(item=>ids.has(item.asset_id))},
    assetIds.map(id=>{const asset=project.assets.find(item=>item.id===id);return asset?[id,asset.kind,asset.name,asset.description,asset.prompt,asset.purpose,asset.parentAssetId,
      asset.library?.role,asset.library?.subjectId,asset.library?.traits,asset.library?.mergedIntoId,asset.breakdownDescriptionReview,project.frame?.assetReferences?.[id]?.notes]:[id,null];})]);
}

// Planning uses the adopted breakdown, while a change to the screenplay or timing must end automatic recovery.
export function framePlanningStorySignature(project:ProductionProject):string {
  const frame=project.frame, breakdown=frame?.breakdownCandidates?.find(item=>item.id===frame.selectedBreakdownId);
  return frameHash(['scheme-story-v1', project.script, frame?.selectedBreakdownId, breakdown?.sourceText, breakdown?.stageSheet,
    frame?.scriptSettings, frameStoryShotInputs(project)]);
}

export function frameProgramMatchesPlanningStory(project:ProductionProject,program:FrameVideoProgram,current:string):boolean {
  if(program.planningStorySignature)return program.planningStorySignature===current;
  if(program.scriptText!==framePlanningSourceText(project)||program.scriptText!==project.script)return false;
  const story=program.storySnapshot;
  if(story)return story.breakdownCandidateId===project.frame?.selectedBreakdownId&&frameHash(story.shots)===frameHash(project.shots);
  return frameProgramCurrent(project,program);
}
