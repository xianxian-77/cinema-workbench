import Ajv from 'ajv';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {previsEvidenceByteLimit} from '../previs-camera-samples';
import {previsSceneSchema,validatePrevisScene} from '../previs-renderer';
import type {BlindResult} from '../previs-blind-review';
import {previsSceneForEvidence} from '../previs-camera-samples';
import type {PrevisScene} from '../../../shared/previs-render-types';

type KeyEdit=Pick<PrevisScene['shots'][number],'id'|'keys'|'lens'>;

async function propose(scene:PrevisScene, missed:BlindResult[], images:string[],
  ask:(prompt:string,schema:unknown,images:string[])=>Promise<string>,staged:boolean){
  const ids=new Set(missed.map(row=>row.id));
  const {keys,lens}=previsSceneSchema.properties.shots.items.properties;
  const schema={type:'object',additionalProperties:false,required:['shots','stagingShotIds','reason'],properties:{
    stagingShotIds:{type:'array',items:{enum:[...ids]},uniqueItems:true,maxItems:ids.size},
    reason:{type:'string',minLength:1},shots:{type:'array',maxItems:ids.size,items:{type:'object',additionalProperties:false,
      required:['id','keys','lens'],properties:{id:{enum:[...ids]},keys,lens}}},
  }};
  const sampled=previsSceneForEvidence(scene,missed.flatMap(row=>row.frames));
  // A replacement camera track needs every original key of the camera it can edit.
  sampled.shots=sampled.shots.map((shot,i)=>ids.has(shot.id)?scene.shots[i]:shot);
  const prompt='如下实帧的叙事变化经独立观众核对没有读清。按镜号诊断。已有动作可用取景、朝向或焦距显现时，在 shots 中调整本镜摄影，保留摄影约束与剧情交代顺序。需要补齐局部轮廓、支撑、接触或表演轨迹才能显现的镜号写入 stagingShotIds，交由局部建模与表演补拍。没有此类问题则填空数组。在 reason 中写明实帧依据。附件按各镜 frames 的顺序。独立观察及核对：'+JSON.stringify(missed)+'\n执行场景（密集轨迹按所附帧取样）：'+JSON.stringify(sampled);
  const request=staged?prompt+'\n这是已有局部造型与表演修订之后的真实画格。只可调整这些镜头的摄影；沿可见的部件检查视线、遮挡、作用点及运动前后关系，尽量让它们在同一画面内可分辨。没有摄影依据时返回空 shots。此次没有后续建模修订，stagingShotIds 留空。':prompt;
  const parsed:unknown=JSON.parse(await ask(request,schema,images));
  const validate=new Ajv({strict:false}).compile<{reason:string;shots:KeyEdit[];stagingShotIds:string[]}>(schema);
  if(!validate(parsed))throw new Error('盲审补拍返回的摄影数据不完整');
  const copy=structuredClone(scene);
  const cameraShotIds:string[]=[];
  for(const edit of parsed.shots){
    const shot=copy.shots.find(item=>item.id===edit.id);
    if(!shot||!ids.delete(edit.id))throw new Error('盲审补拍返回重复或无关镜号');
    if(shot.lens!==edit.lens||JSON.stringify(shot.keys)!==JSON.stringify(edit.keys))cameraShotIds.push(shot.id);
    shot.lens=edit.lens;shot.keys=edit.keys;
  }
  return {scene:cameraShotIds.length?validatePrevisScene(copy):undefined,reason:parsed.reason,stagingShotIds:parsed.stagingShotIds,cameraShotIds};
}

/** Keep the same image order as the reader's evidence and stay within the model input budget. */
export async function proposeBlindRetake(scene:PrevisScene,missed:BlindResult[],previewPaths:string[],
  ask:(prompt:string,schema:unknown,images:string[])=>Promise<string>,staged=false){
  const byFrame=new Map(previewPaths.map(file=>[path.basename(file),file]));
  const batches:Array<{rows:BlindResult[];images:string[]}>=[];
  let rows:BlindResult[]=[], images:string[]=[], bytes=0;
  for(const row of missed){
    const media=row.frames.map(f=>byFrame.get(String(f).padStart(6,'0')+'.png'));
    if(media.some(f=>!f))throw new Error('盲审补拍缺少观察者所见画面');
    const files=media as string[];
    const sizes=await Promise.all(files.map(file=>stat(file)));
    const size=sizes.reduce((sum,file)=>sum+file.size,0);
    if(size>=previsEvidenceByteLimit)throw new Error('单镜补拍证据超出图片输入容量');
    if(rows.length&&(bytes+size>=previsEvidenceByteLimit||images.length+files.length>18)){
      batches.push({rows,images});rows=[];images=[];bytes=0;
    }
    rows.push(row);images.push(...files);bytes+=size;
  }
  if(rows.length)batches.push({rows,images});
  let candidate:PrevisScene|undefined;
  const reasons:string[]=[],stagingShotIds:string[]=[],cameraShotIds:string[]=[];
  for(const batch of batches){
    const patch=await propose(candidate??scene,batch.rows,batch.images,ask,staged);
    if(patch.scene)candidate=patch.scene;
    reasons.push(patch.reason);
    stagingShotIds.push(...patch.stagingShotIds);
    cameraShotIds.push(...patch.cameraShotIds);
  }
  return {scene:candidate,reason:reasons.join('；'),stagingShotIds,cameraShotIds};
}
