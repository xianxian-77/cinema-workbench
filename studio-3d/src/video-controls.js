import {markEditButton} from './edit-control.js';
import {removalControl} from './removal-control.js';
import {textDraft} from './text-draft.js';
import {saveOnClose} from './page-close.js';
import {mediaReferences} from './media-viewer.js';
import {promptModules,splitPrompt} from './prompt-sections.js';
import {pagedReader} from './asset-reader.js';
import {compactVideoPrompt,splitLegacyTimeline} from './compact-video-prompt.js';
import {replaceOutsideVideoDialogue,videoPromptLineMatches} from '../../src/shared/video-prompt-timing.ts';
import {frameVideoPromptDocumentDuration,mapFrameVideoPromptDocumentText,renderFrameVideoPromptDocument,validateFrameVideoPromptDocument} from '../../src/shared/frame-video-prompt-document.ts';

// Render a small page of stills so long histories do not start a decoder per take.
export function versionStrip(versions,adopted,previewed,thumbnail,canAdopt,select,{isCurrent=canAdopt,takeArrival,previewOnly=false}={}){
  const strip=document.createElement('div');strip.className='video-version-strip';
  strip.setAttribute('role','group');strip.setAttribute('aria-label','视频版本');
  const visibleCount=3;
  let page=Math.floor(Math.max(0,versions.findIndex(v=>v.id===previewed))/visibleCount);
  function draw(){
    strip.replaceChildren();
    function arrow(label,glyph,step,disabled){
      const b=document.createElement('button');b.type='button';b.className='version-page';b.textContent=glyph;
      b.title=label;b.setAttribute('aria-label',label);b.disabled=disabled;b.onclick=()=>{page+=step;draw()};strip.append(b);
    }
    if(versions.length>visibleCount)arrow('上一组视频版本','‹',-1,page===0);
    const start=page*visibleCount;
    versions.slice(start,start+visibleCount).forEach((v,i)=>{
      const picked=v.id===adopted,usable=canAdopt(v),current=isCurrent(v);
      const b=document.createElement('button'),badge=document.createElement('span'),label='V'+(start+i+1);
      const generated=v.createdAt&&Number.isFinite(Date.parse(v.createdAt))?new Date(v.createdAt).toLocaleString('zh-CN'):v.id?.slice(0,8);
      b.type='button';b.className='video-version';b.dataset.version=v.id;b.dataset.taskId=v.id;b.setAttribute('aria-pressed',String(picked));
      b.classList.toggle('is-historical',!current);
      b.title=label+(picked?' · 已采用':'')+(current?' · 与本段设置一致':previewOnly?' · 历史版本，点击回看':usable?' · 历史版本，点击采用':' · 仅回看，本段设置已更新')+(generated?' · '+generated:'');
      b.setAttribute('aria-label',b.title);
      if(v.id===previewed)b.dataset.previewing='';
      badge.textContent=label+(picked?' ✓':!current?' · 历史':'');b.append(badge);
      if(takeArrival?.(v.id))b.classList.add('feedback-arrival');
      b.onclick=()=>{
        for(const tile of strip.querySelectorAll('[data-previewing]'))delete tile.dataset.previewing;
        b.dataset.previewing='';select(v);
      };
      strip.append(b);
      Promise.resolve(thumbnail(v)).then(file=>{
        if(!b.isConnected||!file?.url)return;
        const still=document.createElement(file.image?'img':'video');
        if(file.image)still.alt='';else{still.muted=true;still.playsInline=true;still.preload='metadata';still.tabIndex=-1}
        still.setAttribute('aria-hidden','true');still.src=file.url+(file.image?'':'#t=0.04');b.prepend(still);
      }).catch(()=>{}); // The labelled version remains available if the still cannot load.
    });
    if(versions.length>visibleCount)arrow('下一组视频版本','›',1,start+visibleCount>=versions.length);
  }
  draw();return strip;
}

