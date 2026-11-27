import {promptTimeRange as timeRange, promptShotStart as shotStart, promptSceneHeading as sceneHeading, structuredPromptShotStart, videoPromptLineMatches} from '../../src/shared/video-prompt-timing.ts';

const wholeTimeRange = new RegExp('^' + timeRange.source + '$', 'iu');
const structuredStart = new RegExp(structuredPromptShotStart.source, structuredPromptShotStart.flags + 'd');
const legacyHeading = /^[ \t]*【[^】\r\n]+】/gmu;
const storyHeading = /^[ \t　]*故事内容[ \t　]*[：:][ \t　]*/u;
const styleHeading = /^[ \t　]*风格[＋+ ]*概念[ \t　]*[：:][ \t　]*/u;
const sceneDescription = /^[ \t　]*分场描述[ \t　]*[：:][ \t　]*/u;
const assetConsistency = /^[ \t　]*资产一致性[ \t　]*[：:][ \t　]*/u;
const referenceHeading = /^[ \t　]*参考(?:图(?:片)?|素材)[ \t　]*[：:][ \t　]*/u;
const imageAlias = /^[ \t　]*[@＠]图(?:片)?[ \t　]*[\d０-９]+/u;
const mediaAlias = /^[ \t　]*[@＠](?:图(?:片)?|视频|音频)[ \t　]*[\d０-９]+/u;
const referenceDeclaration = /^[ \t　]*(?:[：:]|(?:为|作为|是)[^\r\n]*参考)/u;
const quoteEnd = new Map(Object.entries({'“':'”','‘':'’','「':'」','『':'』','（':'）','(':')','"':'"'}));

// Ignore structural-looking punctuation and timecodes inside authored speech.
function quotationMask(text) {
  const mask = new Uint8Array(text.length), ends = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    mask[i] = ends.length > 0;
    if (char === ends.at(-1)) ends.pop();
    else if (quoteEnd.has(char)) ends.push(quoteEnd.get(char));
  }
  return mask;
}

function lastLegacyHeading(text, mask) {
  let index = -1;
  for (const match of text.matchAll(legacyHeading)) {
    if (!mask[match.index]) index = match.index;
  }
  return index;
}

function field(label, raw, prefix = '') {
  const left = raw.length - raw.trimStart().length;
  const value = raw.slice(left).trimEnd();
  return {label, prefix:prefix + raw.slice(0, left), value, suffix:raw.slice(left + value.length)};
}

function preamble(text, hasShots, structured = false, placeholders = new Set()) {
  const sections = [];
  let leading = '', inReferences = false, recognized = false;
  const lines = text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/gu) || [];
  const hasStory = lines.some(line => storyHeading.test(line));
  let offset = 0;
  for (const line of lines) {
    const placeholder = placeholders.has(offset);
    offset += line.length;
    if (!line.trim() || placeholder) {
      const previous = sections.at(-1)?.fields.at(-1);
      if (previous) previous.suffix += line;
      else leading += line;
      continue;
    }
    const scene = structured && line.match(sceneHeading);
    const style = line.match(styleHeading);
    const description = structured && line.match(sceneDescription);
    const consistency = structured && line.match(assetConsistency);
    const story = description || line.match(storyHeading), ref = line.match(referenceHeading);
    const alias = line.match(structured ? mediaAlias : imageAlias);
    const isReference = ref || alias && (hasShots || hasStory || inReferences || referenceDeclaration.test(line.slice(alias[0].length)));
    const kind = scene ? 'scene' : style ? 'style' : story ? 'story' : isReference ? 'reference' : 'settings';
    const title = scene ? scene[1] : style ? '风格＋概念' : description ? '分场描述' : consistency ? '资产一致性'
      : {story:'故事内容', reference:'参考图', settings:'补充说明'}[kind];
    const heading = (scene || style || story || consistency || ref)?.[0] || '';
    const input = field(kind === 'reference' ? '参考说明' : title, line.slice(heading.length), leading + heading);
    if (scene || description || consistency) input.singleLine = true;
    const previous = sections.at(-1);
    const previousField = previous?.fields.at(-1);
    // An explicitly labelled reference may span several lines of direction.
    // Image declarations, story headings and time-coded shots start new fields.
    if ((!structured || !heading && !alias) && line.startsWith('　　') && previous?.kind === 'reference' && referenceHeading.test(previousField.prefix.trimStart())) {
      previousField.value += previousField.suffix + input.prefix + input.value;
      previousField.suffix = input.suffix;
      continue;
    }
    if (kind !== 'story' && kind !== 'scene' && kind !== 'style' && previous?.kind === kind && previous.title === title) {
      if (kind === 'settings') {
        const prior = previous.fields[0];
        prior.value += prior.suffix + input.prefix + input.value;
        prior.suffix = input.suffix;
      } else previous.fields.push(input);
    } else sections.push({kind, title, fields:[input]});
    leading = '';
    inReferences = kind === 'reference';
    if (kind !== 'settings') recognized = true;
  }
  return {sections, leading, recognized};
}

