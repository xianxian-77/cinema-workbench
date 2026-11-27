import {promises as fs} from 'node:fs';
import type {ProductionProject,AssetRevision,ProductionAsset} from '../../../shared/production-types';
import type {FrameVideoProgram,FrameVideoSegment} from '../../../shared/frame-types';
import type {FrameReferenceBinding,FrameReferenceImpact} from '../../../shared/frame-reference-bindings';
import {frameAssetAdoptedRevision,frameAssetAdoptedUsable,frameAssetInEpisode} from '../../../shared/frame-asset-state';
import {frameAssetEffectiveInEpisode} from '../../../shared/frame-previs-assets';
import type {ProductionRuntime} from '../contracts';
import {ensure} from '../../core/files';
import {promptHash} from '../prompt-compilation';
import {frameSegmentRoute} from '../../../shared/frame-routes';
import {replaceOutsideVideoDialogue} from '../../../shared/video-prompt-timing';
import {currentFrameVideoPromptDocument,mapFrameVideoPromptDocumentText,renderFrameVideoPromptDocument} from '../../../shared/frame-video-prompt-document';
import {pinnedScriptReferenceAsset,pinScriptReference,selectableScriptReference} from './segment-script-references';

type ReferenceRuntime=Pick<ProductionRuntime,'resolveAsset'>;
export type FrameReferenceReads=Map<string,Promise<{size:number;hash:string}>>;

export function remapFrameReferenceAliases(prompt:string,previous:string[],next:string[]):string {
  const slots=new Map(next.map((id,index)=>[id,index+1]));
  return replaceOutsideVideoDialogue(prompt,/[@＠]图(?:片)?[ \t\u3000]*([0-9０-９]+)/gu,([match,digits])=>{
    const id=previous[Number(digits.normalize('NFKC'))-1];
    if(!id)return match;
    const slot=slots.get(id);
    return slot===undefined?'已移除的参考图':`@图片${slot}`;
  });
}

export function remapFrameSegmentReferenceAliases(segment:FrameVideoSegment,previous:string[],next:string[]):void {
  const document=currentFrameVideoPromptDocument(segment);
  const remap=(value:string)=>remapFrameReferenceAliases(value,previous,next);
  if(document){
    segment.promptDocument=mapFrameVideoPromptDocumentText(document,remap);
    segment.prompt=renderFrameVideoPromptDocument(segment.promptDocument);
  }else segment.prompt=remap(segment.prompt);
}

export function resolveFrameSegmentReference(project:ProductionProject,segment:FrameVideoSegment,assetId:string):{asset:ProductionAsset;revision:AssetRevision;binding?:FrameReferenceBinding}|undefined {
  const binding=segment.referenceBindings?.find(item=>item.assetId===assetId);
  const asset=binding?.creativeReference?pinnedScriptReferenceAsset(project.id,binding):project.assets.find(item=>item.id===assetId);
  if(!asset)return undefined;
  const revision=segment.referenceBindings===undefined?frameAssetAdoptedRevision(asset):asset.revisions.find(item=>item.id===binding?.revisionId&&item.imagePath===binding.imagePath);
  if(!revision?.imagePath||segment.referenceBindings!==undefined&&!binding)return undefined;
  return {asset,revision,binding};
}

export async function captureFrameReferenceBindings(runtime:ReferenceRuntime,project:ProductionProject,ids:string[],revisionIds:Record<string,string>={},options:{allowMissing?:boolean;checkSource?:boolean}={}):Promise<FrameReferenceBinding[]> {
  const bindings:FrameReferenceBinding[]=[];
  for(const assetId of ids){
    const script=selectableScriptReference(project,assetId);
    if(script){
      const binding=await pinScriptReference(runtime,project,script,revisionIds[assetId]);
      bindings.push(binding);continue;
    }
    const asset=project.assets.find(item=>item.id===assetId);
    ensure(asset&&frameAssetEffectiveInEpisode(project,asset),'引用资产不属于当前分集');
    const explicit=revisionIds[assetId];
    const revision=explicit?asset.revisions.find(item=>item.id===explicit):frameAssetAdoptedRevision(asset);
    if(!revision?.imagePath){
      ensure(options.allowMissing&&!explicit,`资产「${asset.name}」缺少选定图片版本`);
      continue;
    }
    if(options.checkSource!==false&&!explicit&&!frameAssetAdoptedUsable(project,asset)){
      ensure(options.allowMissing,`资产「${asset.name}」的当前图片需要重新核对`);
      continue;
    }
    try{
      const source=await runtime.resolveAsset(project.id,revision.imagePath);
      const bytes=await fs.readFile(source.filename);
      ensure(bytes.length>0,`资产「${asset.name}」的图片为空`);
      bindings.push({assetId,revisionId:revision.id,imagePath:revision.imagePath,imageHash:promptHash(bytes),name:asset.name,description:asset.description,prompt:asset.prompt,selectionMode:explicit&&revision.id!==asset.adoptedRevisionId?'fixed':'follow'});
    }catch(error){
      if(!options.allowMissing||explicit)throw error;
    }
  }
  return bindings;
}

