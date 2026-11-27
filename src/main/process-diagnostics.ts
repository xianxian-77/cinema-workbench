import {appendFileSync, mkdirSync, renameSync, rmSync, statSync} from 'node:fs';
import path from 'node:path';

type ProcessEvent='started'|'clean-exit'|'renderer-gone'|'child-gone'|'main-fatal';
const reasons=new Set(['clean-exit','abnormal-exit','killed','crashed','oom','launch-failed','integrity-failure']);

export function createProcessDiagnostics(dataDirectory:string){
  const directory=path.join(dataDirectory,'diagnostics');
  const filename=path.join(directory,'process-events.jsonl');
  const rotate=(from:string,to:string)=>{if(statSync(from,{throwIfNoEntry:false}))renameSync(from,to);};
  return {
    record(event:ProcessEvent,reason?:string){
      try{
        mkdirSync(directory,{recursive:true,mode:0o700});
        if((statSync(filename,{throwIfNoEntry:false})?.size||0)>256*1024){
          rmSync(`${filename}.previous.3`,{force:true});
          rotate(`${filename}.previous.2`,`${filename}.previous.3`);
          rotate(`${filename}.previous`,`${filename}.previous.2`);
          renameSync(filename,`${filename}.previous`);
        }
        appendFileSync(filename,JSON.stringify({at:new Date().toISOString(),event,...(reason?{reason:reasons.has(reason)?reason:'other'}:{})})+'\n',{mode:0o600});
        return true;
      }catch{return false;}
    },
  };
}
