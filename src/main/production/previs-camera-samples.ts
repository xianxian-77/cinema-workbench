import path from 'node:path';
import {stat,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {FRAME_REQUEST_LIMIT_DEFAULTS} from '../../shared/frame-request-limits';
import type {PrevisActionFrames,PrevisCameraShot,PrevisSetOnlyFrame,PrevisScene} from '../../shared/previs-render-types';

type SampleShot=Pick<PrevisCameraShot,'id'|'startFrame'|'endFrame'|'qaFrames'>;
// Evidence selection uses the same default byte budget as FRAME. The transport
// independently applies the limits configured by the user at submission time.
export const previsEvidenceByteLimit=FRAME_REQUEST_LIMIT_DEFAULTS.maxImageMiB*1024*1024;
const actionLabels=['start','contact','end'] as const satisfies readonly (keyof PrevisActionFrames)[];

/** Only model-facing descriptions use this projection. Blender, scene storage and measurement use the full tracks. */
export function previsSceneForEvidence(scene:PrevisScene,evidenceFrames:readonly number[]){
  const frames=[...new Set(evidenceFrames)].sort((a,b)=>a-b);
  const track=<T extends {frame:number}>(keys:T[])=>{
    if(keys.length<=16)return keys;
    const kept=new Set([0,keys.length-1]);
    let index=0;
    for(const frame of frames){
      while(index<keys.length&&keys[index].frame<frame)index++;
      if(index<keys.length)kept.add(index);
      if(index>0&&keys[index]?.frame!==frame)kept.add(index-1);
    }
    return keys.filter((_,i)=>kept.has(i));
  };
  return {...scene,objects:scene.objects.map(o=>({...o,keys:track(o.keys),...(o.colorKeys?{colorKeys:track(o.colorKeys)}:{})})),
    shots:scene.shots.map(shot=>({...shot,keys:track(shot.keys)}))};
}

export function previsPreviewSample(shots:readonly SampleShot[],frame:number){
  const shot=shots.find(s=>s.startFrame<=frame&&frame<=s.endFrame);
  if(!shot)return undefined;
  const labels=actionLabels.filter(label=>shot.qaFrames?.[label]===frame);
  return {frame,shot:shot.id,...(labels.length?{labels}:{})};
}

/** Number the images in upload order. Only identify a cut when the renderer supplied a known frame. */
export function previsCameraSamples(shots:readonly SampleShot[], files:readonly string[], referenceCount:number) {
  return files.map((file,index)=>{
    const match=/^(\d{6})\.png$/i.exec(path.basename(file));
    return {image:referenceCount+index+1,...(match?previsPreviewSample(shots,Number(match[1])):undefined)};
  });
}

/** Keep all formal references and give every represented cut a picture before adding extra action phases. */
async function prepareFullSamples(shots:readonly SampleShot[],previewPaths:readonly string[],referencePaths:readonly string[]){
  const images=[...referencePaths,...previewPaths];
  const sizes=await Promise.all(images.map(async file=>{
    const info=await stat(file);
    if(!info.isFile()||info.size<=0)throw new Error('白模回流图片缺失或为空：'+path.basename(file));
    return info.size;
  }));
  const samples=previsCameraSamples(shots,previewPaths,referencePaths.length);
  const total=sizes.reduce((sum,size)=>sum+size,0);
  if(total<previsEvidenceByteLimit)return {images,samples,remaining:previsEvidenceByteLimit-1-total};

  const formalBytes=sizes.slice(0,referencePaths.length).reduce((sum,size)=>sum+size,0);
  let remaining=previsEvidenceByteLimit-1-formalBytes;
  const candidates=samples.map((sample,index)=>({sample,index,size:sizes[referencePaths.length+index]}));
  const byShot=new Map<string,typeof candidates>();
  for(const item of candidates){
    if(!item.sample.shot)continue;
    const group=byShot.get(item.sample.shot)??[];
    group.push(item);byShot.set(item.sample.shot,group);
  }
  // Historical unnumbered files provide no proof of which cut they belong to.
  if(!byShot.size&&candidates.length)byShot.set('',candidates);
  const selected=new Set<number>();
  for(const group of byShot.values()){
    const smallest=group.reduce((best,item)=>item.size<best.size?item:best);
    selected.add(smallest.index);remaining-=smallest.size;
  }
  if(remaining<0)throw new Error('白模回流参考图和各镜最少一张采样合计达到 48 MiB，无法完整覆盖镜头。');

  // A decisive contact takes priority over a cut boundary. Keep the cheapest
  // representative of every other shot reserved while making these substitutions.
  for(const group of byShot.values()){
    const contact=group.find(item=>item.sample.labels?.includes('contact'));
    const current=group.find(item=>selected.has(item.index))!;
    if(contact&&contact.size-current.size<=remaining){
      remaining-=contact.size-current.size;
      selected.delete(current.index);selected.add(contact.index);
    }
  }
  const extras=candidates.filter(item=>!selected.has(item.index)).sort((a,b)=>
    Number(Boolean(b.sample.labels))-Number(Boolean(a.sample.labels)) || a.size-b.size);
  for(const item of extras){
    if(item.size<=remaining){selected.add(item.index);remaining-=item.size;}
  }
  const previews=previewPaths.filter((_,index)=>selected.has(index));
  return {images:[...referencePaths,...previews],samples:previsCameraSamples(shots,previews,referencePaths.length),remaining};
}

/** A set-only image can explain the background only beside its matching full frame. */
export async function preparePrevisHandoff(shots:readonly SampleShot[],previewPaths:readonly string[],referencePaths:readonly string[],setOnlyFrames:readonly PrevisSetOnlyFrame[]=[]){
  const full=await prepareFullSamples(shots,previewPaths,referencePaths);
  const {images,samples}=full;
  let remaining=full.remaining;
  const setOnlySamples:Array<{image:number;shot:string;frame:number;pairedImage:number}>=[];
  for(const plate of setOnlyFrames){
    const pair=samples.find(sample=>sample.shot===plate.shot&&sample.frame===plate.frame&&sample.labels?.includes('contact'));
    if(!pair||setOnlySamples.some(sample=>sample.pairedImage===pair.image))continue;
    const info=await stat(plate.filePath);
    if(info.size>remaining)continue;
    const bytes=await readFile(plate.filePath);
    if(bytes.length>remaining)continue;
    if(createHash('sha256').update(bytes).digest('hex')!==plate.hash)throw new Error(`镜头 ${plate.shot} 的第 ${plate.frame} 帧空景参考已变化，请重新制作白模`);
    remaining-=bytes.length;
    images.push(plate.filePath);
    setOnlySamples.push({image:images.length,shot:plate.shot,frame:plate.frame,pairedImage:pair.image});
  }
  return {images,samples,...(setOnlySamples.length?{setOnlySamples}:{})};
}
