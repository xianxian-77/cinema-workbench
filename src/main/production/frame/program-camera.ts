import {frameCameraRepairFeedback,requiredFrameSpecialShotCount,reviewFrameCameraConstraints,type FrameCameraConstraints,type FrameCameraShot} from '../../../shared/frame-camera-constraints';
import type {FrameVideoProgram,FrameVideoSegment} from '../../../shared/frame-types';
import {structuredVideoPromptShots} from '../../../shared/video-prompt-timing';
import {promptHash} from '../prompt-compilation';

const shotTime = /^镜\d+[｜|]\s*(\d+(?:\.\d+)?)\s*[–—-]\s*(\d+(?:\.\d+)?)秒[｜|]/u;
const cameraLine = /^画面呈现[：:]/u;
function cameraTextSignature(prompt:string) {
  const structured=structuredVideoPromptShots(prompt);
  if(structured.length)return promptHash(JSON.stringify(structured.map(match=>[match.groups!.camera,match.groups!.duration])));
  return promptHash(prompt.split(/\r?\n/u).map(line=>line.trim()).filter(line=>shotTime.test(line)||cameraLine.test(line)).join('\n'));
}

/** Factual shot boundaries also exist in direct prompts written before structured camera evidence was saved. */
function compiledDirectShots(segment:FrameVideoSegment):FrameCameraShot[]|undefined {
  const structured=structuredVideoPromptShots(segment.prompt);
  if(structured.length){
    const shots=structured.map(match=>({duration_sec:Number(match.groups!.duration),camera:match.groups!.camera.trim()}));
    return coversSegment(shots,segment.duration)?shots:undefined;
  }
  const shots:FrameCameraShot[]=[];
  let cursor=0;
  for(const raw of segment.prompt.split(/\r?\n/u)) {
    const line=raw.trim(), time=shotTime.exec(line);
    if(time){
      const start=Number(time[1]), end=Number(time[2]);
      if(Math.abs(start-cursor)>1e-6 || end<=start)return;
      cursor=end;
      shots.push({duration_sec:Math.round((end-start)*1e6)/1e6});
    }else if(cameraLine.test(line)&&shots.length){
      shots[shots.length-1].camera=line;
    }
  }
  return shots.length&&Math.abs(cursor-segment.duration)<=1e-6?shots:undefined;
}

function coversSegment(shots:unknown,duration:number):shots is FrameCameraShot[] {
  return Array.isArray(shots)&&shots.length>0&&shots.every(shot=>Number.isFinite(shot?.duration_sec)&&shot.duration_sec>0)
    && Math.abs(shots.reduce((sum,shot)=>sum+shot.duration_sec,0)-duration)<=1e-6;
}

function recordedSegmentShots(segment:FrameVideoSegment):FrameCameraShot[]|undefined {
  const record=segment.textReview;
  if(segment.route==='previs'){
    if(!segment.previs||record?.previsCameraTask!==segment.previs.taskId||segment.previs.promptHash!==promptHash(segment.prompt))return;
    return coversSegment(record.previsCameraShots,segment.duration)?record.previsCameraShots:undefined;
  }
  const original=record?.cameraShots;
  if(record?.cameraSignature===cameraTextSignature(segment.prompt)&&coversSegment(original,segment.duration))return original;
}

function hasCameraDescription({camera}:FrameCameraShot):boolean {
  if(typeof camera==='string')return !!camera.trim();
  return !!camera&&typeof camera==='object'&&Object.values(camera).some(value=>typeof value==='string'&&value.trim());
}

/** Reuse after a settings change requires bound shot records even when clearing limits. */
export function recordedProgramCameraMatches(program:FrameVideoProgram,settings:FrameCameraConstraints):boolean {
  if(!program.segments.length)return false;
  const timeline:FrameCameraShot[]=[];
  for(const segment of program.segments){
    const shots=recordedSegmentShots(segment);
    if(!shots||!shots.every(hasCameraDescription))return false;
    timeline.push(...shots);
  }
  return !reviewFrameCameraConstraints(timeline,settings).issues.length;
}

