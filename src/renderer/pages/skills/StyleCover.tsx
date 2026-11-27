import {useEffect,useRef,useState} from 'react';
import type {SkillRecord} from '../../../shared/types';
import {ArchiveArt} from '../library/ArchiveArt';

const covers=new Map<string,string>();
/** Use actual sample frames when available; never fabricate a style's example image. */
export function StyleCover({skill}:{skill:SkillRecord}){
 const element=useRef<HTMLSpanElement>(null),key=skill.id+':'+skill.version;
 const [source,setSource]=useState(covers.get(key)||'');
 useEffect(()=>{
  let active=true,started=false;setSource(covers.get(key)||'');
  const load=async()=>{
   if(started||covers.has(key))return;started=true;
   try{
    const detail=await window.studio.call('skills.get',{id:skill.id});
    const files=detail.files.filter(file=>/\.(png|jpe?g|webp)$/i.test(file.path)&&!/(?:^|\/)(?:icon|logo|thumbnail)[^/]*$/i.test(file.path));
    const file=files.find(file=>/(?:sample|gallery|frame|evidence)/i.test(file.path))||files[0];
    if(!file)return;
    const url=await window.studio.call('skills.asset',{id:skill.id,path:file.path});
    if(active){covers.set(key,url);setSource(url);}
   }catch{/* The established illustration remains usable for offline/no-sample assets. */}
  };
  if(typeof IntersectionObserver==='undefined'){void load();return()=>{active=false;};}
  const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){observer.disconnect();void load();}},{rootMargin:'160px'});
  if(element.current)observer.observe(element.current);
  return()=>{active=false;observer.disconnect();};
 },[key,skill.id]);
 return <span className="style-cover" ref={element}>{source?<img src={source} alt="" loading="lazy" onError={()=>{covers.delete(key);setSource('');}}/>:<ArchiveArt film={skill.template==='film'}/>}</span>;
}
