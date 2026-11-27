import type {FrameReferenceBinding} from '../../../shared/frame-reference-bindings';
import {memo,useLayoutEffect,useRef,useState} from 'react';
import type {ProductionProject} from '../../../shared/production-types';
import {ReferenceChip} from './PromptReferences';

type Selection={start:number;end:number};
type Snapshot={text:string;selection:Selection};
type Props={project:ProductionProject;referenceAssetIds:string[];referenceBindings?:FrameReferenceBinding[];value:string;onChange:(value:string)=>void;ariaLabel?:string;invalid?:boolean};
const tokenPattern=/[@＠]图片\s*[0-9０-９]+/gu;

/** Editable DOM is a view only. Storage, clipboard and requests retain the exact plain @ token. */
function plain(node:Node):string{
  if(node.nodeType===Node.TEXT_NODE)return node.textContent||'';
  if(node instanceof HTMLElement){
    if(node.dataset.promptToken!==undefined)return node.dataset.promptToken;
    if(node.dataset.promptEnd!==undefined)return '';
    if(node.tagName==='BR')return '\n';
  }
  return Array.from(node.childNodes).map((child,index)=>{
    const block=child instanceof HTMLElement&&/^(DIV|P)$/.test(child.tagName);
    const before=block&&index>0&&node.childNodes[index-1]?.textContent?.slice(-1)!=='\n'?'\n':'';
    return before+plain(child);
  }).join('');
}
function selection(root:HTMLElement):Selection{
  const selected=window.getSelection();
  if(!selected?.rangeCount||!root.contains(selected.anchorNode)||!root.contains(selected.focusNode))return {start:0,end:0};
  const range=selected.getRangeAt(0),before=range.cloneRange();
  before.selectNodeContents(root);before.setEnd(range.startContainer,range.startOffset);
  const start=plain(before.cloneContents()).length;
  before.setEnd(range.endContainer,range.endOffset);
  return {start,end:plain(before.cloneContents()).length};
}
function restore(root:HTMLElement,position:Selection){
  const locate=(offset:number):[Node,number]=>{
    const walk=(node:Node):[Node,number]|undefined=>{
      if(node instanceof HTMLElement&&node.dataset.promptToken!==undefined){
        const length=node.dataset.promptToken.length;
        if(offset<=length){const parent=node.parentNode!;return [parent,Array.prototype.indexOf.call(parent.childNodes,node)+(offset>0?1:0)];}
        offset-=length;return;
      }
      if(node instanceof HTMLElement&&node.dataset.promptEnd!==undefined)return;
      if(node.nodeType===Node.TEXT_NODE){const length=node.textContent?.length||0;if(offset<=length)return [node,offset];offset-=length;return;}
      for(const child of node.childNodes){const found=walk(child);if(found)return found;}
    };
    return walk(root)||[root,root.childNodes.length];
  };
  const range=document.createRange();range.setStart(...locate(position.start));range.setEnd(...locate(position.end));
  const selected=window.getSelection();selected?.removeAllRanges();selected?.addRange(range);
}
function tokenBounds(text:string,start:number,end:number):Selection{
  for(const match of text.matchAll(tokenPattern)){
    const left=match.index!,right=left+match[0].length;
    if(start>left&&start<right)start=left;
    if(end>left&&end<right)end=right;
  }
  return {start,end};
}

