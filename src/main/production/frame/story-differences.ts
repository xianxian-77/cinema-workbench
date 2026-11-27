import type {FrameStoryComparison,FrameStoryFieldChange,FrameStoryVersion} from '../../../shared/frame-story';
import {frameHash} from './hash';

function fieldChanges(before:unknown,after:unknown,path:string[]=[]):FrameStoryFieldChange[] {
  if(frameHash({value:before})===frameHash({value:after}))return [];
  if(before&&after&&typeof before==='object'&&typeof after==='object'&&!Array.isArray(before)&&!Array.isArray(after)){
    const previous=before as Record<string,unknown>,next=after as Record<string,unknown>;
    return [...new Set([...Object.keys(previous),...Object.keys(next)])].sort().flatMap(key=>fieldChanges(previous[key],next[key],[...path,key]));
  }
  return [{path,...(before===undefined?{}:{beforeJson:JSON.stringify(before)}),...(after===undefined?{}:{afterJson:JSON.stringify(after)})}];
}

export function compareFrameStories(previous:FrameStoryVersion,next:FrameStoryVersion):FrameStoryComparison {
  const changes:FrameStoryComparison['changes']=[];
  for(const [scope,before,after] of [['story',{scriptText:previous.scriptText},{scriptText:next.scriptText}],['creative',previous.creative,next.creative]] as const){
    const fields=fieldChanges(before,after);
    if(fields.length)changes.push({scope,previousIds:[previous.id],nextIds:[next.id],relation:'modified',fields});
  }
  for(const mapping of next.mappings){
    const previousItems=mapping.scope==='shot'?previous.shots:previous.breakdown?.scenes||[];
    const nextItems=mapping.scope==='shot'?next.shots:next.breakdown?.scenes||[];
    const before=mapping.previousIds.map(id=>previousItems.find(item=>item.id===id));
    const after=mapping.nextIds.map(id=>nextItems.find(item=>item.id===id));
    const fields=fieldChanges(before.length===1?before[0]:before,after.length===1?after[0]:after);
    if(fields.length||mapping.relation!=='unchanged')changes.push({scope:mapping.scope,previousIds:[...mapping.previousIds],nextIds:[...mapping.nextIds],relation:mapping.relation,fields});
  }
  return {storyId:next.id,previousStoryId:previous.id,changes};
}
