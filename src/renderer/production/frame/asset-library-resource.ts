import {useEffect, useRef, useState} from 'react';
import type {FrameAssetLibraryReadInput, FrameAssetLibraryView} from '../../../shared/frame-asset-library';
import {call} from '../shared';

export const ASSET_LIBRARY_PAGE_SIZE = 40;

export function useAssetScopeActive(scope:string) {
  const current=useRef(scope),mounted=useRef(true);current.current=scope;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  return ()=>mounted.current&&current.current===scope;
}

export function useAssetLibraryPage(input: FrameAssetLibraryReadInput, enabled = true, revision?: unknown) {
  const [page,setPage]=useState<FrameAssetLibraryView>(),[error,setError]=useState(''),[loading,setLoading]=useState(false),[epoch,setEpoch]=useState(0);
  const key=JSON.stringify(input);
  useEffect(()=>{
    let active=true;
    setPage(undefined);setError('');
    if(!enabled){setLoading(false);return;}
    setLoading(true);
    void call('frame.library.read',JSON.parse(key) as FrameAssetLibraryReadInput).then(value=>{
      if(active){setPage(value);if(!value)setError('资产库读取失败，请重试');}
    }).catch(reason=>{if(active)setError(reason instanceof Error?reason.message:'资产库读取失败，请重试');}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[key,enabled,revision,epoch]);
  return {page,error,loading,reload:()=>setEpoch(value=>value+1)};
}
