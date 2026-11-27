import {createReadStream, promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {promptFileHash} from '../prompt-compilation';
import {ensure} from '../../core/files';

export async function prepareAtmospherePlanningImages(images:string[],cacheDirectory:string,signal?:AbortSignal):Promise<{path:string;sourceHash:string}[]> {
  await fs.mkdir(cacheDirectory,{recursive:true,mode:0o700});
  const prepared:Array<{path:string;sourceHash:string}>=[];
  for(const source of images){
    signal?.throwIfAborted();
    const hash=createHash('sha256');
    let originalBytes=0;
    // Stream once for a deterministic content hash and byte budget, then let
    // Sharp decode only when a cached thumbnail is actually needed. This trades
    // one extra sequential read for bounded memory on large source images.
    for await(const chunk of createReadStream(source,{signal})){
      hash.update(chunk);
      originalBytes+=chunk.length;
    }
    signal?.throwIfAborted();
    const digest=hash.digest('hex');
    const target=path.join(cacheDirectory,`atmosphere-planning-v1-${digest}.webp`);
    const cached=await fs.stat(target).then(info=>info.isFile()&&info.size>0).catch(()=>false);
    if(cached){
      prepared.push({path:target,sourceHash:digest});
      continue;
    }
    const temporary=`${target}.${process.pid}.${randomUUID()}.tmp`;
    try{
      const {size}=await sharp(source,{limitInputPixels:100_000_000})
        .rotate()
        .resize({width:720,height:720,fit:'inside',withoutEnlargement:true})
        .webp({quality:82,effort:4})
        .toFile(temporary);
      signal?.throwIfAborted();
      ensure(await promptFileHash(source,signal)===digest,'准备氛围图参考时文件内容已变化，请重试');
      if(size<originalBytes){
        await fs.chmod(temporary,0o600);
        await fs.rename(temporary,target);
        prepared.push({path:target,sourceHash:digest});
      }else prepared.push({path:source,sourceHash:digest});
    }finally{
      await fs.rm(temporary,{force:true}).catch(()=>undefined);
    }
  }
  return prepared;
}
