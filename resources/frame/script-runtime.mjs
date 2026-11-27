const quantity = '(\\d+(?:\\.\\d+)?|[零〇一二两三四五六七八九十百千]+)';
const clock = /^(\d{1,3}):(\d{2})(?::(\d{2}))?(?![\d:])/u;
const units = new RegExp('^(?:'+quantity+'\\s*(?:分钟|分鐘|分(?!镜|場|场)|minutes?(?![a-z])|min(?![a-z])|m(?![a-z]))\\s*)?(?:'+quantity+'\\s*(?:秒(?:钟|鐘)?|seconds?\\b|secs?\\b|s(?![a-z])))?', 'iu');
const labelled = /(?:^|[\s：:，,；;。|｜、（(【])((?:(?:全片|成片|本片|本集|单集|每集|整集|整片)(?:总|目标|预计)?(?:时长|片长)?)|总时长|目标时长|预计时长|片长|时长)\s*(?:(?:约为|设为|改为|设定为|调整为|改成|调整到|为|约|是|共)\s*|[:：]\s*)*/gu;
const sceneHeading = /^(?:第\s*[零〇一二两三四五六七八九十百\d]+\s*[场段镜]|镜头\s*[\d一二三四五六七八九十]|片段\s*[\d一二三四五六七八九十]|场景\s*[\d一二三四五六七八九十]|分镜表|本段|单段|(?:INT|EXT)\.|(?:内景|外景)\s*[-—·：:])/iu;
const shotContext = /(?:镜头|分镜|片段|每段|单段|本段|该段|本场|场次|场景\s*\d|第[零〇一二三四五六七八九十\d]+[场段镜])/u;
const digitValues = '零一二三四五六七八九';

function valueOf(number) {
  if (number === undefined) return 0;
  if (/^\d/.test(number)) return Number(number);
  let sum = 0, last = 0;
  for (const character of number.replaceAll('两','二').replaceAll('〇','零')) {
    const unit = {十:10,百:100,千:1000}[character];
    if (unit) { sum += (last || 1)*unit; last = 0; }
    else last = digitValues.indexOf(character);
  }
  return sum+last;
}

function durationAt(text) {
  const stamp = text.match(clock);
  let seconds, end;
  if (stamp) {
    if (+stamp[2]>=60 || (stamp[3]!==undefined && +stamp[3]>=60)) return null;
    seconds = stamp[3]===undefined ? +stamp[1]*60 + +stamp[2] : +stamp[1]*3600 + +stamp[2]*60 + +stamp[3];
    end = stamp[0].length;
  } else {
    const fields = text.match(units);
    if (!fields?.[0]) return null;
    seconds = valueOf(fields[1])*60 + valueOf(fields[2]);
    end = fields[0].length;
    if (fields[1] && !fields[2] && text[end]==='半') { seconds+=30; end++; }
  }
  if (/^\s*(?:[-–—~～至到]\s*[\d零一二两三四五六七八九十]|以内|以下|以上|\d)/u.test(text.slice(end))) return null;
  return Number.isSafeInteger(seconds) && seconds>0 ? {seconds,end} : null;
}

/** Read an authored film or episode runtime, keeping shot timings and dialogue out of the total. */
export function authoredRuntimeSeconds(text) {
  if (typeof text!=='string') return null;
  let inHeader=true;
  const candidates=new Set();
  for (const source of text.normalize('NFKC').split(/\r?\n/u)) {
    const line=source.trim().replace(/^[#*\s]+|[*\s]+$/gu,'');
    if (!line) continue;
    if (sceneHeading.test(line)||/^\d{1,2}:\d{2}\s*[-–—]/u.test(line)) inHeader=false;
    for (const match of line.matchAll(labelled)) {
      const global=/^(?:全片|成片|本片|本集|单集|每集|整集|整片)/u.test(match[1]);
      const prefix=line.slice(0,match.index);
      if (!global && (!inHeader||shotContext.test(prefix)||/[。！？!?“「]/u.test(prefix))) continue;
      const time=durationAt(line.slice(match.index+match[0].length));
      if(time)candidates.add(time.seconds);
    }
    // Titles may carry the sole duration in parentheses, e.g. “第一集 雨夜追凶（定稿·3分钟）”.
    if (inHeader && /^(?:第[\d零〇一二三四五六七八九十百]+集|标题[:：]|片名[:：]|剧名[:：])/u.test(line)) {
      const field=line.match(/[（(·｜|]\s*([^()（）·｜|]+)\s*[）)]?\s*$/u);
      if (field) {
        const part=field[1].trim(), time=durationAt(part);
        if (time&&part.slice(time.end).trim()==='') candidates.add(time.seconds);
      }
    }
    if (/[。！？!?]/u.test(line)) inHeader=false;
  }
  return candidates.size===1 ? [...candidates][0] : null;
}
