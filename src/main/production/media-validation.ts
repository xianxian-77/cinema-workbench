import {createReadStream} from 'node:fs';
import {promises as fs} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import type {VideoMediaValidation,ProductionProject} from '../../shared/production-types';
import {probeMedia,type MediaMetadata} from './media-probe';
import {ensure} from '../core/files';
import {shotProductionFields} from '../../shared/shot-production';

export function videoStreamDuration(metadata:MediaMetadata):number {
  const video=metadata.streams?.find(stream=>stream.codec_type==='video');
  const duration=Number(video?.duration);
  return video&&Number.isFinite(duration)&&duration>0?duration:NaN;
}

function mediaRatio(value:string|undefined):number|undefined {
  const [numerator,denominator]=String(value||'').split(/[:/]/).map(Number);
  return numerator>0&&denominator>0?numerator/denominator:undefined;
}

export function videoDisplaySize(metadata:MediaMetadata):{width:number;height:number;encodedWidth:number;encodedHeight:number;rotation:number} {
  const video=metadata.streams?.find(stream=>stream.codec_type==='video');
  const encodedWidth=Number(video?.width),encodedHeight=Number(video?.height);
  const sampleRatio=mediaRatio(video?.sample_aspect_ratio);
  const displayRatio=mediaRatio(video?.display_aspect_ratio);
  const squareWidth=sampleRatio?encodedWidth*sampleRatio:displayRatio?encodedHeight*displayRatio:encodedWidth;
  const rawRotation=video?.side_data_list?.find(item=>Number.isFinite(item.rotation))?.rotation??Number(video?.tags?.rotate||0);
  const rotation=Number.isFinite(rawRotation)?((rawRotation%360)+360)%360:0;
  const radians=rotation*Math.PI/180;
  const width=Math.abs(squareWidth*Math.cos(radians))+Math.abs(encodedHeight*Math.sin(radians));
  const height=Math.abs(squareWidth*Math.sin(radians))+Math.abs(encodedHeight*Math.cos(radians));
  return {width:Math.round(width),height:Math.round(height),encodedWidth,encodedHeight,rotation};
}

export async function mediaContentHash(filename:string,signal?:AbortSignal):Promise<string> {
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(filename,{signal}))hash.update(chunk);
  return hash.digest('hex');
}

async function decodeMedia(ffmpeg:string,filename:string,kind:'video'|'audio',signal:AbortSignal):Promise<number> {
  return new Promise((resolve,reject)=>{
    const args=['-hide_banner','-v','error','-xerror','-nostdin','-i',filename,'-map',kind==='video'?'0:v:0':'0:a:0',...(kind==='video'?['-an','-sn','-dn','-vf','setpts=PTS-STARTPTS']:['-vn','-sn','-dn','-af','asetpts=N/SR/TB']),'-progress','pipe:1','-f','null','-'];
    const child=spawn(ffmpeg,args,{signal,stdio:['ignore','pipe','pipe']});
    let errors='',output='';
    child.stdout.on('data',chunk=>{output=(output+String(chunk)).slice(-16000);});
    child.stderr.on('data',chunk=>{errors=(errors+String(chunk)).slice(-1500);});
    child.once('error',reject);
    child.once('close',code=>{
      if(signal.aborted){reject(signal.reason);return;}
      if(code!==0){reject(new Error(`媒体${kind==='video'?'视频':'音频'}解码失败：${errors||code}`));return;}
      const times=[...output.matchAll(/^out_time_us=(\d+)$/gm)].map(match=>Number(match[1])/1e6);
      const duration=Math.max(0,...times);
      duration>0||kind==='video'&&/^frame=\s*[1-9]\d*$/m.test(output)?resolve(duration):reject(new Error('媒体解码没有产生可播放内容'));
    });
  });
}

export function videoRequiresAudio(project:ProductionProject,sourceShotIds?:string[]):boolean {
  const shots=sourceShotIds?.length?project.shots.filter(shot=>sourceShotIds.includes(shot.id)):project.shots;
  const meaningful=(value:string|undefined)=>!!value?.trim()&&!/^(?:无|无对白|无台词|无声音|静音|none|silent|n\/a)[。.]?$/i.test(value.trim());
  return shots.some(shot=>meaningful(shot.dialogue)||(shotProductionFields(project,shot).sound||[]).some(meaningful));
}

