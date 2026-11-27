import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import type {ProductionAsset,ProductionProject} from '../../../shared/production-types';
import type {FrameCreativeReference} from '../../../shared/frame-references';
import {frameCreativeReferenceHistoryKey,frameProjectCreativeReferences,frameCreativeReferenceSnapshots,frameEffectiveCreativeReferenceIds,frameNormalizeReferenceScopes,frameReferenceDefaultName,frameReferenceDisplayName} from '../../../shared/frame-references';
import {ensure} from '../../core/files';
import {text} from '../validation';
import {FRAME_PRODUCT_CAPACITY,frameAssetWorkScope} from '../../../shared/frame-production';
import {retainFrameCompletedReferenceBasis} from '../../../shared/frame-reference-basis';
import {UNHANDLED, type ProductionRuntime} from '../contracts';
import type {FrameBusyWork,FrameControllers} from './ports';

export type FrameReferencePort = Pick<ProductionRuntime,'getProject'|'saveProject'|'projectRoot'|'resolveAsset'|'assetOf'|'uid'|'timestamp'|'isClosed'|'closeStoreWhenIdle'> & {
  active: Pick<FrameControllers,'set'|'delete'>;
  busyScopes?: Pick<FrameBusyWork,'add'|'delete'|'has'>;
};

type ReferencedProject = ProductionProject & {frame?: NonNullable<ProductionProject['frame']> & {creativeReferences?: FrameCreativeReference[]}};
const inferredReferenceNote = (name: string) => `请 Codex 观察「${name}」的图片内容，判断它适合提供的身份、空间、结构、材质或构图参考，并按当前剧本取用。`;
const fileHash = async (filename:string) => createHash('sha256').update(await fs.readFile(filename)).digest('hex');
export function rememberFrameReferenceAssetUsage(project:ReferencedProject,reference:FrameCreativeReference,assetIds:string[],updatedAt:string):void {
  const key=frameCreativeReferenceHistoryKey(reference);
  if(!key||!project.frame)return;
  const history=project.frame.referenceAssetHistory||={};
  history[key]={contentHash:reference.contentHash!,type:reference.type,assetIds:[...new Set(assetIds)],updatedAt};
}
export function forgetFrameReferenceAssetUsage(project:ReferencedProject,reference:FrameCreativeReference,assetId:string,updatedAt:string):void {
  const key=frameCreativeReferenceHistoryKey(reference);
  if(!key||!project.frame?.referenceAssetHistory?.[key])return;
  const entry=project.frame.referenceAssetHistory[key];
  entry.assetIds=entry.assetIds.filter(id=>id!==assetId);
  entry.updatedAt=updatedAt;
  if(!entry.assetIds.length)delete project.frame.referenceAssetHistory[key];
}
export function inheritProjectCreativeReferences(project:ReferencedProject,asset:ProductionAsset):boolean {
  retainFrameCompletedReferenceBasis(project);
  frameNormalizeReferenceScopes(project);
  const previous=project.frame?.assetReferences?.[asset.id];
  if(asset.purpose==='atmosphere'){
    const sceneReferenceIds=(previous?.creativeReferenceIds||[]).filter(id=>project.frame?.creativeReferences?.find(reference=>reference.id===id)?.type==='scene');
    const changed=JSON.stringify(sceneReferenceIds)!==JSON.stringify(previous?.creativeReferenceIds||[]);
    if(!changed)return false;
    const references={...previous,assetIds:previous?.assetIds||[],notes:previous?.notes||''};
    if(sceneReferenceIds.length)references.creativeReferenceIds=sceneReferenceIds;
    else delete references.creativeReferenceIds;
    project.frame!.assetReferences![asset.id]=references;
    if(changed){
      delete asset.promptCompilation;
    }
    return changed;
  }
  const excluded=previous?.excludedProjectCreativeReferenceIds||[];
  const creativeReferenceIds=frameEffectiveCreativeReferenceIds(project,asset);
  const selectionChanged=JSON.stringify(creativeReferenceIds)!==JSON.stringify(previous?.creativeReferenceIds||[]);
  if(!selectionChanged&&previous?.excludedProjectCreativeReferenceIds!==undefined)return false;
  if(previous?.creativeReferenceIds===undefined&&!creativeReferenceIds.length)return false;
  project.frame!.assetReferences||={};
  project.frame!.assetReferences[asset.id]={...previous,assetIds:previous?.assetIds||[],notes:previous?.notes||'',creativeReferenceIds,excludedProjectCreativeReferenceIds:excluded};
  if(selectionChanged){
    delete asset.promptCompilation;
  }
  return true;
}
export async function prepareFrameInputReferences(runtime: Pick<FrameReferencePort,'resolveAsset'|'projectRoot'>, project: ReferencedProject) {
  const references = frameProjectCreativeReferences(project);
  ensure(references.length <= FRAME_PRODUCT_CAPACITY.referenceSelectionItems, `单次选择的创作参考最多 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张`);
  const images: string[] = [];
  const readable: FrameCreativeReference[] = [], warnings: string[] = [];
  for (const reference of references) {
    try {
      const source = await runtime.resolveAsset(project.id, reference.imagePath);
      await sharp(source.filename, {limitInputPixels: 100_000_000}).metadata();
      images.push(source.filename);
    } catch(error) {
      if(project.frame?.assetWorkflow==='simple'){
        warnings.push(`剧本参考图「${reference.name}」无法读取，本次未使用。`);
        continue;
      }
      throw new Error(`项目参考「${reference.name}」（${reference.id}）无法读取，请恢复图片或移除此参考后重试；现有正文未修改，未自动换用旧图。`,{cause:error});
    }
    if (!reference.note.trim()) reference.note = inferredReferenceNote(reference.name);
    readable.push(reference);
  }
  return {images,warnings,visualReferences: readable.map(({id,type,name,note,designMode}) => ({id,type,name,note,...(designMode?{designMode}:{})}))};
}

