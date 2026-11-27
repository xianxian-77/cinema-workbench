import Ajv from 'ajv/dist/2020';
import {ensure} from '../../core/files';
import type {PrevisCameraShot,PrevisMotionBeat,PrevisObject,PrevisScene,PrevisTransformKey,PrevisVector} from '../../../shared/previs-render-types';
import {checkMotionSources,checkPrevisBeatRanges,type MotionFinding} from '../previs-motion';
import {previsSceneSchema,validatePrevisScene} from '../previs-renderer';

const cameraProps=previsSceneSchema.properties.shots.items.properties;
const proxyProps=previsSceneSchema.properties.objects.items.properties;
const edit={type:'object',additionalProperties:false,required:['shotId','startFrame','objectId','keys'],properties:{
  shotId:cameraProps.id,startFrame:cameraProps.startFrame,objectId:proxyProps.id,
  keys:{...proxyProps.keys,minItems:0},colorKeys:proxyProps.colorKeys}};
export const motionRepairSchema={type:'object',additionalProperties:false,required:['edits','cameras'],properties:{
  holds:{type:'array',maxItems:60,items:{type:'object',additionalProperties:false,required:['shotId','firstFrame','lastFrame','reason'],properties:{
    shotId:cameraProps.id,firstFrame:cameraProps.startFrame,lastFrame:cameraProps.endFrame,reason:{type:'string',minLength:1,maxLength:500}}}},
  edits:{type:'array',maxItems:240,items:edit},cameras:{type:'array',maxItems:60,items:{
    type:'object',additionalProperties:false,required:['shotId','keys'],properties:{shotId:cameraProps.id,keys:cameraProps.keys}}}}};

type Patch={edits:{shotId:string;startFrame:number;objectId:string;keys:PrevisTransformKey[];colorKeys?:PrevisObject['colorKeys']}[];cameras:{shotId:string;keys:PrevisCameraShot['keys']}[];
  holds?:Array<{shotId:string;firstFrame:number;lastFrame:number;reason:string}>};
const valid=new Ajv({strict:false}).compile<Patch>(motionRepairSchema);

function poseAt(keys:PrevisTransformKey[],frame:number):PrevisTransformKey{
  const i=keys.findIndex(key=>key.frame>=frame),right=i<0?keys[keys.length-1]:keys[i];
  const left=i<=0?right:keys[i-1];
  const t=left===right?0:(frame-left.frame)/(right.frame-left.frame);
  const vector=(field:'position'|'rotation'|'scale')=>left[field].map((x,i)=>x+(right[field][i]-x)*t) as PrevisVector;
  return {frame,position:vector('position'),rotation:vector('rotation'),scale:vector('scale')};
}

function colorAt(obj:PrevisObject,frame:number):PrevisVector{
  const keys=obj.colorKeys;if(!keys?.length)return obj.color;
  const right=keys.findIndex(k=>k.frame>=frame);
  if(right===-1)return keys[keys.length-1].color;
  if(right===0)return keys[0].color;
  const a=keys[right-1],b=keys[right],t=(frame-a.frame)/(b.frame-a.frame);
  return a.color.map((v,i)=>v+(b.color[i]-v)*t) as PrevisVector;
}

