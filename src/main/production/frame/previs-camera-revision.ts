import Ajv2020 from 'ajv/dist/2020';
import {ensure} from '../../core/files';
import type {FramePrevisCameraRevision, FramePrevisTask} from '../../../shared/frame-previs';
import type {PrevisCameraShot, PrevisScene} from '../../../shared/previs-render-types';
import {previsSceneSchema,validatePrevisScene,validatePrevisShotTiming} from '../previs-renderer';
import {frameHash} from './hash';

type Json=Record<string,any>;

export function readCameraRevision(input:unknown):FramePrevisCameraRevision|undefined {
  if(input===undefined)return;
  const revision=input as Partial<FramePrevisCameraRevision>|null;
  ensure(revision&&typeof revision.baseTaskId==='string'&&revision.baseTaskId.trim()&&typeof revision.shotId==='string'&&revision.shotId.trim(),'请选择白模版本及要修改的镜头');
  return {baseTaskId:revision.baseTaskId,shotId:revision.shotId};
}

/** Historical render records also contain the actual cut list; do not expose object transforms in UI state. */
export function cameraRevisionShots(scene:unknown,plan:Json|undefined):FramePrevisTask['cameraShots'] {
  const shots=(scene as Partial<PrevisScene>|null)?.shots;
  if(!Array.isArray(shots)||!Array.isArray(plan?.plan?.shots)||!shots.length||shots.length!==plan.plan.shots.length)return;
  if(!shots.every((shot,index)=>shot?.id&&shot.id===plan.plan.shots[index]?.id&&Number.isInteger(shot.startFrame)&&Number.isInteger(shot.endFrame)))return;
  return shots.map(({id,startFrame,endFrame})=>({id,startFrame,endFrame}));
}

interface CameraPatch {
  shot_id:string;
  camera:Json;
  special_camera:Json|null;
  lens:number;
  description:string;
  keys:PrevisCameraShot['keys'];
}

export function cameraPatchSchema(outputSchema:Json,shotId:string) {
  const {lens,keys,description}=previsSceneSchema.properties.shots.items.properties;
  const camera=outputSchema.properties.plan.anyOf[0].properties.shots.items.properties.camera;
  return {type:'object',additionalProperties:false,required:['shot_id','camera','special_camera','lens','description','keys'],
    properties:{shot_id:{const:shotId},camera,special_camera:outputSchema.$defs.special_camera,lens,description,keys}};
}

/** Apply a camera patch to the rendered scene, including any prior geometry or occlusion corrections. */
export function applyCameraRevision(request:Json,baselineScene:unknown,schema:ReturnType<typeof cameraPatchSchema>,raw:string) {
  const validate=new Ajv2020({strict:false,allErrors:true}).compile<CameraPatch>(schema);
  let patch:unknown;
  try {patch=JSON.parse(raw);} catch {throw new Error('摄影机修改返回的 JSON 无法解析，请继续本次任务重试');}
  ensure(validate(patch),'摄影机修改只能包含选定镜头的摄影参数：'+JSON.stringify(validate.errors));
  const plan=structuredClone(request.baseline_plan);
  const scene=validatePrevisScene(baselineScene,{duration:request.context.segments[0].duration,fps:request.context.fps,...request.context.resolution});
  validatePrevisShotTiming(plan.plan.shots,scene);
  const index=scene.shots.findIndex(shot=>shot.id===patch.shot_id);
  ensure(index>=0,'所选镜头不在白模基线中');
  const shot=scene.shots[index],planned=plan.plan.shots[index];
  ensure(shot.lens!==patch.lens||frameHash(shot.keys)!==frameHash(patch.keys),'所选镜头的焦距与相机关键帧均未改变，请核对修改要求');
  Object.assign(shot,{description:patch.description,lens:patch.lens,keys:patch.keys});
  planned.camera=patch.camera;
  if(patch.special_camera!==null||Object.hasOwn(planned,'special_camera'))planned.special_camera=patch.special_camera;
  plan.source=structuredClone(request.context.source);
  return {plan,scene:validatePrevisScene(scene)};
}
