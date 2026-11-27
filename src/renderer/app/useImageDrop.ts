import {useRef,useState,type DragEvent} from 'react';

export type DroppedImage={file:File;path:string};
type Options={disabled?:boolean;onFiles:(files:DroppedImage[])=>void|Promise<void>;onError:(message:string)=>void;onAsset?:(value:{projectId:string;assetId:string})=>void|Promise<void>};
/** File objects must come from a user drop; never trust a path from text/URLs. */
export function useImageDrop({disabled,onFiles,onError,onAsset}:Options){
 const [active,setActive]=useState(false),lock=useRef(false);
 const supported=(event:DragEvent)=>event.dataTransfer.types.includes('Files')||!!onAsset&&event.dataTransfer.types.includes('application/x-frame-asset');
 return {
  'data-image-drop':true,'data-drop-active':active||undefined,
  onDragOver(event:DragEvent<HTMLElement>){if(!supported(event))return;event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect=disabled?'none':'copy';setActive(!disabled);},
  onDragLeave(event:DragEvent<HTMLElement>){if(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget))setActive(false);},
  async onDrop(event:DragEvent<HTMLElement>){
   if(!supported(event))return;event.preventDefault();event.stopPropagation();setActive(false);if(disabled||lock.current)return;lock.current=true;
   try{
    if(onAsset&&event.dataTransfer.types.includes('application/x-frame-asset')){const value=JSON.parse(event.dataTransfer.getData('application/x-frame-asset'));if(typeof value.projectId!=='string'||typeof value.assetId!=='string')throw Error('无法读取拖入的素材');await onAsset(value);return;}
    const files=Array.from(event.dataTransfer.files);
    if(!files.length)return;
    if(files.some(file=>! /\.(png|jpe?g|webp)$/i.test(file.name)))throw Error('请选择 PNG、JPG 或 WebP 图片');
    const seen=new Set<string>(),images:DroppedImage[]=[];
    for(const file of files){const path=window.studio.pathForFile(file);if(!path)throw Error('无法读取图片，请从本机文件夹拖入');if(!seen.has(path)){seen.add(path);images.push({file,path});}}
    await onFiles(images);
   }catch(error){onError(error instanceof Error?error.message:'图片未能加入，请重试');}finally{lock.current=false;}
  },
 };
}
export function droppedImagePreview(file:File):Promise<string>{return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result||''));reader.onerror=()=>reject(Error('无法读取图片预览'));reader.readAsDataURL(file);});}
