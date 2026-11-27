import {locateSourceUnits,sourceCoordinateSystem,sourceCharacterBoundary as boundary,validSourceRanges} from './source-coordinates.mjs';
const unitMap = request => new Map(request.source_units.map(unit => [unit.id, unit]));

export function sourceRangeOffset(text, fragment, occurrence = 0) {
  if (!Number.isInteger(occurrence) || occurrence < 0) return -1;
  let offset = -1;
  for (let index = 0; index <= occurrence; index++) {
    offset = text.indexOf(fragment, offset + 1);
    if (offset < 0) break;
  }
  return offset;
}

export function segmentSourceRanges(request, segment) {
  const units = unitMap(request);
  const selections = segment.source_ranges === undefined
    ? segment.source_unit_ids?.map(unit_id => ({unit_id, start:0, end:units.get(unit_id)?.text.length}))
    : segment.source_ranges;
  if (!Array.isArray(selections) || !selections.length) throw new Error('片段需要原文单元或原文子范围。');
  const ranges = selections.map(selection => {
    const unit = units.get(selection?.unit_id);
    if (!unit) throw new Error('原文子范围引用了不存在的单元。');
    const quoted = typeof selection.text === 'string';
    const start = quoted ? sourceRangeOffset(unit.text, selection.text, selection.occurrence ?? 0) : selection.start;
    const end = quoted ? start + selection.text.length : selection.end;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > unit.text.length || !boundary(unit.text,start) || !boundary(unit.text,end)) throw new Error('原文子范围须逐字来自当前单元，起止位置有效且不能切断字符。');
    return {unit_id:unit.id, start, end};
  });
  const ids = [...new Set(ranges.map(range => range.unit_id))];
  if (JSON.stringify(ids) !== JSON.stringify(segment.source_unit_ids)) throw new Error('source_unit_ids 须按顺序列出 source_ranges 实际涉及的单元。');
  return ranges;
}

export function segmentSourceText(request, segment) {
  const units = unitMap(request);
  return segmentSourceRanges(request,segment).map(range => units.get(range.unit_id).text.slice(range.start,range.end)).join('\n');
}

function comparableSourceRanges(request,segment) {
  const units=unitMap(request),result=[];
  for(const range of segmentSourceRanges(request,segment)){
    const prior=result.at(-1);
    const text=units.get(range.unit_id).text.slice(range.start,range.end);
    if(prior&&prior.unit_id===range.unit_id&&prior.end===range.start){
      prior.end=range.end;prior.text+=text;
    }else result.push({...range,text});
  }
  return result;
}

export function sameVideoSegmentSourceWindow(previousRequest,previous,request,segment) {
  const before=previous.scene_part,after=segment.scene_part;
  if(before!==undefined||after!==undefined){
    if(!before||!after||!['start_sec','end_sec','duration_sec'].every(key=>Number.isInteger(before[key])&&before[key]===after[key]))return false;
    if(before.start_sec<0||before.end_sec-before.start_sec!==previous.duration_sec||before.end_sec>before.duration_sec)return false;
  }
  // Older unsplit plans identify whole units only; the caller already compares their IDs.
  if(previous.source_ranges===undefined&&segment.source_ranges===undefined)return true;
  try{
    return JSON.stringify(comparableSourceRanges(previousRequest,previous))===JSON.stringify(comparableSourceRanges(request,segment));
  }catch{return false;}
}

export function sourceOriginSpans(request) {
  return locateSourceUnits(request.source_script?.text || '',request.source_units);
}

export function segmentAbsoluteSourceRanges(request,segment) {
  const origins=new Map(sourceOriginSpans(request).map(origin=>[origin.unit_id,origin]));
  const ranges=segmentSourceRanges(request,segment);
  if(ranges.some(range=>origins.get(range.unit_id)?.status!=='exact'))return [];
  return ranges.map(range=>({unit_id:range.unit_id,start:origins.get(range.unit_id).start+range.start,end:origins.get(range.unit_id).start+range.end}));
}

