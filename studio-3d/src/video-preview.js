// Record an animatic from the segment's actual reference frames. The frame source
// can also be a title card for a text-only segment.
export async function recordPreview(frames,caption,duration,signal,progress){
  if(!window.MediaRecorder||!HTMLCanvasElement.prototype.captureStream)throw Error('此浏览器不支持录制预演，可导入视频回看。');
  const canvas=document.createElement('canvas');canvas.width=960;canvas.height=540;
  const ctx=canvas.getContext('2d');
  const lines=[];let line='';ctx.font='500 27px sans-serif';
    for(const ch of caption){if(ch==='\n'||ctx.measureText(line+ch).width>864){lines.push(line);line=''}if(ch!=='\n')line+=ch}if(line)lines.push(line);
  function draw(t){
    ctx.fillStyle='#1c3435';ctx.fillRect(0,0,960,540);
    if(frames.length){
      const phase=Math.min(t/duration,.999999)*frames.length,frame=frames[Math.floor(phase)];
      const w=frame.naturalWidth||frame.width,h=frame.naturalHeight||frame.height;
      const scale=Math.max(960/w,540/h)*(1+.045*(phase%1));ctx.drawImage(frame,(960-w*scale)/2,(540-h*scale)/2,w*scale,h*scale);
    }
    ctx.font='500 27px sans-serif';
    const page=Math.min(Math.ceil(lines.length/2)-1,Math.floor(t/duration*Math.ceil(lines.length/2)));
    const visible=lines.slice(page*2,page*2+2);
    ctx.fillStyle='rgba(12,28,29,.84)';ctx.fillRect(0,540-36-visible.length*36,960,36+visible.length*36);
    ctx.fillStyle='#f7f6ec';visible.forEach((value,i)=>ctx.fillText(value,48,540-22-(visible.length-1-i)*36));
  }
  draw(0);
  const stream=canvas.captureStream(20);
  try{
    const mime=['video/webm;codecs=vp8','video/mp4','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));
    const recorder=new MediaRecorder(stream,mime?{mimeType:mime}:undefined);
    const file=await new Promise((resolve,reject)=>{
      let timer,chunks=[];
      const cleanup=()=>{clearInterval(timer);signal.removeEventListener('abort',stop)};
      function stop(){if(recorder.state!=='inactive')recorder.stop()}
      recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
      recorder.onerror=()=>{cleanup();reject(Error('预演录制失败。'))};
      recorder.onstop=()=>{cleanup();if(signal.aborted)reject(new DOMException('已取消','AbortError'));
        else if(chunks.length)resolve(new Blob(chunks,{type:recorder.mimeType}));else reject(Error('未录到视频帧。'))};
      signal.throwIfAborted();signal.addEventListener('abort',stop,{once:true});recorder.start();const start=performance.now();
      timer=setInterval(()=>{const elapsed=(performance.now()-start)/1000;draw(Math.min(duration,elapsed));progress(Math.floor(Math.min(elapsed,duration)));
        if(elapsed>=duration)stop()},50);
    });
    draw(duration);
    const tail=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.85));
    return {file,tail};
  }finally{stream.getTracks().forEach(track=>track.stop())}
}
