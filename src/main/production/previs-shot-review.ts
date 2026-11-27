import {reviewFrameCameraConstraints,type FrameCameraShot} from '../../shared/frame-camera-constraints';
import type {PrevisCameraShot} from '../../shared/previs-render-types';

type SceneShot=Pick<PrevisCameraShot,'id'|'startFrame'|'endFrame'|'qaFrames'>;
type Sample={shot?:string;frame?:number;pairedImage?:number};
export interface PrevisShotObservation {
  shotId:string;
  frames:number[];
  action:'visible'|'unclear';
  specialCamera:'visible'|'unclear'|'not_requested';
  observation:string;
}

export const previsShotReviewSchema={
  type:'array',maxItems:60,
  items:{
    type:'object',additionalProperties:false,required:['shotId','frames','action','specialCamera','observation'],
    properties:{
      shotId:{type:'string',minLength:1},frames:{type:'array',items:{type:'integer',minimum:1}},
      action:{type:'string',enum:['visible','unclear']},specialCamera:{type:'string',enum:['visible','unclear','not_requested']},
      observation:{type:'string',minLength:1,description:'写出对应完整图中可见的物体、动作或遮挡。确认随载体运动时引用至少两个不同帧，描述载体和背景的相对变化。'},
    },
  },
};

// Old or hand-edited model responses can contain conflicting rows for a cut.
// In that case neither row is evidence for it.
function uniqueByShot<T>(rows:readonly T[],id:(row:T)=>unknown) {
  const result=new Map<string,T|undefined>();
  for(const row of rows){
    const key=id(row);
    if(typeof key==='string'&&key)result.set(key,result.has(key)?undefined:row);
  }
  return result;
}

function isRecord(value:unknown):value is Record<string,unknown> {
  return value!==null&&typeof value==='object'&&!Array.isArray(value);
}
function hasObservation(value:unknown):value is string {
  if(typeof value!=='string')return false;
  const words=value.normalize('NFKC').trim().replace(/[\p{P}\p{S}\s]+/gu,'');
  return /[\p{L}]/u.test(words)&&!/^(?:可见|清楚|清晰|成立|达标|通过|正确|符合要求|动作可见|关系可见|无|不详|无说明|ok|na|visible|unclear|confirmed|notrequested)+$/iu.test(words);
}

/** Evidence frames are the full images submitted to this model call, not the original render's entire sampling schedule. */
export function assessPrevisShots(plannedShots:readonly FrameCameraShot[],sceneShots:readonly SceneShot[],samples:readonly Sample[],raw:unknown){
  const plans=uniqueByShot(plannedShots,shot=>shot.id);
  const reviews=uniqueByShot(Array.isArray(raw)?raw.filter(isRecord):[],row=>row.shotId);
  const shots:PrevisShotObservation[]=sceneShots.map(shot=>{
    const plan=plans.get(shot.id);
    const special=!!plan&&reviewFrameCameraConstraints([plan]).specialShotCount===1;
    const result:PrevisShotObservation={shotId:shot.id,frames:[],action:'unclear',specialCamera:special?'unclear':'not_requested',observation:''};
    const row=reviews.get(shot.id);
    if(!plan||!row||!hasObservation(row.observation)||!Array.isArray(row.frames)||!row.frames.length)return result;
    const available=new Set(samples.filter(s=>s.pairedImage===undefined&&s.shot===shot.id&&s.frame!==undefined&&
      s.frame>=shot.startFrame&&s.frame<=shot.endFrame).map(s=>s.frame));
    const frames:unknown[]=row.frames;
    if(new Set(frames).size!==frames.length||!frames.every((f):f is number=>typeof f==='number'&&Number.isInteger(f)&&available.has(f)))return result;
    if(row.action!=='visible'&&row.action!=='unclear')return result;
    if(row.specialCamera!=='visible'&&row.specialCamera!=='unclear'&&row.specialCamera!=='not_requested')return result;
    result.frames=frames.slice().sort((a,b)=>a-b);
    result.observation=row.observation.trim();
    // An unmarked legacy cut can retain a still observation, but motion needs a comparison.
    const coversAction=shot.qaFrames?Object.values(shot.qaFrames).every(f=>frames.includes(f)):frames.length>=2;
    if(row.action==='visible'&&coversAction)result.action='visible';
    const attached=isRecord(plan.special_camera)&&plan.special_camera.kind==='attached';
    if(special&&row.specialCamera==='visible'&&(!attached||frames.length>=2))result.specialCamera='visible';
    return result;
  });
  return {shotCount:shots.length,plannedSpecialShotCount:shots.filter(s=>s.specialCamera!=='not_requested').length,
    confirmedSpecialShotCount:shots.filter(s=>s.specialCamera==='visible').length,shots};
}
