import type {VideoOptions} from '../../shared/types';
import {defaultVideoSampling} from '../pages/VideoSamplingFields';
export type ResearchDraft={brief:string;files:string[];videoOptions:VideoOptions;samplingSaved:boolean};
export const emptyResearchDraft=():ResearchDraft=>({brief:'',files:[],videoOptions:{...defaultVideoSampling},samplingSaved:false});
export const researchDraftKey=(workspace:string)=>'research-draft:v1:'+workspace;
export function readResearchDraft(key:string):ResearchDraft {
  const fallback=emptyResearchDraft();
  try{
    const value=JSON.parse(localStorage.getItem(key)||'null');
    if(!value||typeof value.brief!=='string'||!Array.isArray(value.files)||!value.files.every((file:unknown)=>typeof file==='string'))return fallback;
    const options=value.videoOptions;
    const valid=options&&Number.isFinite(options.startSeconds)&&options.startSeconds>=0&&Number.isFinite(options.intervalSeconds)&&options.intervalSeconds>=.25&&options.intervalSeconds<=3600&&Number.isInteger(options.maxFrames)&&options.maxFrames>=1&&options.maxFrames<=300&&(options.endSeconds===undefined||Number.isFinite(options.endSeconds)&&options.endSeconds>options.startSeconds);
    return {brief:value.brief,files:[...new Set<string>(value.files)],videoOptions:valid?{startSeconds:options.startSeconds,endSeconds:options.endSeconds,intervalSeconds:options.intervalSeconds,maxFrames:options.maxFrames,continuous:options.continuous===true,samplingMode:options.samplingMode==='distributed'?'distributed':'interval'}:fallback.videoOptions,samplingSaved:valid&&value.samplingSaved===true};
  }catch{return fallback;}
}
export function writeResearchDraft(key:string,draft:ResearchDraft):boolean {
  try{localStorage.setItem(key,JSON.stringify(draft));return true;}catch{return false;}
}
