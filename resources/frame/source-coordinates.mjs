import {createHash} from 'node:crypto';

export function sourceCoordinateSystem(source) {
  return {version:1,source_hash:createHash('sha256').update(source).digest('hex'),offset_unit:'utf16',interval:'half-open'};
}

export function sourceCharacterBoundary(text, offset) {
  return offset === 0 || offset === text.length || !(/[\uD800-\uDBFF]/u.test(text[offset - 1]) && /[\uDC00-\uDFFF]/u.test(text[offset]));
}

export function validSourceRanges(source, ranges) {
  return Array.isArray(ranges) && ranges.length > 0 && ranges.every((range,index) =>
    range && Number.isInteger(range.start) && Number.isInteger(range.end) && range.start >= 0 && range.end > range.start && range.end <= source.length &&
    sourceCharacterBoundary(source,range.start) && sourceCharacterBoundary(source,range.end) && (index === 0 || range.start >= ranges[index-1].end));
}

export function locateSourceUnits(source, units) {
  let cursor=0;
  const ids=new Set(), origins=[];
  for (const unit of units) {
    const start=typeof unit.text==='string' && unit.text.length ? source.indexOf(unit.text,cursor) : -1;
    if (start<0 || ids.has(unit.id) || source.slice(cursor,start).trim()) return units.map(item=>({unit_id:item.id,status:'unmapped'}));
    const end=start+unit.text.length;
    if (!sourceCharacterBoundary(source,start) || !sourceCharacterBoundary(source,end)) return units.map(item=>({unit_id:item.id,status:'unmapped'}));
    origins.push({unit_id:unit.id,start,end,status:'exact'});
    cursor=end;ids.add(unit.id);
  }
  if (source.slice(cursor).trim()) return units.map(item=>({unit_id:item.id,status:'unmapped'}));
  return origins;
}

export function intersectSourceRanges(left, right) {
  const ranges=[];
  for (const first of left) for (const second of right) {
    const start=Math.max(first.start,second.start),end=Math.min(first.end,second.end);
    if(start<end)ranges.push({start,end});
  }
  return ranges.sort((a,b)=>a.start-b.start);
}
