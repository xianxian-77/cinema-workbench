import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';

export async function saveGeneratedImagePng(bytes:Buffer,outputDir:string):Promise<string> {
  await fs.mkdir(outputDir,{recursive:true});
  const filename=path.join(outputDir,`${randomUUID()}.png`);
  const temporary=`${filename}.tmp`;
  try{
    await sharp(bytes,{limitInputPixels:50_000_000}).png().toFile(temporary);
    // A hard link publishes the completed file atomically and fails if the UUID
    // destination already exists, preserving exclusive-create semantics.
    await fs.link(temporary,filename);
    return filename;
  }finally{
    await fs.rm(temporary,{force:true}).catch(()=>undefined);
  }
}
