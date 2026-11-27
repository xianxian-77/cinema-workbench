import {createHash} from 'node:crypto';
import sharp from 'sharp';

const MAX_CACHE_BYTES=64*1024*1024;
const MAX_CACHE_ENTRIES=32;
const encodedImages=new Map<string,Buffer>();
let cacheBytes=0;
const encodedLosslessWebps=new Map<string,Buffer>();
let losslessWebpCacheBytes=0;

export interface PreparedInlineReference {
  bytes: Buffer;
  mimeType: 'image/png'|'image/jpeg'|'image/webp';
}

export async function prepareImageReferencePng(original:Buffer,limitInputPixels?:number):Promise<Buffer> {
  const key=`png-v1:${limitInputPixels??'default'}:${createHash('sha256').update(original).digest('hex')}`;
  const cached=encodedImages.get(key);
  if(cached){
    encodedImages.delete(key);encodedImages.set(key,cached);
    return Buffer.from(cached);
  }
  const encoded=await sharp(original,limitInputPixels===undefined?undefined:{limitInputPixels}).png().toBuffer();
  if(encoded.length<=MAX_CACHE_BYTES){
    const previous=encodedImages.get(key);
    if(previous){cacheBytes-=previous.length;encodedImages.delete(key);}
    while(encodedImages.size&&(cacheBytes+encoded.length>MAX_CACHE_BYTES||encodedImages.size>=MAX_CACHE_ENTRIES)){
      const oldest=encodedImages.keys().next().value!;
      cacheBytes-=encodedImages.get(oldest)!.length;encodedImages.delete(oldest);
    }
    encodedImages.set(key,Buffer.from(encoded));cacheBytes+=encoded.length;
  }
  return encoded;
}

async function prepareImageReferenceLosslessWebp(original:Buffer,limitInputPixels:number|undefined,signal?:AbortSignal):Promise<Buffer> {
  const key=`lossless-webp-v1:${limitInputPixels??'default'}:${createHash('sha256').update(original).digest('hex')}`;
  const cached=encodedLosslessWebps.get(key);
  if(cached){
    encodedLosslessWebps.delete(key);encodedLosslessWebps.set(key,cached);
    return Buffer.from(cached);
  }
  signal?.throwIfAborted();
  const pipeline=sharp(original,limitInputPixels===undefined?undefined:{limitInputPixels});
  const abort=()=>pipeline.destroy();
  signal?.addEventListener('abort',abort,{once:true});
  try{
    const encoded=await pipeline.webp({lossless:true,effort:6}).toBuffer();
    signal?.throwIfAborted();
    const originalPixels=await sharp(original,limitInputPixels===undefined?undefined:{limitInputPixels}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    const encodedPixels=await sharp(encoded).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    if(originalPixels.info.width!==encodedPixels.info.width||originalPixels.info.height!==encodedPixels.info.height||
      originalPixels.info.channels!==encodedPixels.info.channels||!originalPixels.data.equals(encodedPixels.data))return original;
    if(encoded.length<=MAX_CACHE_BYTES){
      while(encodedLosslessWebps.size&&(losslessWebpCacheBytes+encoded.length>MAX_CACHE_BYTES||encodedLosslessWebps.size>=MAX_CACHE_ENTRIES)){
        const oldest=encodedLosslessWebps.keys().next().value!;
        losslessWebpCacheBytes-=encodedLosslessWebps.get(oldest)!.length;encodedLosslessWebps.delete(oldest);
      }
      encodedLosslessWebps.set(key,Buffer.from(encoded));losslessWebpCacheBytes+=encoded.length;
    }
    return encoded;
  }finally{
    signal?.removeEventListener('abort',abort);
    pipeline.destroy();
  }
}

async function directReference(original:Buffer,limitInputPixels?:number):Promise<PreparedInlineReference> {
  const metadata=await sharp(original,limitInputPixels===undefined?undefined:{limitInputPixels}).metadata();
  if((metadata.pages||1)!==1)return {bytes:await prepareImageReferencePng(original,limitInputPixels),mimeType:'image/png'};
  if(metadata.format==='png')return {bytes:original,mimeType:'image/png'};
  if(metadata.format==='jpeg')return {bytes:original,mimeType:'image/jpeg'};
  if(metadata.format==='webp')return {bytes:original,mimeType:'image/webp'};
  return {bytes:await prepareImageReferencePng(original,limitInputPixels),mimeType:'image/png'};
}

/** Keep order and every reference; use only pixel-identical request copies, never lossy JPEG conversion. */
export async function prepareImageReferencesForInlineUpload(originals:Buffer[],maxTotalBytes:number,limitInputPixels?:number,signal?:AbortSignal):Promise<PreparedInlineReference[]> {
  signal?.throwIfAborted();
  const direct:PreparedInlineReference[]=[];
  let directBytes=0;
  for(const original of originals){
    const prepared=await directReference(original,limitInputPixels);
    signal?.throwIfAborted();
    directBytes+=prepared.bytes.length;
    direct.push(prepared);
  }
  if(directBytes<=maxTotalBytes)return direct;
  const targetBytes=Math.max(1,Math.floor(maxTotalBytes*.95));
  const lossless:PreparedInlineReference[]=[];
  let total=0;
  for(const [index,original] of originals.entries()){
    const current=direct[index];
    let prepared=current;
    if(current.mimeType==='image/png'){
      const bytes=await prepareImageReferenceLosslessWebp(original,limitInputPixels,signal);
      if(bytes.length<current.bytes.length)prepared={bytes,mimeType:'image/webp'};
    }
    signal?.throwIfAborted();
    total+=prepared.bytes.length;
    lossless.push(prepared);
  }
  if(total<=targetBytes)return lossless;
  throw new Error(`参考图片在无损优化后仍超过生图接口的 ${Math.round(maxTotalBytes/1024/1024)} MB 总量上限；原图与全部素材已保留，请减少关联图片`);
}
