import type {ProductionAsset,ProductionProject} from '../../../shared/production-types';
import type {FrameVideoProgram} from '../../../shared/frame-types';
import type {FrameReferenceBinding} from '../../../shared/frame-reference-bindings';
import {framePreviousSegment} from '../../../shared/frame-program';
import {ensure} from '../../core/files';
import {frameHash} from './hash';
import {captureFrameReferenceBindings} from './reference-bindings';
import {frameStoryValid} from './story-source';
import {retainFrameSegmentContinuity} from './state';

interface RefreshHost {
  resolveAsset(projectId:string,filename:string):Promise<{filename:string;root:string}>;
}
interface PreparedAssetRefresh {
  image:FrameReferenceBinding;
  legacySegments:Record<string,FrameReferenceBinding[]>;
  legacyPlanning?:FrameReferenceBinding[];
}

function currentProgram(project:ProductionProject):FrameVideoProgram|undefined {
  const program=project.frame?.programs.find(item=>item.id===project.frame?.selectedProgramId);
  if(!program)return undefined;
  if(program.storySnapshot&&(!frameStoryValid(program.storySnapshot,project.id)||program.storySnapshot.id!==project.frame?.selectedStoryId))return undefined;
  return program;
}

function follows(binding:FrameReferenceBinding,asset:ProductionAsset):boolean {
  return binding.selectionMode==='follow'||binding.selectionMode===undefined&&binding.revisionId===asset.adoptedRevisionId;
}

export function frameAssetSelectionContext(project:ProductionProject,asset:ProductionAsset,revisionId?:string):string {
  const relevantVersions=new Set([revisionId,asset.adoptedRevisionId,asset.referenceRevisionId]);
  const target=revisionId?{...asset,revisions:asset.revisions.filter(revision=>relevantVersions.has(revision.id))}:asset;
  const program=project.frame?.programs.find(item=>item.id===project.frame?.selectedProgramId);
  if(project.frame?.assetWorkflow==='simple'&&!program?.planningReferenceAssetIds?.includes(asset.id)&&!program?.segments.some(segment=>segment.referenceAssetIds.includes(asset.id)))return frameHash([project.archivedAt,target]);
  const legacyIds=new Set([...(program?.planningReferenceBindings===undefined?program?.planningReferenceAssetIds||[]:[]),...(program?.segments.filter(segment=>segment.referenceBindings===undefined).flatMap(segment=>segment.referenceAssetIds)||[])]);
  return frameHash([project.archivedAt,project.frame?.selectedStoryId,project.frame?.selectedProgramId,program,target,[...legacyIds].map(id=>{const reference=project.assets.find(item=>item.id===id);return [id,reference?.adoptedRevisionId,reference?.revisions.find(revision=>revision.id===reference.adoptedRevisionId)];})]);
}

export async function prepareFrameProgramAssetRefresh(host:RefreshHost,project:ProductionProject,asset:ProductionAsset,revisionId:string):Promise<PreparedAssetRefresh|undefined> {
  const program=currentProgram(project);
  if(!program)return undefined;
  const needsRefresh=(ids:string[],bindings:FrameReferenceBinding[]|undefined)=>ids.includes(asset.id)&&(!bindings?.some(binding=>binding.assetId===asset.id)||bindings.some(binding=>binding.assetId===asset.id&&binding.revisionId!==revisionId&&follows(binding,asset)));
  if(!needsRefresh(program.planningReferenceAssetIds||[],program.planningReferenceBindings)&&!program.segments.some(segment=>needsRefresh(segment.referenceAssetIds,segment.referenceBindings)))return undefined;
  const [binding]=await captureFrameReferenceBindings(host,project,[asset.id],{[asset.id]:revisionId});
  const legacySegments:Record<string,FrameReferenceBinding[]>={};
  for(const segment of program.segments)if(segment.referenceBindings===undefined&&segment.referenceAssetIds.includes(asset.id))legacySegments[segment.id]=await captureFrameReferenceBindings(host,project,segment.referenceAssetIds,{}, {allowMissing:true});
  const legacyPlanning=program.planningReferenceBindings===undefined&&program.planningReferenceAssetIds?.includes(asset.id)?await captureFrameReferenceBindings(host,project,program.planningReferenceAssetIds,{}, {allowMissing:true}):undefined;
  return {image:{...binding,selectionMode:'follow'},legacySegments,legacyPlanning};
}

export function refreshFrameProgramAssetSelection(project:ProductionProject,assetId:string,previousRevisionId:string|undefined,prepared:PreparedAssetRefresh|undefined):FrameVideoProgram|undefined {
  if(!prepared)return;
  const {image}=prepared;
  const source=currentProgram(project),asset=project.assets.find(item=>item.id===assetId);
  ensure(source&&asset,'当前方案来源已变化，原方案已保留，请重新选择图片');
  const previous={...asset,adoptedRevisionId:previousRevisionId};
  const program=structuredClone(source),affected=new Set<string>();
  let changed=false;
  const replace=(ids:string[],bindings:FrameReferenceBinding[]|undefined,legacy:FrameReferenceBinding[]|undefined):FrameReferenceBinding[]|undefined=>{
    if(!ids.includes(assetId))return bindings;
    if(bindings===undefined){
      changed=true;return [...(legacy||[]).filter(binding=>binding.assetId!==assetId),structuredClone(image)];
    }
    if(!bindings.some(binding=>binding.assetId===assetId)){
      changed=true;return [...bindings,structuredClone(image)];
    }
    return bindings.map(binding=>{
      if(binding.assetId!==assetId||binding.revisionId===image.revisionId||!follows(binding,previous))return binding;
      changed=true;return {...binding,revisionId:image.revisionId,imagePath:image.imagePath,imageHash:image.imageHash,selectionMode:'follow'};
    });
  };
  for(const segment of program.segments){
    const before:boolean=changed;changed=false;
    segment.referenceBindings=replace(segment.referenceAssetIds,segment.referenceBindings,prepared.legacySegments[segment.id]);
    if(changed)affected.add(segment.id);
    changed=before||changed;
  }
  program.planningReferenceBindings=replace(program.planningReferenceAssetIds||[],program.planningReferenceBindings,prepared.legacyPlanning);
  if(!changed)return;
  for(const segment of program.segments){
    const previousSegment=framePreviousSegment(program,segment);
    if(previousSegment&&affected.has(previousSegment.id))affected.add(segment.id);
    if(!affected.has(segment.id))continue;
    retainFrameSegmentContinuity(segment);
  }
  return program;
}
