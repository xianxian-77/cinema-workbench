import type {FrameBreakdownEntity,FrameBreakdownScene,FrameBreakdownShot} from './frame-types';

const words=new Intl.Segmenter('zh',{granularity:'word'});
const normalize=(text:string)=>text.normalize('NFKC').toLocaleLowerCase().trim();
const tokens=(text:string)=>[...words.segment(normalize(text))].filter(part=>part.isWordLike&&[...part.segment].length>=2).map(part=>part.segment);
const genericPairs=new Set(['内部','外部','场景','空间','区域','房间','室内','室外','一个','某个','其中']);
const locationPairs=(text:string)=>new Set([...normalize(text).matchAll(/[\p{Script=Han}]{2,}/gu)].flatMap(match=>{
  const value=match[0],pairs:string[]=[];
  for(let index=0;index<value.length-1;index++)pairs.push(value.slice(index,index+2));
  return pairs;
}).filter(pair=>!genericPairs.has(pair)));

/** Resolve references from this shot's evidence, never assert its whole scene has one location. */
export function frameShotLocations(shot:FrameBreakdownShot,scene:FrameBreakdownScene,locations:FrameBreakdownEntity[],sourceText:string):{ids:string[];note?:string} {
  const mentioned=(text:string)=>{
    const normalized=normalize(text),wordSet=new Set(tokens(text));
    const exact=locations.filter(location=>{
      const name=normalize(location.name);
      return name.length>=2&&(tokens(name).length===1&&/^[\p{L}\p{N}]+$/u.test(name)?wordSet.has(name):normalized.includes(name));
    });
    const matches=new Set(exact.map(location=>location.id));
    const textPairs=locationPairs(text);
    return {
      exact:matches,
      tokens:new Set(locations.filter(location=>matches.has(location.id)||tokens(location.name).some(token=>wordSet.has(token))).map(location=>location.id)),
      partial:new Set(locations.filter(location=>[...locationPairs(location.name)].some(pair=>textPairs.has(pair))).map(location=>location.id)),
    };
  };
  const sourceIds=new Set(shot.source_ids);
  const visual=mentioned(shot.visual),source=mentioned(sourceText);
  const ranked=locations.map(location=>{
    const anchored=location.source_ids.some(id=>sourceIds.has(id));
    const sceneMatch=scene.location_id===location.id;
    const evidenceScore=(visual.exact.has(location.id)?10000:0)+(visual.tokens.has(location.id)?2000:0)+(visual.partial.has(location.id)?1800:0)+(source.exact.has(location.id)?1000:0)+(anchored?30:0)+(source.tokens.has(location.id)?20:0)+(source.partial.has(location.id)?15:0);
    return {location,score:evidenceScore+(sceneMatch?40:0),evidenceScore,anchored,sceneMatch};
  }).sort((first,second)=>second.score-first.score);
  const positive=ranked.filter(item=>item.score>0);
  const topScore=positive[0]?.score||0;
  const tied=positive.filter(item=>item.score===topScore);
  const primary=tied.find(item=>item.sceneMatch)||tied[0];
  // A shot gets one active scene reference. Other spaces remain textual review
  // candidates only; loading multiple unrelated scene cards makes a nine-grid
  // blend kitchen, appliance interior and prop space into one environment.
  const primaryLocation=primary?.location||locations.find(location=>location.id===scene.location_id);
  const ids=primaryLocation?[primaryLocation.id]:[];
  const alternatives=positive.filter(item=>item.location.id!==primaryLocation?.id).map(item=>item.location.name);
  const names=primaryLocation?.name||'原稿未提供空间清单';
  let note:string|undefined;
  if(!positive.some(item=>item.evidenceScore>0))note=`[空间关联 ${shot.id}] 缺少逐镜地点依据，保留整场主动空间：${names}；需核对，不能认定未写出的空间同时出现。`;
  else if(alternatives.length||!primary?.anchored)note=`[空间关联 ${shot.id}] 主动空间：${names}；依据逐镜画面与原文 ${shot.source_ids.join('、')}。${alternatives.length?`其他空间仅作文本核对，不进入本镜参考图：${alternatives.join(' / ')}；`:''}需核对。`;
  return {ids,...(note?{note}:{})};
}