function structuredSections(text, shots, placeholders) {
  const {sections, leading} = preamble(text.slice(0, shots[0]?.index ?? text.length), !!shots.length, true, placeholders);
  let start = '0';
  for (const [index, match] of shots.entries()) {
    const number = match.groups.number.normalize('NFKC');
    const [cameraStart, cameraEnd] = match.indices.groups.camera;
    const [durationStart, durationEnd] = match.indices.groups.duration;
    const camera = field('镜头描述', match.groups.camera, (index === 0 ? leading : '') + text.slice(match.index, cameraStart));
    const duration = match.groups.duration;
    const end = decimalOperation(start, duration.normalize('NFKC'));
    const actionStart = match.index + match[0].length;
    const time = {label:'时间段', prefix:text.slice(cameraEnd, durationStart), value:duration, suffix:text.slice(durationEnd, actionStart)};
    const next = shots[index + 1]?.index ?? text.length;
    const actionFields = [];
    let cursor = actionStart;
    for (const placeholder of placeholders) {
      if (placeholder < cursor) continue;
      if (placeholder >= next) break;
      if (placeholder > cursor || !actionFields.length) actionFields.push(field('动作内容', text.slice(cursor, placeholder)));
      const line = text.slice(placeholder).match(/^[^\r\n]*(?:\r\n|\r|\n|$)/u)[0];
      actionFields.at(-1).suffix += line;
      cursor = placeholder + line.length;
    }
    if (cursor < next || !actionFields.length) actionFields.push(field('动作内容', text.slice(cursor, next)));
    camera.singleLine = camera.delimited = true;
    for (const action of actionFields) action.singleLine = !/[\r\n]/u.test(action.value);
    sections.push({kind:'shot', title:'镜头 ' + number, number, cuts:{start,end}, fields:[camera, time, ...actionFields]});
    start = end;
  }
  return sections;
}

export function documentPromptSections(document, edit) {
  const input = (label, value, singleLine = false) => ({label,value,singleLine});
  const group = (documentKey, kind, title, fields) => ({documentKey,kind,title,fields});
  const sections = [];
  if (edit || document.styleConcept !== undefined) sections.push(group('styleConcept','style','风格＋概念',[input('风格＋概念',document.styleConcept ?? '')]));
  const scene = group('sceneTitle','scene','分场' + (document.sceneNumber ?? ''),[input('分场标题',document.sceneTitle,true)]);
  if (edit) scene.fields.push(input('分场编号',document.sceneNumber ?? '',true));
  sections.push(scene,group('overview','story','分场描述',[input('分场描述',document.overview)]));
  if (edit || document.references.length) sections.push(group('references','reference','参考图',document.references.map(value=>input('参考说明',value))));
  if (edit || document.assetConsistency !== undefined) sections.push(group('assetConsistency','settings','资产一致性',[input('资产一致性',document.assetConsistency ?? '')]));
  if (edit || document.notes.length) sections.push(group('notes','settings','补充说明',document.notes.map(value=>input('补充说明',value))));
  let start = '0';
  for (const shot of document.shots) {
    const duration = shot.duration.toLocaleString('en-US',{useGrouping:false,maximumSignificantDigits:21});
    const end = decimalOperation(start, shot.duration.toFixed(9));
    const number = String(shot.number);
    sections.push({kind:'shot',title:'镜头 ' + number,number,cuts:{start,end},fields:[
      input('镜头描述',shot.camera), input('时间段',duration), input('动作内容',shot.action),
    ]});
    start = end;
  }
  return sections;
}

/** Split the generated display text without rewriting any of its source. */
export function compactVideoPrompt(text) {
  if (!text) return null;
  const structured = videoPromptLineMatches(text,structuredStart);
  const mask = quotationMask(text);
  const shots = [...text.matchAll(shotStart)].filter(match => !mask[match.index]);
  const placeholders = new Set(shots.filter(match=>!text.slice(match.index + match[0].length).match(/^[^\r\n]*/u)[0].trim()).map(match=>match.index));
  const hasScene = text.slice(0, structured[0]?.index ?? text.length).split(/\r\n|\r|\n/u).some(line => sceneHeading.test(line));
  if (hasScene && structured.length) return structuredSections(text, structured, placeholders);
  if (lastLegacyHeading(text, mask) !== -1) return null;
  const firstStructured = structured.findIndex(match => !mask[match.index]);
  const firstLegacy = shots.find(match=>!placeholders.has(match.index));
  if (firstStructured >= 0 && structured[firstStructured].index < (firstLegacy?.index ?? text.length)) {
    return structuredSections(text, structured.slice(firstStructured), placeholders);
  }
  if (hasScene && !shots.length) return structuredSections(text, [], placeholders);
  const {sections, leading, recognized} = preamble(text.slice(0, shots[0]?.index ?? text.length), !!shots.length);
  if (!shots.length && !recognized) return null;
  for (const [index, match] of shots.entries()) {
    const time = field('时间段', match.groups.time, (index === 0 ? leading : '') + match.groups.indent);
    time.suffix = match.groups.after;
    const content = text.slice(match.index + match[0].length, shots[index + 1]?.index ?? text.length);
    sections.push({kind:'shot', title:'镜头 ' + String(index + 1).padStart(2, '0'), fields:[time, field('镜头内容', content)]});
  }
  return sections;
}

