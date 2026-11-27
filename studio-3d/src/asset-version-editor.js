import {textDraft} from './text-draft.js';
import {showRetry} from './interaction-feedback.js';

export function assetVersionEditor(sheet,{asset,base,versionNumber,sourcePreview,mode,previous,defaultNotes='',compile,submit,back,referenceDetails,showError=showRetry}){
  const modifying=mode==='modify';
  const editingPrompt=mode==='prompt';
  const draft=textDraft('image-version',asset.id,mode,base?.id||'');
  const saved=draft.read()||{};
  const sameSource=saved.sourcePrompt===previous?.prompt;
  let plan=editingPrompt?{...previous}:!modifying&&saved.review&&previous&&!previous.baseId&&sameSource?previous:null;
  let manual=!modifying&&(mode==='manual'||saved.manual===true);
  if(manual&&!editingPrompt)plan={manual:true,baseId:null,prompt:asset.prompt||''};
  let notes=saved.notes??defaultNotes,prompt=plan?(editingPrompt&&!sameSource?plan.prompt:saved.prompt??(manual?'':plan.prompt)):'',locked=false;
  function remember(){draft.write({notes,prompt,manual,review:!!plan,sourcePrompt:plan?.prompt})}
  const form=document.createElement('form');form.className='asset-edit-form asset-version-editor';
  sheet.dataset.view='edit';sheet.replaceChildren(form);
  form.innerHTML='<header><button type="button" class="asset-version-back" aria-label="返回" title="返回资产详情"><svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M6 2h2v2H6v2H4v1h11v2H4v1h2v2h2v2H6v-2H4v-2H2V9H1V7h1V6h2V4h2z"/></svg></button><h3></h3><small></small></header><div class="asset-edit-field"><div class="asset-edit-field-head"><label for="asset-version-input"></label></div><textarea id="asset-version-input"></textarea></div><p class="version-feedback" role="status"></p><div class="asset-edit-actions"><button type="submit" class="generate" data-generating></button></div>';
  const header=form.querySelector('header'),label=form.querySelector('label'),field=form.querySelector('textarea'),feedback=form.querySelector('p'),send=form.querySelector('[type=submit]');
  let referenceBlock;
  header.querySelector('h3').textContent=editingPrompt?'编辑图片提示词':modifying?'修改图片':'新增图片';
  header.querySelector('small').textContent=asset.name;
  if(editingPrompt)form.classList.add('editing-prompt');
  if(modifying){
    const source=document.createElement('span');source.className='version-source';
    source.append(sourcePreview(),'V'+versionNumber);header.append(source);
  }
  const manualButton=document.createElement('button');manualButton.type='button';manualButton.className='asset-secondary-action';manualButton.textContent='手动输入提示词';
  const compileButton=document.createElement('button');compileButton.type='button';compileButton.className='asset-secondary-action';compileButton.dataset.generating='';
  send.before(manualButton);
  form.querySelector('.asset-edit-field-head').append(compileButton);
  manualButton.onclick=()=>{if(locked)return;manual=true;plan={manual:true,baseId:null,prompt:previous?.prompt??asset.prompt??''};prompt=notes;remember();paint();field.focus()};
  compileButton.onclick=()=>run(true);
  function paint(){
    referenceBlock?.remove();
    referenceBlock=!modifying&&plan&&referenceDetails?referenceDetails(plan):null;
    if(referenceBlock)feedback.before(referenceBlock);
    manualButton.hidden=modifying||!!plan;manualButton.disabled=!!locked;
    compileButton.hidden=modifying||editingPrompt||!plan;compileButton.disabled=!!locked;
    compileButton.textContent=locked==='prompt'?'提示词生成中':manual?'生成提示词':'重新生成提示词';
    compileButton.setAttribute('aria-busy',String(locked==='prompt'&&!!plan));
    label.textContent=modifying?'修改方向':plan?'图片提示词':'生成要求（选填）';
    field.value=plan?prompt:notes;
    field.placeholder=modifying?'想改什么？':'';
    field.readOnly=!!locked;
    send.disabled=locked||((modifying||!!plan)&&!field.value.trim());
    send.textContent=locked==='image'?'图片生成中':locked==='prompt'&&!plan?'提示词生成中':editingPrompt?'保存并生成':modifying||plan?'生成图片':'生成提示词';
    send.classList.toggle('is-generating',locked==='image'||locked==='prompt'&&!plan);
    send.setAttribute('aria-busy',String(locked==='image'||locked==='prompt'&&!plan));
  }
  form.querySelector('.asset-version-back').onclick=back;
  field.oninput=()=>{if(plan)prompt=field.value;else notes=field.value;remember();send.disabled=(modifying||!!plan)&&!field.value.trim()};
  form.onsubmit=event=>{event.preventDefault();if(!send.disabled)void run(!modifying&&!plan)};
  async function run(compiling){
    if(locked)return;
    locked=compiling?'prompt':'image';feedback.textContent='';paint();
    try{
      if(!compiling){
        await submit(modifying?{editSelectedRevision:true,baseId:base.id}:plan,modifying?notes.trim():prompt.trim(),form);
        draft.clear();
      }else{
        const edited=plan&&prompt.trim()!==plan.prompt.trim();
        const direction=manual||edited?prompt.trim()||notes.trim():notes.trim();
        plan=await compile(null,direction,form);manual=false;notes=direction;prompt=plan.prompt;remember();
        if(form.isConnected)field.focus();
      }
    }catch(error){showError(feedback,error,()=>run(compiling))}
    finally{locked=false;if(form.isConnected)paint()}
  }
  paint();field.focus({preventScroll:true});
}
