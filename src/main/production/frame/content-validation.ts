import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import Ajv2020 from 'ajv/dist/2020.js';
import {ensure} from '../../core/files';
import type {FrameContentSettings} from '../../../shared/frame-types';
import type {FrameSourceUnit} from '../../../shared/frame-source';
export {frameSourceUnits} from '../../../shared/frame-source';
export {renderFrameScreenplay} from './screenplay-result';

export type ContentRecord = Record<string, any>;
export function normalizeFrameContentSettings(value: ContentRecord, scope: 'script' | 'breakdown', previous?: FrameContentSettings): FrameContentSettings {
  const count = value.count ?? value.variant_count ?? previous?.count ?? 1;
  const density = value.density === 'dense' ? 'brisk' : value.density ?? value.pacing?.density ?? previous?.density ?? 'balanced';
  const suppliedDuration = value.targetDurationSec !== undefined ? value.targetDurationSec : value.target_duration_sec !== undefined ? value.target_duration_sec : previous?.targetDurationSec ?? (scope === 'script' ? 90 : null);
  const duration = scope === 'script' && suppliedDuration === null ? 90 : suppliedDuration;
  const weights = value.pacing?.stage_weights ?? previous?.pacing.stage_weights ?? [15,20,25,25,15];
  ensure(Number.isInteger(count)&&count>=1&&count<=FRAME_PRODUCT_CAPACITY.candidateCount, `单批方案数量应为 1–${FRAME_PRODUCT_CAPACITY.candidateCount}，更多方案可分批生成`);
  ensure(['relaxed','balanced','brisk'].includes(density), '镜头密度无效');
  ensure(scope === 'breakdown' && duration === null || Number.isInteger(duration) && duration >= 1 && duration <= FRAME_PRODUCT_CAPACITY.targetDurationSec, `目标时长应为 1–${FRAME_PRODUCT_CAPACITY.targetDurationSec} 秒，超长作品请分集制作；原文未截断`);
  ensure(Array.isArray(weights) && weights.length > 0 && weights.length<=FRAME_PRODUCT_CAPACITY.narrativeItems && weights.every(weight => Number.isInteger(weight) && weight >= 0 && weight <= 100) && weights.reduce((sum, weight) => sum + weight, 0) === 100, `阶段占比须为非负整数且总和为 100，单批最多 ${FRAME_PRODUCT_CAPACITY.narrativeItems} 个阶段`);
  const durationSource=value.durationSource??(previous?.durationSource&&previous.targetDurationSec!==duration?'manual':previous?.durationSource);
  ensure(durationSource===undefined||durationSource==='manual'||durationSource==='script','目标时长来源无效');
  return {count, targetDurationSec: duration, ...(durationSource?{durationSource}:{}), density, pacing: {stage_weights: [...weights]}};
}
/** The original FRAME largest-remainder rule, including zero-length stages. */
export function frameStageBudgets(total: number, weights: number[]): number[] {
  const budgets = weights.map(weight => Math.floor(total * weight / 100));
  const order = weights.map((weight, index) => ({index, remainder: total * weight % 100})).sort((a,b) => b.remainder - a.remainder || a.index - b.index);
  const remaining = total - budgets.reduce((sum, value) => sum + value, 0);
  for (let i = 0; i < remaining; i++) budgets[order[i].index]++;
  return budgets;
}
export function frameBreakdownPacingRequest(settings:FrameContentSettings) {
  return {target_duration_sec:settings.targetDurationSec,density:settings.density,pacing:structuredClone(settings.pacing),
    ...(settings.targetDurationSec===null?{}:{pacing_budget_sec:frameStageBudgets(settings.targetDurationSec,settings.pacing.stage_weights)}),
  };
}
export function validateFrameSchema(value: unknown, schema: unknown): asserts value is ContentRecord {
  const validator = new Ajv2020({strict: false, allErrors: true}).compile(schema as object);
  ensure(validator(value), `生成内容不符合契约：${validator.errors?.map(error => `${error.instancePath} ${error.message}`).join('；')}`);
}
export function normalizeFrameBreakdownIds(output: ContentRecord): ContentRecord {
  const maps: Record<string, Map<string,string>> = {};
  for(const [key,prefix] of [['characters','C'],['locations','L'],['props','P'],['scenes','SC'],['shots','SH']]){
    if(!Array.isArray(output[key]))continue;
    const map=new Map<string,string>();
    for(const [index,item] of output[key].entries()){
      ensure(item&&typeof item.id==='string'&&!!item.id.trim()&&item.id.length<=100,`拆解 ${key} 的编号无效`);
      ensure(!map.has(item.id),`拆解 ${key} 编号重复：${item.id}，无法确定引用目标`);
      map.set(item.id,`${prefix}${String(index+1).padStart(3,'0')}`);
    }
    maps[key]=map;
  }
  const mapped=(kind:string,id:unknown)=>{
    if(typeof id!=='string')return id;
    ensure(maps[kind]?.has(id),`拆解引用了不存在的 ${kind} 编号：${id}`);
    return maps[kind].get(id)!;
  };
  for(const key of ['characters','locations','props','scenes','shots'])for(const item of Array.isArray(output[key])?output[key]:[]){
    item.id=mapped(key,item.id);
    if(item.scene_id!==undefined)item.scene_id=mapped('scenes',item.scene_id);
    if(item.location_id!==undefined)item.location_id=mapped('locations',item.location_id);
    if(item.parent_location_id!==undefined)item.parent_location_id=mapped('locations',item.parent_location_id);
    if(Array.isArray(item.character_ids))item.character_ids=item.character_ids.map((id:string)=>mapped('characters',id));
    if(Array.isArray(item.prop_ids))item.prop_ids=item.prop_ids.map((id:string)=>mapped('props',id));
  }
  return output;
}
export function readFrameBreakdownCandidates(value:unknown,schema:ContentRecord,sourceUnits:FrameSourceUnit[]) {
  const wrapper=value&&typeof value==='object'&&!Array.isArray(value)?value as ContentRecord:undefined;
  const variants=wrapper&&Array.isArray(wrapper.variants)?wrapper.variants:[value];
  ensure(variants.length>0&&variants.length<=FRAME_PRODUCT_CAPACITY.candidateCount,'拆解返回须包含可保存的候选方案');
  const singleSchema=structuredClone(schema.$defs?{...schema,oneOf:undefined,$ref:'#/$defs/single'}:schema);
  const relaxEvidence=(node:ContentRecord)=>{
    if(node.properties?.source_ids)node.properties.source_ids.minItems=0;
    for(const child of Object.values(node)){
      if(Array.isArray(child)){
        for(const entry of child)if(entry&&typeof entry==='object')relaxEvidence(entry);
      }else if(child&&typeof child==='object')relaxEvidence(child as ContentRecord);
    }
  };
  relaxEvidence(singleSchema);
  const sourceIds=new Set(sourceUnits.map(unit=>unit.id));
  const accepted:ContentRecord[]=[],rejected:string[]=[];
  for(const [index,candidate] of variants.entries()){
    try{
      ensure(candidate&&typeof candidate==='object'&&!Array.isArray(candidate),'候选方案不是有效对象');
      const output=normalizeFrameBreakdownIds(structuredClone(candidate));
      validateFrameSchema(output,singleSchema);
      for(const key of ['characters','locations','props','scenes','shots'])for(const item of output[key]){
        ensure(item.source_ids.every((id:string)=>sourceIds.has(id)),`拆解引用了不存在的原稿段落：${item.source_ids.filter((id:string)=>!sourceIds.has(id)).join('、')}`);
        if(item.parent_location_id!==undefined&&item.parent_location_id!==null)ensure(output.locations.some((location:ContentRecord)=>location.id===item.parent_location_id),'母场景引用无法解析');
        for(const line of item.dialogue||[])ensure(sourceIds.has(line.source_id),`对白引用了不存在的原稿段落：${line.source_id}`);
      }
      accepted.push(output);
    }catch(error){
      rejected.push(`方案 ${index+1}：${error instanceof Error?error.message:String(error)}`);
    }
  }
  ensure(accepted.length>0,rejected.join('；'));
  return {accepted,rejected};
}
