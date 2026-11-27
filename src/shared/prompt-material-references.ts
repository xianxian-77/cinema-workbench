import {videoPromptLineMatches} from './video-prompt-timing';

export function promptImageReferences(text:string,{ignoreDialogue=false}={}):number[]{
  const indices=new Set<number>();
  const pattern=/(?:图片|附件|片)\s*([1-9]\d*)/gu;
  for(const match of ignoreDialogue?videoPromptLineMatches(text,pattern,true):text.matchAll(pattern)){
    indices.add(Number(match[1]));
  }
  return [...indices].sort((left,right)=>left-right);
}
