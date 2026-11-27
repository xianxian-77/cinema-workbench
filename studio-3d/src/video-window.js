import {trackJob} from './task-indicator.js';
import {fadeMedia,showRetry} from './interaction-feedback.js';
import {segmentInput,takeMatches,currentTakes,rememberShot,recalledShot} from './video-inputs.js';
import {productionVideo,markVideoSegment} from './production-video.js';
import {selectedImage as refFile} from './asset-window.js';
import {boundImages} from './media-viewer.js';
import {videoRobot} from './video-robot.js';
import {readShotPlan} from './prompt-window.js';
import {beginEditor,revealEditor} from './editor-motion.js';
import {openStore,stored} from './studio-data.js';
import {exampleVideoFrame} from './prints.js';
import {recordPreview} from './video-preview.js';
import {stations} from './stations.js';
import {versionStrip,videoInputReader} from './video-controls.js';
import {selectableMedia} from './video-media.js';

const demoShots=stations.find(s=>s.id==='video').rows;
function el(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n}
function button(name,fn){const b=el('button',name);b.type='button';b.onclick=fn;return b}
function card(name,cls){const s=el('section',null,'video-module '+cls);s.append(el('h3',name));return s}
function end(tx){return new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)})}
async function loadImage(blob){
  const img=new Image(),url=URL.createObjectURL(blob);img.src=url;
  try{await img.decode();return img}finally{URL.revokeObjectURL(url)}
}
async function videoTail(file){
  const v=document.createElement('video'),url=URL.createObjectURL(file);v.muted=true;v.preload='auto';
  try{return await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>finish(null,Error('视频读取超时，请选择可在浏览器播放的视频。')),12000);
    function finish(result,error){clearTimeout(timer);v.onerror=v.onloadeddata=v.onseeked=null;error?reject(error):resolve({tail:result,duration:Number.isFinite(v.duration)?v.duration:null})}
    function capture(){try{const c=document.createElement('canvas');c.width=Math.min(960,v.videoWidth);c.height=Math.max(1,Math.round(c.width*v.videoHeight/v.videoWidth));
      c.getContext('2d').drawImage(v,0,0,c.width,c.height);c.toBlob(image=>finish(image),'image/jpeg',.85)}catch(err){finish(null,err)}}
    v.onerror=()=>finish(null,Error('无法播放这个视频文件。'));v.onloadeddata=()=>{
      if(!Number.isFinite(v.duration)){finish(null);return}
      const t=Math.max(0,v.duration-.08);if(t===0)capture();else{v.onseeked=capture;v.currentTime=t}
    };v.src=url;
  })}finally{v.removeAttribute('src');v.load();URL.revokeObjectURL(url)}
}
export function videoWindow(onExit){
  const d=el('dialog',null,'script-window workstation-frame video-window');d.setAttribute('aria-labelledby','video-title');
  d.innerHTML='<header class="script-head"><h2 id="video-title">视频生成</h2><button class="exit" aria-label="关闭视频浮窗">×</button></header><div class="script-content"></div><p class="script-status" role="status"></p>';
  document.body.append(d);
  const area=d.querySelector('.script-content'),status=d.querySelector('[role=status]');
  const ready=()=>openStore().catch(()=>null);let stopNative,db,plan,history=[],index=0,chosen=null,sequence=0,revision=0,urls=[],working=false;
  const recordings=new Map(),arrivals=new Set();let taskTarget,fadeTake;
  window.addEventListener('studio:task-view',e=>{taskTarget=e.detail?.station==='video'?e.detail:null});
  let reader,localMedia,inspect=false;
  function releaseLocalMedia(){
    if(!localMedia)return;
    const {node,objectURL}=localMedia;localMedia=undefined;
    node.pause();node.removeAttribute('src');node.load();
    if(objectURL)URL.revokeObjectURL(objectURL);
  }
  function previewTake(take,title){
    if(localMedia?.db===db&&localMedia.id===take.id)return localMedia;
    releaseLocalMedia();
    const node=el('video');node.controls=true;node.playsInline=true;node.preload='metadata';node.setAttribute('aria-label','回看 '+title);
    const media=localMedia={db,id:take.id,node};
    media.ready=stored(db,false,null,['video-file',take.id]).then(file=>{
      if(!d.open||media!==localMedia)return;
      if(!file)throw Error('本机视频文件缺失。');
      const src=typeof file==='string'?file:(media.objectURL=URL.createObjectURL(file));node.src=src;return src;
    }).catch(error=>{if(d.open&&media===localMedia)status.textContent=error.message});
    return media;
  }
  function cleanup(){reader?.dispose();revision++;area.querySelectorAll('video').forEach(v=>{if(v===localMedia?.node)return;v.pause();v.removeAttribute('src');v.load()});urls.forEach(url=>URL.revokeObjectURL(url));urls=[]}
  function url(blob){if(typeof blob==='string')return blob;const u=URL.createObjectURL(blob);urls.push(u);return u}
  function close(){if(working)return;d.close()}
  d.querySelector('.exit').onclick=close;d.oncancel=e=>{e.preventDefault();const back=area.querySelector('.video-reading [aria-expanded=true]');if(back)back.click();else close()};d.onclose=()=>{stopNative?.();stopNative=null;cleanup();releaseLocalMedia();onExit()};
  function currentHistory(){return history[index]||{versions:[],active:null}}
  async function commit(change,file,id,source={db,scope:plan.scope,index}){
    const k=['video-segment',source.scope,source.index],tx=source.db.transaction('studio','readwrite'),store=tx.objectStore('studio'),req=store.get(k);let result;
    req.onsuccess=()=>{result=change(req.result||{versions:[],active:null});store.put(result,k);if(file)store.put(file,['video-file',id])};
    await end(tx);if(db===source.db&&plan.scope===source.scope){history[source.index]=result;updateLocalRail()}window.dispatchEvent(new Event('studio:progress'));
  }
  async function run(fn){
    if(working)return;working=true;area.inert=true;status.textContent='';
    try{await fn()}catch(e){if(e.name!=='AbortError')showRetry(status,e,()=>run(fn))}
    finally{working=false;area.inert=false;if(d.open)render()}
  }
  function select(i){if(i===index)return;rememberShot(plan.scope,i);index=i;chosen=null;inspect=false;status.textContent='';render()}
  function updateLocalRail(active){
    if(!d.open||plan?.projectId)return;
    const adopted=active||currentTakes(plan,history);
    for(const button of area.querySelectorAll('.video-index [data-shot-index]')){
      const i=Number(button.dataset.shotIndex),book=history[i],key=JSON.stringify([db?.name,plan.scope,i]);
      const state=recordings.has(key)?'running':adopted[i]?'adopted':book?.versions?.length?'available':undefined;
      markVideoSegment(button,state);
    }
  }
  function render(){
    cleanup();area.replaceChildren();const turn=revision;
    if(plan.projectId){releaseLocalMedia();stopNative?.();stopNative=productionVideo(area,status,plan);return}
    if(!plan.shots.length){releaseLocalMedia();area.append(el('p',plan.error||'请先在打字机生成分场，再到摄影棚核对片段。','empty-module'));return}
    const grid=el('div',null,'video-layout'),rail=card('片段','video-index'),desk=el('div',null,'video-desk');grid.append(rail,desk);area.append(grid);
    const title=i=>plan.demo&&demoShots[i]?demoShots[i][0].split(' / ')[1]:plan.shots[i].scene;
    plan.shots.forEach((s,i)=>{const b=button('',()=>select(i));b.dataset.shotIndex=String(i);b.append(el('small',String(i+1).padStart(2,'0')),el('span',title(i)));b.setAttribute('aria-pressed',String(i===index));rail.append(b)});
    const shot=plan.shots[index],record=plan.records[index],refs=plan.assets.filter(a=>record.refs.includes(a.id));
    const inputs=segmentInput(plan,index),duration=inputs.duration;
    const book=currentHistory(),versions=book.versions,selected=versions.find(v=>v.id===(chosen||book.active))||versions.at(-1);
    const active=currentTakes(plan,history);updateLocalRail(active);
    const parent=record.mode==='previous'?active[index-1]:null;
    const selectedCurrent=takeMatches(selected,inputs,parent);
    const needsPrevious=index>0&&record.mode==='previous';
    const center=el('div',null,'video-review-column'),monitor=card('片段回看','video-monitor'),screen=el('div',null,'video-screen');monitor.append(screen);
    if(!selected)releaseLocalMedia();

    if(selected){
      const media=previewTake(selected,title(index));screen.append(media.node);
      if(fadeTake===selected.id){fadeTake=undefined;fadeMedia(media.node)}
      const download=el('a','下载视频');download.download=selected.filename;monitor.append(download);
      media.ready.then(src=>{if(src&&turn===revision)download.href=src});
    }else if(refs.some(a=>refFile(a))){
      const img=el('img');img.alt='片段参考图';img.src=url(refFile(refs.find(a=>refFile(a))));screen.append(img);
    }else if(plan.demo){screen.append(exampleVideoFrame(index))}
    else screen.append(el('span',title(index),'video-slate'));
    const input=el('section',null,'video-module video-input');
    input.setAttribute('aria-label','视频生成设置与记录');
    const recorded=inspect&&!!selected;
    if(!recorded)input.append(el('small',duration+' 秒 · '+(needsPrevious?'接续上一段':'独立片段')));
    const editPlan=plan,editIndex=index,editDb=db;
    const promptEditor={text:record.text,duration,identity:JSON.stringify([plan.scope,index]),name:title(index),locked:!db,referenceAssetIds:[...record.refs],referenceRevisionIds:{},candidates:selectableMedia(plan),async save(text,referenceAssetIds,referenceRevisionIds,options={}){
      const previous=editPlan.records[editIndex];
      const updated={...previous,text,refs:[...(referenceAssetIds??previous.refs)],index:editIndex,...(options.duration===undefined?{}:{duration:options.duration})};
      await stored(editDb,true,updated,['shot-prompt',editPlan.scope,editIndex]);
      editPlan.records[editIndex]=updated;
      if(plan===editPlan&&index===editIndex&&d.open){status.textContent='视频提示词已保存。';render();}
    }};
    const materials=recorded?[]:boundImages(plan,record.refs,null,url);
    reader=recorded?videoInputReader(input,grid,'V'+(versions.indexOf(selected)+1)+' 生成时的提示词（只读）',selected.prompt,null,localRecorded(selected)):
      videoInputReader(input,grid,'本段视频提示词',record.text,promptEditor,materials);
    if(selected){
      const modes=el('div',null,'video-input-modes');modes.setAttribute('role','group');modes.setAttribute('aria-label','视频输入查看方式');
      for(const [label,view] of [['本段生成设置',false],['这版视频记录',true]]){
        const mode=button(label,()=>{if(inspect!==view){inspect=view;render();area.querySelector('.video-input-modes [aria-pressed=true]')?.focus()}});
        mode.setAttribute('aria-pressed',String(inspect===view));modes.append(mode);
      }
      input.prepend(modes);
    }
    const make=button('生成预演提示词',()=>run(async()=>{
      const action=shot.action||shot.source||shot.scene;
      const camera=shot.camera||(plan.route==='previs'?'依照白模走位与摄影机路径':'按分镜安排取景');
      await promptEditor.save([camera,action,...(refs.length?['参考：'+refs.map(a=>a.name).join('、')]:[])].join('。'));
    }));
    make.disabled=!db;if(!recorded)input.querySelector('.video-input-reader').append(make);
    videoRobot(monitor,null,null);

    const picker=el('input');picker.type='file';picker.accept='video/*';picker.hidden=true;
    const source={db,scope:plan.scope,index},targetId=JSON.stringify([source.scope,index]),key=JSON.stringify([db?.name,source.scope,index]),shotTitle=title(index),demo=plan.demo;
    function localRecorded(take){
      return (take.mediaRefs||take.refs?.map(name=>({name}))||[]).map((m,i)=>({alias:'@图片'+(i+1),name:m.name,url:m.file?()=>url(m.file):null}));
    }
    async function addTake(file,kind,tail,mediaDuration=duration){
      const id=crypto.randomUUID(),filename=file.name||shotTitle+(file.type.includes('mp4')?'.mp4':'.webm');
      const mediaRefs=record.refs.map(id=>editPlan.assets.find(a=>a.id===id)).map(a=>({name:a?.name||'素材不可用',file:a&&refFile(a)}));
      const entry={id,filename,kind,tail,mediaDuration,mediaRefs,...inputs,previous:parent?.id||null};
      await commit(old=>({...old,versions:[...old.versions,entry],active:entry.id}),file,id,source);
      if(db===source.db&&plan.scope===source.scope)arrivals.add(id);
    }
    const currentJob=recordings.get(key);
    const generate=button(currentJob?'录制中…':'生成分镜预演',async()=>{
      if(recordings.has(key))return;
      const abort=new AbortController(),job={abort,progress:''};recordings.set(key,job);
      const visible=()=>d.open&&db===source.db&&plan.scope===source.scope&&index===source.index;
      if(visible())render();
      try{
        await trackJob({station:'video',title:'分镜预演 · '+shotTitle,key:'preview:'+key,targetId},async()=>{
          const frames=[],signal=abort.signal;
          if(needsPrevious){if(!parent?.tail)throw Error('请先采用有可读尾帧的上一段视频。');frames.push(await loadImage(parent.tail))}
          for(const a of refs)if(refFile(a))frames.push(await loadImage(refFile(a)));
          if(!frames.length&&demo)frames.push(exampleVideoFrame(source.index));
          const {file,tail}=await recordPreview(frames,record.text,duration,signal,sec=>{
            job.progress='正在录制预演 · '+sec+' / '+duration+' 秒';if(visible())status.textContent=job.progress;
          });
          signal.throwIfAborted();const meta=await videoTail(file);signal.throwIfAborted();
          await addTake(file,'预演',tail,meta.duration||duration);
        });
      }catch(e){if(visible()){
        if(e.name==='AbortError')status.textContent='已取消录制。';
        else showRetry(status,e,()=>area.querySelector('.video-monitor-actions [data-generating]')?.click());
      }}
      finally{recordings.delete(key);if(visible())render();else updateLocalRail()}
    });
    generate.dataset.generating='';generate.classList.toggle('is-generating',!!currentJob);generate.setAttribute('aria-busy',String(!!currentJob));
    generate.disabled=!!currentJob||!record.text.trim()||!db||!window.MediaRecorder||!HTMLCanvasElement.prototype.captureStream||(needsPrevious&&!parent?.tail);
    const actions=el('div',null,'video-monitor-actions'),generateActions=el('div',null,'video-generate-actions'),takeActions=el('div',null,'video-take-actions');
    actions.append(generateActions,takeActions);
    if(currentJob){generateActions.append(button('取消录制',()=>currentJob.abort.abort()));status.textContent=currentJob.progress}
    const add=button('导入视频',()=>picker.click());add.disabled=!db;
    picker.onchange=()=>{const f=picker.files[0];if(f)run(async()=>{const meta=await videoTail(f);await addTake(f,'导入',meta.tail,meta.duration)})};
    if(!recorded)generateActions.prepend(generate);takeActions.append(add,picker);monitor.append(actions);if(!recorded&&needsPrevious&&!parent?.tail)input.append(button('前往上一段',()=>select(index-1)),el('small','先采用上一段带尾帧的视频。'));
    if(versions.length){
      const current=v=>takeMatches(v,inputs,parent);
      screen.after(versionStrip(versions,book.active,selected?.id,async v=>{
        const blob=v.tail||await stored(db,false,null,['video-file',v.id]);
        return blob&&turn===revision?{url:url(blob),image:!!v.tail}:null;
      },()=>false,v=>{
        if(selected?.id!==v.id)fadeTake=v.id;
        chosen=v.id;inspect=true;status.textContent='';render();
      },{isCurrent:current,previewOnly:true,takeArrival:id=>arrivals.delete(id)}));
      if(selected&&book.active!==selected.id)takeActions.append(button(selectedCurrent?'采用此视频':'采用历史视频',()=>run(async()=>{
        await commit(old=>({...old,active:selected.id}),undefined,undefined,source);status.textContent='已采用此视频。';
      })));
    }
    center.append(monitor);desk.append(center,input);
  }
  return {get visible(){return d.open},async open(remainsAtStation,x,y){
    const opening=beginEditor(d,x,y);if(!opening)return;
    const stillHere=()=>opening()&&remainsAtStation();
    await opening.painted;if(!stillHere())return;
    const turn=++sequence;db=await ready();const next=await readShotPlan(db);let entries=[],error=next.error;
    if(!next.projectId&&db&&next.shots.length)try{entries=await Promise.all(next.shots.map((_,i)=>stored(db,false,null,['video-segment',next.scope,i])))}catch{error='无法读取视频版本。'}
    if(!stillHere()||turn!==sequence)return;plan=next;history=entries;
    if(taskTarget){
      const chosenIndex=next.shots.findIndex((s,i)=>(next.projectId?s.id:JSON.stringify([next.scope,i]))===taskTarget.targetId);
      if(chosenIndex>=0){rememberShot(next.scope,chosenIndex);next.viewTaskId=taskTarget.id}
      taskTarget=null;
    }
    index=recalledShot(plan.scope,plan.shots.length);chosen=null;inspect=false;status.textContent=error;render();revealEditor(d);d.querySelector('.exit').focus({preventScroll:true});
  }};
}
