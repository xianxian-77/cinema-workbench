import type {ProductionProject} from '../../../shared/production-types';
import type {FrameBreakdownEntity} from '../../../shared/frame-types';
import type {FrameAssetRequirement,FrameAssetMatch} from '../../../shared/frame-asset-library';
import type {FrameStoryVersion} from '../../../shared/frame-story';
import {frameAssetCanonicalSubject,frameAssetConfirmedMatch} from './asset-library';
import {frameStoryValid} from './story-source';

const normalized=(value:string)=>value.trim().replace(/\s+/g,' ').toLocaleLowerCase();
const names=(entity:{name:string;aliases?:string[]})=>[entity.name,...(entity.aliases||[])].map(normalized).filter(Boolean);
const overlaps=(left:string[],right:string[])=>left.some(value=>right.includes(value));

export function inheritFrameStoryAssetMatch(project:ProductionProject,story:FrameStoryVersion,entity:FrameBreakdownEntity,requirement:FrameAssetRequirement,identity:{id:string;createdAt:string}):void {
  const library=project.assetLibrary;
  if(!library||!story.basedOnStoryId||!entity.description.trim())return;
  const field=requirement.kind==='character'?'characters':requirement.kind==='scene'?'locations':'props';
  const labels=names(entity);
  const siblings=story.breakdown?.[field]||[];
  if(siblings.filter(item=>overlaps(names(item),labels)&&normalized(item.description)===normalized(entity.description)).length!==1)return;
  const ancestry=new Set<string>();let previousId:string|undefined=story.basedOnStoryId;
  while(previousId&&!ancestry.has(previousId)){
    ancestry.add(previousId);
    const previous=project.frame?.storyVersions?.find(item=>item.id===previousId);
    if(!frameStoryValid(previous,project.id))return;
    const compatible:Array<{match:FrameAssetMatch;requirement:FrameAssetRequirement}>=[];
    let sameLabels=false;
    for(const oldEntity of previous.breakdown?.[field]||[]){
      if(!overlaps(names(oldEntity),labels))continue;
      sameLabels=true;
      if(normalized(oldEntity.description)!==normalized(entity.description))continue;
      const priorRequirement=library.requirements.find(item=>item.id===`${previous.id}:${requirement.kind}:${oldEntity.id}`&&item.evidence.projectId===project.id&&item.evidence.storyId===previous.id&&item.kind===requirement.kind&&item.evidence.sourceIds.includes(oldEntity.id));
      if(!priorRequirement||priorRequirement.status==='pending'||priorRequirement.status==='needs-review')continue;
      const match=frameAssetConfirmedMatch(library,priorRequirement.id);
      if(match)compatible.push({match,requirement:priorRequirement});
    }
    if(compatible.length!==1){if(sameLabels)return;previousId=previous.basedOnStoryId;continue;}
    const previousMatch=compatible[0].match;
    let subject;
    try{subject=frameAssetCanonicalSubject(project,previousMatch.subjectId)}catch{return;}
    if(subject.kind!==requirement.kind||subject.id!==previousMatch.subjectId)return;
    const result:FrameAssetMatch={...identity,requirementId:requirement.id,subjectId:subject.id,source:'model',inheritedFromMatchId:previousMatch.id,
      rationale:'沿用已人工确认的历史主体关系；称呼或别名唯一对应且静态资产说明一致，未按模型编号推断身份'};
    if(previousMatch.revisionId&&subject.revisions.some(item=>item.id===previousMatch.revisionId))result.revisionId=previousMatch.revisionId;
    else if(subject.adoptedRevisionId&&subject.revisions.some(item=>item.id===subject.adoptedRevisionId))result.revisionId=subject.adoptedRevisionId;
    library.matches.push(result);requirement.candidateSubjectIds=[subject.id];
    requirement.status=result.revisionId?'resolved':'missing-media';
    return;
  }
}