function retainLegacyReferenceUsage(project:ReferencedProject,referenceId:string) {
  for(const asset of project.assets||[])for(const revision of asset.revisions){
    const ids=revision.sourceCreativeReferencePoolIds??revision.sourceCreativeReferenceIds;
    if(ids?.includes(referenceId)&&revision.sourceCreativeReferenceSnapshots===undefined)revision.sourceCreativeReferenceSnapshots=frameCreativeReferenceSnapshots(project,ids);
  }
}

export async function handleFrameReferenceAction(action: string, input: Record<string,unknown>, runtime: FrameReferencePort): Promise<unknown | typeof UNHANDLED> {
  if (!['frame.references.upload','frame.references.update','frame.references.remove','frame.asset.reference.upload'].includes(action)) return UNHANDLED;
  const project = runtime.getProject(input.projectId) as ReferencedProject;
  ensure(project.frame && !project.archivedAt, '请先打开新版制作项目');
  frameNormalizeReferenceScopes(project);
  const references = project.frame.creativeReferences ||= [];
  if (action === 'frame.asset.reference.upload') {
    const asset = runtime.assetOf(project,input.assetId);
    ensure(!runtime.busyScopes?.has(frameAssetWorkScope(project.id,asset.id)),'这张资产正在编写方案，请等待完成后再上传参考图');
    const source = text(input.path,'参考图片',3000);
    const operationId = `frame-asset-reference-upload:${runtime.uid()}`;
    const controller = new AbortController();
    runtime.active.set(operationId,controller);
    let destination: string | undefined, saved = false;
    try {
      const stat = await fs.stat(source);
      ensure(stat.isFile() && stat.size <= 40 * 1024 * 1024,'参考图片须小于 40 MB');
      const metadata = await sharp(source,{limitInputPixels:100_000_000}).metadata();
      ensure(['png','jpeg','webp'].includes(metadata.format||'') && metadata.width && metadata.height,'请选择 PNG、JPEG 或 WebP 图片');
      const contentHash=await fileHash(source);
      const before=runtime.getProject(project.id) as ReferencedProject;
      ensure(before.frame&&!before.archivedAt,'项目状态已变化，请重新添加参考图');
      frameNormalizeReferenceScopes(before);
      const type=asset.kind==='character'?'character':asset.kind==='scene'?'scene':'form';
      const designMode=input.designMode==='preserve'?'preserve':'adapt';
      const name=text(input.name??`${asset.name}参考图 ${references.length+1}`,'参考图名称',120);
      const note=text(input.note??inferredReferenceNote(asset.name),'参考用途',1000);
      const duplicate=before.frame.creativeReferences?.find(reference=>reference.contentHash===contentHash&&reference.type===type&&reference.note===note&&reference.designMode===designMode&&(input.name===undefined||reference.name===name)&&(reference.scope==='project'||reference.ownerAssetId===asset.id||reference.scope==='asset'&&before.frame?.assetReferences?.[asset.id]?.creativeReferenceIds?.includes(reference.id)));
      if(duplicate){
        if(duplicate.scope===undefined&&frameProjectCreativeReferences(before).some(reference=>reference.id===duplicate.id))duplicate.scope='project';
        const target=runtime.assetOf(before,input.assetId);
        if(before.frame.completedReferenceBasis)delete before.frame.completedReferenceBasis.assets[target.id];
        before.frame.assetReferences||={};
        const existing=before.frame.assetReferences[target.id]||{assetIds:[],notes:''};
        const creativeReferenceIds=[...new Set([...(existing.creativeReferenceIds||[]),duplicate.id])];
        ensure(creativeReferenceIds.length<=FRAME_PRODUCT_CAPACITY.referenceSelectionItems,`同一资产最多关联 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张上传参考图`);
        if(duplicate.scope==='asset')duplicate.ownerAssetId=target.id;
        before.frame.assetReferences[target.id]={...existing,creativeReferenceIds};
        delete target.promptCompilation;
        return {project:runtime.saveProject(before),referenceId:duplicate.id};
      }
      ensure((before.frame.creativeReferences||[]).length<FRAME_PRODUCT_CAPACITY.referenceLibraryItems,`项目参考库最多 ${FRAME_PRODUCT_CAPACITY.referenceLibraryItems} 张`);
      const id=runtime.uid(),directory=path.join(runtime.projectRoot(project.id),'frame','references');
      await fs.mkdir(directory,{recursive:true});
      destination=path.join(directory,`${id}.${metadata.format}`);
      await fs.copyFile(source,destination);
      ensure(!runtime.isClosed()&&!controller.signal.aborted,'应用已关闭，本次参考图未加入项目');
      const latest=runtime.getProject(project.id) as ReferencedProject;
      ensure(latest.frame&&!latest.archivedAt,'项目状态已变化，请重新添加参考图');
      frameNormalizeReferenceScopes(latest);
      const target=runtime.assetOf(latest,input.assetId);
      if(latest.frame.completedReferenceBasis)delete latest.frame.completedReferenceBasis.assets[target.id];
      const reference:FrameCreativeReference={
        id,
        type,
        name,
        note,
        imagePath:destination,
        contentHash,
        designMode,
        scope:'asset',
        ownerAssetId:target.id,
      };
      const creativeReferences=latest.frame.creativeReferences||[];
      ensure(creativeReferences.length<FRAME_PRODUCT_CAPACITY.referenceLibraryItems,`项目参考库最多 ${FRAME_PRODUCT_CAPACITY.referenceLibraryItems} 张`);
      latest.frame.creativeReferences=[...creativeReferences,reference];
      latest.frame.assetReferences||={};
      const existing=latest.frame.assetReferences[target.id]||{assetIds:[],notes:''};
      const creativeReferenceIds=[...new Set([...(existing.creativeReferenceIds||[]),reference.id])];
      ensure(creativeReferenceIds.length<=FRAME_PRODUCT_CAPACITY.referenceSelectionItems,`同一资产最多关联 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张上传参考图`);
      latest.frame.assetReferences[target.id]={...existing,creativeReferenceIds};
      delete target.promptCompilation;
      const result=runtime.saveProject(latest);saved=true;
      return {project:result,referenceId:reference.id};
    } finally {
      if(!saved&&destination)await fs.rm(destination,{force:true}).catch(()=>undefined);
      runtime.active.delete(operationId);runtime.closeStoreWhenIdle();
    }
  }
  if (action === 'frame.references.upload') {
    ensure(typeof input.path === 'string' && references.length < FRAME_PRODUCT_CAPACITY.referenceLibraryItems, `请选择参考图片，项目参考库最多 ${FRAME_PRODUCT_CAPACITY.referenceLibraryItems} 张`);
    const operationId = `frame-reference-upload:${runtime.uid()}`;
    const controller = new AbortController(); runtime.active.set(operationId,controller);
    let destination: string | undefined, saved = false;
    try {
    const stat = await fs.stat(input.path); ensure(stat.isFile() && stat.size <= 40 * 1024 * 1024, '参考图片须小于 40 MB');
    const metadata = await sharp(input.path, {limitInputPixels: 100_000_000}).metadata();
    ensure(['png','jpeg','webp'].includes(metadata.format || '') && metadata.width && metadata.height, '请选择 PNG、JPEG 或 WebP 图片');
    const contentHash=await fileHash(input.path);
    const before=runtime.getProject(project.id) as ReferencedProject;
    ensure(before.frame&&!before.archivedAt,'项目状态已变化，请重新添加参考图');
    if(frameProjectCreativeReferences(before).some(reference=>reference.contentHash===contentHash))return before;
    const id = runtime.uid(), directory = path.join(runtime.projectRoot(project.id), 'frame', 'references');
    await fs.mkdir(directory, {recursive:true});
    destination = path.join(directory, `${id}.${metadata.format}`);
    await fs.copyFile(input.path, destination);
    ensure(!runtime.isClosed()&&!controller.signal.aborted, '应用已关闭，本次参考图未加入项目');
    const latest = runtime.getProject(project.id) as ReferencedProject;
    ensure(latest.frame && !latest.archivedAt, '项目状态已变化，请重新添加参考图');
    frameNormalizeReferenceScopes(latest);
    const list = latest.frame.creativeReferences ||= [];
    if(frameProjectCreativeReferences(latest).some(reference=>reference.contentHash===contentHash))return latest;
    ensure(list.length < FRAME_PRODUCT_CAPACITY.referenceLibraryItems, `项目参考库最多 ${FRAME_PRODUCT_CAPACITY.referenceLibraryItems} 张`);
    ensure(input.designMode===undefined||input.designMode==='adapt'||input.designMode==='preserve','参考图设计方式无效');
    const type=['character','scene','prop','atmosphere','form'].includes(String(input.type))?input.type as FrameCreativeReference['type']:'form';
    const defaultName=frameReferenceDefaultName(list,list.length,type);
    const name=typeof input.name==='string'&&input.name.trim()?text(input.name,'参考图名称',120):defaultName;
    const note=typeof input.note==='string'&&input.note.trim()?text(input.note,'参考用途',1000):'参考画面构图与视觉关系，具体采用范围请补充。';
    retainFrameCompletedReferenceBasis(latest);
    list.push({id,type,name,note,imagePath:destination,contentHash,scope:'project',designMode:input.designMode==='preserve'?'preserve':'adapt'});
    const result = runtime.saveProject(latest); saved = true; return result;
    } finally {
      if (!saved && destination) await fs.rm(destination,{force:true}).catch(()=>undefined);
      runtime.active.delete(operationId); runtime.closeStoreWhenIdle();
    }
  }
  const reference = references.find(item => item.id === input.id); ensure(reference, '找不到创作参考图');
  const projectReference=frameProjectCreativeReferences(project).some(item=>item.id===reference.id);
  if(projectReference)retainFrameCompletedReferenceBasis(project);
  else for(const [assetId,settings] of Object.entries(project.frame.assetReferences||{}))if(settings.creativeReferenceIds?.includes(reference.id)&&project.frame.completedReferenceBasis)delete project.frame.completedReferenceBasis.assets[assetId];
  if (action === 'frame.references.remove') {
    const settings=Object.entries(project.frame.assetReferences||{}).filter(([,value])=>value.creativeReferenceIds?.includes(reference.id));
    for(const [assetId] of settings)ensure(!runtime.busyScopes?.has(frameAssetWorkScope(project.id,assetId)),'引用这张图片的资产正在编写方案，请等待完成后再移除');
    rememberFrameReferenceAssetUsage(project,reference,settings.map(([assetId])=>assetId),runtime.timestamp?.()||'');
    retainLegacyReferenceUsage(project,reference.id);
    project.frame.creativeReferences=references.filter(item=>item.id!==reference.id);
    for(const [assetId,value] of settings){
      value.creativeReferenceIds=value.creativeReferenceIds!.filter(id=>id!==reference.id);
      const asset=project.assets?.find(item=>item.id===assetId);
      if(asset)delete asset.promptCompilation;
    }
  }
  else {
    ensure(input.name === undefined || typeof input.name === 'string' && input.name.trim() && input.name.length <= 120, '参考名称须为 1–120 字');
    ensure(input.note === undefined || typeof input.note === 'string' && input.note.length <= 1000, '参考用途最多 1000 字');
    ensure(input.type===undefined||['character','scene','prop','atmosphere','form'].includes(String(input.type)), '参考图片类型无效');
    ensure(input.designMode===undefined||input.designMode==='adapt'||input.designMode==='preserve','参考图设计方式无效');
    const type=input.type===undefined?reference.type:input.type as FrameCreativeReference['type'];
    const designMode=input.designMode===undefined?reference.designMode:input.designMode;
    const referenceIndex=Math.max(0,references.findIndex(item=>item.id===reference.id));
    const name=input.name===undefined?frameReferenceDisplayName(reference,references,referenceIndex):input.name.trim(),note=input.note===undefined?reference.note:input.note.trim()||inferredReferenceNote(name),changed=reference.name!==name||reference.note!==note||reference.type!==type||reference.designMode!==designMode;
    if(changed){
      retainLegacyReferenceUsage(project,reference.id);
      Object.assign(reference,{name,note,type,designMode});
      for(const [assetId,value] of Object.entries(project.frame.assetReferences||{}))if(value.creativeReferenceIds?.includes(reference.id)){
        const asset=project.assets?.find(item=>item.id===assetId);
        if(asset)delete asset.promptCompilation;
      }
    }
  }
  return runtime.saveProject(project);
}
