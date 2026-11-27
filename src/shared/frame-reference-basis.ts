import type {ProductionAsset,ProductionProject} from './production-types';
import {frameCreativeReferenceSnapshots,frameProjectCreativeReferences} from './frame-references';

export function retainFrameCompletedReferenceBasis(project:ProductionProject):void {
  const frame=project.frame;if(!frame)return;
  if(frame.completedReferenceBasis?.version!==1||frame.completedReferenceBasis.projectId!==project.id)frame.completedReferenceBasis={version:1,projectId:project.id,scriptReferences:frameCreativeReferenceSnapshots(project,frameProjectCreativeReferences(project).map(reference=>reference.id)),assets:{}};
  for(const asset of project.assets||[]){
    if(!asset.adoptedRevisionId||frame.completedReferenceBasis.assets[asset.id]?.revisionId===asset.adoptedRevisionId)continue;
    const settings=frame.assetReferences?.[asset.id];
    frame.completedReferenceBasis.assets[asset.id]={revisionId:asset.adoptedRevisionId,settings:structuredClone(settings),references:frameCreativeReferenceSnapshots(project,settings?.creativeReferenceIds||[])};
  }
}

export function frameCompletedAssetReferenceProject(project:ProductionProject,asset:ProductionAsset):ProductionProject {
  const basis=project.frame?.completedReferenceBasis;
  const saved=basis?.version===1&&basis.projectId===project.id?basis.assets[asset.id]:undefined;
  if(!saved||saved.revisionId!==asset.adoptedRevisionId||!project.frame)return project;
  const settings={...project.frame.assetReferences};
  if(saved.settings)settings[asset.id]=saved.settings;else delete settings[asset.id];
  return {...project,frame:{...project.frame,assetReferences:settings,creativeReferences:saved.references}};
}