/** Keep original endpoint poses and all neighbouring shots' interpolated frames intact. */
export function applyPrevisMotionRepair(baseline:PrevisScene,findings:MotionFinding[],patch:unknown,cameraOnly?:string,cuts:StoryCut[]=[],source?:string):PrevisScene{
  ensure(valid(patch),'白模表演校正没有返回有效的关键帧');
  const scene=structuredClone(baseline),shots=new Set(findings.map(f=>f.shotId));
  ensure(!cameraOnly||(shots.size===1&&shots.has(cameraOnly)&&!patch.edits.length&&!patch.holds?.length),'单镜摄影修改不能改动代理表演或其他镜头');
  const touched=new Set<string>(),seen=new Set<string>();
  for(const h of patch.holds||[]){
    const finding=findings.find(f=>f.allowHold&&f.shotId===h.shotId&&f.firstFrame===h.firstFrame&&f.lastFrame===h.lastFrame);
    ensure(finding,'仅可标注已有画面和代理都测到起落的中间停留，保留开始和结束动作');
    const shot=scene.shots.find(s=>s.id===h.shotId)!,beats=shot.motionBeats!;
    const i=beats.findIndex(b=>b.startFrame===finding.beat.startFrame&&b.endFrame===finding.beat.endFrame);
    ensure(i>=0,'停留区间重复');const original=beats[i];
    const hold:PrevisMotionBeat={mode:'hold',startFrame:h.firstFrame,endFrame:h.lastFrame,objectIds:[],reason:h.reason};
    checkMotionSources({...scene,shots:[{...shot,motionBeats:[hold]}]},cuts,source);
    beats.splice(i,1,{...original,endFrame:h.firstFrame-1},hold,{...original,startFrame:h.lastFrame+1});
    touched.add(h.shotId+':'+original.startFrame);
  }
  for(const edit of patch.edits){
    const matching=findings.filter(f=>f.shotId===edit.shotId&&f.beat.mode==='action'&&f.beat.startFrame===edit.startFrame);
    const finding=matching[0];
    ensure(finding,'白模表演校正只能修改报告中对应的动作节拍');
    const beat=finding.beat,obj=scene.objects.find(o=>o.id===edit.objectId);
    ensure(obj,'白模表演校正返回了不存在的代理');
    const failedTargets=matching.filter(f=>f.cause==='stationary-proxy'&&f.objectId).map(f=>f.objectId!);
    const allowed=failedTargets.length?failedTargets:beat.objectIds;
    let relative:typeof obj|undefined=obj;
    while(relative&&!allowed.includes(relative.id))relative=scene.objects.find(o=>o.id===relative!.parentId);
    ensure(relative,'白模表演校正试图修改无关代理');
    const keyId=edit.shotId+':'+edit.startFrame+':'+obj.id;
    ensure(!seen.has(keyId),'白模表演校正重复修改同一轨道');seen.add(keyId);
    const {startFrame:first,endFrame:last}=beat;
    ensure(edit.keys.length||edit.colorKeys?.length,'动作校正没有关键帧');
    if(edit.keys.length){
      ensure(edit.keys.every(k=>k.frame>=first&&k.frame<=last)&&edit.keys.some(k=>k.frame>first&&k.frame<last),
        '动作校正须在对应节拍内提供中间姿态');
      const startPose=poseAt(obj.keys,first),endPose=poseAt(obj.keys,last);
      const interior=edit.keys.filter(k=>k.frame>first&&k.frame<last);
      ensure(interior.some(k=>{const original=poseAt(obj.keys,k.frame);return (['position','rotation','scale'] as const).some(field=>
        k[field].some((x,i)=>Math.abs(x-original[field][i])>1e-8));}),
        '动作校正没有改变节拍内的表演');
      obj.keys=[...obj.keys.filter(k=>k.frame<first),startPose,...interior,endPose,...obj.keys.filter(k=>k.frame>last)];
    }
    if(edit.colorKeys){
      const keys=obj.colorKeys??[{frame:1,color:obj.color}],incoming=edit.colorKeys;
      ensure(incoming.every(k=>k.frame>=first&&k.frame<=last),'状态变化只能发生在当前节拍');
      const interior=incoming.filter(k=>k.frame>first&&k.frame<last);
      ensure(interior.some(k=>k.color.some((v,i)=>Math.abs(v-colorAt(obj,k.frame)[i])>1e-8)),'状态校正没有改变节拍内的可见颜色');
      obj.colorKeys=[...keys.filter(k=>k.frame<first),{frame:first,color:colorAt(obj,first)},...interior,
        {frame:last,color:colorAt(obj,last)},...keys.filter(k=>k.frame>last)];
    }
    touched.add(edit.shotId+':'+first+':'+relative.id);
  }
  for(const camera of patch.cameras){
    const shot=scene.shots.find(s=>s.id===camera.shotId);
    ensure(shot&&shots.has(shot.id)&&!seen.has(shot.id)&&JSON.stringify(camera.keys)!==JSON.stringify(shot.keys),'白模校正仅可调整有停滞证据的相机');
    seen.add(shot.id);shot.keys=camera.keys;
  }
  for(const f of findings){
    const marker=f.shotId+':'+f.beat.startFrame;
    if(touched.has(marker)|| (f.objectId?touched.has(marker+':'+f.objectId):[...touched].some(k=>k.startsWith(marker+':'))))continue;
    ensure(seen.has(f.shotId),'白模校正遗漏停滞节拍');
    if(f.cause==='stationary-proxy'){
      // Reframing may reveal an existing hidden action; it cannot make a static
      // track perform. Consider child and ancestor tracks as well as the named proxy.
      const ids=new Set(f.objectId?[f.objectId]:f.beat.objectIds);
      for(let pass=0;pass<scene.objects.length;pass++){
        const size=ids.size;
        for(const o of scene.objects)if(o.parentId&&ids.has(o.parentId))ids.add(o.id);
        if(size===ids.size)break;
      }
      for(const id of [...ids]){let obj=scene.objects.find(o=>o.id===id);while(obj?.parentId){ids.add(obj.parentId);obj=scene.objects.find(o=>o.id===obj!.parentId);}}
      const hasMotion=scene.objects.filter(o=>ids.has(o.id)).some(o=>{
        const first=poseAt(o.keys,f.firstFrame);
        const color=colorAt(o,f.firstFrame);
        if([...(o.colorKeys||[]).filter(k=>k.frame>f.firstFrame&&k.frame<f.lastFrame),
          {color:colorAt(o,f.lastFrame)}].some(k=>k.color.some((v,i)=>Math.abs(v-color[i])>1e-8)))return true;
        return [...o.keys.filter(k=>k.frame>f.firstFrame&&k.frame<f.lastFrame),poseAt(o.keys,f.lastFrame)].some(k=>
          (['position','rotation','scale'] as const).some(field=>k[field].some((v,i)=>Math.abs(v-first[field][i])>1e-8)));
      });
      ensure(hasMotion,'停滞区间内指定代理的轨迹没有变化；只调相机无法修复。请修该代理的实际动作，或在 allowHold=true 时按原文划出实测中间停留。');
    }
  }
  return validatePrevisScene(scene);
}

