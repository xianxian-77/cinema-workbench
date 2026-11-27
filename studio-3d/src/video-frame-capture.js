import {desktopCall,invoke} from './production-link.js';

function timecode(seconds){
  const ms=Math.round(seconds*1000);
  return Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0');
}

function frameAt(times,time){
  let low=0,high=times.length;
  while(low<high){
    const mid=(low+high)>>>1;
    if(times[mid]<=time+0.000001)low=mid+1;
    else high=mid;
  }
  return Math.max(0,low-1);
}

function release(video){
  video.pause();
  video.removeAttribute('src');
  video.load();
}

// Read a handful of representative frames with a second decoder so scrubbing the main preview stays independent.
function fillFilmstrip(strip,url,signal){
  const reader=document.createElement('video'),cells=Array.from({length:7},()=>document.createElement('canvas'));
  reader.muted=true;reader.playsInline=true;reader.preload='auto';
  let index=0;
  function advance(){
    if(signal.aborted||!Number.isFinite(reader.duration)||reader.duration<=0)return;
    reader.currentTime=reader.duration*(index+0.5)/cells.length;
  }
  function finish(){
    reader.onloadeddata=null;reader.onseeked=null;reader.onerror=null;release(reader);
    signal.removeEventListener('abort',finish);
  }
  reader.onloadeddata=advance;
  reader.onseeked=()=>{
    if(signal.aborted||!reader.videoWidth)return;
    const canvas=cells[index];
    canvas.width=128;canvas.height=Math.max(1,Math.round(128*reader.videoHeight/reader.videoWidth));
    canvas.getContext('2d').drawImage(reader,0,0,canvas.width,canvas.height);
    if(++index===cells.length)finish();else advance();
  };
  reader.onerror=finish;
  signal.addEventListener('abort',finish,{once:true});
  strip.append(...cells);reader.src=url;
}

