import {removalIcon} from './removal-control.js';
import {desktopCall,invoke} from './production-link.js';
import {textDraft} from './text-draft.js';
import {viewMedia} from './media-viewer.js';
import {frameProjectCreativeReferences,frameEffectiveCreativeReferenceIds,frameApplicableProjectCreativeReferenceIds,frameUnboundProjectReferenceIds,frameReferenceDisplayName} from '../../src/shared/frame-references.ts';
import {FRAME_PRODUCT_CAPACITY} from '../../src/shared/frame-production.ts';

function el(tag,text,className){const node=document.createElement(tag);if(text!=null)node.textContent=text;if(className)node.className=className;return node}
function button(text,label){
  const node=el('button',text);node.type='button';node.setAttribute('aria-label',label);node.title=label;
  return node;
}
const referenceTypes={character:'角色',scene:'场景',prop:'道具',atmosphere:'氛围图',form:'构图'};
const pageSize=4;
const ordered=values=>[...new Set(values)].sort();
const sameIds=(left,right)=>JSON.stringify(ordered(left))===JSON.stringify(ordered(right));
const referenceSnapshot=project=>new Map((project.frame?.creativeReferences||[]).map(reference=>[reference.id,JSON.stringify([reference.id,reference.name,reference.type,reference.note,reference.imagePath,reference.contentHash,reference.designMode,reference.scope,reference.ownerAssetId])]));
const settingsSignature=settings=>JSON.stringify(settings||null);

function candidatesFor(project,subject,requirements){
  const assets=(project.assets||[]).filter(asset=>!asset.parentAssetId&&!asset.library?.mergedIntoId&&(!asset.library||asset.library.role==='subject')).map(asset=>({...asset,aliases:[...(asset.aliases||[])]}));
  const story=project.frame?.storyVersions?.find(item=>item.id===project.frame.selectedStoryId),breakdown=story?.breakdown;
  const entities=breakdown?[...breakdown.characters,...breakdown.locations,...breakdown.props]:[];
  for(const requirement of requirements){
    const match=project.assetLibrary?.matches?.findLast(item=>item.requirementId===requirement.id);
    const id='requirement:'+requirement.id===subject.id?subject.id:match?.subjectId||'requirement:'+requirement.id;
    const entity=entities.find(item=>requirement.evidence.sourceIds.includes(item.id));
    const aliases=[requirement.name,...(entity?.aliases||[])];
    const existing=assets.find(item=>item.id===id);
    if(existing)existing.aliases=[...new Set([...existing.aliases,...aliases])];
    else assets.push({id,kind:requirement.kind,name:requirement.name,aliases});
  }
  const index=assets.findIndex(item=>item.id===subject.id);
  if(index<0)assets.push(subject);
  else assets[index]={...assets[index],...subject,aliases:[...new Set([...(assets[index].aliases||[]),...(subject.aliases||[])])]};
  return {...project,assets};
}

