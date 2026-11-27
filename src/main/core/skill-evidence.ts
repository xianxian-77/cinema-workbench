import {skillDocumentSignature} from './skill-rules';
import {readFile,stat} from 'node:fs/promises';
import {confined} from './files';
import sharp from 'sharp';

type Entry=Record<string,unknown>;
const indexes=new Map<string,{signature:string;rows:Array<{frame:Entry;text:string}>}>();
export interface SkillEvidenceSelection {images:string[];ids:string[];context:string;}
async function mapConcurrent<T,R>(items:T[],limit:number,work:(item:T,index:number)=>Promise<R>):Promise<R[]>{
  const results=new Array<R>(items.length);
  let next=0;
  const workers=Array.from({length:Math.min(limit,items.length)},async()=>{
    while(true){
      const index=next++;
      if(index>=items.length)return;
      results[index]=await work(items[index],index);
    }
  });
  await Promise.all(workers);
  return results;
}
const terms=(text:string)=>{
  const tokens=text.toLowerCase().match(/[a-z0-9_-]{2,}|[\u3400-\u9fff]+/g)||[];
  return [...new Set(tokens.flatMap(token=>/^[\u3400-\u9fff]/.test(token)?Array.from({length:Math.max(1,token.length-1)},(_,i)=>token.slice(i,i+2)):[token]))];
};
/** Deterministic, local retrieval. Never execute scripts supplied by a Skill package. */
export async function selectSkillEvidence(root:string,query:string,limit=4):Promise<SkillEvidenceSelection>{
  let frames:Entry[];
  try{const library=JSON.parse(await readFile(await confined(root,'references/library.json'),'utf8'));frames=Array.isArray(library.frames)?library.frames:[];}catch{return {images:[],ids:[],context:'未取得可检索的 Skill 图库；不声称查看了参考画面。'};}
  const signature=JSON.stringify([frames,await skillDocumentSignature(root)]);
  let index=indexes.get(root);if(index?.signature!==signature){
   const rows=await mapConcurrent(frames.slice(0,4096),16,async frame=>{
    let text=JSON.stringify(Object.fromEntries(Object.entries(frame).filter(([key])=>!['image','annotated_image'].includes(key))));
    // Compact retrieval index is separate from the complete rule text supplied to the model.
    for(const key of ['card','composition_card','atmosphere_card','performance_card'])if(typeof frame[key]==='string')try{const file=await confined(root,frame[key] as string);if((await stat(file)).size<=128*1024)text+='\n'+await readFile(file,'utf8');}catch{}
    return {frame,text:text.toLowerCase()};
   });
   index={signature,rows};indexes.set(root,index);while(indexes.size>8)indexes.delete(indexes.keys().next().value!);
  }
  const tokens=terms(query),ranked=index.rows.map(row=>({...row,score:tokens.reduce((n,token)=>n+(row.text.includes(token)?1:0),0)}));
  ranked.sort((a,b)=>b.score-a.score||String(a.frame.id).localeCompare(String(b.frame.id)));
  const images:string[]=[],ids:string[]=[],selected:unknown[]=[];const scenes=new Set<string>(),paths=new Set<string>();
  for(const diverse of [true,false])for(const row of ranked){
    if(images.length>=Math.max(0,Math.min(12,limit)))break;
    const {frame}=row,scene=String(frame.scene||frame.category||frame.id);
    if(typeof frame.id!=='string'||typeof frame.image!=='string'||ids.includes(frame.id)||diverse&&scenes.has(scene))continue;
    try{const file=await confined(root,frame.image);if(paths.has(file))continue;const info=await stat(file);if(!info.isFile()||info.size>50*1024*1024)continue;const meta=await sharp(file).metadata();if(!meta.width||!meta.height)continue;
      images.push(file);ids.push(frame.id);paths.add(file);scenes.add(scene);selected.push({id:frame.id,scene:frame.scene,tags:frame.tags,score:row.score,source:frame.film,timecode:frame.timecode});
    }catch{}
  }
  return {images,ids,context:`按当前任务检索的 Skill 风格证据（${images.length} 张）：${JSON.stringify(selected)}。仅用于理解光影、构图、材质与表演的可见状态，不提供本项目角色身份或空间布局；静态图片不能证明运动、时序或声音已验证。`};
}
export function evidenceAttachmentContext(context:string,generationReferences:number):string{
  return `\n\n${context}\n${generationReferences?`附件 1–${generationReferences} 是本任务已有参考；后续附件`:'全部附件'}仅是 Skill 研究证据，不会上传给图片或视频生成服务，不得为后续证据编写 @图片 编号或复制其中角色。`;
}