export function openVideoFrameCapture({owner,trigger,source,projectId,program,segment,take,onSaved}){
  const dialog=document.createElement('dialog');
  dialog.className='frame-capture-window';dialog.setAttribute('aria-label','自定义取帧');
  dialog.innerHTML=`<header><strong>自定义取帧</strong><button type="button" aria-label="关闭">×</button></header>
    <section class="frame-capture-main">
      <div class="frame-capture-screen"><video muted playsinline preload="auto" aria-label="视频取帧预览"></video></div>
      <div class="frame-capture-timeline"><div class="frame-capture-strip" aria-hidden="true"></div><input type="range" min="0" step="any" value="0" aria-label="视频时间轴"></div>
      <div class="frame-capture-controls">
        <button type="button" data-play aria-label="播放">▶</button><output data-clock></output>
        <div class="frame-capture-time"><button type="button" data-prev aria-label="上一帧" title="上一帧">◀</button><label>时间（秒）<input type="number" min="0" step="any" aria-label="取帧时间（秒）"></label><button type="button" data-next aria-label="下一帧" title="下一帧">▶</button></div>
      </div>
      <figure hidden><canvas aria-label="已截取的帧"></canvas><figcaption></figcaption></figure>
      <p role="status"></p>
    </section>
    <footer><button type="button" data-reset hidden>恢复自动尾帧</button><button type="button" data-capture>截取帧</button><button type="button" data-confirm title="保存到氛围参考，并用作本版接续帧">确认</button></footer>`;
  const el=selector=>dialog.querySelector(selector);
  const video=el('video'),slider=el('[type=range]'),time=el('[type=number]'),clock=el('[data-clock]'),play=el('[data-play]');
  const prev=el('[data-prev]'),next=el('[data-next]'),capture=el('[data-capture]'),confirm=el('[data-confirm]'),reset=el('[data-reset]');
  const figure=el('figure'),issue=el('[role=status]'),closeButton=el('header button');
  const target={projectId,programId:program.id,expectedRevision:program.revision,segmentId:segment.id,taskId:take.id};
  const saved=segment.continuityFrames?.[take.id],lifetime=new AbortController();
  let times=[],duration=0,cursor=saved?.seconds??(Number.isFinite(source?.currentTime)?source.currentTime:0),staged=null,saving=false,played=false;
  source?.pause();
  function controls(){
    const canSeek=duration>0&&video.readyState>=video.HAVE_METADATA&&!video.error&&!saving;
    const available=canSeek&&video.readyState>=video.HAVE_CURRENT_DATA;
    const i=frameAt(times,cursor);
    // Seeking temporarily drops readyState to HAVE_METADATA. Disabling the range here ends the browser's drag.
    slider.disabled=time.disabled=!canSeek;
    play.disabled=!available;
    prev.disabled=!canSeek||!times.length||i===0;
    next.disabled=!canSeek||i>=times.length-1;
    capture.disabled=!available||!times.length||video.seeking||!video.paused||!time.validity.valid||time.value==='';
    confirm.disabled=saving||staged===null;
    reset.hidden=!saved;reset.disabled=saving;closeButton.disabled=saving;
    clock.textContent=timecode(cursor)+' / '+timecode(duration);
    play.textContent=video.paused?'▶':'Ⅱ';play.setAttribute('aria-label',video.paused?'播放':'暂停');
  }
  function seek(seconds,keepInput=false){
    if(!duration||!Number.isFinite(seconds))return;
    played=false;video.pause();
    const requested=Math.min(duration,Math.max(0,seconds));
    const index=frameAt(times,requested);
    cursor=times.length?times[index]:requested;
    // Decode inside the selected frame interval to avoid floating-point ambiguity at an adjacent frame boundary.
    const end=times[index+1]??duration;
    const previewTime=times.length?cursor+Math.max(0,end-cursor)/2:Math.min(cursor,Math.max(0,duration-0.000001));
    if(Math.abs(video.currentTime-previewTime)>0.000001)video.currentTime=previewTime;
    slider.value=String(cursor);
    if(!keepInput)time.value=String(Number(cursor.toFixed(6)));
    controls();
  }
  const position=()=>{
    if(video.paused)return;
    cursor=times.length?times[frameAt(times,video.currentTime)]:video.currentTime;
    slider.value=String(cursor);time.value=String(Number(cursor.toFixed(6)));controls();
  };
  video.onloadedmetadata=()=>{
    if(Number.isFinite(video.duration)&&video.duration>0)duration=video.duration;
    slider.max=time.max=String(duration);seek(cursor);
  };
  video.onloadeddata=video.oncanplay=video.onseeking=video.onseeked=controls;
  video.ontimeupdate=position;
  video.onplay=()=>{played=true;controls()};
  video.onpause=()=>{
    if(played&&!video.ended)seek(video.currentTime);
    controls();
  };
  video.onended=()=>seek(duration);
  video.onerror=()=>{issue.textContent='此视频无法预览，请重新打开该版本。';controls()};
  play.onclick=()=>{if(video.paused){if(times.length&&cursor>=times[times.length-1])seek(0);void video.play().catch(error=>{issue.textContent=error.message})}else{position();video.pause()}};
  prev.onclick=()=>seek(times[Math.max(0,frameAt(times,cursor)-1)]);
  next.onclick=()=>seek(times[Math.min(times.length-1,frameAt(times,cursor)+1)]);
  let scrubPointer=null;
  function scrub(event){
    const track=slider.getBoundingClientRect();
    if(track.width)seek((event.clientX-track.left)/track.width*duration);
  }
  slider.onpointerdown=event=>{
    if(slider.disabled||event.button!==0||!event.isPrimary||scrubPointer!==null)return;
    event.preventDefault();slider.focus({preventScroll:true});
    scrubPointer=event.pointerId;slider.setPointerCapture(scrubPointer);scrub(event);
  };
  slider.onpointermove=event=>{if(event.pointerId===scrubPointer)scrub(event)};
  slider.onpointerup=event=>{
    if(event.pointerId!==scrubPointer)return;
    scrub(event);slider.releasePointerCapture(scrubPointer);scrubPointer=null;
  };
  slider.onpointercancel=slider.onlostpointercapture=event=>{
    if(event.pointerId===scrubPointer)scrubPointer=null;
  };
  slider.oninput=()=>seek(slider.valueAsNumber);
  slider.onkeydown=event=>{
    if(!times.length)return;
    const index=frameAt(times,cursor);
    const nextIndex={ArrowLeft:index-1,ArrowDown:index-1,ArrowRight:index+1,ArrowUp:index+1,Home:0,End:times.length-1}[event.key];
    if(nextIndex===undefined)return;
    event.preventDefault();seek(times[Math.max(0,Math.min(times.length-1,nextIndex))]);
  };
  time.oninput=()=>{if(time.validity.valid)seek(time.valueAsNumber,true);controls()};
  time.onchange=()=>{if(time.value!==''&&time.validity.valid)seek(time.valueAsNumber)};
  capture.onclick=()=>{
    if(capture.disabled)return;
    const canvas=figure.querySelector('canvas');
    canvas.width=144;canvas.height=Math.max(1,Math.round(144*video.videoHeight/video.videoWidth));
    canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
    staged=cursor;figure.hidden=false;
    figure.querySelector('figcaption').textContent='待采用的接续帧 · '+timecode(staged)+' · 确认后保存到氛围参考';
    issue.textContent='';controls();
  };
  async function save(seconds){
    if(saving)return;
    saving=true;issue.textContent='正在保存…';controls();
    try{
      const result=await invoke('frame.video.captureReference',{...target,seconds});
      if(dialog.open)dialog.close();
      onSaved(result);
    }catch(error){if(dialog.open)issue.textContent=error.message}
    finally{saving=false;if(dialog.open)controls()}
  }
  confirm.onclick=()=>{if(staged!==null)void save(staged)};
  reset.onclick=()=>void save(null);
  const close=()=>dialog.close();
  closeButton.onclick=close;
  dialog.oncancel=event=>{if(saving)event.preventDefault()};
  owner?.addEventListener('close',close,{once:true});
  dialog.onclose=()=>{
    lifetime.abort();owner?.removeEventListener('close',close);video.onerror=null;release(video);dialog.remove();
    if(trigger.isConnected)trigger.focus({preventScroll:true});
  };
  document.body.append(dialog);dialog.showModal();controls();
  function loadTimeline(){
    issue.replaceChildren();
    if(saved)issue.textContent='已采用接续帧 · '+timecode(saved.seconds);
    void invoke('frame.video.referenceTimeline',target).then(timeline=>{
      if(!dialog.open)return;
      times=timeline.seconds;duration=timeline.duration;
      slider.max=time.max=String(duration);
      if(video.readyState&&video.paused)seek(cursor);
      controls();
    }).catch(error=>{
      if(!dialog.open)return;
      issue.textContent='逐帧时间轴未载入。'+error.message+' ';
      const retry=document.createElement('button');
      retry.textContent='重新读取';retry.type='button';retry.onclick=loadTimeline;issue.append(retry);
    });
  }
  loadTimeline();
  void desktopCall('production.asset',{projectId,path:take.filePath}).then(url=>{
    if(!dialog.open)return;
    video.src=url;fillFilmstrip(el('.frame-capture-strip'),url,lifetime.signal);
  }).catch(error=>{if(dialog.open)issue.textContent=error.message});
  return dialog;
}
