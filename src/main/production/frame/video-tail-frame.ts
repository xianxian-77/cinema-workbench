import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import sharp from 'sharp';
import {ensure} from '../../core/files';
import {probeMedia} from '../media-probe';

interface TailFrameInput {
  ffmpeg: string; ffprobe: string; filename: string; output: string; signal: AbortSignal;
  playback?: {inSeconds:number;outSeconds:number};
}
interface Candidate {index: number; seconds: number;}

function decode(ffmpeg: string, args: string[], signal: AbortSignal, line?: (value: string) => void): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child=spawn(ffmpeg, ['-hide_banner','-loglevel','error','-nostdin',...args], {signal,stdio:['ignore','pipe','pipe']});
    let errors='',buffer='',processError:Error|undefined;
    child.stdout.on('data',chunk=>{
      buffer+=chunk.toString();const lines=buffer.split(/\r?\n/);buffer=lines.pop()!;
      for(const value of lines)line?.(value);
    });
    child.stderr.on('data',chunk=>{errors=(errors+chunk.toString()).slice(-1500);});
    child.on('error',error=>{processError=error;if(!child.pid)reject(error);});
    child.on('close',code=>{
      if(buffer)line?.(buffer);
      if(signal.aborted){reject(signal.reason);return;}
      if(processError){reject(processError);return;}
      code===0?resolve():reject(new Error(`视频取帧失败：${errors || `视频解码退出 ${code}`}`));
    });
  });
}

async function publishFrame(input: TailFrameInput, signal: AbortSignal, index: number, start?: number) {
  const temporary = `${input.output}.${randomUUID()}.png`;
  try {
    const seek = start === undefined ? [] : ['-ss', String(start)];
    await decode(input.ffmpeg, [...seek, '-i', input.filename, '-map', '0:v:0', '-an', '-sn', '-dn',
      '-vf', `select=eq(n\\,${index})`, '-frames:v', '1', '-vsync', '0', '-y', temporary], signal);
    await sharp(temporary).stats();
    signal.throwIfAborted();
    await fs.rename(temporary, input.output);
  } finally {await fs.rm(temporary, {force: true});}
}

const timelines = new Map<string, {duration: number; seconds: number[]}>();

/** Presentation timestamps on the same zero-based clock as the video player. */
export async function videoFrameTimeline(input: Omit<TailFrameInput, 'output'>) {
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(60_000)]);
  const stat = await fs.stat(input.filename, {bigint: true});
  const key = [input.filename, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('\0');
  const cached = timelines.get(key);
  if (cached) return cached;
  const metadata = await probeMedia(input.ffprobe, input.filename, signal);
  const video = metadata.streams?.find(stream => stream.codec_type === 'video');
  const duration = Number(video?.duration) || Number(metadata.format?.duration);
  ensure(video && Number.isFinite(duration) && duration > 0, '无法读取视频时长');
  const seconds: number[] = [];
  await decode(input.ffmpeg, ['-i', input.filename, '-map', '0:v:0', '-an', '-sn', '-dn',
    '-vf', 'setpts=PTS-STARTPTS,metadata=mode=add:key=pick:value=1,metadata=print:key=pick:file=-', '-f', 'null', '-'], signal, line => {
    const match = /^frame:\d+\s+pts:\s*\S+\s+pts_time:([\d.e+-]+)/.exec(line);
    if (match) seconds.push(Number(match[1]));
  });
  ensure(seconds.length, '视频中没有可读取的画面');
  if (timelines.size >= 16) timelines.delete(timelines.keys().next().value!);
  // A VFR stream may report a shorter duration than its last displayed timestamp.
  const containerEnd = !metadata.streams?.some(stream => stream.codec_type === 'audio') ? Number(metadata.format?.duration) || 0 : 0;
  const result = {duration: Math.max(duration, containerEnd, seconds[seconds.length - 1]), seconds};
  timelines.set(key, result);
  return result;
}

/** A time between two frames displays the earlier picture, also for VFR and black frames. */
export async function extractVideoFrameAt(input: TailFrameInput, seconds: number) {
  ensure(Number.isFinite(seconds) && seconds >= 0, '取帧时间无效');
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(60_000)]);
  const timeline = await videoFrameTimeline({...input, signal});
  ensure(seconds <= timeline.duration + 0.001, '取帧时间超出视频范围');
  const index = timeline.seconds.findLastIndex(at => at <= seconds + 0.000001);
  ensure(index >= 0, '视频中找不到该时刻的画面');
  await publishFrame(input, signal, index);
  return timeline.seconds[index];
}

/** Choose the last decoded non-black picture, not an arbitrary offset from the container's end. */
export async function extractVideoTailFrame(input: TailFrameInput): Promise<{seconds: number; skippedBlackFrames: number}> {
  input.signal.throwIfAborted();
  const signal=AbortSignal.any([input.signal,AbortSignal.timeout(30_000)]);
  const metadata=await probeMedia(input.ffprobe,input.filename,signal);
  signal.throwIfAborted();
  const video=metadata.streams?.find(stream=>stream.codec_type==='video');
  const streamDuration=Number(video?.duration),nativeDuration=Number.isFinite(streamDuration)&&streamDuration>0?streamDuration:Number(metadata.format?.duration);
  const duration=Math.min(nativeDuration,input.playback?.outSeconds??nativeDuration),minimum=input.playback?.inSeconds??0;
  ensure(video&&Number.isFinite(duration)&&duration>0,'上一段视频无法解码');
  let candidate:Candidate|undefined,start=0,lastIndex=-1;
  ensure(duration>minimum,'采用播放区间没有可提取画面');
  const starts=[...new Set([3,10,30,duration].map(window=>Math.max(minimum,duration-window)))];
  for(start of starts){
    let frame:Candidate|undefined;candidate=undefined;lastIndex=-1;
    // Full-range luminance avoids confusing limited-range black (Y=16) with a dark scene.
    await decode(input.ffmpeg,['-ss',String(start),'-i',input.filename,'-t',String(duration-start),'-map','0:v:0','-an','-sn','-dn','-vf',
      'scale=160:-2:out_range=full,format=yuv420p,blackframe=amount=0:threshold=8,metadata=print:key=lavfi.blackframe.pblack:file=-','-f','null','-'],signal,line=>{
      const header=/^frame:(\d+)\s+pts:\s*\S+\s+pts_time:([\d.e+-]+)/.exec(line);
      if(header){const seconds=Number(header[2]),within=!input.playback||input.playback.outSeconds>=nativeDuration||start+seconds<duration-0.000001;frame=within?{index:Number(header[1]),seconds}:undefined;if(frame)lastIndex=frame.index;return;}
      const black=/^lavfi\.blackframe\.pblack=([\d.]+)/.exec(line);
      if(frame&&black&&Number(black[1])<99.5&&Number.isFinite(frame.seconds))candidate={...frame};
    });
    if(candidate)break;
  }
  ensure(candidate,'视频未找到可用的非黑画面，无法截取尾帧；原视频已保留，请检查视频或更换采用版本');
  const selected=candidate as Candidate;
  await publishFrame(input,signal,selected.index,start);
  return {seconds:start+selected.seconds,skippedBlackFrames:lastIndex-selected.index};
}
