import type {FrameBreakdownEntity,FrameBreakdownScene,FrameBreakdownShot} from './frame-types';

const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const normalize=(text:string)=>text.normalize('NFKC').toLocaleLowerCase();
function mentions(text:string,props:FrameBreakdownEntity[]):Set<string>{
  const normalized=normalize(text),words=new Set([...segmenter.segment(normalized)].filter(part=>part.isWordLike).map(part=>part.segment));
  return new Set(props.filter(prop=>{
    const name=normalize(prop.name).trim();
    const tokens=[...segmenter.segment(name)].filter(part=>part.isWordLike).map(part=>part.segment);
    return !!name&&(words.has(name)||tokens.length>1&&normalized.includes(name)||tokens.some(token=>[...token].length>=2&&words.has(token)));
  }).map(prop=>prop.id));
}

/** Keep ongoing references, without assigning a scene's future props to every shot. */
export function frameShotProps(shots:FrameBreakdownShot[],scenes:FrameBreakdownScene[],props:FrameBreakdownEntity[],sources:Map<string,string>):Map<string,{ids:string[];note?:string}>{
  const order=new Map([...sources.keys()].map((id,index)=>[id,index]));
  const visual=shots.map(shot=>mentions(shot.visual,props));
  const firstVisual=new Map(props.map(prop=>[prop.id,visual.findIndex(ids=>ids.has(prop.id))]));
  const seen=new Set<string>(),result=new Map<string,{ids:string[];note?:string}>();
  let previous:string[]=[];
  for(const [index,shot] of shots.entries()){
    if (Array.isArray(shot.prop_ids)) {
      const ids = [...new Set(shot.prop_ids)];
      ids.forEach(id => seen.add(id));
      result.set(shot.id, {ids}); previous = ids;
      continue;
    }
    const scene=scenes.find(item=>item.id===shot.scene_id)!;
    const sourceIds=new Set(shot.source_ids),body=shot.source_ids.map(id=>sources.get(id)||'').join('\n');
    const bodyMentions=mentions(body,props);
    const positions=shot.source_ids.map(id=>order.get(id)).filter((value):value is number=>value!==undefined);
    const currentEnd=positions.length?Math.max(...positions):undefined;
    const anaphora=/(?:它|该物|此物)|\b(?:it|its|them)\b/iu;
    const visualPronoun=anaphora.test(shot.visual),pronoun=visualPronoun||anaphora.test(body);
    const future=(prop:FrameBreakdownEntity)=>{
      if(visual[index].has(prop.id))return false;
      const origin=prop.source_ids.map(id=>order.get(id)).filter((value):value is number=>value!==undefined);
      if(currentEnd!==undefined&&origin.length&&Math.min(...origin)>currentEnd&&!bodyMentions.has(prop.id))return true;
      const first=firstVisual.get(prop.id)!;
      // A paragraph may describe several successive shots. Do not introduce a
      // new prop before the later shot that explicitly shows it in that paragraph.
      return !visualPronoun&&!seen.has(prop.id)&&first>index&&shots[first].source_ids.some(id=>sourceIds.has(id));
    };
    const explicit=new Set(props.filter(prop=>!future(prop)&&(visual[index].has(prop.id)||bodyMentions.has(prop.id)||prop.source_ids.some(id=>sourceIds.has(id)))).map(prop=>prop.id));
    const carried=props.filter(prop=>previous.includes(prop.id)&&scene.prop_ids.includes(prop.id)&&!explicit.has(prop.id)&&!future(prop)&&(pronoun||!explicit.size));
    const ids=props.filter(prop=>explicit.has(prop.id)||carried.some(item=>item.id===prop.id)).map(prop=>prop.id);
    for(const id of explicit)seen.add(id);
    const excluded=props.filter(prop=>scene.prop_ids.includes(prop.id)&&!ids.includes(prop.id));
    const notes:string[]=[];
    if(carried.length)notes.push(`${carried.map(prop=>prop.name).join(' / ')}沿用上一镜，作为代词或细节承接候选，需核对是否仍在画面`);
    if(excluded.length)notes.push(`未把整场其他道具${excluded.map(prop=>prop.name).join(' / ')}提前或无依据套入本镜`);
    result.set(shot.id,{ids,...(notes.length?{note:`[道具关联 ${shot.id}] ${notes.join('；')}。`}:{})});
    previous=ids;
  }
  return result;
}
