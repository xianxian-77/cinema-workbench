function element(tag,text,className){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(className)node.className=className;
  return node;
}

const cleanLabel=value=>value.replace(/：$/u,'');

function readingGroups([style,synopsis,...catalogues]){
  const [time,place,...topics]=synopsis.entries[0].fields;
  return [
    {title:style.title,pages:[{title:style.title,text:style.text}]},
    {title:synopsis.title,pages:topics.map(([label,text],i)=>({
      title:cleanLabel(label),text,context:i===0?[time,place]:undefined,
    }))},
    ...catalogues.map(section=>({title:section.title,pages:section.entries.map(entry=>{
      const [[,name],...fields]=entry.fields;
      return {title:name,fields};
    })})),
  ];
}

// Give dense continuous prose paragraph breaks only at sentence boundaries.
const sentences=new Intl.Segmenter('zh-CN',{granularity:'sentence'});
function appendProse(parent,text){
  for(const line of text.split(/\r?\n/u)){
    if(!line.trim())continue;
    let paragraph='';
    for(const {segment} of sentences.segment(line)){
      paragraph+=segment;
      if(paragraph.length>=100){parent.append(element('p',paragraph));paragraph='';}
    }
    if(paragraph)parent.append(element('p',paragraph));
  }
}

export function settingDirectory(sections){
  const groups=readingGroups(sections);
  const memory=groups.map(()=>({page:0,offsets:[]}));
  const directory=element('div',null,'stage-directory');
  groups.forEach((group,index)=>{
    const button=element('button',group.title);
    button.type='button';button.setAttribute('aria-haspopup','dialog');
    button.onclick=()=>open(index,button);
    directory.append(button);
  });

  function open(initial,trigger){
    const dialog=element('dialog',null,'stage-reader');
    dialog.setAttribute('aria-label','阅读分场设定');
    dialog.innerHTML='<header class="stage-reader-title"><strong>分场设定</strong><button type="button" aria-label="关闭设定阅读器" title="关闭">×</button></header><nav class="stage-reader-groups" aria-label="设定分类"></nav><div class="stage-reader-layout"><nav class="stage-reader-list" aria-label="设定条目"></nav><select aria-label="选择设定条目"></select><article aria-label="设定正文" tabindex="0"><div class="stage-reader-prose"></div></article></div>';
    const bar=dialog.querySelector('.stage-reader-groups'),list=dialog.querySelector('.stage-reader-list');
    const picker=dialog.querySelector('select'),article=dialog.querySelector('article'),body=article.firstElementChild;
    const layout=list.parentElement;
    let groupIndex=-1,pageIndex=-1;
    const remember=()=>{
      if(pageIndex>=0)memory[groupIndex].offsets[pageIndex]=article.scrollTop;
    };
    function showPage(i){
      remember();pageIndex=i;
      const group=groups[groupIndex],page=group.pages[i];
      memory[groupIndex].page=i;
      Array.from(list.children).forEach((button,n)=>button.setAttribute('aria-pressed',String(n===i)));
      picker.value=String(i);
      body.replaceChildren(element('h2',page?.title??group.title));
      if(!page){body.append(element('p','本版未列出'+group.title+'。'));return;}
      if(page.context){
        const meta=element('dl',null,'stage-reader-context');
        for(const [label,value] of page.context)meta.append(element('dt',cleanLabel(label)),element('dd',value));
        body.append(meta);
      }
      if(page.fields){
        for(const [label,value] of page.fields){
          body.append(element('h3',cleanLabel(label)));appendProse(body,value);
        }
      }else appendProse(body,page.text);
      article.scrollTop=memory[groupIndex].offsets[i]||0;
    }
    function showGroup(i){
      remember();groupIndex=i;pageIndex=-1;
      const pages=groups[i].pages;
      Array.from(bar.children).forEach((button,n)=>button.setAttribute('aria-pressed',String(n===i)));
      list.replaceChildren();picker.replaceChildren();
      layout.dataset.indexed=String(pages.length>1);
      pages.forEach((page,n)=>{
        const button=element('button',page.title);button.type='button';
        button.onclick=()=>showPage(n);list.append(button);
        picker.add(new Option(page.title,String(n)));
      });
      showPage(memory[i].page);
    }
    groups.forEach((group,i)=>{
      const button=element('button',group.title);button.type='button';button.onclick=()=>showGroup(i);bar.append(button);
    });
    picker.onchange=()=>showPage(Number(picker.value));
    const owner=trigger.closest('dialog'),close=()=>{remember();dialog.close();};
    owner?.addEventListener('close',close,{once:true});
    dialog.querySelector('header button').onclick=close;
    dialog.oncancel=event=>{event.preventDefault();close();};
    dialog.onclose=()=>{
      owner?.removeEventListener('close',close);dialog.remove();
      if(trigger.isConnected&&(!owner||owner.open))trigger.focus({preventScroll:true});
    };
    directory.after(dialog);dialog.showModal();showGroup(initial);
    article.focus({preventScroll:true});
  }
  return directory;
}
