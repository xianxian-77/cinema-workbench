import {runManagedProcess, ProcessStoppedError} from './process-lifecycle';
import { copyFile, mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import AdmZip from 'adm-zip';
import { SaxesParser } from 'saxes';
import type { PreparedSource, SourceInput, VideoOptions } from '../shared/types';
import type { RuntimePaths } from './runtime';
import { cacheHlsSamples } from './hls-source';

const VIDEO_EXTENSIONS = new Set(['.mp4','.mov','.mkv','.webm','.avi','.m4v','.mpeg','.mpg','.ts']);
const IMAGE_EXTENSIONS = new Set(['.png','.jpg','.jpeg','.webp','.gif','.heic','.tif','.tiff']);
const TEXT_EXTENSIONS = new Set(['.txt','.md','.markdown','.json','.csv','.yaml','.yml']);
const DIRECT_VIDEO = /\.(?:m3u8|mp4|mov|mkv|webm|m4v|ts)$/i;
export const MAX_TEXT_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_CHARACTERS = 2000000;

async function readBoundedText(filename: string): Promise<{text: string; limited: boolean}> {
  const file = await open(filename, 'r');
  try {
    if ((await file.stat()).size > MAX_TEXT_SOURCE_BYTES) throw new Error('文本资料超过 16 MB，请拆分资料');
    const decoder = new TextDecoder('utf-8');
    const buffer = Buffer.alloc(64 * 1024);
    let text = '', bytesReadTotal = 0;
    while (true) {
      const {bytesRead} = await file.read(buffer);
      if (!bytesRead) return {text: text + decoder.decode(), limited: false};
      bytesReadTotal += bytesRead;
      if (bytesReadTotal > MAX_TEXT_SOURCE_BYTES) throw new Error('文本资料超过 16 MB，请拆分资料');
      text += decoder.decode(buffer.subarray(0, bytesRead), {stream: true});
      if (text.length > MAX_TEXT_CHARACTERS) return {text: text.slice(0, MAX_TEXT_CHARACTERS), limited: true};
    }
  } finally {await file.close();}
}

export function safeSourceName(name: string): string {
  return path.basename(name).replace(/[\x00-\x1f<>:"|?*]/g,'_').slice(0,160) || 'source';
}
export function sampleTimes(duration: number, options: VideoOptions): number[] {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法获取视频时长');
  const start = Math.max(0, Number(options.startSeconds) || 0);
  const end = Math.min(duration, options.endSeconds === undefined ? duration : Number(options.endSeconds));
  if (!Number.isFinite(end) || start >= end) throw new Error('分析起止时间超出视频范围');
  const interval = Math.max(0.1, Number(options.intervalSeconds) || 30);
  const maximum = Math.max(1,Math.min(300,Math.floor(Number(options.maxFrames) || 60)));
  const count = Math.min(maximum,Math.max(1,Math.ceil((end-start)/interval)));
  if (options.continuous || options.samplingMode !== 'distributed') return Array.from({length:count},(_,index) => start+index*interval);
  if (count === 1) return [start];
  const spread = (end-start)/count;
  return Array.from({length:count},(_,index) => Math.min(end-0.01,start+index*spread));
}
export async function runMediaProcess(executable: string, args: string[], signal: AbortSignal, timeout = 180000): Promise<string> {
  let result: Awaited<ReturnType<typeof runManagedProcess>>;
  // FFmpeg treats '#' in absolute playlist paths as a URL fragment. Opening the
  // playlist in its own directory also resolves relative segments on Windows.
  const command = path.basename(executable).toLowerCase();
  const playlist = process.platform === 'win32' && (command === 'ffmpeg.exe' || command === 'ffprobe.exe')
    ? args.find((arg, index) => path.isAbsolute(arg) && path.extname(arg).toLowerCase() === '.m3u8' &&
      (args[index - 1] === '-i' || (command === 'ffprobe.exe' && index === args.length - 1)))
    : undefined;
  const nativeArgs = playlist ? args.map(arg => arg === playlist ? './' + path.basename(arg) : arg) : args;
  try {result = await runManagedProcess(executable, nativeArgs, {cwd: playlist && path.dirname(playlist), signal, timeoutMs: timeout, env: {...process.env, ELECTRON_RUN_AS_NODE: '1'}, stdoutLimit: 16 * 1024 * 1024, stdoutOverflow: 'error', stderrLimit: 10000});}
  catch (error) {
    if (error instanceof ProcessStoppedError) throw new Error(error.kind === 'aborted' ? '任务已停止' : error.kind === 'timeout' ? '视频处理超时，可缩小范围后重试' : '解析结果过大，请减少来源范围');
    if (signal.aborted) throw error;
    throw new Error(`运行依赖不可用：${path.basename(executable)}；${error instanceof Error ? error.message : String(error)}`);
  }
  if (result.code !== 0) throw new Error(result.stderr.trim() || `媒体处理失败（${result.code}）`);
  return result.stdout;
}
async function mediaDuration(filename: string,runtime:RuntimePaths,signal:AbortSignal):Promise<number> {
  try {
    const data=JSON.parse(await runMediaProcess(runtime.ffprobe,['-v','error','-show_entries','format=duration','-of','json',filename],signal,30000));
    const duration=Number(data.format?.duration);
    if (Number.isFinite(duration) && duration>0) return duration;
  } catch (error) {
    if(signal.aborted) throw error;
    throw new Error(`无法读取视频元数据：${error instanceof Error ? error.message : String(error)}`);
  }
  throw new Error('无法读取视频元数据，请检查 FFprobe 依赖或视频是否完整');
}
async function extractFrames(source:PreparedSource,filename:string,folder:string,options:VideoOptions,runtime:RuntimePaths,signal:AbortSignal,progress:(text:string)=>void):Promise<void> {
  const hls = /^https?:\/\//i.test(filename) && /\.m3u8$/i.test(new URL(filename).pathname)
    ? await cacheHlsSamples(filename,folder,duration=>sampleTimes(duration,options),signal,message=>progress(`${source.name}：${message}`)) : undefined;
  let attemptDir:string|undefined;
  try {
  const duration=hls?.duration ?? await mediaDuration(filename,runtime,signal);
  const times=sampleTimes(duration,options);
  const mode=options.continuous || options.samplingMode !== 'distributed' ? 'interval' : 'distributed';
  const end=Math.min(duration,options.endSeconds ?? duration);
  const requestedFrames=Math.ceil((end-Math.max(0,options.startSeconds))/options.intervalSeconds);
  source.sampling={mode,requestedInterval:options.intervalSeconds,actualInterval:times.length>1?times[1]-times[0]:options.intervalSeconds,requestedFrames,extractedFrames:0,
    ...(mode==='interval' && times.length<requestedFrames ? {nextStartSeconds:times[0]+times.length*options.intervalSeconds} : {})};
  const frameDir=path.join(folder,'frames'); await mkdir(frameDir,{recursive:true});
  attemptDir=await mkdtemp(path.join(frameDir,'.extract-'));
  const frames:PreparedSource['frames']=[];
  let completed=0;
  for (let offset=0;offset<times.length;offset+=4) {
    signal.throwIfAborted();
    const batch=await Promise.allSettled(times.slice(offset,offset+4).map(async (seconds,index)=>{
      const frameIndex=offset+index;
      const id=`${source.id}-F${String(frameIndex+1).padStart(4,'0')}`;
      const destination=path.join(attemptDir!,`${id}.jpg`);
      const local = hls?.inputs[frameIndex];
      const inputArgs=local ? ['-protocol_whitelist','file','-i',local.filename,'-ss',String(local.seconds)] : ['-ss',String(seconds),'-i',filename];
      await runMediaProcess(runtime.ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-y',...inputArgs,'-frames:v','1','-vf',"scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease",'-q:v','2',destination],signal,60000);
      await sharp(destination).raw().toBuffer();
      signal.throwIfAborted();
      return {id,path:destination,seconds,sourceId:source.id};
    }));
    const failure=batch.find((item):item is PromiseRejectedResult=>item.status==='rejected');
    if(failure)throw failure.reason;
    frames.push(...batch.flatMap(item=>item.status==='fulfilled'?[item.value]:[]));
    completed+=batch.length;
    progress(`${source.name}：已抽取 ${completed}/${times.length} 帧`);
  }
  signal.throwIfAborted();
  for(const frame of frames) {
    const destination=path.join(frameDir,`${frame.id}.jpg`);
    await rename(frame.path,destination);
    frame.path=destination;
  }
  source.frames=frames;
  source.sampling.extractedFrames=frames.length;
  source.frames.sort((first,second)=>first.seconds-second.seconds);
  source.visualOnly=true;
  const last=times.at(-1) ?? 0;
  source.status='limited';
  source.detail=`视频总长 ${duration.toFixed(2)} 秒；实际抽样 ${times.length} 帧，${times[0].toFixed(2)}–${last.toFixed(2)} 秒。${mode==='interval' ? `固定间隔 ${options.intervalSeconds} 秒；该区间计划 ${requestedFrames} 帧。` : `全区间均匀采样，实际间隔约 ${source.sampling.actualInterval.toFixed(2)} 秒（目标间隔 ${options.intervalSeconds} 秒）。`}${source.sampling.nextStartSeconds!==undefined ? `达到本次帧数预算，剩余 ${requestedFrames-times.length} 帧未抽取；下批从 ${source.sampling.nextStartSeconds.toFixed(2)} 秒开始。` : ''}抽帧不代表完整观看或连续动态核验；声音、字幕和 OCR 均未分析。`;
  source.textPath=path.join(folder,'source.md');
  await writeFile(source.textPath,`# ${source.name}\n\n${source.detail}\n\n${source.frames.map(frame=>`- ${frame.id} | ${frame.seconds.toFixed(2)} 秒 | ${frame.path}`).join('\n')}\n`);
  } finally { if(attemptDir)await rm(attemptDir,{recursive:true,force:true});await hls?.cleanup(); }
}
export async function extractDocument(filename:string,extension:string):Promise<{text:string;limited:boolean}> {
  if(TEXT_EXTENSIONS.has(extension)) return readBoundedText(filename);
  if(extension==='.docx') {
    if((await stat(filename)).size>128*1024*1024)throw new Error('DOCX 超过 128 MB，请缩小资料');
    const archive=new AdmZip(filename);
    if(archive.getEntries().length>10000)throw new Error('DOCX 包含过多文件');
    const document=archive.getEntry('word/document.xml');
    if(!document||document.header.size>20*1024*1024)throw new Error('DOCX 正文缺失或超过 20 MB');
    const content=document.getData().toString('utf8');
    if(/<!DOCTYPE|<!ENTITY/i.test(content))throw new Error('DOCX 含不支持的 XML 实体声明');
    const parts:string[]=[];let inText=false;let count=0;
    const parser=new SaxesParser({xmlns:false});
    parser.on('error',error=>{throw error;});
    parser.on('opentag',tag=>{if(tag.name==='w:t')inText=true;if(tag.name==='w:tab')parts.push('\t');if(tag.name==='w:br')parts.push('\n');});
    parser.on('text',text=>{if(inText){count+=text.length;if(count>2000000)throw new Error('DOCX 正文超过 200 万字符，请拆分资料');parts.push(text);}});
    parser.on('closetag',tag=>{if(tag.name==='w:t')inText=false;if(tag.name==='w:p')parts.push('\n');});
    parser.write(content).close();
    return {text:parts.join(''),limited:false};
  }
  if(extension==='.pdf') {
    if((await stat(filename)).size>128*1024*1024)throw new Error('PDF 超过 128 MB，请拆分资料');
    const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loading=getDocument({data:new Uint8Array(await readFile(filename)),useSystemFonts:true,disableFontFace:true});
    const document=await loading.promise;
    const pages:string[]=[];
    try {
      for(let number=1;number<=Math.min(document.numPages,200);number++) {
        const page=await document.getPage(number);
        const content=await page.getTextContent();
        pages.push(`## 第 ${number} 页\n${content.items.map(item=>'str' in item?item.str:'').join(' ')}`);
      }
      return {text:pages.join('\n\n'),limited:document.numPages>200};
    } finally {await loading.destroy();}
  }
  throw new Error(`尚不支持 ${extension || '无扩展名'} 文件；请导入 TXT、Markdown、可提取文字的 PDF/DOCX、图片或视频`);
}
export function createSourcePreparer(runtime:RuntimePaths) {
  return async function prepareSources(inputs:SourceInput[],jobDir:string,options:VideoOptions,signal:AbortSignal,progress:(text:string)=>void,existing:PreparedSource[]=[]):Promise<PreparedSource[]> {
    const sources:PreparedSource[]=[];
    for(let index=0;index<inputs.length;index++) {
      signal.throwIfAborted();
      const input=inputs[index]; const id=`S${String(index+1).padStart(3,'0')}`;
      const cached=existing.find(source=>source.id===id && source.kind===input.kind && source.original===input.value && source.status!=='failed');
      if(cached) { sources.push(cached); continue; }
      const folder=path.join(jobDir,'input',id); await mkdir(folder,{recursive:true});
      const source:PreparedSource={id,name:safeSourceName(input.name || (input.kind==='file'?path.basename(input.value):input.kind==='url'?input.value:`文字资料 ${index+1}`)),kind:input.kind,original:input.value,status:'ready',detail:'',frames:[],visualOnly:false};
      try {
        if(input.kind==='text') {
          source.textPath=path.join(folder,'source.md');
          await writeFile(source.textPath,input.value.slice(0,2000000));
          source.status=input.value.length>2000000?'limited':'ready';
          source.detail=source.status==='limited'?'文字超过读取上限，已保留前 200 万字符。':'已导入文字资料。';
        } else {
          let localPath:string;
          if(input.kind==='url') {
            const url=new URL(input.value);
            if(!['https:','http:'].includes(url.protocol)) throw new Error('视频链接仅支持 HTTP 或 HTTPS');
            if(DIRECT_VIDEO.test(url.pathname)) {
              source.name=safeSourceName(`${url.hostname}-${path.basename(url.pathname)}`);
              progress(`正在读取直接视频流：${url.hostname}`);
              localPath=input.value;
            } else {
              progress(`正在解析视频链接：${url.hostname}`);
              const result=await runMediaProcess(runtime.ytdlp,['--ignore-config','--no-playlist','--no-warnings','--no-progress','--js-runtimes',`node:${process.execPath}`,'--ffmpeg-location',path.dirname(runtime.ffmpeg),'-f','bestvideo[height<=1080]/best[height<=1080]/best','-o',path.join(folder,'video.%(ext)s'),'--print','after_move:filepath','--no-simulate','--',input.value],signal,900000);
              const reported=result.trim().split('\n').at(-1);
              if(!reported) throw new Error('解析器未返回可读取的视频文件');
              localPath=await realpath(reported);
              const allowed=await realpath(folder);
              if(!localPath.startsWith(allowed+path.sep)) throw new Error('解析器返回了工作区以外的路径');
            }
          } else {
            const original=await realpath(input.value);
            const entry=await stat(original);
            if(!entry.isFile()) throw new Error('请选择具体文件；已有技能请使用技能导入');
            const sourceExtension = path.extname(original).toLowerCase();
            if(TEXT_EXTENSIONS.has(sourceExtension) && entry.size > MAX_TEXT_SOURCE_BYTES) throw new Error('文本资料超过 16 MB，请拆分资料');
            if(['.pdf', '.docx'].includes(sourceExtension) && entry.size > 128 * 1024 * 1024) throw new Error('文档超过 128 MB，请拆分资料');
            localPath=path.join(folder,safeSourceName(path.basename(original)));
            await copyFile(original,localPath);
          }
          source.localPath=localPath;
          const extension=path.extname(localPath).toLowerCase();
          if(input.kind==='url'||VIDEO_EXTENSIONS.has(extension)) await extractFrames(source,localPath,folder,{...options,startSeconds:input.startSeconds ?? options.startSeconds,endSeconds:input.endSeconds ?? options.endSeconds},runtime,signal,progress);
          else if(IMAGE_EXTENSIONS.has(extension)) {
            const destination=path.join(folder,`${id}-F0001.jpg`);
            await sharp(localPath).rotate().resize({width:2400,height:2400,fit:'inside',withoutEnlargement:true}).jpeg({quality:94}).toFile(destination);
            source.frames=[{id:`${id}-F0001`,path:destination,seconds:0,sourceId:id}]; source.visualOnly=true;
            source.detail='已导入图片；保留源文件，分析图另存。字幕/OCR 不在分析范围。';
          } else {
            const extracted=await extractDocument(localPath,extension);
            if(!extracted.text.trim()) throw new Error('未提取到文字；扫描版 PDF 不支持 OCR，可改为图片导入');
            source.textPath=path.join(folder,'source.md');
            await writeFile(source.textPath,extracted.text.slice(0,2000000));
            source.status=extracted.limited||extracted.text.length>2000000?'limited':'ready';
            source.detail=source.status==='limited'?'已提取部分文档文字（最多 200 页／200 万字符），存在未读取范围。':'已提取文档文字，未执行 OCR。';
          }
        }
      } catch(error) {
        if(signal.aborted) throw error;
        source.status='failed'; source.detail=error instanceof Error?error.message:String(error);
        source.frames=[];
        delete source.textPath;
        progress(`${source.name}：${source.detail}`);
      }
      await writeFile(path.join(folder,'source.json'),JSON.stringify(source,null,2));
      sources.push(source);
    }
    return sources;
  };
}
