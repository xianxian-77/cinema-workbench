import {removalControl} from './removal-control.js';
import {confirmAction} from './pixel-confirm.js';
import {saveOnClose} from './page-close.js';
import {trackJob} from './task-indicator.js';
import {activeProjectId,invoke,mediaBlob} from './production-link.js';
import {versionHistory} from './version-history.js';
import {cutHistoryChoices} from './cut-history.js';
import {adoptedCutSources,cutScope,legacyCutBelongsToPlan,selectedClip,followCutSelections} from './cut-sources.js';
import {openStore,stored} from './studio-data.js';
import {readShotPlan} from './prompt-window.js';
import {exampleVideoFrame} from './prints.js';
import {playCut} from './edit-playback.js';
import {beginEditor,revealEditor} from './editor-motion.js';
import {stationLink} from './station-link.js';
import {projectFormat,projectFormats} from '../../src/shared/project-format';

const demoTitles=['拾瓶','识图','转灯'],demoLengths=[6,4,5];
const cutDragType='application/x-studio-cut';
function el(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n}
function button(name,action){const b=el('button',name);b.type='button';b.onclick=action;return b}
function module(title,cls){const section=el('section',null,'cut-module '+cls);section.append(el('h3',title));return section}
const blank=(format='landscape')=>({clips:[],format,music:null,musicVolume:.35,brief:''});
const sourceIdentity=source=>[source.take,source.path,source.hash,source.sourceIn,source.sourceOut];
function exportSignature(draft,canvas){
  const music=draft.music;
  return JSON.stringify([canvas.width,canvas.height,draft.musicVolume,music&&(draft.musicRevision||[music.name,music.size,music.lastModified]),
    draft.clips.map(c=>[sourceIdentity(c),c.segmentId??c.shot,c.in,c.out,c.volume])]);
}
const time=s=>Number(s.toFixed(2))+' 秒';
export function editWindow(onExit){
  const d=el('dialog',null,'script-window cut-window');d.setAttribute('aria-labelledby','cut-title');
  d.innerHTML='<div class="script-head"><h2 id="cut-title">剪辑</h2><button class="exit" aria-label="关闭剪辑浮窗">×</button></div><div class="script-content"></div><p class="script-status" role="status"></p><footer></footer>';
  document.body.append(d);const area=d.querySelector('.script-content'),footer=d.querySelector('footer'),status=d.querySelector('.script-status');
  const ready=()=>openStore().catch(()=>null);let db,scope,draft,available=[],index=0,dirty=false,saving=false,session=0,token=0,controller,sourceUrl,exportUrl,invalidTakes=new Set();
  let remoteFiles=new Map(),projectId,targetFormat;
  const exports=new Map();
  let historyChoices=[],currentPlan,switching=false;
  const history=versionHistory({title:'选择已有剪辑方案',className:'program-history'});
  async function blobFor(id,files=remoteFiles,project=projectId,store=db){
    if(!files.has(id))return stored(store,false,null,['video-file',id]);
    return mediaBlob(project,files.get(id));
  }
  async function adoptedSnapshot(project,clips,expectedScope,store=db){
    if(!project)return null;
    const plan=await readShotPlan(store);
    if(plan.projectId!==project)throw Error('剪辑所属分集已切换，请重新打开剪辑。');
    if(cutScope(plan)!==expectedScope)throw Error('剪辑所属方案已切换，请重新打开剪辑。');
    const sources=adoptedCutSources(plan),byShot=new Map(sources.map(source=>[source.shot,source]));
    const selected=new Map();
    for(const clip of clips){
      const source=byShot.get(clip.shot);
      if(!source||source.take!==clip.take||(clip.segmentId&&clip.segmentId!==source.segmentId)||clip.in<source.in-.001||clip.out>source.out+.001)throw Error('采用视频或播放区间已变化，请重新打开剪辑。');
      selected.set(source.take,source);
    }
    return selected;
  }
  function releasePlayer(){token++;const v=area.querySelector('video');if(v){v.pause();v.removeAttribute('src');v.load()}if(sourceUrl)URL.revokeObjectURL(sourceUrl);sourceUrl=null}
  function discardExport(){if(exportUrl){URL.revokeObjectURL(exportUrl);exportUrl=null}footer.querySelector('a')?.remove()}
  async function persist(){
    if(!dirty)return true;
    if(!db||saving)return false;
    saving=true;d.inert=true;
    try{await stored(db,true,draft,['edit-cut',scope]);dirty=false;return true}
    finally{d.inert=false;saving=false}
  }
  const close=saveOnClose(d,()=>switching?false:persist(),status);
  d.querySelector('.exit').onclick=close;d.oncancel=e=>{e.preventDefault();close()};
  d.onclose=()=>{if(d.open)return;session++;history.dialog.close();controller?.abort();releasePlayer();discardExport();onExit()};
  function issue(){for(const c of draft.clips){
    if(invalidTakes.has(c.take))return c.title+'的输入已更新。请在摄影棚采用新版后重新装配，或移除此片段。';
    const source=projectId?available.find(item=>item.shot===c.shot&&item.take===c.take):undefined;
    if(source&&(c.in<source.in-.001||c.out>source.out+.001))return c.title+'的裁切超出了已采用的播放区间。';
    if(![c.in,c.out,c.volume].every(Number.isFinite)||c.in<0||c.out<=c.in||c.out>c.duration+.001)return c.title+'的入点、出点需在源片时长内，且出点须晚于入点。';
    if(c.volume<0||c.volume>2)return '原声音量须在 0 到 2 之间。';
  }if(!Number.isFinite(draft.musicVolume)||draft.musicVolume<0||draft.musicVolume>2)return '配乐音量须在 0 到 2 之间。';return ''}
  function changed(){dirty=true;discardExport();status.textContent=issue()||'有未保存的修改';updateControls()}
  function updateControls(){
    const invalid=!!issue();
    footer.querySelector('.save').disabled=!db||!dirty||invalid;
    footer.querySelector('.export').disabled=exports.has(scope)||invalid||!draft.clips.length||!window.MediaRecorder||!HTMLCanvasElement.prototype.captureStream;
    const preview=area.querySelector('.play-cut');if(preview)preview.disabled=!draft.clips.length||invalid;
    const total=area.querySelector('.cut-total');if(total)total.textContent=invalid?'待校正':time(draft.clips.reduce((sum,c)=>sum+c.out-c.in,0));
  }
  function reorder(from,to){
    if(from<0||to<0||from>=draft.clips.length||to>=draft.clips.length||from===to)return;
    const [clip]=draft.clips.splice(from,1);
    draft.clips.splice(to,0,clip);
    index=to;render();changed();
    area.querySelector('.cut-strip button[aria-pressed=true]')?.classList.add('feedback-arrival');
  }
  async function play(){
    if(controller||issue()||!draft.clips.length)return;
    const canvas=makeCanvas(canvasSize(draft.format));
    releasePlayer();area.querySelector('.cut-screen').replaceChildren(canvas);const abort=new AbortController();controller=abort;const turn=session;
    area.inert=true;footer.replaceChildren(button('停止预览',()=>abort.abort()));status.textContent='正在读取素材…';
    try{
      await adoptedSnapshot(projectId,draft.clips,scope);
      await playCut(canvas,draft.clips,draft,blobFor,abort.signal,false,(i,t)=>{if(turn===session)status.textContent=draft.clips[i].title+' · '+time(t)});
      if(turn===session&&!abort.signal.aborted)status.textContent='播放完毕。';
    }catch(err){if(turn===session)status.textContent=err.name==='AbortError'?'已停止。':err.message}
    finally{if(controller===abort){controller=null;area.inert=false;if(d.open&&turn===session)render()}}
  }
  function canvasSize(format){
    if(targetFormat?.exportPreset===format)return targetFormat;
    return Object.values(projectFormats).find(item=>item.exportPreset===format)||projectFormats['16:9'];
  }
  function makeCanvas({width,height}){
    const c=el('canvas');c.width=width;c.height=height;return c;
  }
  async function exportCut(){
    if(controller||exports.has(scope)||issue()||!draft.clips.length)return;
    const key=scope,source=structuredClone(draft),store=db,files=remoteFiles,pid=projectId;
    const canvas=canvasSize(source.format),job={abort:new AbortController(),progress:'正在导出…'};exports.set(key,job);
    const visible=()=>d.open&&scope===key&&!controller;
    render();
    try{
      const {file,current,signature}=await trackJob({station:'edit',title:'导出成片',projectId:pid,key:'export:'+key},async()=>{
        const adopted=await adoptedSnapshot(pid,source.clips,key,store);
        const rendered={...source,clips:source.clips.map(clip=>{
          const input=adopted?.get(clip.take);
          return input?{...clip,path:input.path,hash:input.hash,sourceIn:input.sourceIn,sourceOut:input.sourceOut}:clip;
        })};
        const signature=exportSignature(rendered,canvas);
        const result=await playCut(makeCanvas(canvas),source.clips,source,async id=>{
          const input=adopted?.get(id);
          if(!input)return blobFor(id,files,pid,store);
          const blob=await mediaBlob(pid,input.path);
          if(input.hash){
            const bytes=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
            const hash=Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
            if(hash!==input.hash)throw Error('已采用视频文件内容已变化，请重新核对素材。');
          }
          return blob;
        },job.abort.signal,true,(i,t)=>{
          job.progress=source.clips[i].title+' · '+time(t);if(visible())status.textContent=job.progress;
        });
        const current=await adoptedSnapshot(pid,source.clips,key,store).then(latest=>!adopted||[...adopted].every(([id,input])=>
          JSON.stringify(sourceIdentity(input))===JSON.stringify(sourceIdentity(latest.get(id)))),()=>false);
        job.abort.signal.throwIfAborted();
        if(store)await stored(store,true,{file:result,signature},['edit-export',key]);
        return {file:result,current,signature};
      });
      if(visible()){
        const problem=issue();
        discardExport();showExport(file,current&&!problem&&signature===exportSignature(draft,canvasSize(draft.format))?'下载成片':'下载上次导出');
        status.textContent=problem;
      }
    }catch(e){if(visible()){
      if(e.name==='AbortError')status.textContent='已停止。';
      else showRetry(status,e,exportCut);
    }}
    finally{exports.delete(key);if(visible())render()}
  }
  let draftExtension='webm';
  let exportLabel;
  function showExport(file,label){
    exportUrl=URL.createObjectURL(file);draftExtension=file.type.includes('mp4')?'mp4':'webm';exportLabel=label;
  }
  function render(){
    releasePlayer();area.replaceChildren();footer.replaceChildren();
    const grid=el('div',null,'cut-grid'),lane=module('时间线','cut-lane'),screenCard=module('画面监看','cut-monitor'),inspector=module('片段设置','cut-inspector'),output=module('声音与输出','cut-output');grid.append(lane,screenCard,inspector,output);area.append(grid);
    lane.firstChild.append(el('small',null,'cut-total'));
    const clips=draft.clips,clip=clips[index],strip=el('div',null,'cut-strip');lane.append(strip);
    let dragging=-1,marked;
    function clearInsertion(){
      if(marked)delete marked.dataset.cutInsert;
      marked=undefined;
    }
    function insertionAt(x){
      // The gap is shared by both adjacent half cards. Adjust its index only
      // after removing the source, so the indicator and resulting order agree.
      const buttons=Array.from(strip.children);
      const next=buttons.findIndex(b=>{const rect=b.getBoundingClientRect();return x<rect.left+rect.width/2});
      const gap=next<0?buttons.length:next;
      return {anchor:buttons[gap]||buttons.at(-1),side:gap===buttons.length?'after':'before',to:gap-(dragging<gap?1:0)};
    }
    strip.ondragover=e=>{
      if(dragging<0||!e.dataTransfer.types.includes(cutDragType))return;
      e.preventDefault();
      const {anchor,side,to}=insertionAt(e.clientX);
      if(to===dragging){clearInsertion();e.dataTransfer.dropEffect='none';return}
      e.dataTransfer.dropEffect='move';
      if(marked!==anchor)clearInsertion();
      marked=anchor;marked.dataset.cutInsert=side;
    };
    strip.ondragleave=e=>{if(!(e.relatedTarget instanceof Node)||!strip.contains(e.relatedTarget))clearInsertion()};
    strip.ondrop=e=>{
      if(dragging<0||e.dataTransfer.getData(cutDragType)!==String(dragging))return;
      e.preventDefault();
      const {to}=insertionAt(e.clientX);
      clearInsertion();
      reorder(dragging,to);
    };
    for(const [i,c] of clips.entries()){
      const b=button('',()=>{index=i;render()});b.append(el('small',String(i+1).padStart(2,'0')),el('strong',c.title));b.draggable=true;b.setAttribute('aria-pressed',String(index===i));
      b.ondragstart=e=>{dragging=i;e.dataTransfer.setData(cutDragType,String(i));e.dataTransfer.effectAllowed='move';b.dataset.cutDragging='';};
      b.ondragend=()=>{dragging=-1;delete b.dataset.cutDragging;clearInsertion()};
      b.onkeydown=e=>{if(!['ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();const to=i+(e.key==='ArrowLeft'?-1:1);if(!clips[to])return;if(e.altKey)reorder(i,to);else{index=to;render()}area.querySelectorAll('.cut-strip button')[to].focus()};strip.append(b);
    }
    const assemble=button('按镜头顺序装配',async()=>{if(clips.length&&!await confirmAction('用当前采用的片段重新装配时间线？'))return;draft.clips=structuredClone(available);index=0;render();changed()});
    assemble.disabled=!available.length;lane.append(assemble);
    if(!clips.length||clips.some(c=>invalidTakes.has(c.take)))lane.append(stationLink('前往摄影棚采用片段','video'));
    if(historyChoices.length&&!available.length){
      const single=historyChoices.length===1?historyChoices[0]:null;
      const launch=button(single?`采用${single.title} ${single.label} 并打开剪辑`:'选择已有剪辑方案',()=>{
        if(single){switchCut(single).catch(error=>{status.textContent=error.message});return}
        history.open({versions:historyChoices,trigger:launch,
          renderPreview:(view,choice)=>{
            view.append(el('h3',choice.title+' '+choice.label),el('p','选择后采用此方案并打开其剪辑。'));
            for(const title of choice.clips)view.append(el('p',title));
          },onSelect:switchCut});
      });
      lane.append(launch);
    }
    if(clip?.demo)lane.append(el('small','《灯塔来信》示例分镜'));
    const screen=el('div',null,'cut-screen');screenCard.append(screen);
    if(clip?.demo)screen.append(exampleVideoFrame(clip.shot));
    else if(clip){
      const v=el('video'),turn=token;v.controls=true;v.playsInline=true;screen.append(v);
      v.onloadedmetadata=()=>{v.currentTime=clip.in;v.volume=Math.min(1,clip.volume)};
      blobFor(clip.take).then(file=>{if(token!==turn)return;if(!file)throw Error('未找到此片段的源文件。');sourceUrl=URL.createObjectURL(file);v.src=sourceUrl}).catch(err=>{if(token===turn)status.textContent=err.message});
    }else screen.append(el('span','暂无片段'));
    const preview=button('预览时间线',play);preview.className='play-cut';screenCard.append(preview);
    function field(parent,title,input){const l=el('label',title);l.append(input);parent.append(l)}
    function number(parent,title,value,max,change){const input=el('input');input.type='number';input.min=0;input.max=max;input.step='.01';input.value=value;input.oninput=()=>{change(input.valueAsNumber);changed()};field(parent,title,input)}
    if(clip){
      inspector.append(el('strong',clip.title),el('small','源片 '+time(clip.duration)));
      const fields=el('div',null,'cut-fields');inspector.append(fields);number(fields,'入点（秒）',clip.in,clip.duration,v=>clip.in=v);number(fields,'出点（秒）',clip.out,clip.duration,v=>clip.out=v);number(fields,'原声音量',clip.volume,2,v=>clip.volume=v);
      const before=button('前移',()=>reorder(index,index-1)),after=button('后移',()=>reorder(index,index+1));before.disabled=index===0;after.disabled=index===clips.length-1;
      inspector.append(before,after,removalControl(button('移除片段',()=>{clips.splice(index,1);index=Math.max(0,index-1);render();changed()}),true));
    }else inspector.append(el('p','选中片段后可调整裁切和原声。'));
    const picker=el('input');picker.type='file';picker.accept='audio/*';picker.hidden=true;picker.onchange=()=>{if(picker.files[0]){draft.music=picker.files[0];draft.musicRevision=crypto.randomUUID();render();changed()}};
    output.append(button(draft.music?'更换配乐':'添加配乐',()=>picker.click()),picker);
    if(draft.music)output.append(el('span',draft.music.name),removalControl(button('移除配乐',()=>{draft.music=null;render();changed()}),true));
    number(output,'配乐音量',draft.musicVolume,2,v=>draft.musicVolume=v);
    const formats=[['landscape','横屏 16:9'],['portrait','竖屏 9:16']];
    if(targetFormat?.exportPreset==='square'||draft.format==='square')formats.push(['square','方形 1:1']);
    for(const [id,name] of formats){
      const b=button(name,()=>{draft.format=id;render();changed()});b.setAttribute('aria-pressed',String(id===draft.format));output.append(b)}
    const brief=el('textarea');brief.rows=2;brief.value=draft.brief;brief.oninput=()=>{draft.brief=brief.value;changed()};field(output,'剪辑要求',brief);
    const save=button('保存时间线',async()=>{if(saving||issue())return;
      try{if(await persist())status.textContent='时间线已保存。'}catch{status.textContent='保存失败，请检查本机存储。'}finally{updateControls()}});
    save.className='save';const job=exports.get(scope),exportBtn=button(job?'导出中…':'导出成片',exportCut);
    exportBtn.className='export generate';exportBtn.classList.toggle('is-generating',!!job);exportBtn.setAttribute('aria-busy',String(!!job));footer.append(save,exportBtn);
    if(job)footer.append(button('取消导出',()=>job.abort.abort()));
    if(exportUrl){const a=el('a',exportLabel);a.href=exportUrl;a.download='成片.'+draftExtension;footer.append(a)}
    updateControls();
  }
  async function switchCut(choice){
    if(switching)return;
    const turn=session,origin=projectId,plan=currentPlan;
    const stillHere=()=>d.open&&session===turn&&activeProjectId()===origin;
    if(!stillHere())throw Error('分集已切换，请重新打开剪辑。');
    switching=true;
    try{
      if(!await persist())throw Error('时间线尚未保存，请重试。');
      d.inert=true;
      if(!stillHere())return;
      const state=await invoke('frame.state',{projectId:origin});
      if(!stillHere())return;
      if(state.program?.id!==choice.id)await invoke('frame.program.select',{projectId:origin,programId:choice.id,
        expectedProgramId:plan.program?.id??null,expectedRoute:plan.project.frame.productionRoute||plan.program?.route||'direct'});
      if(!stillHere())return;
      const next=await readShotPlan(db);
      if(!stillHere())return;
      if(next.projectId!==origin||next.program?.id!==choice.id)throw Error(next.error||'制作方案已变化，请重新打开剪辑。');
      await loadCut(next,turn,stillHere);
      if(stillHere()){
        history.dialog.close();d.inert=false;
        (area.querySelector('.cut-strip [aria-pressed=true]')||footer.querySelector('a')||d.querySelector('.exit')).focus({preventScroll:true});
        window.dispatchEvent(new Event('studio:progress'));
      }
    }finally{switching=false;d.inert=false}
  }
  async function loadCut(plan,turn,stillHere){
    const key=cutScope(plan);let saved,exported,error=plan.error,sources=[],hasRealTakes=false,migrated=false;const previewIds=new Set();
    const paths=new Map();
    try{if(plan.projectId){
      sources=adoptedCutSources(plan);
      for(const source of sources)paths.set(source.take,source.path);
      if(db){
        saved=await stored(db,false,null,['edit-cut',key]);
        if(!saved){
          const legacy=await stored(db,false,null,['edit-cut',plan.scope]);
          if(legacyCutBelongsToPlan(plan,legacy)){saved=legacy;migrated=true;}
        }
      }
    }else if(db){
      const books=await Promise.all(plan.shots.map((s,i)=>stored(db,false,null,['video-segment',plan.scope,i])));

      books.forEach((book,i)=>{
        if(!book)return;
        hasRealTakes||=book.versions.length>0;
        for(const v of book.versions)if(v.kind==='预演')previewIds.add(v.id);
        const take=selectedClip(book.versions,book.active);if(take){
        const duration=take.mediaDuration||take.duration;
        sources.push({shot:i,take:take.id,title:plan.demo?demoTitles[i]:plan.shots[i].scene,duration,in:0,out:duration,volume:1});
      }});
      saved=await stored(db,false,null,['edit-cut',key]);
    }}catch(e){error=e.message||'读取时间线失败。'}
    if(db)try{exported=await stored(db,false,null,['edit-export',key])}catch{}
    for(const c of [...sources,...(saved?.clips||[])])if(previewIds.has(c.take))c.localPreview=true;
    const choices=!sources.length&&plan.projectId?await cutHistoryChoices(plan,db):[];
    if(!stillHere()||turn!==session)return;
    currentPlan=plan;historyChoices=choices;
    if(!sources.length&&plan.demo&&!hasRealTakes)sources=demoTitles.map((title,shot)=>({title,shot,demo:true,in:0,out:demoLengths[shot],duration:demoLengths[shot],volume:1}));
    projectId=plan.projectId;remoteFiles=paths;scope=key;available=sources;discardExport();
    targetFormat=plan.projectId?projectFormat(plan.project):undefined;
    const reconciled=followCutSelections(saved||{...blank(targetFormat?.exportPreset),clips:structuredClone(sources)},sources);
    draft=reconciled.draft;index=0;dirty=migrated||reconciled.changed;
    invalidTakes=new Set(projectId?draft.clips.filter(clip=>!paths.has(clip.take)).map(clip=>clip.take):[]);
    const problem=error||issue();
    if(exported instanceof Blob)showExport(exported,'下载上次导出');
    else if(exported?.file instanceof Blob)showExport(exported.file,!problem&&exported.signature===exportSignature(draft,canvasSize(draft.format))?'下载成片':'下载上次导出');
    render();status.textContent=problem||exports.get(scope)?.progress||'';
  }
  return {get visible(){return d.open},async open(remainsAtStation,x,y){
    const opening=beginEditor(d,x,y);if(!opening)return;
    const stillHere=()=>opening()&&remainsAtStation();
    await opening.painted;if(!stillHere())return;
    const turn=++session;db=await ready();
    await loadCut(await readShotPlan(db),turn,stillHere);
    if(!stillHere()||turn!==session)return;
    revealEditor(d);d.querySelector('.exit').focus({preventScroll:true});
  }};
}
import {showRetry} from './interaction-feedback.js';
