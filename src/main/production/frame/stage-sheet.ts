import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import type {FrameBreakdownOutput, FrameStageSheet} from '../../../shared/frame-types';
import type {FrameSourceUnit} from '../../../shared/frame-source';
import {ensure} from '../../core/files';
import {validateFrameSchema} from './content-validation';

const text = (maxLength: number) => ({type:'string', minLength:1, maxLength, pattern:'\\S'});
const list = (items: object, maxItems: number, minItems = 0) => ({type:'array', items, minItems, maxItems});
const record = (properties: Record<string, object>) => ({type:'object', properties, required:Object.keys(properties), additionalProperties:false});
const stageSheet = record({
  worldStyle:text(12000),
  synopsis:record({time:text(1000), location:text(2000), events:text(24000), lighting:text(8000), environment:text(8000)}),
  locations:list(record({name:text(160), space:text(6000), details:text(6000)}),100),
  props:list(record({name:text(160), form:text(6000), functionDetails:text(6000)}),100),
  stages:list(record({name:text(160), event:text(12000), visual:text(12000), performance:text(12000),
    sourceIds:{...list({type:'string',pattern:'^S[0-9]{3,5}$'},24000),uniqueItems:true}}),100,1),
});

export function frameStageSheetSchema(count:number) {
  return count===1 ? stageSheet : record({variants:list(stageSheet,FRAME_PRODUCT_CAPACITY.candidateCount,2)});
}

export function readFrameStageSheets(value:unknown,units:FrameSourceUnit[],count:number) {
  const variants = count!==1 && value && typeof value==='object' && 'variants' in value ? value.variants : [value];
  ensure(Array.isArray(variants)&&variants.length>0&&variants.length<=count,'分场返回须包含可保存的候选方案');
  const expectedIds=new Set(units.map(unit=>unit.id));
  const accepted:FrameStageSheet[]=[],rejected:string[]=[];
  for(const [index,variant] of variants.entries()){
    try{
      validateFrameSchema(variant,stageSheet);
      const sheet=variant as FrameStageSheet;
      for(const stage of sheet.stages)for(const id of stage.sourceIds)ensure(expectedIds.has(id),`分场引用了不存在的原稿段落：${id}`);
      accepted.push(sheet);
    }catch(error){rejected.push(`方案 ${index+1}：${error instanceof Error?error.message:String(error)}`);}
  }
  ensure(accepted.length,rejected.join('；'));
  return {accepted,rejected};
}

export function frameStageSheetOutput(title:string,sheet:FrameStageSheet):FrameBreakdownOutput {
  return {schema_version:'1.0',title,logline:sheet.synopsis.events,synopsis:sheet.synopsis.events,estimated_duration_sec:0,
    characters:[],locations:[],props:[],shots:[],notes:[],scenes:sheet.stages.map((stage,index)=>({
      id:`SC${String(index+1).padStart(3,'0')}`,heading:stage.name,source_ids:[...stage.sourceIds],location_id:null,
      character_ids:[],prop_ids:[],action:[stage.event,stage.visual,stage.performance].join('\n'),dialogue:[],sound:[],
    }))};
}
