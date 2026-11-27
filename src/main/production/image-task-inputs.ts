import {constants,promises as fs} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {ensure} from '../core/files';
import type {ProductionAsset,ProductionProject,ProductionTask} from '../../shared/production-types';
import {frameAssetInEpisode} from '../../shared/frame-asset-state';
import {FRAME_PRODUCT_CAPACITY} from '../../shared/frame-production';
import {record} from './validation';
import type {MediaExecutionPort} from './media-execution-port';
import {promptFileHash} from './prompt-compilation';

type ImageInputPort=Pick<MediaExecutionPort,'projectRoot'|'resolveAsset'>;

export function tileEditReferences(raw:unknown,project:ProductionProject,asset:ProductionAsset,base:ProductionAsset['revisions'][number]|undefined) {
  const paths:string[]=[],externalPaths=new Set<string>(),revisionIds:string[]=[],assetIds:string[]=[];
  if(raw!==undefined){
    ensure(project.frame&&asset.atmospherePanel&&base,'附加改图参考仅用于编辑已选氛围裁图');
    ensure(Array.isArray(raw)&&raw.length<FRAME_PRODUCT_CAPACITY.referenceSelectionItems,`基图和附加参考合计最多 ${FRAME_PRODUCT_CAPACITY.referenceSelectionItems} 张`);
    for(const item of raw){
      const ref=record(item);
      let filename:string;
      if('path' in ref){
        ensure(Object.keys(ref).length===1&&typeof ref.path==='string'&&path.isAbsolute(ref.path)&&ref.path.length<=3000,'请选择或拖入本机参考图片');
        filename=ref.path;
        externalPaths.add(filename);
      }else{
        const source=project.assets.find(candidate=>candidate.id===ref.assetId);
        ensure(source&&!source.library?.mergedIntoId&&frameAssetInEpisode(project,source),'参考资产不属于当前项目或分集');
        const revision=source.revisions.find(candidate=>candidate.id===ref.revisionId);
        ensure(revision?.imagePath,`参考资产「${source.name}」的所选版本不可用`);
        filename=revision.imagePath;
        if(!assetIds.includes(source.id))assetIds.push(source.id);
        revisionIds.push(revision.id);
      }
      ensure(filename!==base.imagePath&&!paths.includes(filename),'同一张图片不能重复作为改图参考');
      paths.push(filename);
    }
  }
  return {paths,externalPaths,revisionIds,assetIds};
}

async function copyExternalEditImage(filename:string,destinationStem:string):Promise<string> {
  const file=await fs.open(filename,constants.O_RDONLY|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    ensure(stat.isFile()&&stat.size>0&&stat.size<=40*1024*1024,'外部参考图须为 40 MB 以内的普通图片');
    const bytes=await file.readFile();
    ensure(stat.size===bytes.length,'读取时参考文件大小已变化，请重新选择');
    const image=sharp(bytes,{limitInputPixels:100_000_000});
    const metadata=await image.metadata().catch(()=>undefined);
    ensure(metadata?.width&&metadata.height&&['png','jpeg','webp'].includes(metadata.format||''),'请选择 PNG、JPEG 或 WebP 图片');
    await image.resize(1,1).raw().toBuffer();
    const destination=`${destinationStem}.${metadata.format}`;
    await fs.writeFile(destination,bytes,{flag:'wx'});
    return destination;
  }finally{await file.close();}
}

export async function freezeImageTaskInputs(runtime:ImageInputPort,task:ProductionTask,expected?:readonly string[],externalPaths?:ReadonlySet<string>):Promise<void> {
  const originals=task.inputImagePaths||[];
  if(expected)ensure(expected.length===originals.length,'原任务参考图数量已变化');
  const directory=path.join(runtime.projectRoot(task.projectId),'generations',task.id,'inputs');
  if(originals.length)await fs.mkdir(directory,{recursive:true});
  const inputs:NonNullable<ProductionTask['frozenImageInputs']>=[];
  try{
    for(const [index,filename] of originals.entries()){
      const stem=path.join(directory,`reference-${index}`);
      let destination:string;
      if(externalPaths?.has(filename)){
        destination=await copyExternalEditImage(filename,stem);
        originals[index]=destination;
      }else{
        const source=await runtime.resolveAsset(task.projectId,filename);
        destination=stem+path.extname(source.filename);
        await fs.copyFile(source.filename,destination,constants.COPYFILE_EXCL);
      }
      const input={path:destination,hash:''};inputs.push(input);
      input.hash=await promptFileHash(destination);
      ensure(!expected||input.hash===expected[index],'参考图内容或顺序已变化，请重新核对原图');
    }
    task.frozenImageInputs=inputs;
  }catch(error){
    await Promise.all(inputs.map(input=>fs.rm(input.path,{force:true})));
    throw error;
  }
}

export function imageTaskReferencePaths(task:ProductionTask):string[] {
  return task.frozenImageInputs?.map(input=>input.path)??task.inputImagePaths??[];
}

export async function verifyImageTaskInputs(runtime:Pick<ImageInputPort,'resolveAsset'>,task:ProductionTask,signal?:AbortSignal):Promise<void> {
  const inputs=task.frozenImageInputs;
  if(!inputs)return;
  ensure(inputs.length===(task.inputImagePaths?.length??0),'原任务的固定图片清单不完整');
  for(const input of inputs){
    const source=await runtime.resolveAsset(task.projectId,input.path);
    ensure(await promptFileHash(source.filename,signal)===input.hash,'原任务冻结的参考图内容已变化，未提交图片生成');
  }
}
