import {copyFile, mkdtemp, rm, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Ajv from 'ajv';
import type {PrevisCameraShot} from '../../shared/previs-render-types';
import {previsCameraSamples,previsEvidenceByteLimit} from './previs-camera-samples';

export type BlindAsk = (prompt:string, schema:unknown, images:string[], phase:'observe'|'compare', cwd:string) => Promise<string>;
export type ShotIntent = {id:string; intent:string};
type Shot = Pick<PrevisCameraShot,'id'|'startFrame'|'endFrame'|'qaFrames'>;
type Evidence = {take:number; frames:number[]; observation:string; ambiguity:string};
type Framing = 'occluded'|'contact_unclear'|'other'|'none';
type Verdict = {take:number; readable:boolean; reason:string; framing:Framing};
export type BlindResult = {id:string; intent:string; frames:number[]; observation:string; ambiguity:string; readable:boolean; reason:string; framing?:Framing};

const take={type:'integer',minimum:1};
const text={type:'string',minLength:1,maxLength:1600};
function responseSchema(properties:Record<string,unknown>){
  return {type:'object',additionalProperties:false,required:['shots'],properties:{
    shots:{type:'array',minItems:1,items:{type:'object',additionalProperties:false,required:Object.keys(properties),properties}},
  }};
}
const observationSchema=responseSchema({take,frames:{type:'array',items:{type:'integer',minimum:1},minItems:1,uniqueItems:true},observation:text,ambiguity:{type:'string',maxLength:1000}});
const verdictSchema=responseSchema({take,readable:{type:'boolean'},reason:text,framing:{enum:['occluded','contact_unclear','other','none']}});
const ajv=new Ajv({strict:false});
const validObservations=ajv.compile<{shots:Evidence[]}>(observationSchema);
const validVerdicts=ajv.compile<{shots:Verdict[]}>(verdictSchema);

function ordered<T extends {take:number}>(rows:T[],count:number){
  const sorted=[...rows].sort((a,b)=>a.take-b.take);
  if(sorted.length!==count||sorted.some((row,index)=>row.take!==index+1))
    throw new Error('白模盲审返回的镜号缺失、重复或不属于本批采样');
  return sorted;
}

export function keyShotIntents(
  shots:PrevisCameraShot[], cuts:readonly {id:string;action:string;audience_cue?:string|null}[]=[],
  planned:readonly {id:string;primary_action?:string;narrative_purpose?:string;actor_states?:unknown[]}[]=[],
):ShotIntent[]{
  return shots.flatMap(shot=>{
    const cut=cuts.find(row=>row.id===shot.id),plan=planned.find(row=>row.id===shot.id);
    // Prior scene contracts have no explicit cue. Use evidence of a relationship between subjects.
    const relationship=shot.motionBeats?.some(beat=>beat.mode==='action'&&new Set(beat.objectIds).size>1)
      || new Set(shot.actionSightTargets?.map(target=>target.objectId)).size>1
      || (!!shot.qaFrames&&(plan?.actor_states?.length??0)>1);
    const intent=cut?.audience_cue!==undefined?cut.audience_cue?.trim():relationship&&(cut?.action||plan?.primary_action||shot.description);
    return intent?[{id:shot.id,intent}]:[];
  });
}

const observeInstructions='你只收到按时间顺序排列的白模实拍画格。独立描述眼睛实际看到的变化。用外形、位置、运动方向等可辨特征指代主体；说明前后相对位置、哪里接触、有没有遮挡或可见结果。看不清则记入 ambiguity，只有能观察到的事实才写入 observation；不要猜剧情、物种或道具名称。每镜单独回答，frames 填实际用于比较的所有附件编号，覆盖动作发起、变化和结果；不要引用没有图像证据的时相。无需查阅任何文件或外部资料。';
const compareInstructions='根据独立观众的观察与该镜应传达的可见变化逐镜比对。判断前因、双方关系、结果中该镜要求观众看清的部分是否真的可辨；单有空间接近、两个轮廓或后续结果不能证明中间动作。允许观众以形状或方位指认白模，不要求认识角色或使用原措辞。若原意是悬念、遮挡、静候或反应，只核对当时应向观众揭示的部分。不得从预期、其他镜头或缺失画面补证。从 observation 及 ambiguity 引用具体理由；证据不足时 readable=false。';

export async function reviewPrevisKeyShots(input:{shots:readonly Shot[];previewPaths:readonly string[];intents:readonly ShotIntent[];ask:BlindAsk}):Promise<BlindResult[]>{
  const {shots,previewPaths,intents,ask}=input;
  if(!intents.length)return [];
  if(new Set(intents.map(row=>row.id)).size!==intents.length)throw new Error('白模盲审镜号重复');
  const samples=previsCameraSamples(shots,previewPaths,0);
  const groups=await Promise.all(intents.map(async intent=>{
    const shot=shots.find(s=>s.id===intent.id);
    if(!shot||!intent.intent.trim())throw new Error('白模盲审核对目标不存在');
    const phaseFrames=shot.qaFrames?Object.values(shot.qaFrames):[];
    const available=samples.flatMap((s,i)=>s.shot===intent.id&&s.frame!==undefined?[{frame:s.frame,file:previewPaths[i]}]:[])
      .sort((a,b)=>a.frame-b.frame);
    if(phaseFrames.some(f=>!available.some(sample=>sample.frame===f))||available.length<Math.min(2,shot.endFrame-shot.startFrame+1))
      throw new Error('关键镜头缺少可对照的真实采样：'+intent.id);
    const priorities=new Set([...phaseFrames,available[0].frame,available[available.length-1].frame]);
    if(!phaseFrames.length)for(const portion of [.25,.5,.75])priorities.add(available[Math.round((available.length-1)*portion)].frame);
    const selected=available.filter(s=>priorities.has(s.frame)||available.length<=6);
    const sizes=await Promise.all(selected.map(s=>stat(s.file)));
    const bytes=sizes.reduce((sum,s)=>sum+s.size,0);
    if(sizes.some(s=>!s.isFile()||!s.size)||bytes>=previsEvidenceByteLimit)throw new Error('关键镜头的真实采样无法完整提交：'+intent.id);
    return {intent,selected,bytes,phaseFrames};
  }));
  const batches:(typeof groups)[]=[];
  let current:typeof groups=[],bytes=0,images=0;
  for(const group of groups){
    if(current.length&&(bytes+group.bytes>=previsEvidenceByteLimit||images+group.selected.length>18)){
      batches.push(current);current=[];bytes=0;images=0;
    }
    current.push(group);bytes+=group.bytes;images+=group.selected.length;
  }
  if(current.length)batches.push(current);
  const result:BlindResult[]=[];
  for(const batch of batches){
    const obsDir=await mkdtemp(path.join(os.tmpdir(),'previs-observe-'));
    let evidence:Evidence[];
    const images:string[]=[], manifest:{take:number;images:number[]}[]=[];
    try{
      for(const [index,group] of batch.entries()){
        const numbers:number[]=[];
        for(const sample of group.selected){
          const n=images.length+1, file=path.join(obsDir,'image-'+n+'.png');
          await copyFile(sample.file,file);images.push(file);numbers.push(n);
        }
        manifest.push({take:index+1,images:numbers});
      }
      const reply:unknown=JSON.parse(await ask(observeInstructions+'\n附件顺序：'+JSON.stringify(manifest),observationSchema,images,'observe',obsDir));
      if(!validObservations(reply))throw new Error('关键镜头盲看未返回完整画面观察');
      evidence=ordered(reply.shots,batch.length);
      for(const [i,obs] of evidence.entries()){
        if(obs.frames.some(f=>!manifest[i].images.includes(f))||!obs.observation.trim())throw new Error('盲看证据引用了未提供的画面');
      }
    }finally{await rm(obsDir,{recursive:true,force:true});}
    const cmpDir=await mkdtemp(path.join(os.tmpdir(),'previs-compare-'));
    try{
      const rows=evidence.map((obs,i)=>({...obs,intent:batch[i].intent.intent}));
      const reply:unknown=JSON.parse(await ask(compareInstructions+'\nframing 取自观察中明示的问题：遮挡、遮盖或画外导致关键关系不可见写 occluded；双方动作可见但受力点、接触面或前后对应难辨写 contact_unclear；其他未读清写 other，已读清写 none。只记录实际画面证据。\n'+JSON.stringify(rows),verdictSchema,[],'compare',cmpDir));
      if(!validVerdicts(reply))throw new Error('关键镜头意图比对未返回可核对结果');
      const verdicts=ordered(reply.shots,batch.length);
      for(const [i,obs] of evidence.entries()){
        const group=batch[i];
        const frames=obs.frames.map(n=>group.selected[manifest[i].images.indexOf(n)].frame).sort((a,b)=>a-b);
        const sufficient=frames.length>=Math.min(2,group.selected.length)&&group.phaseFrames.every(f=>frames.includes(f));
        result.push({...group.intent,frames,observation:obs.observation,ambiguity:obs.ambiguity,
          readable:verdicts[i].readable&&sufficient,reason:sufficient?verdicts[i].reason:'缺少起势、关键变化或结果的画面证据',
          framing:sufficient?verdicts[i].framing:'other'});
      }
    }finally{await rm(cmpDir,{recursive:true,force:true});}
  }
  return result;
}
