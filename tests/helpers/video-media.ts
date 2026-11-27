import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {runtimePaths} from '../../src/main/runtime';

const runtime=runtimePaths(path.resolve('resources'));
export const mediaTestFfmpeg=runtime.ffmpeg;
export const mediaTestFfprobe=runtime.ffprobe;
const run=promisify(execFile),samples=new Map<string,Promise<Buffer>>();
export async function writeTestVideo(filename:string,duration=10):Promise<void>{
  const key=String(duration);
  if(!samples.has(key))samples.set(key,(async()=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),'valid-video-sample-')),source=path.join(directory,'sample.mp4');
    try{
      await run(mediaTestFfmpeg,['-v','error','-y','-f','lavfi','-i',`color=c=red:s=160x90:r=10:d=${duration}`,'-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',source]);
      return await fs.readFile(source);
    }finally{await fs.rm(directory,{recursive:true,force:true});}
  })());
  await fs.writeFile(filename,await samples.get(key)!);
}
