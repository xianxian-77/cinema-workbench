import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {frameVideoPromptDocumentDuration,renderFrameVideoPromptDocument,resolveFrameVideoStyleConcept,validateFrameVideoPromptDocument,type FrameVideoPromptDocument} from '../../../shared/frame-video-prompt-document';

type Row=Record<string,unknown>;
export type StructuredScene={id:string;heading:string;source_ids:string[];source_text:string;shot_ids:string[];reference_ids:string[];action:string};
type Reference={id:string;subject:string;purpose?:string};
const record=(value:unknown):value is Row=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=(value:unknown)=>typeof value==='string'?value.trim():'';

export function structuredProgramInstructions(min:number,max:number,images:number,continuity:string):string {
  return `根据已采用的分场和原稿，一次写完整的中文视频提示词，直接输出 JSON：
{"segments":[{"scene_id":"沿用分场 id","title":"片段标题","overview":"一句本段可见变化","reference_indices":[1],"shots":[{"camera":"景别、视角、运镜","duration_sec":3,"action":"可见动作、反应及实际声音，原对白逐字写入"}]}]}
按已采用场次的顺序写，每场至少一段；较长的场可在自然切点分多段，使用同一 scene_id。每段合计为 ${min}–${max} 整数秒，每镜时长大于零。遵守明确写出的剧情、时长和对白；不开新场、不补造对白，不把场名当对白。${continuity==='previous'?'后段从前段实际结尾状态起镜，给尾帧留一个图片名额。':'各段能独立起镜，写清必要的起始状态。'}
reference_indices 按实际附图序号选择并排序，每段最多 ${images} 张。正文中的 @图片N 按该段 reference_indices 中的顺序从 1 编号。只引用本段实际需要的图，优先带入已匹配的角色、场景或道具；无图用空数组。无需另写大纲、原文引用、覆盖证据、节奏解释或自查表。`;
}

export function readStructuredProgram(value:unknown, scenes:StructuredScene[], references:Reference[], context:{min:number;style?:string;notes:string}, referenceLimit:(index:number)=>number) {
  if(!record(value)||!Array.isArray(value.segments)||!value.segments.length)throw Error('本次没有返回可读取的分镜片段，原始结果已保留，可重新生成。');
  const rows=new Map(scenes.map(scene=>[scene.id,[] as Row[]]));
  let ignored=0;
  for(const row of value.segments){
    const group=record(row)?rows.get(text(row.scene_id)):undefined;
    if(!group||!record(row)){ignored++;continue;}
    if(group.length>=FRAME_PRODUCT_CAPACITY.narrativeItems){ignored++;continue;}
    group.push(row);
  }
  if(ignored===value.segments.length)throw Error('返回的片段无法对应已采用分场，原始结果已保留，可重新生成。');
  let order=0;
  const segments=scenes.flatMap((scene,sceneIndex)=>{
    const group=rows.get(scene.id)!;
    return (group.length?group:[{}]).map(row=>{
      const limit=referenceLimit(order++);
      const indices=Array.isArray(row.reference_indices)?row.reference_indices:[];
      const explicitlySelected=indices.flatMap(index=>Number.isSafeInteger(index)&&references[index-1]?[references[index-1].id]:[]);
      const invalidReferences=explicitlySelected.length!==indices.length||new Set(explicitlySelected).size!==indices.length||indices.length>limit;
      const ids=[...new Set([...explicitlySelected,...scene.reference_ids])].slice(0,limit);
      const title=text(row.title)||scene.heading;
      const rawShots=Array.isArray(row.shots)?row.shots:[];
      const shots=rawShots.flatMap((shot,index)=>record(shot)&&typeof shot.duration_sec==='number'&&Number.isFinite(shot.duration_sec)&&shot.duration_sec>0&&text(shot.action)?
        [{number:index+1,camera:text(shot.camera)||'镜头',duration:shot.duration_sec,action:text(shot.action)}]:[]);
      const document:FrameVideoPromptDocument={version:1,styleConcept:context.style,sceneTitle:title,sceneNumber:String(sceneIndex+1),overview:text(row.overview)||scene.action,
        references:ids.map((id,index)=>{const ref=references.find(item=>item.id===id);return `@图片${index+1}：${ref?.subject||'参考图'}${ref?.purpose?'；'+ref.purpose:''}`;}),notes:context.notes?[context.notes]:[],shots};
      const usable=validateFrameVideoPromptDocument(document);
      const prompt=usable?renderFrameVideoPromptDocument(document):'';
      const preparationIssue=!group.length?'这一场未返回分镜，可手动填写提示词。':!usable?'本段分镜格式不完整，可手动填写提示词。':
        shots.length!==rawShots.length?'本段有镜头未返回有效时长或动作，请补齐提示词。':invalidReferences?'本段返回的图片编号无效或超出可用数量，请检查提示词里的图片引用。':undefined;
      return {title,duration_sec:usable?frameVideoPromptDocumentDuration(document):context.min,
        reference_ids:ids,source_unit_ids:scene.source_ids,scene_index:sceneIndex+1,scene_id:scene.id,source_shot_ids:scene.shot_ids,
        output:{prompt,...(usable?{prompt_document:document}:{})},...(preparationIssue?{preparationIssue}:{})};
    });
  });
  return {segments,warnings:ignored?[`有 ${ignored} 个返回片段无法对应已采用分场，原始结果已保留。`]:[]};
}

export const structuredProgramStyle=resolveFrameVideoStyleConcept;
