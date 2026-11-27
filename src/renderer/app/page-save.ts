import {useLayoutEffect} from 'react';

const writes=new Set<()=>Promise<boolean>>();
export function usePageSave(dirty:boolean,write:()=>Promise<boolean>){
  useLayoutEffect(()=>{
    if(!dirty)return;
    writes.add(write);
    return ()=>{writes.delete(write)};
  },[dirty,write]);
}
export async function saveWorkspacePages(){
  for(const write of [...writes])if(!await write())return false;
  return true;
}
