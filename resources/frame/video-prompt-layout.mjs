const digits='零一二三四五六七八九';
const places=[[1000,'千'],[100,'百'],[10,'十']];

export function formatVideoSceneNumber(value) {
  if(!Number.isSafeInteger(value)||value<1)return '';
  if(value>=10000)return String(value);
  let remaining=value, label='', gap=false;
  for(const [unit,name] of places){
    const digit=Math.floor(remaining/unit);
    remaining%=unit;
    if(!digit){if(label)gap=true;continue;}
    if(gap)label+=digits[0];
    gap=false;
    label+=(unit===10&&digit===1&&!label?'':digits[digit])+name;
  }
  return label+(remaining?(gap?digits[0]:'')+digits[remaining]:'');
}

export function resolveFrameVideoStyleConcept(worldStyle, projectStyle) {
  const seen=new Set();
  const parts=[];
  for(const source of [worldStyle,projectStyle]){
    if(typeof source!=='string')continue;
    const value=source.split(/\r\n?|\n/u).map(line=>line.trim())
      .filter(line=>!/^项目画幅[：:]\s*\d+:\d+\s*$/u.test(line)).join(' ').trim()
      .replace(/^(?:(?:世界观\s*[＋+]\s*)?风格\s*[＋+]?\s*概念|世界观|风格参数|项目风格)[：:]\s*/u,'');
    if(!value)continue;
    const key=value.normalize('NFKC').replace(/\s+/gu,'').replace(/[。！？；.!?;]+$/u,'');
    if(!key||seen.has(key))continue;
    seen.add(key);parts.push(value);
  }
  return parts.length?parts.map((part,index)=>index===parts.length-1?part:/[。！？；.!?;]$/u.test(part)?part:`${part}；`).join(''):undefined;
}

export function wholeSecondShotEnds(ends,total) {
  if(!Number.isSafeInteger(total)||!ends.length||ends.length>total)return undefined;
  let previous=0;
  return ends.map((end,index)=>{
    const nearest=Math.ceil(Number(end.toFixed(9))-0.5);
    previous=index===ends.length-1?total:Math.max(previous+1,Math.min(nearest,total-(ends.length-index-1)));
    return previous;
  });
}

export function renderVideoPromptDocument(document) {
  const inline=value=>value.replace(/[\r\n]+/gu,' ').trim();
  const heading=`分场${document.sceneNumber||''}｜${inline(document.sceneTitle).replace(/[|｜]/gu,'／')}`;
  const header=[heading,`分场描述：${inline(document.overview)}`,...document.references.filter(value=>value.trim())];
  if(document.styleConcept?.trim())header.unshift(`风格＋概念：${inline(document.styleConcept)}`);
  if(document.assetConsistency?.trim())header.push(`资产一致性：${document.assetConsistency.trim()}`);
  header.push(...document.notes.filter(value=>value.trim()));
  const shots=document.shots.map(shot=>`镜头${shot.number}｜${inline(shot.camera).replace(/[|｜]/gu,'／')}｜${shot.duration.toFixed(9).replace(/\.?0+$/u,'')}秒｜${shot.action}`);
  return [...header,'',...shots].join('\n').trim();
}
