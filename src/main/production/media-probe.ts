import {promises as fs} from 'node:fs';
import {spawn} from 'node:child_process';

export interface MediaMetadata {
  streams?: Array<{
    codec_type?: string;
    start_time?: string;
    duration?: string;
    width?: number;
    height?: number;
    sample_aspect_ratio?: string;
    display_aspect_ratio?: string;
    avg_frame_rate?: string;
    tags?: {rotate?: string};
    side_data_list?: Array<{rotation?: number}>;
  }>;
  format?: {start_time?: string;duration?: string};
}
export async function probeMedia(ffprobe:string,filename:string,signal?:AbortSignal):Promise<MediaMetadata>{
  signal?.throwIfAborted();
  const stat=await fs.stat(filename);
  if(!stat.isFile()||!stat.size)throw new Error('文件不存在或为空');
  return new Promise((resolve,reject)=>{
    const child=spawn(ffprobe,['-v','error','-show_entries','stream=codec_type,start_time,duration,width,height,sample_aspect_ratio,display_aspect_ratio,avg_frame_rate:stream_tags=rotate:stream_side_data_list:format=start_time,duration','-of','json',filename],{signal,stdio:['ignore','pipe','pipe']});
    let output='',errors='';
    const timer=setTimeout(()=>child.kill('SIGTERM'),15000);
    child.stdout.on('data',value=>{output=(output+String(value)).slice(0,1000000);});
    child.stderr.on('data',value=>{errors=(errors+String(value)).slice(-1000);});
    child.on('error',error=>{clearTimeout(timer);reject(error);});
    child.on('close',code=>{
      clearTimeout(timer);
      if(code!==0){reject(new Error(errors||'无法读取媒体文件'));return;}
      try{resolve(JSON.parse(output));}catch{reject(new Error('媒体检查未返回有效数据'));}
    });
  });
}
