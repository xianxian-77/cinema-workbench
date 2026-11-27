import {useEffect,useId,useRef,useState,type DragEvent,type ReactNode} from 'react';
import {FolderOpen,LoaderCircle,ArrowRight,Undo2} from 'lucide-react';
import {call,text as errorText} from '../shared';
import {ScriptDialog} from './ScriptDialog';
import {storyInputProblem,storyLength} from '../../../shared/script-input';

/** One text source for both paste and file import; file selection itself never mutates a project. */
export function StoryInputEditor({value,onChange,disabled=false,chooseFile,onReadingChange,label='故事内容',quiet=false,onImport,onUndoImport,footer}:{value:string;onChange:(text:string)=>void;disabled?:boolean;chooseFile?:()=>Promise<string|undefined>;label?:string;quiet?:boolean;footer?:ReactNode;onImport?:(name:string,text:string)=>void;onUndoImport?:()=>void;onReadingChange?:(reading:boolean)=>void}) {
  const [filename,setFilename]=useState(''),[reading,setReading]=useState(false),[error,setError]=useState('');
  const [replacement,setReplacement]=useState<{name:string;text:string}>();
  const [dropActive,setDropActive]=useState(false);
  const importHintId=useId();
  const lock=useRef(false),alive=useRef(true),latest=useRef(value);latest.current=value;
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const [undo,setUndo]=useState<{previous:string;previousName:string;imported:string}>();
  const accept=(document:{name:string;text:string})=>{
    setUndo({previous:latest.current,previousName:filename,imported:document.text});
    onChange(document.text);
    setFilename(document.name);
    onImport?.(document.name,document.text);
  };
  const undoImport=()=>{
    if(!undo || value!==undo.imported)return;
    onChange(undo.previous);
    setUndo(undefined);
    setFilename(undo.previousName);
    onUndoImport?.();
  };
  const read=async(incomingPath?:string)=>{
    if(lock.current||disabled||replacement)return;
    lock.current=true;setReading(true);onReadingChange?.(true);setError('');
    const before=latest.current;
    try{
      const path=incomingPath??(chooseFile?await chooseFile():(await window.studio.call('dialog.files',{kind:'scripts'}))[0]);
      if(!path||!alive.current)return;
      const result=await call('scripts.read',{path});
      if(!alive.current)return;
      if(latest.current!==before){setError('读取期间内容已变化，请重新导入；当前文字已保留。');return;}
      if(before.trim()){setReplacement(result);return;}
      accept(result);
    }catch(error){if(alive.current)setError(errorText(error));}
    finally{lock.current=false;onReadingChange?.(false);if(alive.current)setReading(false);}
  };
  const dropBlocked=disabled||reading||!!replacement;
  const dragOver=(event:DragEvent<HTMLElement>)=>{
    if(!event.dataTransfer.types.includes('Files'))return;
    event.preventDefault();event.stopPropagation();
    event.dataTransfer.dropEffect=dropBlocked?'none':'copy';
    setDropActive(!dropBlocked);
  };
  const drop=(event:DragEvent<HTMLElement>)=>{
    if(!event.dataTransfer.types.includes('Files'))return;
    event.preventDefault();event.stopPropagation();setDropActive(false);
    if(dropBlocked||lock.current)return;
    setError('');
    try{
      const files=Array.from(event.dataTransfer.files);
      if(files.length!==1)throw Error('请一次拖入一个剧本文件。');
      const file=files[0];
      if(!/\.(txt|md|markdown|docx|pdf)$/i.test(file.name))throw Error('请拖入 TXT、Markdown、DOCX 或文字版 PDF 剧本。');
      if(file.size>1024*1024)throw Error('剧本文件不能超过 1 MiB。');
      const path=window.studio.pathForFile(file);
      if(!path)throw Error('无法读取剧本，请从本机文件夹拖入，或点击导入按钮选择文件。');
      void read(path);
    }catch(error){setError(errorText(error));}
  };
  const problem=storyInputProblem(value);
  const importButton=<button type="button" className="script-icon" aria-label="导入剧本文件" title="导入 TXT、Markdown、DOCX 或文字版 PDF" disabled={disabled||reading||!!replacement} onClick={()=>void read()}>{reading?<LoaderCircle size={18} className="spin"/>:<FolderOpen size={18}/>}</button>;
  return <><section className="story-input-window" data-script-drop data-drop-active={dropActive&&!dropBlocked||undefined} onDragOver={dragOver} onDragLeave={event=>{if(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget))setDropActive(false);}} onDrop={drop}>
    <header><span className="script-window-dots" aria-hidden="true"><i/><i/><i/></span><strong>{label}</strong>{!quiet&&importButton}</header>
    <div className="story-input-meta"><span id={importHintId} aria-live="polite" title="支持 TXT、Markdown、DOCX 或文字版 PDF，每个文件不超过 1 MiB">{reading?'正在读取文件…':dropActive&&!dropBlocked?'松开以导入剧本':filename||'拖入剧本文件，或直接输入'}</span>{undo&&value===undo.imported&&<button type="button" className="story-undo-import" aria-label="撤销导入" title="撤销导入" disabled={disabled||reading} onClick={undoImport}><Undo2 size={14}/></button>}<span>{storyLength(value).toLocaleString('zh-CN')} 字</span></div>
    <textarea aria-label={label} aria-describedby={importHintId} aria-invalid={!!problem} className="story-input-text" value={value} onChange={event=>onChange(event.target.value)} disabled={disabled||reading||!!replacement} placeholder="从一个人物、一个场景，或一段完整的故事开始…"/>
    {quiet&&importButton}
    {(error||problem)&&<p className="script-feedback" role="alert">{error||problem}</p>}
    {footer}
  </section>{replacement&&<ScriptDialog title="导入剧本" onClose={()=>setReplacement(undefined)} footer={<button className="script-primary" onClick={()=>{accept(replacement);setReplacement(undefined);}}>替换内容<ArrowRight size={16}/></button>}><p className="script-import-confirm">{replacement.name} · {storyLength(replacement.text).toLocaleString('zh-CN')} 字</p><p>导入后将替换编辑区的现有文字。</p></ScriptDialog>}</>;
}
