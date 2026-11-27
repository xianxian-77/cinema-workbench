import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {useProductionActions, useProductionData, useProductionEditing} from '../shared';
import {useImageDrop} from '../../app/useImageDrop';
import {captureCompletion} from '../../app/completion-feedback';
import {ReferenceDesignMode,ReferenceTypeChoices} from './ReferenceTypeChoices';
import {forwardRef,useEffect,useImperativeHandle,useRef,useState} from 'react';
import {Check,Plus,RotateCcw} from 'lucide-react';
import {RemovalButton} from '../../app/RemovalButton';
import type {FrameCreativeReference} from '../../../shared/frame-references';
import {frameProjectCreativeReferences,frameReferenceDefaultName,frameReferenceDisplayName,frameReferenceNameIsAutomatic} from '../../../shared/frame-references';

import {Media,useDirty} from '../shared';

import {PhotoStack} from './WorkspaceTool';

export interface ReferenceEditorHandle {save:()=>Promise<boolean>}
export const FrameInputReferences=forwardRef<ReferenceEditorHandle,{inDialog?:boolean;onPicking?:(busy:boolean)=>void}>(function FrameInputReferences({inDialog=false,onPicking},ref) {
  const editor=useRef<ReferenceEditorHandle>(null);
  useImperativeHandle(ref,()=>({save:()=>editor.current?.save()??Promise.resolve(true)}));
  const {act, busy} = useProductionActions(), {project} = useProductionData(), {hasUnsavedScope} = useProductionEditing();
  const refs=frameProjectCreativeReferences(project);
  const [id,setId]=useState(''),[working,setWorking]=useState(false),[error,setError]=useState('');
  const lock=useRef(false), selected=refs.find(ref=>ref.id===id)||refs[0];
  const move=()=>{if(hasUnsavedScope?.('frame-reference')){setError('请先保存或撤销图片修改。');return false;}setError('');return true;};
  const upload=async(incoming?:string[])=>{
    if(lock.current||busy||refs.length>=FRAME_PRODUCT_CAPACITY.referenceLibraryItems||!move())return;
    lock.current=true;setWorking(true);onPicking?.(true);
    try {
      const paths=incoming||await window.studio.call('dialog.files',{kind:'images'});
      if(paths.length>FRAME_PRODUCT_CAPACITY.referenceLibraryItems-refs.length){setError(`参考库最多 ${FRAME_PRODUCT_CAPACITY.referenceLibraryItems} 张`);return;}
      for(const path of paths){
        const result=await act('frame.references.upload',{projectId:project.id,path});
        if(!result){setError('图片未能加入，请重试。');break;}
        setId(result.frame?.creativeReferences?.at(-1)?.id||'');
      }
    } catch(e){setError(e instanceof Error?e.message:String(e));}
    finally {lock.current=false;setWorking(false);onPicking?.(false);}
  };
  const drop=useImageDrop({disabled:!!busy||working,onError:setError,onFiles:files=>upload(files.map(item=>item.path)),onAsset:async value=>{if(value.projectId!==project.id)throw Error('请选择当前项目的素材');const asset=project.assets.find(item=>item.id===value.assetId),image=asset?.revisions.find(item=>item.id===asset.adoptedRevisionId)||asset?.revisions.at(-1);if(!image)throw Error('该素材还没有图片');await upload([image.imagePath]);}});
  return <section {...drop} className="ref-desk" aria-label="剧本参考图">{!inDialog&&<h3>剧本参考图</h3>}
    {!refs.length?<button className="ref-photo-well" type="button" disabled={!!busy||working} onClick={()=>void upload()}><PhotoStack/><strong>{working?'正在添加…':'选择图片'}</strong></button>:
      <div className="ref-layout"><div className="ref-preview-column"><div className="ref-large-preview">{selected&&<Media path={selected.imagePath} projectId={project.id} expandable/>}</div><div className="ref-contact-strip" role="group" aria-label="参考图片">{refs.map(item=><button key={item.id} className="ref-slide" type="button" aria-label={item.name} aria-pressed={item.id===selected?.id} disabled={!!busy||working} onClick={()=>{if(item.id!==selected?.id&&move())setId(item.id);}}><Media path={item.imagePath} projectId={project.id}/></button>)}{refs.length<FRAME_PRODUCT_CAPACITY.referenceLibraryItems&&<button type="button" className="ref-add" aria-label="继续上传参考图" title="继续上传参考图" disabled={!!busy||working} onClick={()=>void upload()}><Plus size={20}/></button>}</div></div>
      {selected&&<ReferenceEditor ref={editor} key={JSON.stringify([selected.id,selected.name,selected.type,selected.note,selected.designMode])} reference={selected} references={refs} showSave blocked={working} onChange={()=>setError('')}/>}</div>}
    {error&&<p className="script-feedback" role="alert">{error}</p>}
  </section>;
});
const ReferenceEditor=forwardRef<ReferenceEditorHandle,{reference:FrameCreativeReference;references:FrameCreativeReference[];showSave:boolean;blocked:boolean;onChange:()=>void}>(function ReferenceEditor({reference,references,showSave,blocked,onChange},ref){
  const {act, busy} = useProductionActions(), {project} = useProductionData();
  const index=Math.max(0,references.findIndex(item=>item.id===reference.id)),initialName=frameReferenceDisplayName(reference,references,index);
  const [name,setName]=useState(initialName),[note,setNote]=useState(reference.note),[type,setType]=useState(reference.type),[designMode,setDesignMode]=useState(reference.designMode||'adapt'),[error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const changed=name!==reference.name||note!==reference.note||type!==reference.type||designMode!==(reference.designMode||'adapt'),disabled=blocked||!!busy;
  const signature=JSON.stringify([name,note,type,designMode]),savedSignature=useRef('');
  useDirty(`frame-reference-${reference.id}`,changed);
  const savingRef=useRef(false),saveRef=useRef<(announce:boolean)=>Promise<boolean>>(async()=>false);
  const save=async(announce=true)=>{
    const done=announce?captureCompletion():undefined;
    if(disabled||savingRef.current)return false;
    if(!changed)return true;
    if(!name.trim()||!note.trim()){if(announce)setError('请填写名称和图片用途。');return false;}
    savingRef.current=true;setSaving(true);
    try{
      if(!await act('frame.references.update',{projectId:project.id,id:reference.id,name,note,type,designMode})){setError('图片修改未保存，请重试。');return false;}
      savedSignature.current=signature;
      done?.();return true;
    }finally{savingRef.current=false;setSaving(false);}
  };
  saveRef.current=save;
  const latest=useRef({signature,changed,disabled,valid:!!name.trim()&&!!note.trim()});
  latest.current={signature,changed,disabled,valid:!!name.trim()&&!!note.trim()};
  useEffect(()=>{
    if(!changed||disabled||!name.trim()||!note.trim())return;
    const timer=setTimeout(()=>{void saveRef.current(false);},500);
    return()=>clearTimeout(timer);
  },[name,note,type,designMode,changed,disabled]);
  useEffect(()=>()=>{if(latest.current.signature!==savedSignature.current&&latest.current.changed&&!latest.current.disabled&&latest.current.valid)void saveRef.current(false);},[]);
  useImperativeHandle(ref,()=>({save}));
  return <div className="ref-editor">
    <label>名称<input disabled={disabled} value={name} maxLength={120} placeholder="例如：红虫角色参考" onChange={e=>{setName(e.target.value);onChange();}}/><small>这个名称会显示在剧本和资产引用中。</small></label>
    <ReferenceTypeChoices value={type} disabled={disabled} onChange={value=>{setType(value);if(frameReferenceNameIsAutomatic(name))setName(frameReferenceDefaultName(references,index,value));onChange();}}/>
    <ReferenceDesignMode value={designMode} disabled={disabled} onChange={value=>{setDesignMode(value);onChange();}}/>
    <label className="ref-usage">图片用途<textarea disabled={disabled} rows={4} placeholder="采用哪些内容，保留或排除哪些内容…" value={note} maxLength={1000} onChange={e=>{setNote(e.target.value);onChange();}}/></label>
    <div className="ref-actions"><RemovalButton label="移除剧本参考图" title="移除剧本参考图，保留资产图片和已有方案" disabled={disabled} onClick={async()=>{if(!await act('frame.references.remove',{projectId:project.id,id:reference.id}))setError('未能移除剧本参考图，请重试。');}}/>
      {changed&&<><button className="script-icon" aria-label="撤销本次修改" title="撤销本次修改" disabled={disabled} onClick={()=>{setName(initialName);setType(reference.type);setDesignMode(reference.designMode||'adapt');setNote(reference.note);setError('');onChange();}}><RotateCcw size={16}/></button>
      {showSave&&<button className="script-primary" disabled={disabled||saving||!name.trim()||!note.trim()} onClick={()=>void save()}><Check size={15}/>{saving?'保存中…':'保存'}</button>}</>}
    </div>{error&&<p className="script-feedback" role="alert">{error}</p>}
  </div>;
});
