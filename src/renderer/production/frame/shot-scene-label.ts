// Display-only cleanup. Keep the breakdown, source evidence and dependency signatures intact.
export function shotSceneLabel(value:string):string {
  const unknownTime=/^(?:时间|时段|日夜)\s*[:：]?\s*(?:未指定|未制定|未注明|未标注|未标明|未知|不明)$/u;
  // Only independent heading fields are presentation metadata. Keep location
  // names (日光温室 / DAY咖啡店), continuity and every underlying source intact.
  const times='DAY|NIGHT|DAYTIME|NIGHTTIME|日|夜|白天|白日|日间|白昼|夜间|夜晚|早晨|清晨|凌晨|黎明|拂晓|正午|中午|午后|下午|傍晚|黄昏|深夜|午夜';
  const boundary='[\\s·•|｜/，,]';
  const clean=value
    // Generated headings can append a scene subtitle after the time field.
    .replace(new RegExp(`(^|${boundary})(?:${times})\\s*[:：]\\s*(?=\\S)`,'giu'),'$1')
    .replace(new RegExp(`(^|${boundary})(?:${times})\\s*(?=$|[·•|｜/，,])`,'giu'),'$1').trim();
  const fields=clean.split(/\s*[·•|｜/，,]\s*/u);
  if(clean===value&&!fields.some(field=>unknownTime.test(field.trim())))return value;
  return fields.filter(field=>field.trim()&&!unknownTime.test(field.trim())).map(field=>field.trim()).join(' · ').trim();
}