export const PromptReferenceEditor = memo(function PromptReferenceEditor({project,referenceAssetIds,referenceBindings,value,onChange,ariaLabel='完整视频提示词',invalid}:Props){
  const root=useRef<HTMLDivElement>(null);
  const [documentView,setDocumentView]=useState({text:value,revision:0});
  const current=useRef(value),pending=useRef<Selection|null>(null),composing=useRef(false);
  const undo=useRef<Snapshot[]>([]),redo=useRef<Snapshot[]>([]);
  const previousSelection=useRef<Selection>({start:0,end:0});
  const beforeComposition=useRef<Selection>({start:0,end:0});

  useLayoutEffect(()=>{
    if(value===current.current||composing.current)return;
    current.current=value;undo.current=[];redo.current=[];pending.current=null;
    setDocumentView(view=>({text:value,revision:view.revision+1}));
  },[value]);
  useLayoutEffect(()=>{
    if(!pending.current||!root.current)return;
    const next=pending.current;pending.current=null;
    if(document.activeElement===root.current){restore(root.current,next);previousSelection.current=next;}
  },[documentView]);

  function commit(text:string,next:Selection,before=selection(root.current!),history=true){
    if(history&&text!==current.current){undo.current.push({text:current.current,selection:before});if(undo.current.length>150)undo.current.shift();redo.current=[];}
    current.current=text;pending.current=next;
    setDocumentView(view=>({text,revision:view.revision+1}));onChange(text);
  }
  function replace(insert:string,startEnd=selection(root.current!)){
    const range=tokenBounds(current.current,startEnd.start,startEnd.end);
    const text=current.current.slice(0,range.start)+insert+current.current.slice(range.end);
    const caret=range.start+insert.length;commit(text,{start:caret,end:caret},startEnd);
  }
  function remove(backward:boolean,word=false){
    const range=selection(root.current!);
    if(range.start===range.end){
      if(backward){const prefix=current.current.slice(0,range.start);range.start-=word?(prefix.match(/\s*\S+\s*$/u)?.[0].length||0):([...prefix].at(-1)?.length||0);}
      else{const suffix=current.current.slice(range.end);range.end+=word?(suffix.match(/^\s*\S+\s*/u)?.[0].length||0):([...suffix][0]?.length||0);}
    }
    replace('',range);
  }
  function travel(back:boolean){
    const source=back?undo.current:redo.current,target=back?redo.current:undo.current,next=source.pop();if(!next)return;
    target.push({text:current.current,selection:selection(root.current!)});
    commit(next.text,next.selection,undefined,false);
  }
  // Native beforeinput is used because React's normalized event omits inputType in Chromium.
  const handlers=useRef({replace,remove,travel});handlers.current={replace,remove,travel};
  useLayoutEffect(()=>{
    const editor=root.current!;
    const before=(event:InputEvent)=>{
      if(composing.current||event.isComposing)return;
      const actions=handlers.current;
      if(event.inputType==='historyUndo'||event.inputType==='historyRedo'){event.preventDefault();actions.travel(event.inputType==='historyUndo');}
      else if(event.inputType==='insertParagraph'||event.inputType==='insertLineBreak'){event.preventDefault();actions.replace('\n');}
      else if((event.inputType==='insertText'||event.inputType==='insertReplacementText')&&event.data!==null){event.preventDefault();actions.replace(event.data);}
      else if(/^delete(Content|Word)(Backward|Forward)$/.test(event.inputType)){event.preventDefault();actions.remove(event.inputType.endsWith('Backward'),event.inputType.includes('Word'));}
      else if(event.inputType.startsWith('format'))event.preventDefault();
    };
    editor.addEventListener('beforeinput',before);return()=>editor.removeEventListener('beforeinput',before);
  },[]);

  const parts=documentView.text.split(/([@＠]图片\s*[0-9０-９]+)/gu);
  return <div ref={root} className="frame-prompt-editor prompt-reference-editor" contentEditable suppressContentEditableWarning role="textbox" aria-label={ariaLabel} aria-multiline="true" aria-invalid={invalid||undefined} spellCheck={false} tabIndex={0}
    onSelect={()=>{if(root.current)previousSelection.current=selection(root.current);}}
    onKeyDown={event=>{
      if(composing.current||event.nativeEvent.isComposing)return;
      if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='z'){event.preventDefault();travel(!event.shiftKey);}
      else if(event.ctrlKey&&event.key.toLowerCase()==='y'){event.preventDefault();travel(false);}
      else if(event.key==='Enter'&&event.target===root.current){event.preventDefault();replace('\n');}
      else if((event.key==='Backspace'||event.key==='Delete')&&event.target===root.current){event.preventDefault();remove(event.key==='Backspace',event.altKey||event.ctrlKey);}
    }}
    onInput={()=>{if(composing.current||!root.current)return;const text=plain(root.current),next=selection(root.current);commit(text,next,previousSelection.current);}}
    onCompositionStart={()=>{composing.current=true;beforeComposition.current=selection(root.current!);}}
    onCompositionEnd={event=>{
      composing.current=false;
      // Chromium may move a composition across the trailing BR/non-editable token.
      // Commit the IME's final text against its original plain-text selection instead.
      if(event.data)replace(event.data,beforeComposition.current);
      else commit(current.current,beforeComposition.current,beforeComposition.current,false);
    }}
    onCopy={event=>{const range=selection(root.current!);if(range.start===range.end)return;event.preventDefault();event.clipboardData.setData('text/plain',current.current.slice(range.start,range.end));}}
    onCut={event=>{const range=selection(root.current!);if(range.start===range.end)return;event.preventDefault();event.clipboardData.setData('text/plain',current.current.slice(range.start,range.end));replace('',range);}}
    onPaste={event=>{event.preventDefault();replace(event.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n'));}}
    onDragOver={event=>{if(!Array.from(event.dataTransfer.types).includes('Files'))event.preventDefault();}}
    onDrop={event=>{event.preventDefault();const text=event.dataTransfer.getData('text/plain');if(text)replace(text.replace(/\r\n?/g,'\n'));}}
  ><span key={documentView.revision} data-prompt-document="">{parts.map((part,index)=>{
    const match=part.match(/^[@＠]图片\s*([0-9０-９]+)$/u);if(!match)return part;
    const number=Number(match[1].normalize('NFKC'));
    return <span key={index} contentEditable={false} data-prompt-token={part}><ReferenceChip project={project} referenceBindings={referenceBindings} assetId={referenceAssetIds[number-1]} number={number} inline previewable={false}/></span>;
  })}<br data-prompt-end=""/></span></div>;
},(previous,next)=>previous.project===next.project&&previous.referenceAssetIds===next.referenceAssetIds&&previous.value===next.value&&previous.ariaLabel===next.ariaLabel&&previous.invalid===next.invalid);