type StoryCut={id:string;action:string;cut_reason:string;camera:string};
type ReviewBeats=(prompt:string,schema:unknown,images:string[],stage:string)=>Promise<string>;
const beatsSchema=cameraProps.motionBeats;
const validBeats=new Ajv({strict:false}).compile<PrevisMotionBeat[]>(beatsSchema);

/** For format or motive errors, correct only the shot's beat declaration, preserving the scene. */
export async function validatePlannedMotion(raw:unknown,spec:{duration:number;fps:number;width:number;height:number},
  cuts:StoryCut[],source:string|undefined,ask:ReviewBeats){
  const value=raw as PrevisScene|null;
  if(!value||!Array.isArray(value.shots)||value.shots.some(s=>!s||typeof s!=='object'))return validatePrevisScene(raw,spec);
  const scene=validatePrevisScene({...value,shots:value.shots.map(({motionBeats:_,...rest})=>rest)},spec);
  const ids=new Set(scene.objects.map(o=>o.id));
  const issues:Array<{shotId:string;error:string}>=[];
  for(const [i,shot] of scene.shots.entries()){
    const beats=value.shots[i].motionBeats;
    try{
      ensure(validBeats(beats),shot.id+' 缺少有效动作节拍');
      shot.motionBeats=beats;checkPrevisBeatRanges(shot,ids);
      checkMotionSources({...scene,shots:[shot]},cuts,source);
    }catch(error){issues.push({shotId:shot.id,error:error instanceof Error?error.message:String(error)});}
  }
  if(issues.length){
    const required=new Set(issues.map(i=>i.shotId));
    const schema={type:'object',additionalProperties:false,required:['shots'],properties:{shots:{type:'array',minItems:required.size,maxItems:required.size,items:{
      type:'object',additionalProperties:false,required:['id','motionBeats'],properties:{id:{enum:[...required]},motionBeats:beatsSchema}}}}};
    const shots=value.shots.filter(s=>required.has(s.id));
    const prompt=`仅修正列出的镜头 motionBeats，使其连续覆盖本镜。区分动作、摄影揭示和剧情停顿；hold 的 reason 须逐字引述对应剪辑或当前原文中的停顿依据。保持已锁定事件、切点、代理、相机与轨迹。返回修正的镜号与节拍。\n错误：${JSON.stringify(issues)}\n镜头：${JSON.stringify(shots)}\n剪辑：${JSON.stringify(cuts.filter(c=>required.has(c.id)))}\n本段原文：${source||''}\n代理：${JSON.stringify(scene.objects.map(o=>({id:o.id,name:o.name,parent:o.parentId})))}`;
    const reply=JSON.parse(await ask(prompt,schema,[],'白模动作节拍校正'));
    const valid=new Ajv({strict:false}).compile<{shots:Array<{id:string;motionBeats:PrevisMotionBeat[]}>}>(schema);
    ensure(valid(reply),'白模动作节拍校正响应无效');
    for(const corrected of reply.shots){
      ensure(required.delete(corrected.id),'白模动作节拍校正镜号重复');
      scene.shots.find(shot=>shot.id===corrected.id)!.motionBeats=corrected.motionBeats;
    }
  }
  checkMotionSources(scene,cuts,source);
  return validatePrevisScene(scene,spec);
}
