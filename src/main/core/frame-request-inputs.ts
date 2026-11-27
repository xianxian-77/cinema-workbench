import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import type {FrameRequestLimits} from '../../shared/frame-request-limits';
import {ensure,sha256} from './files';
import {prepareLosslessAttachments,withAttachmentImage} from './model-attachments';

export interface PreparedFrameRequestImages {
  images: string[];
  optimized: boolean;
}

async function totalBytes(images:string[],signal?:AbortSignal):Promise<number> {
  let bytes=0;
  for(const filename of images){
    signal?.throwIfAborted();
    const stat=await fs.stat(filename);
    signal?.throwIfAborted();
    ensure(stat.isFile()&&stat.size>0,'参考图片不可读，本次未删除参考图或改为纯文字生成');
    bytes+=stat.size;
  }
  return bytes;
}

export async function assertFrameRequestImages(images: string[], limits: FrameRequestLimits, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  ensure(images.length<=limits.maxImages,`本次创作包含 ${images.length} 张参考图，超过已配置的单次 ${limits.maxImages} 张上限；全部素材已保留，请调整选择或服务容量`);
  let bytes=0;
  for(const filename of images){
    signal?.throwIfAborted();
    const stat=await fs.stat(filename);
    signal?.throwIfAborted();
    ensure(stat.isFile()&&stat.size>0,'参考图片不可读，本次未删除参考图或改为纯文字生成');
    bytes+=stat.size;
    ensure(bytes<limits.maxImageMiB*1024*1024,`参考图片总量过大，达到已配置的 ${limits.maxImageMiB} MiB 上限；全部素材已保留，请减少图片或调高请求容量`);
  }
}

async function prepareFrameRequestImage(source:string,metadata:{width?:number;height?:number},cacheDirectory:string,maxEdge:number,quality:number,signal?:AbortSignal):Promise<string> {
  signal?.throwIfAborted();
  const original=await fs.readFile(source,{signal});
  signal?.throwIfAborted();
  const digest=sha256(original);
  const target=path.join(cacheDirectory,`frame-request-v1-${digest}-${maxEdge}-${quality}.webp`);
  const cached=await fs.stat(target).then(info=>info.isFile()&&info.size>0).catch(()=>false);
  signal?.throwIfAborted();
  if(cached)return target;
  await fs.mkdir(cacheDirectory,{recursive:true,mode:0o700});
  signal?.throwIfAborted();
  const temporary=`${target}.${randomUUID()}.tmp`;
  try{
    const encoded=await withAttachmentImage(sharp(original,{limitInputPixels:100_000_000}),signal,image=>image
      .rotate()
      .resize({width:Math.min(maxEdge,metadata.width||maxEdge),height:Math.min(maxEdge,metadata.height||maxEdge),fit:'inside',withoutEnlargement:true})
      .webp({quality,effort:4,smartSubsample:true})
      .toBuffer());
    await fs.writeFile(temporary,encoded,{mode:0o600,signal});
    signal?.throwIfAborted();
    await fs.rename(temporary,target);
    signal?.throwIfAborted();
    return encoded.length<original.length?target:source;
  }catch(error){
    signal?.throwIfAborted();
    throw new Error(`参考图片自动优化失败：${error instanceof Error?error.message:String(error)}；原图未修改`,{cause:error});
  }finally{
    await fs.rm(temporary,{force:true}).catch(()=>undefined);
  }
}

/** Preserve every source and its order; only request attachments may be reduced when the service budget is exceeded. */
export async function prepareFrameRequestImages(images:string[],limits:FrameRequestLimits,cacheDirectory:string,signal?:AbortSignal):Promise<PreparedFrameRequestImages> {
  signal?.throwIfAborted();
  ensure(images.length<=limits.maxImages,`本次创作包含 ${images.length} 张参考图，超过已配置的单次 ${limits.maxImages} 张上限；全部素材已保留，请调整选择或服务容量`);
  if(!images.length)return {images,optimized:false};
  const rawBytes=await totalBytes(images,signal);
  const limitBytes=limits.maxImageMiB*1024*1024;
  if(rawBytes<limitBytes)return {images,optimized:false};
  const targetBytes=Math.max(1,Math.floor(limitBytes*.95));
  const lossless=await prepareLosslessAttachments(images,cacheDirectory,signal);
  if(await totalBytes(lossless,signal)<targetBytes)return {images:lossless,optimized:true};
  const metadata=await Promise.all(images.map(async source=>{
    signal?.throwIfAborted();
    const original=await fs.readFile(source,{signal});
    signal?.throwIfAborted();
    const info=await withAttachmentImage(sharp(original,{limitInputPixels:100_000_000}),signal,image=>image.metadata());
    return {width:info.width,height:info.height};
  }));
  const candidates=[
    ...[1800,1400,1100,850,650].flatMap(maxEdge=>[88,78,68].map(quality=>({maxEdge,quality}))),
  ];
  for(const candidate of candidates){
    signal?.throwIfAborted();
    const prepared:string[]=[];
    for(const [index,source] of images.entries())prepared.push(await prepareFrameRequestImage(source,metadata[index],cacheDirectory,candidate.maxEdge,candidate.quality,signal));
    if(await totalBytes(prepared,signal)<targetBytes)return {images:prepared,optimized:true};
  }
  throw new Error(`参考图片自动优化后仍超过已配置的 ${limits.maxImageMiB} MiB 上限；原图与全部素材已保留，请减少关联图片或调高请求容量`);
}
