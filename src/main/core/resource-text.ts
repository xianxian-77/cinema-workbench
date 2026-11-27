import {promises as fs} from 'node:fs';
import {BoundedCache} from './bounded-cache';

const texts=new BoundedCache<string,{signature:string;text:string}>(64);

export async function readResourceText(filename:string):Promise<string> {
  const real=await fs.realpath(filename);
  const signatureOf=async()=>{
    const stat=await fs.stat(real,{bigint:true});
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  };
  const signature=await signatureOf();
  const cached=texts.get(real);
  if(cached?.signature===signature)return cached.text;
  const text=await fs.readFile(real,'utf8');
  if(await signatureOf()===signature)texts.set(real,{signature,text});
  return text;
}
