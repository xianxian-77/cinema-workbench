import {removalControl} from './removal-control.js';

// A blank draft contributes no prompt text. The explicit heading also lets a
// description without an image token round-trip through the compact parser.
export function serializePromptFields(sections,newline){
  let source='';
  for(const section of sections)for(const field of section.fields){
    // Two ideographic spaces mark continuation lines without using a private
    // prompt token. The next unindented line remains a separate module.
    const explicit=field.newReference||section.kind==='reference'&&/参考(?:图(?:片)?|素材)[ \t　]*[：:]/u.test(field.prefix);
    const value=explicit?field.value.replace(/(\r\n|\r|\n)(?:　　)?/gu,'$1　　'):field.value;
    if(field.newReference){
      if(!value.trim())continue;
      if(source&&!/[\r\n]$/u.test(source))source+=newline;
      source+='参考图：'+value+newline;
    }else source+=field.prefix+value+field.suffix;
  }
  return source;
}

export function referenceFields(tile,section,heading,fieldEditor,onRemove,canRemove){
  tile.dataset.kind='reference';
  tile.setAttribute('aria-label',section.title);
  const bar=document.createElement('div'),add=document.createElement('button');
  bar.className='prompt-reference-header';add.type='button';add.title='添加参考说明';
  add.setAttribute('aria-label',add.title);add.textContent='＋';
  heading.replaceWith(bar);bar.append(heading,add);
  function rowFor(field){
    const row=document.createElement('div'),body=fieldEditor(field),discard=document.createElement('button');
    row.className='prompt-reference-row';body.dataset.placeholder='输入参考说明，可用 @ 插入图片';
    discard.type='button';discard.title='删除参考说明';discard.setAttribute('aria-label',discard.title);removalControl(discard);
    function remove(){
      if(!canRemove())return;
      section.fields.splice(section.fields.indexOf(field),1);row.remove();
      add.focus({preventScroll:true});onRemove(field.value);
    }
    discard.onclick=remove;
    body.addEventListener('keydown',event=>{
      if(field.newReference&&event.key==='Escape'&&!event.isComposing&&!tile.closest('form')?.querySelector('.video-asset-choices:not([hidden])')){
        event.preventDefault();event.stopPropagation();remove();
      }
    });
    row.append(body,discard);return row;
  }
  add.onclick=()=>{
    const empty=section.fields.findIndex(field=>field.newReference&&!field.value.trim());
    if(empty>=0){tile.querySelectorAll('[role=textbox]')[empty].focus();return;}
    const field={label:'参考说明',newReference:true,prefix:'',value:'',suffix:''};
    section.fields.push(field);
    const row=rowFor(field);tile.append(row);row.querySelector('[role=textbox]').focus();
  };
  for(const field of section.fields)tile.append(rowFor(field));
  return tile;
}
