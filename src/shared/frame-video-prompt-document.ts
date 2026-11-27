import {renderVideoPromptDocument} from '../../resources/frame/video-prompt-layout.mjs';
import {FRAME_PRODUCT_CAPACITY} from './frame-production';
import {structuredVideoPromptDuration,videoPromptTimeline} from './video-prompt-timing';

export {resolveFrameVideoStyleConcept,wholeSecondShotEnds} from '../../resources/frame/video-prompt-layout.mjs';

export interface FrameVideoPromptDocument {
  version:1;
  styleConcept?:string;
  sceneTitle:string;
  sceneNumber?:string;
  overview:string;
  references:string[];
  assetConsistency?:string;
  notes:string[];
  shots:{number:number;camera:string;duration:number;action:string}[];
}

export const renderFrameVideoPromptDocument=(document:FrameVideoPromptDocument):string=>renderVideoPromptDocument(document);

export function frameVideoPromptDocumentDuration(document:FrameVideoPromptDocument):number {
  return Number(document.shots.reduce((sum,shot)=>sum+Number(shot.duration.toFixed(9)),0).toFixed(9));
}

export function validateFrameVideoPromptDocument(value:unknown):value is FrameVideoPromptDocument {
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const document=value as FrameVideoPromptDocument;
  const text=(entry:unknown):entry is string=>typeof entry==='string'&&!entry.includes('\0')&&[...entry].length<=FRAME_PRODUCT_CAPACITY.promptChars;
  if(document.version!==1||!text(document.sceneTitle)||!document.sceneTitle.trim()||!text(document.overview)
    ||document.sceneNumber!==undefined&&(!text(document.sceneNumber)||!/^(?:\d+|[零〇一二三四五六七八九十百千万两]+)$/u.test(document.sceneNumber))
    ||document.styleConcept!==undefined&&!text(document.styleConcept)
    ||document.assetConsistency!==undefined&&!text(document.assetConsistency)
    ||!Array.isArray(document.references)||!document.references.every(text)
    ||!Array.isArray(document.notes)||!document.notes.every(text)
    ||!Array.isArray(document.shots)||!document.shots.length||document.shots.length>FRAME_PRODUCT_CAPACITY.narrativeItems)return false;
  if(!document.shots.every((shot,index)=>shot&&Number.isSafeInteger(shot.number)&&shot.number>0&&(!index||shot.number>document.shots[index-1].number)
    &&Number.isFinite(shot.duration)&&Number(shot.duration.toFixed(9))>0&&shot.duration<=FRAME_PRODUCT_CAPACITY.targetDurationSec
    &&text(shot.camera)&&text(shot.action)))return false;
  return frameVideoPromptDocumentDuration(document)<=FRAME_PRODUCT_CAPACITY.targetDurationSec
    &&[...renderFrameVideoPromptDocument(document)].length<=FRAME_PRODUCT_CAPACITY.promptChars;
}

export function currentFrameVideoPromptDocument(segment:{prompt:string;promptDocument?:FrameVideoPromptDocument}):FrameVideoPromptDocument|undefined {
  const document=segment.promptDocument;
  return validateFrameVideoPromptDocument(document)&&renderFrameVideoPromptDocument(document)===segment.prompt?document:undefined;
}

export function mapFrameVideoPromptDocumentText(document:FrameVideoPromptDocument,transform:(value:string)=>string):FrameVideoPromptDocument {
  return {...document,sceneTitle:transform(document.sceneTitle),overview:transform(document.overview),
    ...(document.styleConcept===undefined?{}:{styleConcept:transform(document.styleConcept)}),
    ...(document.assetConsistency===undefined?{}:{assetConsistency:transform(document.assetConsistency)}),
    references:document.references.map(transform),notes:document.notes.map(transform),
    shots:document.shots.map(shot=>({...shot,camera:transform(shot.camera),action:transform(shot.action)}))};
}

type SegmentPrompt={prompt:string;promptDocument?:FrameVideoPromptDocument};

export function frameVideoSegmentPromptDuration(segment:SegmentPrompt):number|undefined {
  const document=currentFrameVideoPromptDocument(segment);
  return document?frameVideoPromptDocumentDuration(document):structuredVideoPromptDuration(segment.prompt);
}

export function frameVideoSegmentPromptTimeline(segment:SegmentPrompt):{start_sec:number;end_sec:number}[] {
  const document=currentFrameVideoPromptDocument(segment);
  if(!document)return videoPromptTimeline(segment.prompt);
  let end=0;
  return document.shots.map(shot=>{
    const start=end;
    end=Number((start+Number(shot.duration.toFixed(9))).toFixed(9));
    return {start_sec:start,end_sec:end};
  });
}