function activeSegmentShots(segment:FrameVideoSegment):FrameCameraShot[]|undefined {
  const recorded=recordedSegmentShots(segment);
  if(recorded||segment.route==='previs')return recorded;
  const original=segment.textReview?.cameraShots;
  const edited=compiledDirectShots(segment);
  if(!edited||!coversSegment(original,segment.duration)||edited.length!==original.length)return edited;
  // A manual edit to one cut need not discard verified camera quotes still visible in other cuts.
  return edited.map((shot,index)=>({...shot,special_camera:original[index].special_camera}));
}

function hasLimits(settings:FrameCameraConstraints) {
  return settings.maxShotSeconds!==undefined || (settings.minSpecialShotPercent??0)>0;
}

export function programCameraBudget(program:FrameVideoProgram,segmentId:string,settings:FrameCameraConstraints,pending?:ReadonlySet<string>) {
  if(!hasLimits(settings))return {};
  const rest=program.segments.filter(row=>row.id!==segmentId);
  const finished=rest.map(row=>pending?.has(row.id)?undefined:activeSegmentShots(row));
  const {shotCount,specialShotCount}=reviewFrameCameraConstraints(finished.flatMap(shots=>shots??[]));
  return {camera_budget:{other_shot_count:shotCount,other_special_shot_count:specialShotCount,remaining_other_segments:finished.filter(shots=>!shots).length,scope:'全片总镜数，包括本段和其他已定稿片段'}};
}

/** Give a resumed model only the previous cut findings, using the quota for the whole final timeline. */
export function previsCameraRetryFeedback(program:FrameVideoProgram,segmentId:string,shots:FrameCameraShot[],settings:FrameCameraConstraints):string {
  const budget=programCameraBudget(program,segmentId,settings).camera_budget;
  if(!budget||!shots.length)return '';
  const local=reviewFrameCameraConstraints(shots,{maxShotSeconds:settings.maxShotSeconds});
  const feedback=[...local.issues];
  const segment=program.segments.find(row=>row.id===segmentId);
  if(segment&&!coversSegment(shots,segment.duration))feedback.push(`逐镜时长须覆盖本段 ${segment.duration} 秒。`);
  if(settings.minSpecialShotPercent&&budget.remaining_other_segments===0){
    const total=budget.other_shot_count+shots.length;
    const quota=requiredFrameSpecialShotCount(total,settings.minSpecialShotPercent);
    const needed=Math.max(0,quota-budget.other_special_shot_count);
    feedback.push(`其他已采用片段有 ${budget.other_special_shot_count}/${budget.other_shot_count} 镜符合特殊机位。若保留本段 ${shots.length} 镜，全片 ${total} 镜需至少 ${quota} 镜；本段至少需要 ${needed} 镜，上一版有 ${local.specialShotCount} 镜。`);
    if(needed>shots.length)feedback.push('当前镜数不足以补齐全片缺口。按本段剧情调整切点并重算全片占比；本段无法承担时，应复核其他片段的摄影安排。');
    feedback.push(frameCameraRepairFeedback(shots,settings,needed));
  }
  return feedback.filter(Boolean).join('\n').slice(0,1800);
}

/** Individual cut length is always local. Percentage is evaluated once the other final timelines are available. */
export function checkSegmentCamera(program:FrameVideoProgram,segmentId:string,shots:FrameCameraShot[],settings:FrameCameraConstraints,pending?:ReadonlySet<string>) {
  if(!hasLimits(settings))return;
  const siblings=program.segments.filter(row=>row.id!==segmentId).map(row=>pending?.has(row.id)?undefined:activeSegmentShots(row));
  const ready=siblings.every(group=>group!==undefined);
  const included=ready?[...siblings.flatMap(group=>group??[]),...shots]:shots;
  const {issues}=reviewFrameCameraConstraints(included,ready?settings:{maxShotSeconds:settings.maxShotSeconds});
  if(!coversSegment(shots,program.segments.find(row=>row.id===segmentId)?.duration??NaN))throw new Error('当前片段缺少覆盖本段时长的逐镜摄影计划');
  if(issues.length)throw new Error(issues.join('。'));
}
