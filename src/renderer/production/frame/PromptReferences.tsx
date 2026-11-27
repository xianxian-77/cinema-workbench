import type {FrameReferenceBinding} from '../../../shared/frame-reference-bindings';
import {useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {ImageOff} from 'lucide-react';
import type {ProductionProject} from '../../../shared/production-types';
import {frameAssetAdoptedRevision} from '../../../shared/frame-asset-state';
import {Media} from '../shared';
import {usePageVisibility} from '../../app/PageVisibility';

type Props={project:ProductionProject;referenceAssetIds:string[];referenceBindings?:FrameReferenceBinding[]};

/** The authored @ number is the index in this segment, never the project asset order. */
export function ReferenceChip({project,assetId,number,inline=false,previewable=true,referenceBindings}:{project:ProductionProject;assetId?:string;number:number;inline?:boolean;previewable?:boolean;referenceBindings?:FrameReferenceBinding[]}){
  const asset=project.assets.find(item=>item.id===assetId);
  const fixed=referenceBindings?.find(binding=>binding.assetId===assetId);
  const revision=fixed?.creativeReference&&fixed.imagePath?{imagePath:fixed.imagePath,number:1}:asset&&(referenceBindings!==undefined?asset.revisions.find(item=>item.id===fixed?.revisionId):frameAssetAdoptedRevision(asset));
  const [position,setPosition]=useState<{left:number;top:number}|null>(null);
  const anchor=useRef<HTMLButtonElement>(null),preview=useRef<HTMLElement>(null);
  const closing=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const restoringFocus=useRef(false);
  const pageVisible=usePageVisibility();
  const id=useId(),name=fixed?.creativeReference?fixed.name:asset?.name||'素材不可用',alias='@图片'+number;
  const cancelClose=()=>{clearTimeout(closing.current);};
  const viewingImage=()=>!!document.querySelector('dialog.image-viewer:modal');
  const close=()=>{cancelClose();setPosition(null);};
  const open=()=>{
    if(!pageVisible)return;
    cancelClose();const rect=anchor.current?.getBoundingClientRect();if(!rect)return;
    const width=Math.min(280,innerWidth-24),height=248;
    setPosition({left:Math.max(12,Math.min(innerWidth-width-12,rect.left+rect.width/2-width/2)),top:rect.top>=height+12?rect.top-height-8:Math.min(innerHeight-height-12,rect.bottom+8)});
  };
  const leave=()=>{cancelClose();closing.current=setTimeout(()=>{if(!viewingImage()&&!anchor.current?.matches(':hover,:focus-visible')&&!preview.current?.matches(':hover,:focus-within'))setPosition(null);},140);};
  useEffect(()=>()=>clearTimeout(closing.current),[]);
  useEffect(()=>{if(!pageVisible){clearTimeout(closing.current);setPosition(null);}},[pageVisible]);
  useEffect(()=>{
    if(!position)return;
    // Media owns a native top-layer dialog, outside this portal's DOM subtree.
    const outside=(event:PointerEvent)=>{if(viewingImage())return;if(event.target instanceof Node&&!anchor.current?.contains(event.target)&&!preview.current?.contains(event.target))close();};
    const resize=()=>{if(!viewingImage())close();};
    const scroll=(event:Event)=>{if(viewingImage()||event.target instanceof Node&&preview.current?.contains(event.target))return;close();};
    document.addEventListener('pointerdown',outside,true);window.addEventListener('resize',resize);window.addEventListener('scroll',scroll,true);
    return()=>{document.removeEventListener('pointerdown',outside,true);window.removeEventListener('resize',resize);window.removeEventListener('scroll',scroll,true);};
  },[!!position]);
  const content=<>
    <span className="prompt-reference-thumb" aria-hidden="true">{revision?<Media projectId={project.id} path={revision.imagePath} eager/>:<ImageOff size={16}/>}</span>
    <span><b>{alias}</b>{!inline&&<small>{name}{fixed?.creativeReference?' · 剧本参考图':referenceBindings!==undefined?(revision&&'id' in revision?` · ${fixed?.selectionMode==='follow'?'当前选用':'固定'} v${revision.number}${fixed?.selectionMode!=='follow'&&asset?.adoptedRevisionId!==revision.id?' · 已有其他采用版本':''}`:' · 固定图片缺失'):''}</small>}</span>
  </>;
  if(!previewable)return <span className={'prompt-reference-chip is-static'+(inline?' is-inline':'')} aria-label={`${alias} · ${name}${revision?` · 版本 ${revision.number}`:''}`}>{content}</span>;
  return <>
    <button ref={anchor} type="button" className={'prompt-reference-chip'+(inline?' is-inline':'')} aria-label={`${alias} · ${name}${revision?` · 版本 ${revision.number}`:''}`} aria-expanded={!!position} aria-controls={position?id:undefined} onMouseEnter={open} onMouseLeave={leave} onFocus={()=>{if(restoringFocus.current){restoringFocus.current=false;return;}open();}} onBlur={leave} onClick={open} onKeyDown={event=>{if(event.key==='Escape'&&position){event.preventDefault();event.stopPropagation();close();}}}>
      {content}
    </button>
    {position&&createPortal(<figure ref={preview} id={id} className="prompt-reference-preview" style={position} aria-label={`${alias} 素材预览`} onMouseEnter={cancelClose} onMouseLeave={leave} onFocus={cancelClose} onBlur={leave} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();restoringFocus.current=true;anchor.current?.focus({preventScroll:true});}}}>
      <header><b>{alias}</b><span>{name}</span></header>
      <div className="prompt-reference-preview-image">{revision?<Media projectId={project.id} path={revision.imagePath} expandable eager/>:<ImageOff size={40}/>}</div>
      <figcaption>{revision?`版本 ${revision.number} · ${referenceBindings!==undefined?(fixed?.selectionMode==='follow'?'跟随当前选用':'本段固定'):'已采用'}`:'未采用图片'}</figcaption>
    </figure>,document.body)}
  </>;
}

export function PromptReferenceShelf({project,referenceAssetIds,referenceBindings}:Props){
  if(!referenceAssetIds.length)return null;
  return <div className="prompt-reference-shelf" role="group" aria-label="本段素材绑定">{referenceAssetIds.map((id,index)=><ReferenceChip key={`${index}:${id}`} project={project} assetId={id} number={index+1} referenceBindings={referenceBindings}/>)}</div>;
}

export function PromptReferenceText({project,referenceAssetIds,text,referenceBindings}:Props&{text:string}){
  const parts=text.split(/([@＠]图片\s*[0-9０-９]+)/gu);
  return <div className="prompt-reference-text">{parts.map((part,index)=>{
    const match=part.match(/^[@＠]图片\s*([0-9０-９]+)$/u);
    if(!match)return part;
    const number=Number(match[1].normalize('NFKC'));
    return <ReferenceChip key={index} project={project} assetId={referenceAssetIds[number-1]} number={number} referenceBindings={referenceBindings} inline/>;
  })}</div>;
}