export async function freezeFrameProgramReferences(runtime:ReferenceRuntime,project:ProductionProject,program:FrameVideoProgram):Promise<void> {
  for(const segment of program.segments){
    if(segment.referenceBindings===undefined)segment.referenceBindings=await captureFrameReferenceBindings(runtime,project,segment.referenceAssetIds,{}, {allowMissing:true,checkSource:(segment.route??program.route)==='previs'});
  }
  if(program.planningReferenceBindings===undefined)program.planningReferenceBindings=await captureFrameReferenceBindings(runtime,project,program.planningReferenceAssetIds||[],{}, {allowMissing:true,checkSource:program.route==='previs'});
}

async function readReferenceImage(runtime:ReferenceRuntime,projectId:string,imagePath:string){
  const source=await runtime.resolveAsset(projectId,imagePath);
  const bytes=await fs.readFile(source.filename);
  return {size:bytes.length,hash:promptHash(bytes)};
}

export function frameSegmentReferenceInRoute(project:ProductionProject,segment:FrameVideoSegment,selected:NonNullable<ReturnType<typeof resolveFrameSegmentReference>>):boolean {
  if(frameSegmentRoute(project,segment)!=='previs')return frameAssetInEpisode(project,selected.asset);
  return frameAssetEffectiveInEpisode(project,selected.asset)&&!!(selected.binding||frameAssetAdoptedUsable(project,selected.asset));
}

export async function validateFrameReferenceBindings(runtime:ReferenceRuntime,project:ProductionProject,segment:FrameVideoSegment,reads?:FrameReferenceReads,referenceIds=segment.referenceAssetIds):Promise<void> {
  for(const assetId of referenceIds){
    const selected=resolveFrameSegmentReference(project,segment,assetId);
    const name=selected?.binding?.name||selected?.asset.name||segment.referenceBindings?.find(item=>item.assetId===assetId)?.name||project.assets.find(item=>item.id===assetId)?.name;
    const alias=`@图片${segment.referenceAssetIds.indexOf(assetId)+1}`;
    const version=selected?.binding?.creativeReference?undefined:selected?.revision.number;
    const label=name?`参考图 ${alias}「${name}」${version===undefined?'':` V${version}`}`:`参考图 ${alias}`;
    ensure(selected,`${label}的固定图片版本缺失，请重新选择`);
    ensure(frameSegmentReferenceInRoute(project,segment,selected),`${label}不属于当前分集或所选版本不可用`);
    const {imagePath}=selected.revision;
    let read=reads?.get(imagePath);
    if(!read){
      read=readReferenceImage(runtime,project.id,imagePath);
      reads?.set(imagePath,read);
    }
    const {size,hash}=await read.catch(cause=>{throw new Error(`${label}的文件无法读取，请恢复原图或重新选择`,{cause});});
    ensure(size>0,`${label}的文件为空，请重新选择`);
    ensure(!selected.binding||hash===selected.binding.imageHash,`${label}的固定图片内容已变化，请恢复原图或明确刷新引用`);
  }
}

export function frameReferenceImpacts(project:ProductionProject,programId?:string,assetId?:string):FrameReferenceImpact[] {
  return (project.frame?.programs||[]).filter(program=>!programId||program.id===programId).flatMap(program=>program.segments.flatMap(segment=>segment.referenceAssetIds.filter(id=>!assetId||id===assetId).map(id=>{
    const selected=resolveFrameSegmentReference(project,segment,id),asset=selected?.asset??project.assets.find(item=>item.id===id),binding=segment.referenceBindings?.find(item=>item.assetId===id);
    const status:FrameReferenceImpact['status']=segment.referenceBindings===undefined?'legacy':!binding?'unbound':!selected?'missing':asset?.adoptedRevisionId!==binding.revisionId?'newer-adopted':'fixed';
    return {programId:program.id,segmentId:segment.id,assetId:id,revisionId:binding?.revisionId??selected?.revision.id,adoptedRevisionId:asset?.adoptedRevisionId,status};
  })));
}

export function frameSegmentReferenceAvailable(project:ProductionProject,segment:FrameVideoSegment,id:string):boolean {
  const selected=resolveFrameSegmentReference(project,segment,id);
  return !!selected&&frameSegmentReferenceInRoute(project,segment,selected);
}
