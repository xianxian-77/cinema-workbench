import {useEffect,useRef,useState} from 'react';

/** Delay expensive preview reads until the placeholder is near the viewport. */
export function useNearViewport<T extends Element>(key:string,rootMargin='240px'){
  const ref=useRef<T>(null);
  const [visibleKey,setVisibleKey]=useState('');
  const visible=typeof IntersectionObserver==='undefined'||visibleKey===key;
  useEffect(()=>{
    if(typeof IntersectionObserver==='undefined')return;
    const node=ref.current;
    if(!node){setVisibleKey(key);return;}
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(entry=>entry.isIntersecting))return;
      setVisibleKey(key);observer.disconnect();
    },{rootMargin});
    observer.observe(node);
    return()=>observer.disconnect();
  },[key,rootMargin]);
  return [ref,visible] as const;
}
