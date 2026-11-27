import {referenceFields,serializePromptFields} from './prompt-reference-fields.js';
import {appendPromptShot, compactVideoPrompt, deletePromptShot, documentPromptSections, setShotTiming, shotTiming, splitLegacyTimeline, timelineEnd} from './compact-video-prompt.js';
import {renderFrameVideoPromptDocument} from '../../src/shared/frame-video-prompt-document.ts';
import {removalControl} from './removal-control.js';

// Store the original headings and separators alongside each editable body. Media
// buttons carry the exact source token so visible thumbnails round-trip to text.
export function splitPrompt(text){
  const marks=[...text.matchAll(/^[ \t]*【([^】\r\n]+)】[ \t]*(?:\r?\n)?/gm)];
  if(!marks.length)return [{title:'提示词正文',heading:'',body:text,tail:''}];
  const sections=[],prefix=text.slice(0,marks[0].index);
  if(prefix.trim())sections.push({title:'正文',heading:'',body:prefix,tail:''});
  for(const [i,m] of marks.entries()){
    const chunk=text.slice(m.index+m[0].length,marks[i+1]?.index??text.length);
    const tail=chunk.match(/(?:\r?\n)+$/)?.[0]||'';
    sections.push({title:m[1],heading:(!i&&!prefix.trim()?prefix:'')+m[0],body:chunk.slice(0,chunk.length-tail.length),tail});
  }
  return sections;
}
function fieldText(parent){
  let value='';
  for(const child of parent.childNodes){
    if(child.nodeType===3){value+=child.nodeValue;continue}
    if(child.dataset?.reference){value+=child.dataset.reference;continue}
    if(child.tagName==='BR'){if(parent.childNodes.length>1)value+='\n';continue}
    if((child.tagName==='DIV'||child.tagName==='P')&&child.previousSibling&&!value.endsWith('\n'))value+='\n';
    value+=fieldText(child);
  }
  return value;
}
function editedFieldValue(field,value){
  if(field.singleLine)value=value.replace(/[\r\n]+/gu,' ');
  if(field.delimited)value=value.replace(/[｜|│∣¦]/gu,'／');
  return field.value.includes('\r\n')?value.replace(/\r?\n/g,'\r\n'):value;
}
export function promptModules(host,value,marks,{edit=false,reading=false,onInput,onBlur,onDuration,onRemoveText,duration,maxDuration,initialSections,promptDocument}={}){
  const nav=document.createElement('nav'),pane=document.createElement('div');
  host.classList.add('prompt-modules');pane.className='prompt-blocks';nav.className='prompt-block-nav';nav.setAttribute('aria-label','提示词模块');
  let page=0;
  let sections=[],tiles=[],compact=false,lastBody,lastRange;
  const timeInputs=new Map();
  const tools=document.createElement('div'),add=document.createElement('button'),limit=document.createElement('span');
  tools.className='shot-tools';add.type='button';add.textContent='＋ 镜头';add.setAttribute('aria-label','添加镜头');
  tools.append(limit,add);
  const structuredEnd=()=>sections.some(section=>section.cuts)?timelineEnd(sections):null;
  function showTotal(){
    const seconds=structuredEnd()??duration??timelineEnd(sections);
    onDuration?.(seconds);
    limit.textContent=maxDuration&&seconds!=null&&(seconds<4||seconds>maxDuration||!Number.isInteger(seconds))
      ?'当前模型支持 4–'+maxDuration+' 秒整数':'';
  }
  function changedTimeline(previousEnd){
    textChanged=true;
    const end=timelineEnd(sections),updated=end!==null&&end!==previousEnd;
    if(updated)duration=end;
    showTotal();onInput?.(text(),updated?end:undefined);
  }
  function changedText(){
    textChanged=true;
    const end=structuredEnd();
    const updated=end!==null&&end!==duration;
    if(updated)duration=end;
    onInput?.(text(),updated?end:undefined);
  }
  function checkTimes(focus=false){
    const invalid=pane.querySelector('input[aria-invalid="true"]');
    if(focus)invalid?.focus();
    return !invalid;
  }
  function drawTimes(section,tile,heading){
    const original=shotTiming(section),length=document.createElement('small');
    const showLength=range=>{length.textContent=range.end>range.start?' · '+Number((range.end-range.start).toPrecision(15))+' 秒':''};
    heading.append(length);showLength(original);
    if(!edit){
      const range=document.createElement('small');range.className='shot-preview-range';
      range.textContent=`${original.start}–${original.end} 秒`;heading.append(range);
      return;
    }
    const timing=document.createElement('div'),issue=document.createElement('small'),inputs={};
    timing.className='shot-timing';issue.className='shot-time-error';issue.setAttribute('role','status');issue.hidden=true;
    for(const [key,label,caption] of [['start','开始时间（秒）','起'],['end','结束时间（秒）','止']]){
      const wrapper=document.createElement('label'),input=document.createElement('input');
      wrapper.append(caption,input);timing.append(wrapper);inputs[key]=input;
      input.type='number';input.min='0';input.step='any';input.readOnly=key==='start'&&section.cuts?.start==='0';
      input.value=String(original[key]);input.setAttribute('aria-label',label);
      input.oninput=()=>{
        const previousEnd=timelineEnd(sections);
        if(!setShotTiming(sections,section,{start:inputs.start.value,end:inputs.end.value})){
          input.setAttribute('aria-invalid','true');issue.hidden=false;
          issue.textContent='结束须晚于开始，且不能与相邻镜头重叠。';return;
        }
        issue.hidden=true;showLength(shotTiming(section));
        for(const own of Object.values(inputs))own.removeAttribute('aria-invalid');
        for(const [other,pair] of timeInputs){
          if(other===section)continue;
          const range=shotTiming(other);
          pair.showLength(range);
          for(const name of ['start','end']){
            if(!pair[name].hasAttribute('aria-invalid')&&Number(pair[name].value)!==range[name])pair[name].value=String(range[name]);
          }
        }
        changedTimeline(previousEnd);
      };
      input.onkeydown=event=>{
        if(event.key!=='Escape'||issue.hidden)return;
        event.preventDefault();event.stopPropagation();
        const accepted=shotTiming(section);
        for(const name of ['start','end']){
          inputs[name].value=String(accepted[name]);inputs[name].removeAttribute('aria-invalid');
        }
        issue.hidden=true;
      };
      input.onblur=onBlur;
    }
    timing.append('秒');
    if(edit){
      const remove=removalControl(document.createElement('button'));
      remove.type='button';remove.setAttribute('aria-label','删除'+section.title);
      remove.title='删除'+section.title;
      remove.onclick=()=>{
        if(!checkTimes(true))return;
        const previous=timelineEnd(sections);
        if(!deletePromptShot(sections,section)){
          issue.textContent='请先调整重叠或无效的镜头时间。';issue.hidden=false;return;
        }
        redraw();changedTimeline(previous);
        onRemoveText?.(section.fields.map(field=>field.value).join('\n'),text());
        if(!sections.some(item=>item.kind==='shot'))limit.textContent='已删除全部镜头，可添加镜头';
      };
      timing.append(remove);
    }
    tile.append(timing,issue);timeInputs.set(section,{...inputs,showLength});
  }
  const rememberCaret=body=>{
    const selection=getSelection();
    if(!selection?.rangeCount||!body.contains(selection.anchorNode))return;
    lastRange=selection.getRangeAt(0).cloneRange();
  };
  const small=matchMedia('(max-width:700px)'),size=()=>small.matches?1:4;
  let newline='\n',sourceText=value,textChanged=false;
  function readDocument(){
    if(!promptDocument)return undefined;
    const fieldGroup=key=>sections.find(section=>section.documentKey===key)?.fields??[];
    const scalar=key=>fieldGroup(key)[0]?.value??'';
    const list=key=>fieldGroup(key).filter(field=>!field.newReference||field.value.trim()).map(field=>field.value);
    const optional=key=>scalar(key)||promptDocument[key]!==undefined?{[key]:scalar(key)}:{};
    const sceneNumber=fieldGroup('sceneTitle')[1]?.value.trim()??promptDocument.sceneNumber;
    return {version:1,...optional('styleConcept'),sceneTitle:scalar('sceneTitle'),...(sceneNumber?{sceneNumber}:{}),overview:scalar('overview'),
      references:list('references'),...optional('assetConsistency'),notes:list('notes'),
      shots:sections.filter(section=>section.kind==='shot').map(({number,fields:[camera,time,action]})=>({
        number:Number(number),camera:camera.value,duration:Number(time.value),action:action.value,
      }))};
  }
  const text=()=>promptDocument?renderFrameVideoPromptDocument(readDocument()):textChanged?serializePromptFields(sections,newline):sourceText;
  function fieldEditor(field){
    const body=document.createElement('div');
    body.className='prompt-block-body';
    marks.paint(body,field.value);
    if(edit){
      body.contentEditable='true';body.setAttribute('role','textbox');body.setAttribute('aria-label',field.label);body.setAttribute('aria-multiline',String(!field.singleLine));body.spellcheck=false;
      body.addEventListener('focus',()=>{lastBody=body});
      body.addEventListener('keyup',()=>rememberCaret(body));
      body.addEventListener('pointerup',()=>rememberCaret(body));
      body.oninput=()=>{rememberCaret(body);field.value=editedFieldValue(field,fieldText(body));changedText()};
      body.onpaste=e=>{e.preventDefault();const pasted=e.clipboardData.getData('text/plain');document.execCommand('insertText',false,field.singleLine?editedFieldValue(field,pasted):pasted)};
      body.onbeforeinput=e=>{if(e.inputType==='insertParagraph'||e.inputType==='insertLineBreak'){e.preventDefault();if(!field.singleLine)document.execCommand('insertText',false,'\n')}};
      body.onblur=e=>{
        if(body.contains(e.relatedTarget))return;
        // The asset chooser inserts at this caret. Keep its text nodes until the picker returns.
        if(!e.relatedTarget?.closest('.video-reference-editor'))marks.paint(body,field.value);
        onBlur?.(e);
      };
    }
    return body;
  }
  function drawSection(section){
    const tile=document.createElement('section'),heading=document.createElement('h4');
    tile.className='prompt-block';heading.textContent=section.title;tile.append(heading);
    if(compact||reading){
      tile.dataset.kind=section.kind||'settings';
      tile.setAttribute('aria-label',section.title);
    }
    if(edit&&section.kind==='reference')return referenceFields(tile,section,heading,fieldEditor,deleted=>{
      lastRange=undefined;lastBody=undefined;changedText();
      onRemoveText?.(deleted,text());
    },()=>checkTimes(true));
    if(edit&&section.documentKey==='notes'){
      const bar=document.createElement('div'),addNote=document.createElement('button');
      bar.className='prompt-reference-header';addNote.type='button';addNote.textContent='＋';
      addNote.title='添加补充说明';addNote.setAttribute('aria-label',addNote.title);
      heading.replaceWith(bar);bar.append(heading,addNote);
      addNote.onclick=()=>{
        const empty=section.fields.findIndex(field=>field.newReference&&!field.value.trim());
        if(empty>=0){tile.querySelectorAll('[role=textbox]')[empty].focus();return;}
        const field={label:'补充说明',value:'',newReference:true};
        section.fields.push(field);const body=fieldEditor(field);tile.append(body);body.focus();
      };
    }
    const timing=shotTiming(section);
    if(timing)drawTimes(section,tile,heading);
    for(const field of section.fields){
      if(section.kind==='shot'){
        if(timing&&field.label==='时间段')continue;
        const row=document.createElement('div'),label=document.createElement('span');
        row.className='shot-detail';label.textContent=field.label;row.append(label,fieldEditor(field));tile.append(row);
      }else{
        const body=fieldEditor(field);
        if(edit&&field.label==='分场编号'){
          const label=document.createElement('span');label.textContent=field.label;tile.append(label);
        }
        tile.append(body);
      }
    }
    return tile;
  }
  const arrow=(label,symbol,delta)=>{const b=document.createElement('button');b.type='button';b.textContent=symbol;b.setAttribute('aria-label',label);b.onclick=()=>{page+=delta;show()};return b};
  const prev=arrow('上一组模块','←',-1),next=arrow('下一组模块','→',1),counter=document.createElement('small');
  nav.append(prev,counter,next);host.append(pane,nav);if(edit)host.append(tools);
  function show(resize){
    nav.hidden=compact||reading;
    if(nav.hidden)return;
    const paged=tiles.filter(tile=>tile.dataset.kind!=='reference');
    const count=Math.max(1,Math.ceil(paged.length/size()));
    if(resize){
      const index=paged.findIndex(tile=>tile.contains(document.activeElement)||lastBody&&tile.contains(lastBody));
      if(index>=0)page=Math.floor(index/size());
    }
    page=Math.max(0,Math.min(page,count-1));
    paged.forEach((tile,i)=>{tile.hidden=Math.floor(i/size())!==page});
    nav.hidden=count<2;prev.disabled=page===0;next.disabled=page===count-1;
    counter.textContent=(page+1)+' / '+count;pane.dataset.count=String(Math.min(size(),paged.length-page*size()));
  }
  function redraw(){
    if(edit&&!sections.some(section=>section.kind==='reference')){
      const scene=sections.findIndex(section=>section.kind==='scene');
      const afterScene=scene+1+(scene>=0&&sections[scene+1]?.title==='分场描述'?1:0);
      const firstShot=sections.findIndex(section=>section.cuts);
      sections.splice(scene>=0?afterScene:Math.max(0,firstShot),0,{kind:'reference',title:'参考图',fields:[]});
    }
    host.classList.toggle('compact-video-prompt',compact||reading);
    lastBody=undefined;lastRange=undefined;timeInputs.clear();
    let supporting=[];
    if(reading){
      supporting=sections.filter(({kind,title})=>['reference','style','settings'].includes(kind)||/参考|一致性|风格|世界观|基调|氛围|补充说明/u.test(title));
      if(supporting.length===sections.length)supporting=sections.filter(section=>section.kind==='reference'||/参考/u.test(section.title));
      if(supporting.length===sections.length)supporting=[];
    }
    tiles=sections.filter(section=>!supporting.includes(section)).map(drawSection);
    pane.replaceChildren(...tiles);
    if(supporting.length){
      const details=document.createElement('details'),summary=document.createElement('summary'),content=document.createElement('div');
      details.className='video-prompt-context';summary.textContent='设定与参考';
      const fill=()=>{if(!content.childElementCount)content.append(...supporting.map(drawSection))};
      summary.addEventListener('click',fill,{once:true});
      details.ontoggle=()=>{if(details.open)fill()};
      details.append(summary,content);pane.append(details);
    }
    show();showTotal();
  }
  function render(source,parsedSections){
    sourceText=source;textChanged=false;
    if(promptDocument){
      sections=documentPromptSections(promptDocument,edit);compact=true;redraw();return;
    }
    newline=source.match(/\r\n|\n|\r/u)?.[0]??'\n';
    const whole=parsedSections??compactVideoPrompt(source);
    const legacy=whole?null:splitLegacyTimeline(source);
    const parsed=legacy?compactVideoPrompt(legacy.timeline):whole;
    compact=parsed!==null;
    const oldSections=text=>splitPrompt(text).flatMap(s=>{
      if(!s.heading&&s.title==='正文'){
        const preamble=compactVideoPrompt(s.body+s.tail);
        if(preamble?.some(section=>section.kind==='reference'))return preamble;
      }
      return [{title:s.title,fields:[{label:s.title,prefix:s.heading,value:s.body,suffix:s.tail}]}];
    });
    sections=legacy&&parsed?[...oldSections(legacy.preamble),...parsed]:parsed??oldSections(source);
    redraw();
  }
  add.onclick=()=>{
    if(!checkTimes(true))return;
    const previous=timelineEnd(sections);
    if(!text())sections=[];
    const firstShot=!sections.some(section=>section.kind==='shot');
    const added=appendPromptShot(sections);
    if(firstShot&&Number.isFinite(duration)&&duration>0)setShotTiming(sections,added,{start:0,end:duration});
    compact=true;redraw();changedTimeline(previous);
    tiles.at(-1).querySelector('[contenteditable=true]')?.focus({preventScroll:true});
    tiles.at(-1).scrollIntoView({block:'nearest'});
  };
  render(value,initialSections);
  if(!reading&&(edit||!compact))small.addEventListener('change',show);
  function insert(token,replacement){
    const active=document.activeElement?.closest?.('[contenteditable=true]');
    const body=active&&pane.contains(active)?active:lastBody||pane.querySelector('[contenteditable=true]');
    if(!body)return false;
    body.focus({preventScroll:true});
    const selection=getSelection(),range=document.createRange(),hasCaret=Boolean(lastRange&&body.contains(lastRange.startContainer)&&body.contains(lastRange.endContainer));
    const canReplace=Boolean(replacement&&body.contains(replacement.startContainer)&&body.contains(replacement.endContainer));
    let node=document.createTextNode(token);
    if(body.closest('[data-kind="reference"]')){
      const content=document.createElement('div');marks.paint(content,token);
      node=content.querySelector('[data-reference]')||node;
    }
    if(canReplace){
      range.setStart(replacement.startContainer,replacement.startOffset);range.setEnd(replacement.endContainer,replacement.endOffset);
    }else if(hasCaret){
      range.setStart(lastRange.startContainer,lastRange.startOffset);range.collapse(true);
    }
    if(canReplace||hasCaret){
      range.deleteContents();range.insertNode(node);range.setStartAfter(node);range.collapse(true);
      selection.removeAllRanges();selection.addRange(range);
      lastRange=range.cloneRange();
    }else{body.append(node);range.selectNodeContents(body);range.collapse(false);lastRange=range.cloneRange();selection?.removeAllRanges();selection?.addRange(range)}
    body.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:token}));
    return true;
  }
  function replace(value,document){
    promptDocument=document;
    render(value);
    if(edit)changedText();
    return true;
  }
  return {text,readDocument,insert,replace,checkTimes,dispose(){small.removeEventListener('change',show)}};
}