/** A legacy prompt can end with editable shots below its last titled section. */
export function splitLegacyTimeline(text) {
  if (!text || text.search(legacyHeading) === -1) return null;
  const mask = quotationMask(text);
  const lastHeading = lastLegacyHeading(text, mask);
  if (lastHeading < 0) return null;
  const starts = [...text.matchAll(shotStart), ...videoPromptLineMatches(text, structuredStart)].sort((left,right)=>left.index-right.index);
  for (const match of starts) {
    if (match.index > lastHeading && !mask[match.index]) {
      return {preamble:text.slice(0, match.index), timeline:text.slice(match.index)};
    }
  }
  return null;
}

function timeParts(section) {
  if (section?.kind !== 'shot') return null;
  return wholeTimeRange.exec(section.fields[0].value)?.groups ?? null;
}

export function shotTiming(section) {
  const parts = section?.cuts ?? timeParts(section);
  if (!parts) return null;
  const start = Number(parts.start), end = Number(parts.end);
  return Number.isFinite(start) && Number.isFinite(end) ? {start, end} : null;
}

function seconds(input) {
  if (typeof input === 'number') return Number.isFinite(input) ? input : NaN;
  if (typeof input !== 'string' || !/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(input.trim())) return NaN;
  const value = Number(input);
  return Number.isFinite(value) ? value : NaN;
}

function timeDigits(value, original) {
  if (Number(original) === value) return original;
  return padTimeDigits(value.toLocaleString('en-US', {
    useGrouping:false, maximumSignificantDigits:21,
  }), original);
}

function padTimeDigits(value, original) {
  const [originalWhole, originalFraction = ''] = original.split('.');
  const [whole, fraction = ''] = value.split('.');
  const paddedWhole = /^0\d/u.test(originalWhole) ? whole.padStart(originalWhole.length, '0') : whole;
  const paddedFraction = fraction.padEnd(originalFraction.length, '0');
  return paddedWhole + (paddedFraction && '.' + paddedFraction);
}

function decimalOperation(left, right, subtract = false) {
  const [leftWhole, leftFraction = ''] = left.split('.');
  const [rightWhole, rightFraction = ''] = right.split('.');
  const scale = Math.max(leftFraction.length, rightFraction.length);
  const leftDigits = BigInt(leftWhole + leftFraction.padEnd(scale, '0'));
  const rightDigits = BigInt(rightWhole + rightFraction.padEnd(scale, '0'));
  const result = String(subtract ? leftDigits - rightDigits : leftDigits + rightDigits).padStart(scale + 1, '0');
  if (!scale) return result;
  const fraction = result.slice(-scale).replace(/0+$/u, '');
  return result.slice(0, -scale) + (fraction && '.' + fraction);
}

function writeStructuredTiming(section, start, end) {
  const time = section.fields[1];
  const duration = decimalOperation(end, start, true);
  const original=time.value.normalize('NFKC');
  if(decimalOperation(original,'0')!==duration)time.value=padTimeDigits(duration,original);
  section.cuts = {start,end};
}

function setStructuredTiming(previous, section, next, start, end) {
  const oldStart = Number(section.cuts.start), oldEnd = Number(section.cuts.end);
  if ((!previous && start !== 0) || (previous && (!previous.cuts || Number(previous.cuts.start) >= start))
    || (next && (!next.cuts || Number(next.cuts.end) <= end))) return false;
  const startDigits = timeDigits(start, section.cuts.start);
  const endDigits = timeDigits(end, section.cuts.end);
  if (previous && start !== oldStart) writeStructuredTiming(previous, previous.cuts.start, startDigits);
  if (next && end !== oldEnd) writeStructuredTiming(next, endDigits, next.cuts.end);
  writeStructuredTiming(section, startDigits, endDigits);
  return true;
}

function writeTiming(section, start, end) {
  const parts = timeParts(section);
  section.fields[0].value = timeDigits(start, parts.start) + parts.separator
    + timeDigits(end, parts.end) + parts.unit;
}

