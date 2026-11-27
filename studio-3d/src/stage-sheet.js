import {settingDirectory} from './stage-settings-reader.js';
import {frameStageSheetSections} from '../../src/shared/frame-stage-sheet-format.ts';

function element(tag,text,className){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(className)node.className=className;
  return node;
}

// Keep quoted speech and thoughts in their original narrative context and order.
function performanceText(value){
  const body=document.createDocumentFragment();
  let line=element('p');
  for(const part of value.split(/(“[^”]*”|「[^」]*」)/u)){
    if(!part)continue;
    if(part.startsWith('“')&&part.endsWith('”')||part.startsWith('「')&&part.endsWith('」')){
      line.append(element('span',part,'stage-quote'));
      body.append(line);line=element('p');
    }else line.append(part);
  }
  if(line.hasChildNodes())body.append(line);
  return body;
}

export function renderStageSheet(sheet){
  const root=element('div',null,'board-stage-sheet');
  const sections=frameStageSheetSections(sheet);
  const stages=sections.at(-1).entries;
  const nav=element('nav',null,'stage-map');
  nav.setAttribute('aria-label','分场段落');
  const bar=element('header',null,'stage-window-bar'),position=element('span');
  bar.append(element('h3','分场段落'),position);
  const steps=element('ol',null,'stage-path');
  nav.append(bar,steps);
  const detail=element('article',null,'stage-current');
  detail.setAttribute('aria-label','当前分场');
  const settings=element('aside',null,'stage-settings');
  settings.setAttribute('aria-label','分场设定');
  const settingsBar=element('header',null,'stage-window-bar');
  settingsBar.append(element('h3','分场设定'));
  settings.append(settingsBar,settingDirectory(sections.slice(0,-1)));
  const content=element('div',null,'stage-workspace');
  content.append(detail,settings);root.append(nav,content);
  const buttons=[];
  let selected=-1;
  function select(index){
    if(index===selected)return;
    if(selected>=0)buttons[selected].setAttribute('aria-pressed','false');
    selected=index;buttons[index].setAttribute('aria-pressed','true');
    position.textContent=(index+1)+' / '+stages.length;
    const stage=stages[index],header=element('header',null,'stage-current-head');
    header.append(element('h3',stage.title));
    detail.replaceChildren(header);
    for(const [i,[label,value]] of stage.fields.entries()){
      const block=element('section',null,['stage-event','stage-visual','stage-performance'][i]);
      block.append(element('h4',label.replace(/：$/u,'')));
      block.append(i===2?performanceText(value):element('p',value));
      detail.append(block);
    }
  }
  for(const [i,stage] of sheet.stages.entries()){
    const button=element('button');
    button.type='button';button.setAttribute('aria-pressed','false');
    const number=element('span',String(i+1).padStart(2,'0'),'stage-step-number');
    button.append(number,element('span',stage.name));
    button.onclick=()=>select(i);
    const item=element('li');item.append(button);steps.append(item);buttons.push(button);
  }
  if(stages.length)select(0);
  else detail.append(element('p','暂无分场段落'));
  return root;
}