export function videoInputReader(card,grid,title,prompt,editor,items=[]){
  const reader=document.createElement('div');reader.className='asset-reading video-input-reader';card.prepend(reader);
  const refs=mediaReferences(items);
  const promptDocument=editor?.promptDocument;
  const sections=promptDocument?null:compactVideoPrompt(prompt);
  const legacy=promptDocument||sections?null:splitLegacyTimeline(prompt);
  let view;
  if(promptDocument||sections||legacy||splitPrompt(prompt||'').some(section=>section.heading)){
    const head=document.createElement('header'),heading=document.createElement('h4');
    const tools=document.createElement('div'),body=document.createElement('div');
    heading.textContent=title;head.append(heading,tools);reader.append(head,body);
    body.className='video-prompt-preview';
    body.setAttribute('role','region');body.setAttribute('aria-label','提示词预览');
    view=promptModules(body,prompt,refs,{initialSections:sections,promptDocument,reading:true});
  }else view=pagedReader(reader,title,prompt||'暂无提示词',()=>{},'',refs,{expand:false});
  reader.append(refs.shelf({thumbnails:true}));
  if(editor){
    const edit=markEditButton(document.createElement('button'),'编辑视频提示词');edit.type='button';
    edit.disabled=!!editor.locked;
    view.openEditor=(showAssets=false)=>editVideoPrompt(card.closest('.video-window'),editor,editor.items||items,showAssets);
    edit.onclick=()=>view.openEditor();
    reader.querySelector('header>div').prepend(edit);
  }
  return view;
}
const imageMention=/[@＠]图(?:片)?[ \t\u3000]*([0-9０-９]+)/gu;
const imageNumber=digits=>Number(digits.normalize('NFKC'));
const documentKey=document=>document&&JSON.stringify([
  document.version,document.styleConcept,document.sceneTitle,document.sceneNumber,document.overview,document.references,
  document.assetConsistency,document.notes,document.shots.map(({number,camera,duration,action})=>[number,camera,duration,action]),
]);
function removeStructuredReferenceDeclaration(text,number){
  const sections=compactVideoPrompt(text);
  if(!sections?.some(section=>section.kind==='scene'||section.cuts))return text;
  let preamble='',offset=0;
  for(const section of sections){
    if(section.kind==='shot')break;
    for(const {prefix,value,suffix} of section.fields){
      const field=prefix+value+suffix;
      const alias=section.kind==='reference'?value.matchAll(imageMention).next().value:null;
      offset+=field.length;
      preamble+=alias?.index===0&&imageNumber(alias[1])===number
        ?suffix.replace(/^[^\S\r\n]*(?:\r\n|\r|\n|$)/u,'')
        :field;
    }
  }
  return preamble+text.slice(offset);
}
export function videoPromptDraft(identity,programId){
  return programId===undefined?textDraft('video-prompt',identity):textDraft('video-prompt',programId,identity);
}
export function readVideoPromptDraft(identity,programId){
  try{return videoPromptDraft(identity,programId).read();}catch{return null;}
}
function editVideoPrompt(owner,editor,items,showAssets=false){
  const dialog=document.createElement('dialog');dialog.className='video-prompt-editor';
  dialog.setAttribute('aria-label','编辑视频提示词');
  dialog.innerHTML='<form><header class="video-prompt-title"><h3>视频提示词</h3><small class="video-editor-name"></small><span class="video-editor-duration"></span><small class="video-editor-status"></small></header><div class="prompt-edit-grid"></div><p role="alert"></p><div class="video-editor-actions"><button type="button">关闭</button></div></form>';
  const host=dialog.querySelector('.prompt-edit-grid');
  const cancel=dialog.querySelector('.video-editor-actions button'),error=dialog.querySelector('[role=alert]');
  const baseIds=editor.referenceAssetIds||[],baseRevisions=editor.referenceRevisionIds||{};
  let baseVersions=editor.referenceVersionIds;
  let savedPrompt=editor.text,savedDocument=editor.promptDocument,savedDuration=editor.duration,savedReferences=JSON.stringify([baseIds,baseRevisions]);
  const identity=editor.identity||editor.name;
  const draft=videoPromptDraft(identity,editor.programId),saved=readVideoPromptDraft(identity,editor.programId);
  const sameVersions=baseVersions===undefined||!baseIds.length||saved?.baseVersions&&baseIds.every(id=>saved.baseVersions[id]===baseVersions[id]);
  const sameDuration=saved?.baseDuration===undefined||saved.baseDuration===savedDuration;
  const savedDocumentDraft=saved?.promptDocument;
  const sameDocument=saved?.baseDocumentKey===documentKey(savedDocument)&&Boolean(savedDocumentDraft)===Boolean(savedDocument);
  const restored=saved?.base===editor.text&&(!saved.baseReferences||saved.baseReferences===savedReferences)&&sameVersions&&sameDuration&&sameDocument?saved:null;
  let desiredDuration=restored?.duration??savedDuration;
  const comparisons=Array.isArray(saved?.comparisons)?[...saved.comparisons]:[];
  const comparisonEntry=item=>({value:item.value,promptDocument:item.promptDocument,referenceIds:item.referenceIds,referenceRevisionIds:item.previewVersions||item.referenceRevisionIds});
  if(!restored&&typeof saved?.value==='string')comparisons.push(comparisonEntry(saved));
  const legacy=editor.programId===undefined?null:readVideoPromptDraft(identity);
  const draftOwner=crypto.randomUUID();
  let ownsDraft=false;
  function writeDraft(value,issue){
    try{
      const current=draft.read();
      const entry=typeof current?.value==='string'&&current.owner!==draftOwner&&(ownsDraft||current.owner!==saved?.owner||current.value!==saved?.value||documentKey(current.promptDocument)!==documentKey(saved?.promptDocument))?[comparisonEntry(current)]:[];
      for(const item of [...(current?.comparisons||[]),...entry]){
        if(!comparisons.some(previous=>JSON.stringify(previous)===JSON.stringify(item)))comparisons.push(item);
      }
      draft.write({...value,issue,owner:draftOwner,...(comparisons.length?{comparisons}:{})});
      ownsDraft=true;
      return true;
    }catch{return false;}
  }
  const clearSavedDraft=()=>{
    if(!ownsDraft)return;
    try{
      if(draft.read()?.owner!==draftOwner)return;
      if(comparisons.length)draft.write({comparisons});else draft.clear();
      ownsDraft=false;
    }catch{}
  };
  const referenceIds=[...(restored?.referenceIds||baseIds)],referenceRevisionIds={...(restored?.referenceRevisionIds||baseRevisions)};
  const candidates=(editor.candidates||[]).filter(asset=>asset.id);
  const available=editor.referenceMedia?.(referenceIds,referenceRevisionIds)||[];
  const referenceItems=referenceIds.map((id,index)=>{
    const fixed=referenceRevisionIds[id];
    const matching=item=>item.id===id&&(!fixed||item.revisionId===fixed);
    const item=items.find(matching)||available.find(matching)||candidates.find(matching);
    return {...item,id,revisionId:fixed||item?.revisionId,alias:'@图片'+(index+1),name:item?.name||'素材不可用'};
  });
  const marks=mediaReferences(referenceItems);
  const references=document.createElement('section');references.className='video-reference-editor';references.setAttribute('aria-label','本段素材和资产选择');
  let shelf;references.append(shelf=drawShelf());
  const chooser=document.createElement('button'),menu=document.createElement('div'),referenceError=document.createElement('small');
  chooser.type='button';chooser.className='video-asset-chooser';chooser.textContent='插入资产';chooser.setAttribute('aria-expanded','false');
  menu.className='video-asset-choices';menu.hidden=true;menu.setAttribute('role','group');menu.setAttribute('aria-label','可插入资产');
  referenceError.className='video-reference-error';
  referenceError.setAttribute('role','status');
  if(candidates.length||referenceItems.length)references.append(chooser,menu);
  references.append(referenceError);host.after(references);
  dialog.querySelector('.video-editor-name').textContent=editor.name;
  const headerStatus=dialog.querySelector('.video-editor-status');
  const headerDuration=dialog.querySelector('.video-editor-duration');
  function showDuration(seconds){
    headerDuration.hidden=!Number.isFinite(seconds);
    headerDuration.textContent=headerDuration.hidden?'':`本段 ${seconds} 秒`;
  }
  let modules,savingPromise,savedInput,mention,activeChoice=0;
  const referencesDirty=()=>JSON.stringify([referenceIds,referenceRevisionIds])!==savedReferences;
  const promptChanged=()=>modules.text()!==savedPrompt||documentKey(modules.readDocument())!==documentKey(savedDocument);
  const inputSnapshot=()=>JSON.stringify([modules.text(),documentKey(modules.readDocument()),referenceIds,referenceRevisionIds,desiredDuration]);
  function stash(value,issue){
    const previewVersions=Object.fromEntries(referenceItems.filter(item=>item.revisionId).map(item=>[item.id,item.revisionId]));
    return writeDraft({base:savedPrompt,baseDocumentKey:documentKey(savedDocument),baseDuration:savedDuration,duration:desiredDuration,
      baseReferences:savedReferences,baseVersions,value,promptDocument:modules.readDocument(),referenceIds,referenceRevisionIds,previewVersions},issue);
  }
  let comparison;
  if(comparisons.length||typeof legacy?.value==='string'){
    const compare=document.createElement('button');compare.type='button';compare.textContent='对照本地草稿';cancel.before(compare);
    compare.onclick=()=>{
      comparison=document.createElement('dialog');comparison.className='video-prompt-editor video-draft-comparison';
      comparison.setAttribute('aria-label','对照视频提示词草稿');
      const header=document.createElement('header'),title=document.createElement('h3'),closeButton=document.createElement('button');
      title.textContent='对照视频提示词草稿';closeButton.type='button';closeButton.textContent='关闭对照';
      closeButton.onclick=()=>comparison.close();header.append(title,closeButton);comparison.append(header);
      function version(label,value,ids=[],revisions={},documentValue){
        const field=document.createElement(documentValue?'section':'label');
        const caption=document.createElement('span');caption.textContent=label;
        field.append(caption);
        const media=editor.referenceMedia?.(ids,revisions)||[];
        if(documentValue){
          const preview=document.createElement('div');preview.className='video-prompt-preview';
          preview.setAttribute('role','region');preview.setAttribute('aria-label',label);field.append(preview);
          const rows=ids.map((id,index)=>{
            const revision=revisions[id],matching=item=>item.id===id&&(!revision||item.revisionId===revision);
            return {...(media.find(matching)||items.find(matching)||candidates.find(matching)),alias:'@图片'+(index+1)};
          });
          promptModules(preview,value,mediaReferences(rows),{promptDocument:documentValue});
        }else{
          const text=document.createElement('textarea');text.readOnly=true;text.value=value;text.setAttribute('aria-label',label);field.append(text);
        }
        if(ids.length){
          const info=document.createElement('small');
          info.textContent=ids.map((id,index)=>{
            const item=media.find(entry=>entry.id===id)||items.find(entry=>entry.id===id)||candidates.find(entry=>entry.id===id);
            const version=revisions[id]&&item?.revisionId===revisions[id]&&item.revisionNumber?` · V${item.revisionNumber}`:'';
            return `@图片${index+1} ${item?.name||'素材不可用'}${version}`;
          }).join(' ｜ ');
          field.append(info);
        }
        return field;
      }
      const versions=document.createElement('div');versions.className='video-draft-comparison-panes';
      const local=document.createElement('div');
      [...comparisons].reverse().forEach((item,index)=>local.append(version(comparisons.length>1?`本地草稿 ${index+1}`:'本地草稿',item.value,item.referenceIds,item.referenceRevisionIds,item.promptDocument)));
      if(typeof legacy?.value==='string')local.append(version('旧版草稿（方案归属不明）',legacy.value,legacy.referenceIds,legacy.referenceRevisionIds));
      versions.append(version('当前已保存稿',savedPrompt,editor.referenceAssetIds,editor.referenceRevisionIds,savedDocument),local);comparison.append(versions);
      comparison.onclose=()=>{comparison.remove();comparison=undefined;if(compare.isConnected)compare.focus({preventScroll:true});};
      dialog.append(comparison);comparison.showModal();
    };
    if(comparisons.length)headerStatus.textContent='有待对照草稿';
  }
  function drawShelf(){
    const next=marks.shelf();
    for(const [index,chip] of [...next.querySelectorAll('.media-chip')].entries()){
      const row=document.createElement('span'),remove=document.createElement('button'),item=referenceItems[index];
      row.className='bound-media-item';chip.replaceWith(row);row.append(chip);remove.type='button';remove.className='bound-media-remove';removalControl(remove);
      remove.title='移除本段引用';remove.setAttribute('aria-label',`移除 ${item?.alias||'@图片'+(index+1)} · ${item?.name||'素材'}`);
      remove.onclick=()=>removeReference(index);row.append(remove);
    }
    return next;
  }
  function forgetBindings(numbers){
    for(const number of [...numbers].sort((a,b)=>b-a)){
      const [removedId]=referenceIds.splice(number-1,1);
      referenceItems.splice(number-1,1);
      delete referenceRevisionIds[removedId];
    }
    referenceItems.forEach((item,i)=>item.alias='@图片'+(i+1));
    marks.replace(referenceItems);shelf.replaceWith(shelf=drawShelf());
  }
  function removeUnusedMentions(deleted,text){
    const used=new Set(videoPromptLineMatches(text,imageMention,true).map(match=>imageNumber(match[1])));
    const removed=new Set(videoPromptLineMatches(deleted,imageMention,true).map(match=>imageNumber(match[1]))
      .filter(number=>number>=1&&number<=referenceIds.length&&!used.has(number)));
    if(!removed.size)return;
    const survivors=referenceIds.map((_,index)=>index+1).filter(number=>!removed.has(number));
    const renumber=value=>replaceOutsideVideoDialogue(value,imageMention,([match,digits])=>{
      const previous=imageNumber(digits),position=survivors.indexOf(previous)+1;
      return position&&position!==previous?'@图片'+position:match;
    });
    const document=modules.readDocument();
    const nextDocument=document&&mapFrameVideoPromptDocumentText(document,renumber);
    const next=nextDocument?renderFrameVideoPromptDocument(nextDocument):renumber(text);
    forgetBindings(removed);
    if(next!==text)modules.replace(next,nextDocument);
    else {stash(text);sync();markDirty();}
  }
  function removeReference(index){
    if(!modules?.checkTimes(true))return;
    const text=modules.text(),number=index+1,isAtmosphere=referenceItems[index]?.kind==='氛围宫格';
    const removeAlias=source=>replaceOutsideVideoDialogue(source,imageMention,([match,digits])=>{
      const current=imageNumber(digits);
      return current===number?(isAtmosphere?'本段场景氛围':''):current>number?'@图片'+(current-1):match;
    });
    const document=modules.readDocument();
    let nextDocument,next;
    if(document){
      const references=document.references.filter(value=>{
        const alias=value.trimStart().matchAll(imageMention).next().value;
        if(alias?.index===0&&imageNumber(alias[1])===number)return false;
        return !isAtmosphere||!/^\s*作为视频氛围参考/u.test(value);
      });
      nextDocument=mapFrameVideoPromptDocumentText({...document,references},removeAlias);
      next=renderFrameVideoPromptDocument(nextDocument);
    }else{
      const source=isAtmosphere?text.replace(/^[ \t]*(?:[@＠]图(?:片)?[ \t\u3000]*([0-9０-９]+)[ \t]*)?作为视频氛围参考[^\r\n]*(?:\r?\n|$)/gmu,(line,digits)=>!digits||imageNumber(digits)===number?'':line):removeStructuredReferenceDeclaration(text,number);
      next=removeAlias(source);
      if(isAtmosphere)next=next.replace(/^[ \t]*【氛围参考】[ \t]*(?:\r?\n(?![ \t]*@图片\d+[ \t]*作为视频氛围参考)|(?![\s\S]))/mu,'');
    }
    forgetBindings([number]);
    if(next!==text||documentKey(nextDocument)!==documentKey(document))modules.replace(next,nextDocument);
    error.textContent='';stash(next);
    sync();
    markDirty();
  }
  function closeMenu(){mention=undefined;menu.hidden=true;menu.classList.remove('at-caret');chooser.setAttribute('aria-expanded','false');}
  function drawCandidates(query=''){
    menu.replaceChildren();
    const assets=new Map(candidates.map(asset=>[asset.id,asset]));
    for(const asset of referenceItems)assets.set(asset.id,asset);
    const needle=query.normalize('NFKC').toLowerCase();
    for(const asset of assets.values()){
      const index=referenceIds.indexOf(asset.id),b=document.createElement('button');
      if(needle&&![asset.name,asset.kind,asset.alias,index>=0?'图'+(index+1):''].some(label=>String(label||'').toLowerCase().includes(needle)))continue;
      b.type='button';b.className='video-asset-choice';
      b.setAttribute('aria-label',`${index<0?'添加并插入':'插入已有'} @图片${index<0?referenceIds.length+1:index+1} · ${asset.name}`);
      const picture=document.createElement('img');picture.alt='';
      b.append(picture);const copy=document.createElement('span');copy.append(document.createElement('strong'),document.createElement('small'));
      const origin=index<0?(asset.scriptReference?'剧本参考图':'资产库'):'本段 @图片'+(index+1);
      copy.querySelector('strong').textContent=asset.name;
      copy.querySelector('small').textContent=[origin,asset.kind,asset.revisionNumber&&'图片'+asset.revisionNumber].filter(Boolean).join(' · ');b.append(copy);
      if(asset.url)Promise.resolve().then(()=>asset.url()).then(src=>{if(b.isConnected&&src)picture.src=src}).catch(()=>{picture.hidden=true});
      b.onmousedown=event=>{if(mention)event.preventDefault();};
      b.onclick=()=>{
        let alias;
        if(index<0){
          alias='@图片'+(referenceIds.length+1);
          const item={...asset,alias};referenceIds.push(asset.id);referenceItems.push(item);marks.add(item);
          if(asset.revisionId)referenceRevisionIds[asset.id]=asset.revisionId;
          shelf.replaceWith(shelf=drawShelf());
        }else alias='@图片'+(index+1);
        const replacement=mention?.range;
        closeMenu();
        if(!modules?.insert(alias,replacement)){
          if(index<0){
            referenceIds.pop();referenceItems.pop();delete referenceRevisionIds[asset.id];
            marks.replace(referenceItems);shelf.replaceWith(shelf=drawShelf());
          }
          error.textContent='请先点进一段提示词正文，再插入资产。';return;
        }
        error.textContent='';
        stash(modules.text());
        sync();markDirty();
      };
      menu.append(b);
    }
    if(!menu.childElementCount){const empty=document.createElement('small');empty.textContent='没有匹配的素材';menu.append(empty);}
  }
  function highlightChoice(){
    const choices=[...menu.querySelectorAll('button')];
    if(!choices.length)return;
    activeChoice=(activeChoice+choices.length)%choices.length;
    choices.forEach((choice,index)=>choice.toggleAttribute('data-active',index===activeChoice));
    choices[activeChoice].scrollIntoView({block:'nearest'});
  }
  function updateMention(){
    const selection=getSelection(),anchor=selection?.anchorNode;
    if(!selection?.isCollapsed||anchor?.nodeType!==Node.TEXT_NODE||!host.contains(anchor)||anchor.parentElement?.closest('[data-reference]')){if(mention)closeMenu();return;}
    const prefix=anchor.textContent.slice(0,selection.anchorOffset),match=prefix.match(/[@＠]([^@＠\s，。；：、,.;:]{0,32})$/u);
    if(!match||/^(?:图(?:片)?|视频)\d+$/u.test(match[1].normalize('NFKC'))){if(mention)closeMenu();return;}
    const range=document.createRange();range.setStart(anchor,match.index);range.setEnd(anchor,selection.anchorOffset);
    const caret=range.cloneRange();caret.collapse(false);
    const bounds=caret.getBoundingClientRect();
    mention={range};activeChoice=0;menu.classList.add('at-caret');menu.hidden=false;
    const width=Math.min(300,window.innerWidth-24);
    menu.style.setProperty('--asset-menu-left',Math.max(12,Math.min(bounds.left,window.innerWidth-width-12))+'px');
    menu.style.setProperty('--asset-menu-top',(bounds.bottom+180>window.innerHeight?Math.max(12,bounds.top-176):bounds.bottom+4)+'px');
    drawCandidates(match[1]);highlightChoice();
  }
  chooser.onclick=()=>{
    if(!menu.hidden){closeMenu();return;}
    if(menu.hidden)drawCandidates();
    menu.hidden=!menu.hidden;chooser.setAttribute('aria-expanded',String(!menu.hidden));
    if(!menu.hidden)menu.querySelector('button')?.focus({preventScroll:true});
  };
  modules=promptModules(host,restored?.value??editor.text,marks,{edit:true,promptDocument:restored?.promptDocument??savedDocument,duration:desiredDuration,maxDuration:editor.maxDuration,onDuration:showDuration,onRemoveText:removeUnusedMentions,onInput:(value,end)=>{
    if(end!==undefined)desiredDuration=end;
    stash(value);sync();markDirty();updateMention();
  },onBlur:event=>{
    const target=event.relatedTarget;
    if(target?.closest?.('.video-editor-actions,.video-reference-editor'))return;
    if(mention)closeMenu();
    // Moving between fields is still a single edit; the local draft already has each keystroke.
    if(host.contains(target))return;
    void persist(true);
  }});
  host.addEventListener('keydown',event=>{
    if(!mention||event.isComposing)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu();return;}
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();activeChoice+=event.key==='ArrowDown'?1:-1;highlightChoice();
    }else if(event.key==='Enter'){
      const choice=menu.querySelector('button[data-active]');
      if(choice){event.preventDefault();choice.click();}
    }
  });
  if(restored?.issue)error.textContent=restored.issue;
  function normalized(){
    const document=modules.readDocument(),text=modules.text(),indices=new Set();
    let invalidAlias;
    const collect=value=>{
      for(const [match,digits] of videoPromptLineMatches(value,imageMention,true)){
        const index=imageNumber(digits);
        if(!Number.isSafeInteger(index)||index<1||index>referenceIds.length)invalidAlias??=match;
        else indices.add(index);
      }
      return value;
    };
    if(document)mapFrameVideoPromptDocumentText(document,collect);else collect(text);
    if(invalidAlias)return {error:`正文中的 ${invalidAlias} 没有对应资产，请重新插入`};
    const order=[...indices].sort((left,right)=>left-right);
    const numbers=new Map(order.map((index,position)=>[index,position+1]));
    const renumber=value=>replaceOutsideVideoDialogue(value,imageMention,([,digits])=>'@图片'+numbers.get(imageNumber(digits)));
    const promptDocument=document&&mapFrameVideoPromptDocumentText(document,renumber);
    if(promptDocument&&!promptDocument.shots.length)return {error:'请先添加镜头，再提交视频。'};
    if(promptDocument&&!validateFrameVideoPromptDocument(promptDocument))return {error:'请检查分场标题、编号、镜头时长及提示词长度。'};
    const prompt=promptDocument?renderFrameVideoPromptDocument(promptDocument):renumber(text);
    const selectedIds=order.map(index=>referenceIds[index-1]);
    if(!selectedIds.length&&referenceIds.length===1&&baseIds.length===1&&baseIds[0]===referenceIds[0]&&!referenceItems[0]?.scriptReference)selectedIds.push(referenceIds[0]);
    return {prompt,promptDocument,referenceIds:selectedIds,referenceRevisionIds:Object.fromEntries(Object.entries(referenceRevisionIds).filter(([id])=>selectedIds.includes(id)))};
  }
  function sync(){
    const message=normalized().error||'';
    referenceError.textContent=message;
    referenceError.hidden=!message;
  }
  sync();
  function markDirty(){
    if(referencesDirty()||promptChanged()||desiredDuration!==savedDuration)headerStatus.textContent='尚未保存';
  }
  async function persist(silent=false){
    if(savingPromise){
      const saved=await savingPromise;
      if(silent&&!saved)return false;
      return persist(silent);
    }
    if(host.inert||!modules.checkTimes(!silent))return false;
    const snapshot=inputSnapshot();
    if(snapshot===savedInput||!promptChanged()&&!referencesDirty()&&desiredDuration===savedDuration){clearSavedDraft();return true}
    const result=normalized();
    if(result.error){
      const notice='草稿已保存在本机。'+result.error;
      const localBackup=stash(modules.text(),notice);
      error.textContent=localBackup?notice:result.error;
      if(!silent&&localBackup){const status=owner.querySelector('.script-status');if(status)status.textContent=notice;}
      return !silent&&localBackup;
    }
    stash(modules.text());
    if(!silent)host.inert=references.inert=true;
    headerStatus.textContent='正在保存';
    let localBackup=false;
    const requestedDuration=result.promptDocument?frameVideoPromptDocumentDuration(result.promptDocument):desiredDuration;
    savingPromise=Promise.resolve().then(async()=>{
      try{
        const options=requestedDuration===savedDuration?{silent}:{silent,duration:requestedDuration};
        if(result.promptDocument)options.promptDocument=result.promptDocument;
        const saved=await editor.save(result.prompt,result.referenceIds,result.referenceRevisionIds,options);
        savedInput=snapshot;
        savedPrompt=saved?.prompt??result.prompt;
        savedDocument=saved&&'promptDocument' in saved?saved.promptDocument:result.promptDocument;
        savedReferences=JSON.stringify([result.referenceIds,result.referenceRevisionIds]);
        baseVersions=saved?.referenceVersionIds??baseVersions;
        editor.duration=savedDuration=saved?.duration??requestedDuration;
        editor.text=savedPrompt;editor.promptDocument=savedDocument;
        editor.referenceAssetIds=[...result.referenceIds];editor.referenceRevisionIds={...result.referenceRevisionIds};
        error.textContent='';
        if(snapshot===inputSnapshot()){
          clearSavedDraft();headerStatus.textContent='已保存';
        }else{
          stash(modules.text());headerStatus.textContent='尚未保存';
        }
        return true;
      }catch(err){
        const reason=err.message||'项目暂时无法同步。';
        const backupNotice='草稿已保存在本机。'+reason;
        localBackup=stash(modules.text(),backupNotice);
        const issue=localBackup?backupNotice:'项目和本地草稿均未保存，当前编辑内容已保留。'+reason;
        const notice=owner.querySelector('.script-status');if(notice)notice.textContent=issue;
        error.textContent=issue;headerStatus.textContent='保存失败';
        return false;
      }
    }).finally(()=>{
      savingPromise=undefined;
      if(!silent)host.inert=references.inert=false;
    });
    const saved=await savingPromise;
    return silent?saved:saved?snapshot===inputSnapshot()||persist(false):localBackup;
  }
  const close=saveOnClose(dialog,()=>persist(false),error);
  cancel.onclick=close;dialog.oncancel=e=>{e.preventDefault();close()};
  const ownerClosed=()=>close();owner.addEventListener('close',ownerClosed,{once:true});
  dialog.onclose=()=>{comparison?.close();modules.dispose();owner.removeEventListener('close',ownerClosed);dialog.remove();editor.onClose?.()};
  dialog.querySelector('form').onsubmit=e=>e.preventDefault();
  owner.append(dialog);dialog.showModal();host.querySelector('[contenteditable=true]')?.focus({preventScroll:true});
  if(showAssets&&chooser.isConnected)chooser.click();
}