/** Move shared cuts with their shot. Validate every affected range before writing. */
export function setShotTiming(sections, section, range) {
  const shots = sections.filter(item => item.kind === 'shot'), index = shots.indexOf(section);
  const current = shotTiming(section);
  if (index < 0 || !current) return false;
  const start = seconds(range.start), end = seconds(range.end);
  if (!(start >= 0 && start < end)) return false;
  if (section.cuts) return setStructuredTiming(shots[index - 1], section, shots[index + 1], start, end);
  const previous = shotTiming(shots[index - 1]), next = shotTiming(shots[index + 1]);
  const movePrevious = previous && previous.end === current.start;
  const moveNext = next && next.start === current.end;
  if (previous && (movePrevious ? previous.start >= start : previous.end > start)) return false;
  if (next && (moveNext ? next.end <= end : next.start < end)) return false;
  if (movePrevious) writeTiming(shots[index - 1], previous.start, start);
  if (moveNext) writeTiming(shots[index + 1], end, next.end);
  writeTiming(section, start, end);
  return true;
}

/** A duration may be inferred only from an ordered timeline with valid ranges. */
export function timelineEnd(sections) {
  let lastEnd = null;
  for (const section of sections) {
    if (section.kind !== 'shot') continue;
    const timing = shotTiming(section);
    if (!timing || timing.start >= timing.end || (lastEnd !== null && timing.start < lastEnd)) return null;
    lastEnd = timing.end;
  }
  return lastEnd;
}

/** Close the deleted interval while preserving any existing pauses between shots. */
export function deletePromptShot(sections, section) {
  const shots = sections.filter(item => item.kind === 'shot');
  const index = shots.indexOf(section);
  if (index < 0) return false;
  if (shots.length > 1 && timelineEnd(shots) === null) return false;
  const {start, end} = shotTiming(section);
  const shift = value => Number((value - (end - start)).toPrecision(15));
  for (const [offset, following] of shots.slice(index + 1).entries()) {
    const timing = shotTiming(following);
    if (following.cuts) {
      const number=String(BigInt(section.number)+BigInt(offset)).padStart(section.number.length,'0');
      const camera=following.fields[0];
      if(camera.prefix)camera.prefix=camera.prefix.replace(/(镜头\s*)[0-9０-９]+(?=[ \t]*[｜|│∣¦]\s*$)/u,(_,label)=>label+number);
      following.number=number;following.title='镜头 '+number;
      const length=decimalOperation(section.cuts.end,section.cuts.start,true);
      following.cuts={start:decimalOperation(following.cuts.start,length,true),end:decimalOperation(following.cuts.end,length,true)};
    }else{
      writeTiming(following, shift(timing.start), shift(timing.end));
      following.title = '镜头 ' + String(index + offset + 1).padStart(2, '0');
    }
  }
  sections.splice(sections.indexOf(section), 1);
  return true;
}

export function appendPromptShot(sections) {
  const shots = sections.filter(section => section.kind === 'shot');
  const last = shots.at(-1);
  const native = sections.some(section=>section.documentKey);
  const source = native ? '' : sections.flatMap(section => section.fields)
    .map(input => input.prefix + input.value + input.suffix).join('');
  const newline = source.includes('\r\n') ? '\r\n' : source.match(/[\n\r]/u)?.[0] ?? '\n';
  const leading = source && !/[\n\r]$/u.test(source) ? newline : '';
  if (last?.cuts || !last && sections.some(section => section.kind === 'scene')) {
    const number = last ? String(BigInt(last.number.normalize('NFKC')) + 1n).padStart(last.number.length, '0') : '1';
    const start = last?.cuts.end ?? '0';
    const section = {kind:'shot', title:'镜头 ' + number, number, cuts:{start,end:decimalOperation(start, '1')}, fields:[
      {label:'镜头描述', prefix:leading + '镜头' + number + '｜', value:'', suffix:'', singleLine:!native, delimited:!native},
      {label:'时间段', prefix:'｜', value:'1', suffix:'秒｜'},
      {label:'动作内容', prefix:'', value:'', suffix:'', singleLine:!native},
    ]};
    sections.push(section);
    return section;
  }
  const previous = timeParts(last);
  let time = '0-1s';
  if (previous) {
    // Increment the integer part so a cut at 0.14 seconds ends at exactly 1.14.
    const [whole, fraction] = previous.end.split('.');
    const end = String(BigInt(whole) + 1n).padStart(whole.length, '0') + (fraction ? '.' + fraction : '');
    time = previous.end + previous.separator + end + previous.unit;
  }
  const section = {
    kind:'shot', title:'镜头 ' + String(shots.length + 1).padStart(2, '0'),
    fields:[{label:'时间段', prefix:leading, value:time, suffix:' '}, field('镜头内容', '')],
  };
  sections.push(section);
  return section;
}
