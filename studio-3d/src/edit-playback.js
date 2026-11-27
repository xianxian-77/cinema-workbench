import {exampleVideoFrame} from './prints.js';

function waitEvent(media,name,signal){
  return new Promise((resolve,reject)=>{
    const clear=()=>{clearTimeout(timer);media.removeEventListener(name,ready);media.removeEventListener('error',fail);signal.removeEventListener('abort',abort)};
    const ready=()=>{clear();resolve()},fail=()=>{clear();reject(Error('无法解码素材，请核对源文件。'))},abort=()=>{clear();reject(new DOMException('已停止','AbortError'))};
    const timer=setTimeout(fail,12000);
    media.addEventListener(name,ready,{once:true});media.addEventListener('error',fail,{once:true});signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted)abort();
  });
}
export function drawFrame(canvas,source){
  const ctx=canvas.getContext('2d'),w=source.videoWidth||source.width,h=source.videoHeight||source.height;
  ctx.fillStyle='#122321';ctx.fillRect(0,0,canvas.width,canvas.height);if(!w||!h)return;
  const scale=Math.min(canvas.width/w,canvas.height/h);
  ctx.drawImage(source,(canvas.width-w*scale)/2,(canvas.height-h*scale)/2,w*scale,h*scale);
}
export async function playCut(canvas,clips,settings,readBlob,signal,record,onPosition){
  const context=new AudioContext(),sink=context.createMediaStreamDestination(),players=[],urls=[],visuals=[];
  const audioOut=record?sink:context.destination;let stream,recorder,finished;
  async function mediaFor(blob,video,volume){
    if(!blob)throw Error('未找到源素材。');
    const player=document.createElement(video?'video':'audio');player.preload='auto';if(video)player.playsInline=true;
    const url=URL.createObjectURL(blob);urls.push(url);players.push(player);
    const gain=context.createGain();gain.gain.value=volume;context.createMediaElementSource(player).connect(gain).connect(audioOut);
    const loaded=waitEvent(player,'loadeddata',signal);player.src=url;await loaded;return player;
  }
  try{
    await context.resume();
    for(const clip of clips){
      signal.throwIfAborted();
      if(clip.demo){visuals.push(exampleVideoFrame(clip.shot));continue}
      const video=await mediaFor(await readBlob(clip.take),true,clip.volume);
      if(Number.isFinite(video.duration)&&(clip.in>=video.duration||!clip.localPreview&&clip.out>video.duration+.08))throw Error(clip.title+'的出点超过源视频时长。');
      if(clip.in>0){const seeked=waitEvent(video,'seeked',signal);video.currentTime=clip.in;await seeked}
      visuals.push(video);
    }
    const music=settings.music?await mediaFor(settings.music,false,settings.musicVolume):null;
    signal.throwIfAborted();drawFrame(canvas,visuals[0]);
    if(record){
      const type=['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/mp4','video/webm;codecs=vp8,opus','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));
      stream=canvas.captureStream(24);for(const track of sink.stream.getAudioTracks())stream.addTrack(track);
      recorder=new MediaRecorder(stream,type?{mimeType:type}:undefined);
      const chunks=[];finished=new Promise((resolve,reject)=>{recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
        recorder.onstop=()=>resolve(new Blob(chunks,{type:recorder.mimeType}));recorder.onerror=()=>reject(Error('视频编码失败。'))});
      finished.catch(()=>{});recorder.start();
    }
    if(music){music.loop=true;await music.play()}
    let elapsed=0;
    for(const [i,clip] of clips.entries()){
      signal.throwIfAborted();const source=visuals[i],isVideo=!clip.demo,length=clip.out-clip.in;
      if(isVideo)await source.play();
      const start=performance.now();let last=-1,progress=0,lastFrame=0,lastAdvance=start;
      while(progress<length){
        signal.throwIfAborted();if(isVideo&&source.ended)break;
        progress=isVideo?source.currentTime-clip.in:(performance.now()-start)/1000;
        if(isVideo){
          if(source.error)throw Error('源片播放失败。');
          if(progress!==lastFrame){lastFrame=progress;lastAdvance=performance.now()}
          else if(performance.now()-lastAdvance>12000)throw Error('源片播放停滞，请检查原视频。');
        }
        drawFrame(canvas,source);const shown=Math.floor((elapsed+Math.min(length,progress))*10);
        if(shown!==last){last=shown;onPosition(i,shown/10)}
        await new Promise(resolve=>setTimeout(resolve,1000/24));
      }
      if(isVideo)source.pause();elapsed+=length;
    }
    if(recorder){recorder.stop();const file=await finished;if(!file.size)throw Error('未生成视频帧。');return file}
  }finally{
    if(recorder&&recorder.state!=='inactive')recorder.stop();stream?.getTracks().forEach(t=>t.stop());sink.stream.getTracks().forEach(t=>t.stop());
    players.forEach(p=>{p.pause();p.removeAttribute('src');p.load()});urls.forEach(url=>URL.revokeObjectURL(url));await context.close();
  }
}
