import {invoke} from './production-link.js';
import {textDraft,rememberFields} from './text-draft.js';
import {createAssetCreativeReferences} from './asset-creative-references.js';
import {isFormerBreakdownAssetRequirement,isScriptAssetEvidence} from '../../src/shared/frame-asset-state.ts';

const kinds={character:'角色'};
export async function readAssetRequirements(project){
  const storyIds=[...new Set([project.frame?.selectedStoryId].filter(Boolean))];
  storyIds.push(null);
  if(project.frame?.assetWorkflow==='simple'||!project.assetLibrary)return {requirements:[],matches:[],entries:[]};
  let result;
  for(const storyId of storyIds){
    for(let offset=0;;offset+=200){
      const page=await invoke('frame.library.read',{projectId:project.id,...(storyId?{storyId}:{}),subjectsOnly:true,offset,limit:200});
      if(!result)result={...page,requirements:[],matches:[],entries:[]};
      if(page.expectedRevision!==result.expectedRevision)throw Error('资产库读取期间已变化，请重新读取。');
      for(const requirement of page.requirements.filter(requirement=>!isFormerBreakdownAssetRequirement(requirement)&&(storyId||isScriptAssetEvidence(requirement.evidence))))if(!result.requirements.some(item=>item.id===requirement.id))result.requirements.push(requirement);
      for(const match of page.matches)if(!result.matches.some(item=>item.id===match.id))result.matches.push(match);
      for(const entry of page.entries)if(!result.entries.some(item=>item.id===entry.id))result.entries.push(entry);
      if(offset+200>=Math.max(page.total,page.requirementTotal))break;
    }
  }
  return result;
}
export function assetRequirementEntity(project,requirement){
  const breakdown=project.frame?.storyVersions?.find(story=>story.id===requirement.evidence.storyId)?.breakdown;
  return breakdown&&[...breakdown.characters,...breakdown.locations,...breakdown.props].find(item=>requirement.evidence.sourceIds.includes(item.id));
}
export function assetRequirementEntries(project,library){
  return library.requirements.flatMap(requirement=>{
    const latest=library.matches.findLast(item=>item.requirementId===requirement.id);
    const match=latest&&project.assets.some(asset=>asset.id===latest.subjectId)?latest:undefined;
    if(match&&!['pending','needs-review'].includes(requirement.status))return [];
    const entity=assetRequirementEntity(project,requirement);
    return [{id:'requirement:'+requirement.id,kind:kinds[requirement.kind],name:requirement.name,note:entity?.description||'',
      aliases:entity?.aliases||[],revisions:[],requirement,match}];
  });
}
function el(tag,text,className){const node=document.createElement(tag);if(text!=null)node.textContent=text;if(className)node.className=className;return node}
export function renderAssetRequirement(sheet,item,project,library,{save,refresh}){
  const requirement=item.requirement,form=el('form',null,'asset-authoring-form'),choice=el('input');choice.type='hidden';
  const subjects=library.entries.filter(entry=>entry.kind===requirement.kind&&!entry.library.mergedIntoId&&entry.library.role==='subject');
  const candidates=new Set((requirement.candidateSubjectIds||[]).filter(id=>subjects.some(entry=>entry.id===id)));
  const subject=subjects.find(entry=>entry.id===item.match?.subjectId);
  const requiresReview=!!subject||subjects.length>0&&(requirement.status==='needs-review'||candidates.size>0);
  choice.value=requiresReview?'':'new';
  sheet.append(el('h3',item.name),form);
  const source=el('details');source.append(el('summary','查看剧本依据'),el('p',requirement.evidence.quote));form.append(source);
  const options=[];
  if(!subject)options.push({id:'new',name:requiresReview?'建立独立的新资产':'新建资产'});
  for(const entry of subjects)options.push({id:entry.id,name:'使用：'+entry.name});
  const fields=el('fieldset',null,'asset-authoring-fields'),name=el('input'),note=el('textarea'),prompt=el('textarea');
  name.value=item.name;note.value=item.note;
  prompt.setAttribute('aria-label','图像提示词');
  note.placeholder='外观、材质或结构';
  prompt.placeholder='可填写本次生成的画面';
  for(const [title,input] of [['名称',name],['说明',note]]){const label=el('label',title,null);label.append(input);fields.append(label)}
  const promptField=el('label',null,'asset-authoring-prompt');promptField.append(el('span','图像提示词'),prompt);
  fields.append(promptField);
  const draft=textDraft('asset-requirement',JSON.stringify([project.id,requirement.id]));
  rememberFields(form,draft,{choice,name,note,prompt});
  if(!options.some(option=>option.id===choice.value))choice.value=requiresReview?'':'new';
  const radios=[];
  if(subjects.length){
    const existing=el('details'),summary=el('summary',requiresReview?'核对已有资产':'使用已有资产');
    existing.append(summary);existing.open=!!requiresReview;
    const choices=el('fieldset');choices.setAttribute('aria-label','匹配角色');existing.append(choices);
    for(const option of options){
      const label=el('label'),radio=el('input');radio.type='radio';radio.name='requirement-asset-choice';radio.value=option.id;radio.checked=choice.value===option.id;
      radio.onchange=()=>{choice.value=option.id;form.dispatchEvent(new Event('input'));update()};
      label.append(radio,document.createTextNode(option.name));choices.append(label);radios.push(radio);
    }
    form.append(existing);
  }
  const picker=createAssetCreativeReferences(project,{id:item.id,kind:requirement.kind,name:item.name,aliases:item.aliases},{requirements:library.requirements,draftKey:JSON.stringify([project.id,requirement.id])});
  const board=el('section',null,'asset-authoring-board');
  board.setAttribute('aria-label','资产创作板');
  const visual=el('section',null,'asset-authoring-visual');
  visual.append(picker.element);
  const copy=el('section',null,'asset-authoring-copy');
  copy.append(fields);
  if(!picker.element.hidden)board.append(visual);
  board.append(copy);
  form.append(choice,board);
  const actions=el('div',null,'asset-authoring-actions');
  const submit=el('button','保存当前设定');submit.type='submit';
  const generate=el('button','生成图片','generate');generate.type='submit';
  actions.append(submit,generate);form.append(actions);
  function update(){
    const creating=choice.value==='new';
    board.hidden=!creating;submit.disabled=!choice.value;generate.hidden=!creating;generate.disabled=!creating;
    const label=creating?'保存当前设定':'使用所选资产';
    submit.textContent=label;submit.setAttribute('aria-label',label);
    for(const radio of radios)radio.checked=radio.value===choice.value;
  }
  update();
  let reload;
  form.onsubmit=async event=>{
    event.preventDefault();if(!choice.value)return;
    const creating=choice.value==='new';
    const generateNow=creating&&event.submitter===generate;
    if(creating&&!name.value.trim()){name.focus();return}
    const ok=await save(async()=>{
      const common={projectId:project.id,expectedRevision:library.expectedRevision,requirementId:requirement.id};
      if(creating)picker.validate();
      if(choice.value==='new'){
        const result=await invoke('frame.library.saveSubject',{...common,kind:requirement.kind,name:name.value.trim(),description:note.value,prompt:prompt.value,aliases:item.aliases,creativeReferenceIds:picker.ids()});
        return result.createdAssetId;
      }
      const selected=project.assets.find(asset=>asset.id===choice.value);
      await invoke('frame.library.match',{...common,subjectId:choice.value,...(selected?.adoptedRevisionId?{revisionId:selected.adoptedRevisionId}:{}),rationale:'人工核对此故事需求对应已有角色'});
      return selected?.id||choice.value;
    },generateNow);
    if(ok){draft.clear();picker.clear()}
    else if(!reload&&form.isConnected){
      reload=el('button','刷新资产需求');reload.type='button';reload.onclick=refresh;form.append(reload);
    }
  };
}
