import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {readResourceText} from '../core/resource-text';
import {projectWorldModelGuidanceFromResources} from './world-model-context';
import type {ProductionAsset,ProductionProject,VideoReferenceInput} from '../../shared/production-types';
import type {FrameCreativeReferenceSnapshot} from '../../shared/frame-references';
import {promptImageReferences} from '../../shared/prompt-material-references';
import {videoPromptLineMatches} from '../../shared/video-prompt-timing';
import {projectSkillBinding} from './skill-context';
import {projectAspectRatio} from '../../shared/project-format';
import {ensure} from '../core/files';

export const PROMPT_COMPILER_VERSION='4';
export const promptMaterialAliases=(text:string):string[]=>[...new Set(videoPromptLineMatches(text,/@(?:图片|视频)\d+/gu,true).map(match=>match[0]))];
export const promptHash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const imageVideoGuides=['SKILL.md','references/compact-prompt-structure.md'];
const motionVideoGuides=['references/official-manual-writing.md','references/host-media-prompt-compilation.md'];
async function readVideoGuides(resourcesDir:string|undefined,files:string[]):Promise<string[]>{
  const root=path.join(resourcesDir||path.resolve('resources'),'frame','vendor','seedance-25-director');
  return Promise.all(files.map(file=>readResourceText(path.join(root,file))));
}
export async function readVideoPromptGuidance(resourcesDir:string|undefined,withMotion=false):Promise<string>{
  const files=withMotion?motionVideoGuides:imageVideoGuides;
  const documents=await readVideoGuides(resourcesDir,files);
  return documents.map((document,index)=>`\n--- seedance-25-director/${files[index]} ---\n${document}`).join('\n');
}
export async function promptGuidanceHash(resourcesDir:string|undefined,kind:string,withMotion=false):Promise<string>{
  const world=await projectWorldModelGuidanceFromResources(resourcesDir);
  const video=kind==='video'?await readVideoGuides(resourcesDir,withMotion?motionVideoGuides:imageVideoGuides):[];
  return promptHash(JSON.stringify({compiler:PROMPT_COMPILER_VERSION,world,video}));
}
export async function promptFileHash(filename:string,signal?:AbortSignal):Promise<string>{
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(filename,{signal}))hash.update(chunk);
  return hash.digest('hex');
}
export interface PromptMediaSnapshot {
  readonly images:ReadonlyArray<Readonly<{filename:string;hash:string}>>;
  readonly videos:ReadonlyArray<Readonly<{filename:string;hash:string}>>;
}
export async function readPromptMediaSnapshot(images:readonly string[],videos:readonly VideoReferenceInput[]=[],signal?:AbortSignal):Promise<PromptMediaSnapshot>{
  const digests=new Map<string,string>();
  const imagePaths=new Set(images);
  for(const filename of [...videos.map(video=>video.path).filter(filename=>!imagePaths.has(filename)),...images]){
    signal?.throwIfAborted();
    if(!digests.has(filename))digests.set(filename,await promptFileHash(filename,signal));
  }
  const entries=(filenames:readonly string[])=>Object.freeze(filenames.map(filename=>Object.freeze({filename,hash:digests.get(filename)!})));
  return Object.freeze({images:entries(images),videos:entries(videos.map(video=>video.path))});
}
function snapshotHashes(filenames:readonly string[],entries:PromptMediaSnapshot['images']):string[]{
  const digests=new Map(entries.map(entry=>[entry.filename,entry.hash]));
  return filenames.map(filename=>{const hash=digests.get(filename);ensure(hash,'参考媒体不属于本次内容核验');return hash;});
}
export const promptTarget=(asset?:ProductionAsset)=>asset?{name:asset.name,description:asset.description,kind:asset.kind,purpose:asset.purpose,layout:asset.frameLayout}:undefined;
const authoredDialogueLine=/(?:^\s*(?:原对白|对白|台词|旁白|画外音)\s*[:：]|(?:说|问|答|喊|叫|念|回答|低语|嘟囔|道)\s*[:：]|^\s*(?![^：:\n]*(?:片段|镜头|场次|场景|标题|标签|名称))[^：:\n]{1,30}[：:]\s*[「“])/u;
function authoredQuotes(text:string):string[] {
  return text.split(/\r?\n/).filter(line=>authoredDialogueLine.test(line)).flatMap(line=>[...line.matchAll(/[「“]([^」”\n]{1,500})[」”]/gu)].map(match=>match[1]));
}
export async function promptFingerprint(project:ProductionProject,rules:string,prompt:string,images:string[],kind:string,target?:unknown,duration?:number,change='',videos:VideoReferenceInput[]=[],snapshot?:PromptMediaSnapshot):Promise<string>{
  const media=snapshot||await readPromptMediaSnapshot(images,videos);
  const hashes=snapshotHashes(images,media.images),videoHashes=snapshotHashes(videos.map(video=>video.path),media.videos);
  const motion=[];
  for(const [index,{path:_filename,...reference}] of videos.entries())motion.push({...reference,hash:videoHashes[index]});
  return promptHash(JSON.stringify({compiler:PROMPT_COMPILER_VERSION,binding:projectSkillBinding(project),rules:promptHash(rules),script:project.script,prompt,hashes,kind,target,duration,change,ratio:projectAspectRatio(project),...(motion.length?{videos:motion}:{})}));
}
export async function promptReferenceFingerprint(images:string[],assetReferenceIds:string[],revisionIds:string[],creativeReferenceIds:string[],notes:string,referenceMetadata:FrameCreativeReferenceSnapshot[]=[],snapshot?:PromptMediaSnapshot):Promise<string>{
  const hashes=snapshotHashes(images,(snapshot||await readPromptMediaSnapshot(images)).images);
  return promptHash(JSON.stringify({hashes,assetReferenceIds,revisionIds:[...revisionIds].sort(),creativeReferenceIds,notes,...(referenceMetadata.length?{referenceMetadata}:{})}));
}
/** These checks protect authored facts, not aesthetic preferences. Keep rejected output for inspection. */
export function assertPromptFidelity(
  base:string,
  compiled:string,
  imageCount:number,
  videoCount=0,
  options:{preserveTimeline?:boolean}={},
):void{
  const compiledAliases=new Set(promptMaterialAliases(compiled));
  for(const alias of promptMaterialAliases(base))ensure(compiledAliases.has(alias),`整理提示词遗漏素材编号 ${alias}，候选已保留，未提交生成`);
  for(const alias of compiledAliases)ensure(Number(alias.slice(3))>=1&&Number(alias.slice(3))<=(alias.startsWith('@视频')?videoCount:imageCount),`整理提示词引用了未提供的 ${alias}，未提交生成`);
  ensure(!videoPromptLineMatches(compiled,/(?:@(?:图片|视频)(?!\d)|＠(?:图片|视频)|[@＠]音频)/gu,true).length,'素材引用编号不明确或引用了未提供的音频，未提交生成');
  for(const quote of authoredQuotes(base))ensure(compiled.includes(quote),'整理提示词改变了已写明的引文或对白，候选已保留，未提交生成');
  if(options.preserveTimeline!==false){
    for(const match of base.matchAll(/\b\d+(?:\.\d+)?\s*[–—~-]\s*\d+(?:\.\d+)?\s*(?:秒|s)/g))ensure(compiled.includes(match[0]),'整理提示词改变了已确定的时间轴，候选已保留，未提交生成');
  }
}

export function assertPromptImageReferences(text:string,imageCount:number):void{
  const references=promptImageReferences(text,{ignoreDialogue:true});
  if(!references.length)return;
  ensure(imageCount>0,`当前提示词仍在引用${references.map(index=>`图片${index}`).join('、')}，但本次没有发送参考图。请删除旧参考文字，或重新选择对应参考图后再生成。`);
  for(const index of references)ensure(index<=imageCount,`当前提示词引用图片${index}，但本次只发送了 ${imageCount} 张参考图。请修正编号或补选对应图片。`);
}