export function createAssetCreativeReferences(project,subject,{requirements=[],draftKey=subject.id,onChange}={}){
  const element=el('section');element.className='asset-creative-references';element.setAttribute('aria-label','检查引用资产');
  const initialSettings=project.frame?.assetReferences?.[subject.id];
  let savedProject=project;
  let expectedSettings=settingsSignature(initialSettings);
  const sourceProject=candidatesFor(project,subject,requirements);
  const projectReferences=frameProjectCreativeReferences(project),knownReferences=project.frame?.creativeReferences||[];
  const allowed=new Set([...projectReferences.map(reference=>reference.id),...(initialSettings?.creativeReferenceIds||[]),...knownReferences.filter(reference=>reference.ownerAssetId===subject.id).map(reference=>reference.id)]);
  const references=knownReferences.filter(reference=>allowed.has(reference.id));
  const defaults=frameEffectiveCreativeReferenceIds(sourceProject,subject);
  let selected=new Set([...defaults,...(initialSettings?.creativeReferenceIds||[]).filter(id=>!knownReferences.some(reference=>reference.id===id))]),reviewPending=frameUnboundProjectReferenceIds(sourceProject,subject.kind,subject).length>0;
  const existingAsset=(project.assets||[]).some(asset=>asset.id===subject.id);
  let savedIds=initialSettings?.creativeReferenceIds||[];
  const draft=textDraft('asset-creative-references',JSON.stringify([project.id,draftKey]));
  const saved=draft.read();
  let draftBasis=[...selected];
  const recovered=Array.isArray(saved?.ids)&&(Array.isArray(saved.basis)||saved.settings===expectedSettings);
  if(recovered){
    const chosen=new Set(saved.ids);
    if(Array.isArray(saved.basis)){
      // Replay the user's changes against the latest selection.
      const original=new Set(saved.basis);
      for(const id of original)if(!chosen.has(id))selected.delete(id);
      for(const id of chosen)if(!original.has(id))selected.add(id);
    }else selected=chosen;
  }
  const openingIds=[...selected];
  let expectedReferences=referenceSnapshot(sourceProject);
  let expectedApplicable=frameApplicableProjectCreativeReferenceIds(sourceProject,subject.kind,subject);
  const count=el('span',null,'asset-reference-count');
  const header=el('header',null,'asset-reference-heading');
  header.append(el('h4','检查引用资产'),count);
  const chosen=el('div',null,'asset-reference-selected'),available=el('div',null,'asset-reference-available');
  const more=el('details',null,'asset-reference-more'),heading=el('summary'),availableCount=el('span');
  heading.append(el('span','添加参考图'),availableCount);
  const feedback=el('p',null,'asset-reference-feedback');feedback.setAttribute('role','status');
  const chosenPages=pager('已选参考图',chosen),availablePages=pager('可选参考图',available);
  more.append(heading,available,availablePages.node);
  element.append(header,feedback,chosen,chosenPages.node,more);
  const cardCache=new Map();
  let selectionChanged=recovered;
  function remember(){draft.write({ids:[...selected],settings:expectedSettings,basis:draftBasis});onChange?.([...selected])}
  function referenceConflict(message){
    if(selectionChanged)remember();
    return Object.assign(Error(message),{referenceDraftPreserved:true});
  }
  function pager(label,grid){
    let page=0,rows=[];
    const node=el('nav',null,'asset-reference-pages');node.setAttribute('aria-label',label+'分页');
    const previous=button('←',label+'上一页'),next=button('→',label+'下一页'),position=el('span');
    node.append(previous,position,next);
    function show(){
      const last=Math.max(0,Math.ceil(rows.length/pageSize)-1);
      page=Math.max(0,Math.min(page,last));
      node.hidden=last===0;previous.disabled=page===0;next.disabled=page===last;
      position.textContent=(page+1)+' / '+(last+1);
      const visibleCards=rows.slice(page*pageSize,(page+1)*pageSize).map(card);
      // A queued details toggle can repaint after focus has followed a moved card.
      if(visibleCards.length!==grid.childElementCount||visibleCards.some((node,index)=>node!==grid.children[index])){
        grid.replaceChildren(...visibleCards);
      }
    }
    previous.onclick=()=>{page--;show()};next.onclick=()=>{page++;show()};
    return {node,update(items){rows=items;show()}};
  }
  function toggle(id,title,missing){
    const label=el('label',null,'asset-reference-toggle'),input=el('input'),mark=el('span');
    input.type='checkbox';input.setAttribute('aria-label',missing?'取消缺失的参考图':'使用参考图：'+title);
    mark.setAttribute('aria-hidden','true');
    const trash=removalIcon();
    label.append(input,mark);
    input.onchange=()=>{
      const restoreFocus=document.activeElement===input;
      if(input.checked)selected.add(id);else selected.delete(id);
      selectionChanged=true;remember();paint();
      if(restoreFocus){
        const target=input.isConnected?input:chosen.querySelector('input')||heading;
        target.focus({preventScroll:true});
      }
    };
    function update(){
      input.checked=selected.has(id);
      mark.replaceChildren(input.checked?trash:'＋');
      label.title=input.checked?'移除此参考图':'选用此参考图';
    }
    return {label,update};
  }
  function card(id){
    const cached=cardCache.get(id);
    if(cached){cached.update();return cached.node}
    const reference=references.find(item=>item.id===id),missing=!reference;
    const title=missing?'参考图已移除':frameReferenceDisplayName(reference,knownReferences,knownReferences.indexOf(reference));
    const type=missing?'缺失':referenceTypes[reference.type]||'参考';
    const node=el('article',null,'asset-reference-card');
    node.classList.toggle('is-missing',missing);
    const actions=toggle(id,title,missing);
    const visual=missing?el('span','!', 'asset-reference-visual'):button('', '预览原图 · '+title);
    visual.className='asset-reference-visual';
    const copy=el('div',null,'asset-reference-copy'),name=el('strong',title);
    name.title=title;
    copy.append(el('span',type,'asset-reference-kind'),name);
    if(reference){
      const image=el('img');
      image.alt=title;image.hidden=true;image.loading='lazy';
      visual.disabled=true;visual.append(image);
      const unreadable=()=>{visual.disabled=true;visual.textContent='不可预览';visual.title='参考图无法读取';copy.append(el('small','参考图无法读取，请恢复图片后再生成。','asset-reference-image-error'))};
      visual.onclick=()=>viewMedia({src:image.src,name:title});
      image.addEventListener('load',()=>{visual.disabled=false},{once:true});
      image.addEventListener('error',unreadable,{once:true});
      desktopCall('production.asset',{projectId:project.id,path:reference.imagePath})
        .then(url=>{image.src=url;image.hidden=false},unreadable);
    }
    node.append(visual,actions.label,copy);
    cardCache.set(id,{node,update:actions.update});actions.update();
    return node;
  }
  function paint(){
    const chosenIds=[...selected].filter(id=>!references.some(reference=>reference.id===id));
    const missing=chosenIds.length;
    chosenIds.push(...references.filter(reference=>selected.has(reference.id)).map(reference=>reference.id));
    const candidates=references.filter(reference=>!selected.has(reference.id)).map(reference=>reference.id);
    count.textContent='已选 '+selected.size+' 张';
    availableCount.textContent=String(candidates.length);
    more.hidden=candidates.length===0;
    if(more.hidden)more.open=false;
    if(missing)feedback.textContent='所选参考图已经被移除，请取消缺失的图片并选择替代图；已有资产图片保留。';
    else feedback.textContent='';
    chosenPages.update(chosenIds);availablePages.update(more.open?candidates:[]);
    element.hidden=!chosenIds.length&&!candidates.length;
    header.hidden=chosen.hidden=!chosenIds.length;
  }
  more.ontoggle=paint;paint();
  function ids(){return references.filter(reference=>selected.has(reference.id)).map(reference=>reference.id)}
  function validate(){
    if([...selected].some(id=>!references.some(reference=>reference.id===id)))throw Error('所选参考图已经被移除，请取消缺失的图片并选择替代图；已有资产图片保留。');
    if(selected.size>FRAME_PRODUCT_CAPACITY.referenceSelectionItems)throw Error('同一资产最多关联 '+FRAME_PRODUCT_CAPACITY.referenceSelectionItems+' 张上传参考图。');
  }
  function changed(){if(existingAsset&&reviewPending&&!draft.read()&&sameIds([...selected],openingIds))return false;return !sameIds(ids(),savedIds)||!!draft.read()}
  function clear(){draft.clear()}
  async function save(assetId=subject.id,confirmCurrent=false){
    validate();if(!changed()&&!(confirmCurrent&&reviewPending))return savedProject;
    const {selectedProject:latest}=await invoke('workbench.project',{projectId:project.id});
    if(!latest||latest.id!==project.id||latest.archivedAt)throw Error('项目不可用，请重新选择，参考选择已保留。');
    const latestAsset=latest.assets.find(asset=>asset.id===assetId);
    if(!latestAsset)throw referenceConflict('此资产已经变化，请重新打开核对，参考选择已保留。');
    const latestReferences=referenceSnapshot(latest),latestApplicable=frameApplicableProjectCreativeReferenceIds(candidatesFor(latest,subject,requirements),subject.kind,subject);
    const relevant=new Set([...selected,...expectedApplicable,...latestApplicable]);
    if([...relevant].some(id=>latestReferences.get(id)!==expectedReferences.get(id))||settingsSignature(latest.frame?.assetReferences?.[assetId])!==expectedSettings)throw referenceConflict('资产参考已更新，请重新打开核对，当前选择已保留。');
    const settings=latest.frame?.assetReferences?.[assetId];
    const result=await invoke('frame.asset.updateReferences',{projectId:project.id,assetId,referenceAssetIds:settings?.assetIds||[],assetRevisionIds:settings?.assetRevisionIds,notes:settings?.notes||'',creativeReferenceIds:ids()});
    expectedSettings=settingsSignature(result.frame?.assetReferences?.[assetId]);expectedReferences=referenceSnapshot(result);expectedApplicable=frameApplicableProjectCreativeReferenceIds(candidatesFor(result,subject,requirements),subject.kind,subject);savedIds=ids();draftBasis=[...selected];savedProject=result;reviewPending=false;selectionChanged=false;draft.clear();paint();return result;
  }
  return {element,ids,changed,save,clear,validate,needsReview:()=>reviewPending};
}