export async function inspectVideoMedia(input:{ffmpeg:string;ffprobe:string;filename:string;expectedDuration?:number;aspectRatio?:string;requireAudio?:boolean;playback?:{inSeconds:number;outSeconds:number};expectedHash?:string;signal?:AbortSignal}):Promise<VideoMediaValidation> {
  const signal=AbortSignal.any([...(input.signal?[input.signal]:[]),AbortSignal.timeout(120000)]);
  signal.throwIfAborted();
  const before=await fs.stat(input.filename);
  ensure(before.isFile()&&before.size>0,'视频文件不存在或为空');
  const hash=await mediaContentHash(input.filename,signal);
  ensure(!input.expectedHash||input.expectedHash===hash,'已验收视频内容已变化，请重新导入或生成并采用');
  const metadata=await probeMedia(input.ffprobe,input.filename,signal),video=metadata.streams?.find(stream=>stream.codec_type==='video'),audio=metadata.streams?.find(stream=>stream.codec_type==='audio');
  ensure(video&&Number(video.width)>0&&Number(video.height)>0,'素材没有有效视频轨道');
  const display=videoDisplaySize(metadata);
  const [ratioWidth,ratioHeight]=(input.aspectRatio||'').split(':').map(Number);
  if(ratioWidth>0&&ratioHeight>0)ensure(Math.abs(display.width/display.height-ratioWidth/ratioHeight)<=.02,'实际视频画幅与当前项目不一致');
  ensure(!input.requireAudio||audio,'视频缺少当前对白或声音要求所需的音轨');
  const decodedDuration=await decodeMedia(input.ffmpeg,input.filename,'video',signal);
  const declaredDuration=videoStreamDuration(metadata);
  const fpsParts=(video.avg_frame_rate||'').split('/').map(Number),fps=fpsParts[0]/(fpsParts[1]||1);
  const decodedEnd=decodedDuration+(Number.isFinite(fps)&&fps>0?1/fps:0);
  const videoDuration=Number.isFinite(declaredDuration)?Math.min(declaredDuration,decodedEnd):decodedEnd;
  ensure(Number.isFinite(videoDuration)&&videoDuration>0,'视频没有实际可播放时长');
  const tolerance=Math.max(.05,Number.isFinite(fps)&&fps>0?1/fps:.05);
  const playback=input.playback||{inSeconds:0,outSeconds:input.expectedDuration??videoDuration};
  ensure(Number.isFinite(playback.inSeconds)&&Number.isFinite(playback.outSeconds)&&playback.inSeconds>=0&&playback.outSeconds>playback.inSeconds,'采用播放区间无效');
  ensure(playback.outSeconds<=videoDuration+tolerance,'视频轨实际时长不足，采用出点超出实际画面');
  if(input.expectedDuration!==undefined)ensure(videoDuration+tolerance>=input.expectedDuration,'视频轨实际时长短于计划，不能采用');
  const streamStart=(value:string|undefined)=>Number.isFinite(Number(value))?Number(value):0;
  const videoStart=streamStart(video.start_time);
  let audioDuration:number|undefined,audioStart:number|undefined,audioEnd:number|undefined;
  if(audio){
    const decodedAudioDuration=await decodeMedia(input.ffmpeg,input.filename,'audio',signal);
    const declaredAudioDuration=Number(audio.duration);
    audioDuration=Number.isFinite(declaredAudioDuration)&&declaredAudioDuration>0?Math.min(decodedAudioDuration,declaredAudioDuration):decodedAudioDuration;
    audioStart=streamStart(audio.start_time)-videoStart;
    audioEnd=audioStart+audioDuration;
    if(input.requireAudio)ensure(audioStart<=playback.inSeconds+tolerance&&audioEnd+tolerance>=playback.outSeconds,'音轨未覆盖采用播放区间，无法保留完整声音');
  }
  const after=await fs.stat(input.filename);
  ensure(before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs&&hash===await mediaContentHash(input.filename,signal),'媒体验收期间文件内容已变化，请重试');
  return {version:1,hash,videoDuration,videoStart,...(audioDuration===undefined?{}:{audioDuration,audioStart,audioEnd}),...display,hasAudio:!!audio,decoded:true,playback:{inSeconds:playback.inSeconds,outSeconds:Math.min(playback.outSeconds,videoDuration)}};
}
