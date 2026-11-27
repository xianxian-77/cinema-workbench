import {historyButton,versionHistory} from './version-history.js';
import {stationLink} from './station-link.js';
import {databaseName,getProject,nativeMode,invoke} from './production-link.js';
import {syncManuscript,useBreakdown} from './production-script.js';
import {shotScrubber} from './shot-scrubber.js';
import {defaults,openStore,sample,stages} from './studio-data.js';
import {chosenBreakdown,selectLocalBreakdown,snapshot} from './board-data.js';
import {beginEditor,revealEditor} from './editor-motion.js';
import {renderStageSheet} from './stage-sheet.js';

function el(tag,text,cls){
  const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;
}
function button(text,click){
  const b=el('button',text);b.type='button';b.onclick=click;return b;
}
const sceneKey=row=>row.sceneId||row.scene||'';
const formatSeconds=seconds=>Number(seconds.toFixed(2))+' 秒';

export function boardWindow(onExit){
  const d=el('dialog',null,'script-window board-window');document.body.append(d);
  d.setAttribute('aria-labelledby','board-title');
  d.innerHTML='<div class="script-head"><h2 id="board-title">分场</h2><button class="exit" aria-label="关闭分场浮窗">×</button></div><div class="script-content"></div><p class="script-status" role="status"></p><footer hidden></footer>';
  const history=versionHistory({title:'分场历史版本',className:'board-history'});
  const rootArea=d.querySelector('.script-content'),status=d.querySelector('[role=status]');
  const next=d.querySelector('footer');
  const launch=historyButton('打开分场历史版本',()=>history.open({
    versions:[current,...archive].filter(Boolean).sort((a,b)=>b.number-a.number).map(v=>({...v,label:'V'+v.number,title:'分场稿 '+v.number+(fromOlderScript(v)?' · 基于旧稿':'')})),
    selectedId:current?.id,previewId:displayedVersion()?.id,trigger:launch,
    renderPreview:(area,version)=>renderBoard(area,version,0,()=>{},version.notes),
    onSelect:chooseVersion
  }));
  d.append(launch);
  const ready=()=>openStore().catch(()=>null);
  let production,db,working=false;
  let current,archive=[],localAdopted,index=0,sequence=0;
  function displayedVersion(){
    const savedId=production?.frame.selectedBreakdownId??localAdopted;
    return current||archive.find(version=>version.id===savedId)||archive[0];
  }
  function fromOlderScript(version){
    const original=production?.frame.breakdownCandidates?.find(v=>v.id===version.id);
    return original&&original.sourceText!==production.script;
  }
  async function loadProduction(project){
    const state=await invoke('frame.state',{projectId:project.id});
    const result=await syncManuscript(db,project,state);production=project;current=result.current;
    archive=result.book.versions.filter(v=>v.id!==current?.id).reverse();index=0;
  }
  async function chooseVersion(version){
    if(working)return;
    working=true;
    try{
      if(production){
        const project=await getProject();
        if(project.id!==production.id)throw Error('项目已切换，请重新打开分场。');
        const original=project.frame.breakdownCandidates?.find(v=>v.id===version.id);
        if(!original)throw Error('分场版本已变化，请重新打开。');
        await loadProduction(await useBreakdown(project,original.id));
      }else{
        const book=await selectLocalBreakdown(db,version.id);
        current=book.versions.find(row=>row.id===book.adopted);
        archive=book.versions.filter(row=>row.id!==book.adopted).reverse();
      }
      index=0;render();status.textContent='';
      window.dispatchEvent(new Event('studio:progress'));
    }finally{working=false}
  }
  function render(){
    rootArea.replaceChildren();
    next.replaceChildren();next.hidden=!production||!current;
    if(!next.hidden)next.append(stationLink('前往制作方案','prompts'));
    const version=displayedVersion();
    launch.hidden=!version;
    if(!version){rootArea.append(stationLink('前往剧本生成分场','script'));return}
    renderBoard(rootArea,version,index,value=>{index=value});
  }
  function renderBoard(area,v,initialIndex,onSelect,versionNotes){
    if(v.stageSheet){
      area.append(renderStageSheet(v.stageSheet));
      return;
    }
    let index=initialIndex;
    const rows=v.rows,shot=rows[index];
    if(!shot){area.append(el('p','此版本没有镜头。','empty-module'));return}
    const desk=el('div',null,'board-desk'),nav=el('nav'),sheet=el('article',null,'board-sheet');
    nav.setAttribute('aria-label','分场镜序');nav.append(el('h3','分场镜序'));
    const groups=[],groupByShot=[],buttons=[];
    for(const [i,row] of rows.entries()){
      const key=sceneKey(row);
      let group=groups.at(-1);
      if(group?.key!==key){
        const panel=el('details',null,'board-scene'),list=el('div',null,'board-scene-shots');
        group={key,panel,list,title:row.scene,stages:new Set(),duration:0};groups.push(group);
      }
      groupByShot.push(group);
      group.stages.add(row.stage);group.duration+=Number(row.duration)||0;
      const action=(row.action||row.scene).trim().replace(/\s+/g,' '),number=String(i+1).padStart(2,'0');
      const b=button('',()=>selectShot(i));b.className='board-shot-row';
      b.title=action;b.setAttribute('aria-pressed','false');
      b.append(el('span',number,'board-shot-number'),el('span',action,'board-shot-action'),el('span',formatSeconds(Number(row.duration)||0),'board-shot-time'));
      buttons.push(b);group.list.append(b);
    }
    for(const [i,group] of groups.entries()){
      const stage=[...group.stages][0],label=group.stages.size===1&&Number.isInteger(stage)?(stages[stage]||`阶段 ${stage+1}`):'';
      const summary=el('summary'),text=el('span',null,'board-scene-label');
      text.append(el('strong',`第 ${i+1} 场${label?' · '+label:''}`));
      const title=el('small',group.title);title.title=group.title;text.append(title);
      summary.append(text,el('span',formatSeconds(group.duration),'board-shot-time'));group.panel.append(summary,group.list);nav.append(group.panel);
    }
    const timeline=shotScrubber(rows,selectShot),detail=el('div');
    sheet.append(timeline.root,detail);desk.append(nav,sheet);area.append(desk);
    function selectShot(i){
      onSelect(i);
      if(groupByShot[index]!==groupByShot[i])groupByShot[index].panel.open=false;
      groupByShot[i].panel.open=true;
      buttons[index].setAttribute('aria-pressed','false');index=i;buttons[i].setAttribute('aria-pressed','true');
      const shot=rows[i];timeline.update(i);detail.replaceChildren();
      const head=el('div',null,'board-heading');head.append(el('h3',shot.scene),el('span','镜头 '+(i+1)+'　·　'+shot.duration+' 秒'));
      detail.append(head);
      if(!shot.action||shot.source?.trim()!==shot.action.trim()){
        const source=el('section',null,'board-source');source.append(el('h4','原文依据'),el('p',shot.source||'本场仅有标题。'));detail.append(source);
      }
      for(const [label,key] of [['画面与动作','action'],['对白','dialogue'],['景别、角度与运镜','camera'],['声音','sound']]){
        if(shot[key]){const section=el('section',null,key==='action'?'board-action':'board-secondary');section.append(el('h4',label),el('p',shot[key]));detail.append(section)}
      }
      if(versionNotes)detail.append(el('h4','本版调整记录'),el('p',versionNotes));
      const active=buttons[i].getBoundingClientRect(),viewport=nav.getBoundingClientRect();
      if(active.top<viewport.top||active.bottom>viewport.bottom)nav.scrollTop+=active.top-viewport.top-nav.clientHeight/2;
    }
    selectShot(index);
  }
  window.addEventListener('studio:breakdown-ready',event=>{
    if(!d.open||working||event.detail.key!==databaseName())return;
    const {result,project}=event.detail;
    current=result.current;archive=result.book.versions.filter(v=>v.id!==current?.id).slice().reverse();
    if(project)production=project;
    index=0;render();status.textContent='';
  });
  d.querySelector('.exit').onclick=()=>{if(!working)d.close()};d.oncancel=e=>{if(working)e.preventDefault()};d.onclose=onExit;
  return {get visible(){return d.open},async open(remainsAtStation,x,y){
    const opening=beginEditor(d,x,y);if(!opening)return;
    const stillHere=()=>opening()&&remainsAtStation();
    await opening.painted;if(!stillHere())return;
    const turn=++sequence;db=await ready();let source,book,error='';
    if(nativeMode){
      try{await loadProduction(await getProject())}catch(e){production=current=null;archive=[];error=e.message}
      if(turn!==sequence||!stillHere())return;
      render();status.textContent=error;revealEditor(d);d.querySelector('.exit').focus({preventScroll:true});return;
    }
    try{
      if(db){
        const tx=db.transaction('studio','readonly'),store=tx.objectStore('studio');
        const a=store.get('script'),b=store.get('breakdown-versions');
        await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});
        source=a.result;book=b.result;
      }else error='本地存储暂不可用。';
    }catch{error='分场记录读取失败。'}
    if(turn!==sequence||!stillHere())return;
    const versions=book?.versions||[];
    localAdopted=book?.adopted;
    const screenplay=source||{body:sample,refs:[],duration:90,density:'均衡',weights:[...defaults]};
    current=chosenBreakdown(book,screenplay);
    if(!current&&!error&&(source?.result||!source))current=snapshot(screenplay,1);
    archive=versions.filter(v=>v.id!==current?.id).slice().reverse();
    index=0;render();status.textContent=error;
    revealEditor(d);d.querySelector('.exit').focus({preventScroll:true});
  }};
}