export function approvedShotSourceBindings(request) {
  const source=request.source_script?.text || '',coordinates=request.production_context?.source_coordinates;
  const current=sourceCoordinateSystem(source);
  const sameCoordinates=coordinates && Object.keys(current).every(key=>coordinates[key]===current[key]);
  return (request.production_context?.approved_shots || []).map((shot,index)=>{
    const binding=shot.source_binding;
    const unmapped=reason=>({shot_index:index+1,status:'unmapped',basis:binding?.basis || 'legacy_text',ranges:[],reason});
    if(coordinates && !sameCoordinates)return unmapped('原稿坐标版本或内容签名不一致，不能沿用来源位置。');
    if(binding){
      if(!sameCoordinates)return unmapped('原稿坐标版本或内容签名不一致，不能沿用来源位置。');
      if(binding.status!=='exact')return unmapped(binding.reason || '上游来源尚未核实。');
      if(!validSourceRanges(source,binding.ranges) || binding.ranges.map(range=>source.slice(range.start,range.end)).join('\n')!==shot.source_text)return unmapped('来源位置与镜头逐字原文不一致。');
      return {...copyBinding(binding),shot_index:index+1};
    }
    const text=shot.source_text;
    const start=typeof text==='string' && text.length ? source.indexOf(text) : -1;
    if(start<0 || source.indexOf(text,start+1)>=0 || !validSourceRanges(source,[{start,end:start+text.length}]))return unmapped('旧镜头无法唯一定位到原稿；文字或时长归属仅为待核对候选。');
    return {shot_index:index+1,status:'exact',basis:'unique_text',ranges:[{start,end:start+text.length}]};
  });
}

const copyBinding=binding=>JSON.parse(JSON.stringify(binding));

export function sourceDialogueSlice(line, original, start, end) {
  const text=original.slice(start,end);
  let occurrence=0,position=original.indexOf(text);
  while(position>=0&&position<start){occurrence++;position=original.indexOf(text,position+1);}
  return {...line,id:`${line.id}_${start}_${end}`,text,occurrence};
}

export function segmentDialogue(request, segment) {
  const units = unitMap(request), ranges = segmentSourceRanges(request,segment), result = [];
  for (const line of request.source_dialogue) {
    const unit = units.get(line.unit_id), start = sourceRangeOffset(unit.text,line.text,line.occurrence), end = start + line.text.length;
    for (const range of ranges.filter(range => range.unit_id === line.unit_id)) {
      const from = Math.max(start,range.start), to = Math.min(end,range.end);
      if (from >= to) continue;
      if (from === start && to === end) {result.push({...line}); continue;}
      result.push(sourceDialogueSlice(line,unit.text,from,to));
    }
  }
  return result;
}

export function segmentSourceRequest(request, segment) {
  const units = unitMap(request), grouped = new Map();
  for (const range of segmentSourceRanges(request,segment)) {
    const current = grouped.get(range.unit_id) || {...units.get(range.unit_id),text:''};
    current.text += units.get(range.unit_id).text.slice(range.start,range.end);
    grouped.set(range.unit_id,current);
  }
  return {...request,source_units:[...grouped.values()],source_dialogue:segmentDialogue(request,segment)};
}

export function dialogueSourceRange(request, line) {
  const unit=unitMap(request).get(line.unit_id);
  if(!unit||typeof line.text!=='string')return undefined;
  const start=sourceRangeOffset(unit.text,line.text,line.occurrence);
  return start<0?undefined:{unit_id:unit.id,start,end:start+line.text.length};
}

export function originalDialogueCovered(request, catalog, expected) {
  const origin=dialogueSourceRange(request,expected);
  if(!origin)return false;
  const pieces=catalog.filter(line=>line.unit_id===expected.unit_id&&line.speaker===expected.speaker).map(line=>dialogueSourceRange(request,line)).filter(range=>range&&range.start>=origin.start&&range.end<=origin.end);
  let offset=origin.start;
  for(const range of pieces){if(range.start!==offset)return false;offset=range.end;}
  return offset===origin.end;
}
