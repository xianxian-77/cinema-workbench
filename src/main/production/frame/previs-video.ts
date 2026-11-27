import {promises as fs} from 'node:fs';
import type {VideoReferenceInput} from '../../../shared/production-types';
import type {FramePrevisBinding} from '../../../shared/frame-previs';
import type {Store} from '../../core/store';
import type {ProductionProject} from '../../../shared/production-types';
import {ensure} from '../../core/files';
import {promptHash,assertPromptFidelity} from '../prompt-compilation';
import {probeMedia} from '../timeline-validation';
import {projectSkillApplicationInstructions} from '../skill-context';
import type {PrevisImageInputs} from '../media-execution-port';
import {videoPromptLineMatches} from '../../../shared/video-prompt-timing';

export function previsVideoInput(binding:FramePrevisBinding):VideoReferenceInput {
  return {path:binding.videoPath,hash:binding.videoHash,duration:binding.duration,fps:binding.fps,
    frameStart:binding.frameStart,frameEnd:binding.frameEnd,purpose:binding.purpose,taskId:binding.taskId,revision:binding.revision};
}
/** The exported clip must actually contain the adopted frame interval; metadata is not a trim operation. */
export interface PrevisVideoRuntime {
  store?:Pick<Store,'get'>;
  options:{ffprobe:string};
  getProject(id:unknown):ProductionProject;
  projectRoot(id:unknown):string;
  resolveAsset(projectId:string,requested:string):Promise<{filename:string;root:string}>;
}

interface PrevisSourceTask {
  projectId: string;
  ruleHash?: string;
  images?: {id:string; revisionId:string; sourceHash:string}[];
}

export async function validatePrevisVideo(runtime:PrevisVideoRuntime,projectId:string,video:VideoReferenceInput,duration:number,signal?:AbortSignal,images?:PrevisImageInputs):Promise<string> {
  signal?.throwIfAborted();
  const sourceTask=runtime.store?.get<PrevisSourceTask>('frame-previs-task',video.taskId);
  if(sourceTask)ensure(sourceTask.projectId===projectId,'白模任务不属于当前分集');
  if(sourceTask?.ruleHash){
    ensure(promptHash(await projectSkillApplicationInstructions(runtime,runtime.getProject(projectId),'video'))===sourceTask.ruleHash,'白模所用项目 Skill 内容已变化，请重新制作并采用');
  }
  if(images&&sourceTask?.images){
    ensure(sourceTask.images.length===images.assetIds.length,'本段正式参考图与白模采用记录不一致，请重新制作并采用');
    for(const [index,reference] of sourceTask.images.entries()){
      signal?.throwIfAborted();
      ensure(reference.id===images.assetIds[index]&&reference.revisionId===images.revisionIds[index]&&images.paths[index],'正式参考图版本与白模采用记录不一致，请重新制作并采用');
      const input=await runtime.resolveAsset(projectId,images.paths[index]);
      ensure(promptHash(await fs.readFile(input.filename,{signal}))===reference.sourceHash,'白模采用后正式参考图内容已变化，请重新制作并采用');
    }
  }
  ensure(video.purpose==='motion-camera'&&Number.isInteger(video.revision)&&video.revision>0,'白模引用版本或用途无效');
  ensure(Number.isInteger(video.frameStart)&&video.frameStart>=0&&Number.isInteger(video.frameEnd)&&video.frameEnd>=video.frameStart&&Number.isFinite(video.fps)&&video.fps>0&&video.fps<=120,'白模帧区间无效');
  ensure(Number.isFinite(video.duration)&&Math.abs(video.duration-duration)<.05&&Math.abs((video.frameEnd-video.frameStart+1)/video.fps-video.duration)<=1/video.fps,'白模时长与本段或导出帧区间不一致，请重新渲染对应片段');
  const source=await runtime.resolveAsset(projectId,video.path),stat=await fs.stat(source.filename);
  ensure(stat.isFile()&&stat.size>16&&stat.size<=500*1024*1024,'白模视频为空或超过500MB');
  ensure(promptHash(await fs.readFile(source.filename))===video.hash,'白模视频内容已变化，请重新检查并采用');
  const metadata=await probeMedia(runtime.options.ffprobe,source.filename,signal);
  const stream=metadata.streams?.find(row=>row.codec_type==='video'),actualDuration=Number(stream?.duration||metadata.format?.duration);
  const [a,b='1']=(stream?.avg_frame_rate||'').split('/'),fps=Number(a)/Number(b);
  ensure(stream&&Number(stream.width)>0&&Number(stream.height)>0&&Number.isFinite(actualDuration)&&Math.abs(actualDuration-video.duration)<=Math.max(.05,1/video.fps)&&Number.isFinite(fps)&&Math.abs(fps-video.fps)<.01,'白模文件实际时长、帧率或画面与采用记录不一致');
  signal?.throwIfAborted();return source.filename;
}
export function validateMotionAliases(prompt:string,imageCount:number,videos:VideoReferenceInput[]):void {
  assertPromptFidelity(prompt,prompt,imageCount,videos.length);
  if(videos.length)ensure(videoPromptLineMatches(prompt,/@视频1(?!\d)/gu,true).length,'白模路线缺少实际视频参考用途，请重新采用白模与匹配提示词');
}
