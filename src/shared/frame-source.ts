export interface FrameSourceUnit {id: string; text: string;}
export interface FrameSourceMetadata extends FrameSourceUnit {kind: 'title' | 'scene-heading';}

/** Keep the historical raw IDs: metadata classification must never renumber saved citations. */
export function frameSourceUnits(script: string): FrameSourceUnit[] {
  const chunks: string[] = [];
  for (const line of script.replace(/\r\n?/g, '\n').split('\n').map(line => line.trim()).filter(Boolean)) {
    const points = [...line];
    for (let offset = 0; offset < points.length; offset += 600) chunks.push(points.slice(offset, offset + 600).join(''));
  }
  return chunks.map((text, index) => ({id: `S${String(index + 1).padStart(3, '0')}`, text}));
}

function plainHeading(text: string): string {return text.replace(/^#{1,6}\s+/, '').replace(/^\*\*(.+)\*\*$/, '$1').trim();}
function separatedSceneTime(value: string): string | undefined {
  const match = /^(?:第\s*[\d零一二三四五六七八九十百]+\s*场|场景?\s*[\d零一二三四五六七八九十百]+)\s*[·｜|]\s*([^·｜|]+)\s*[·｜|]\s*([^·｜|]+)$/u.exec(value);
  if (!match) return undefined;
  const location = match[1].trim(), time = match[2].trim();
  if (!location || !time || /[\s：:]/u.test(location + time)) return undefined;
  return time;
}
function sceneHeading(text: string): boolean {
  const value = plainHeading(text);
  // A heading and action/dialogue on the same line remain source prose in full.
  if (value.length > 120 || /[。！？!?；;，,“”「」『』]/.test(value)) return false;
  if (separatedSceneTime(value) !== undefined) return true;
  // Story-only output may leave an unspecified time out of an explicit scene
  // label. Require the separator and a compact location so trailing prose is
  // not swallowed as metadata merely because it starts with a scene number.
  if (/^(?:第\s*[\d一二三四五六七八九十百]+\s*场|场景?\s*[\d一二三四五六七八九十百]+)\s*[·｜|]\s*[^\s：:]{1,60}(?:\s+(?:DAY|NIGHT|DAWN|DUSK|日|夜|白天|夜晚|清晨|黄昏))?$/iu.test(value)) return true;
  return /^(?:第\s*[\d一二三四五六七八九十百]+\s*场|场景?\s*[\d一二三四五六七八九十百]+)[\s：:、.．-]+[^：:]+(?:\s|[-—·])(?:DAY|NIGHT|DAWN|DUSK|日|夜|白天|夜晚|清晨|黄昏)$/iu.test(value) ||
    /^(?:INT\.?|EXT\.?|INT\.?\s*\/\s*EXT\.?)\s+.+\s[-—–]\s(?:DAY|NIGHT|DAWN|DUSK|CONTINUOUS)$/i.test(value);
}

/** Only explicit screenplay headings establish a protected time; prose remains review evidence. */
export function frameSourceSceneTimes(script: string): Map<string, string> {
  const result = new Map<string, string>();
  let time = '';
  for (const unit of frameSourceUnits(script)) {
    if (sceneHeading(unit.text)) {
      const value = plainHeading(unit.text);
      time = separatedSceneTime(value) ?? value.match(/(?:^|\s|[-—–·])((?:DAY|NIGHT|DAWN|DUSK|CONTINUOUS|白天|夜晚|清晨|黄昏|日|夜))$/iu)?.[1] ?? '';
    }
    if (time) result.set(unit.id, time);
  }
  return result;
}

export function frameTimeMatches(heading: string, time: string): boolean {
  const aliases = [['DAY', '日', '白天', '日间'], ['NIGHT', '夜', '夜晚', '夜间'], ['DAWN', '清晨'], ['DUSK', '黄昏'], ['CONTINUOUS', '连续']];
  const values = aliases.find(group => group.some(value => value.toLowerCase() === time.toLowerCase())) || [time];
  if (time.toUpperCase() === 'DAY') values.push('清晨', '上午', '中午', '下午', '白昼');
  return values.some(value => new RegExp(`(?:^|\\s|[-—–·｜|])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'iu').test(heading.trim()));
}

/** Recognize explicit authored speech, without treating arbitrary quoted object names as dialogue. */
export function frameAuthoredDialogue(text: string, speakers: string[] = []): string[] {
  return authoredDialogue(text,speakers).map(line=>line.text);
}

/** Classify only explicit document structure; unknown short lines remain story evidence. */
export function frameSourceContext(script: string, titleHints: string[] = []): {units: FrameSourceUnit[]; body: FrameSourceUnit[]; metadata: FrameSourceMetadata[]} {
  const units = frameSourceUnits(script), metadata: FrameSourceMetadata[] = [];
  for (const [index, unit] of units.entries()) {
    if (sceneHeading(unit.text)) {metadata.push({...unit, kind: 'scene-heading'}); continue;}
    if (index !== 0 || units.length < 2) continue;
    const value = plainHeading(unit.text);
    const marked = /^#{1,6}\s+/.test(unit.text) || /^(?:片名|剧名|标题)[：:]/.test(value) || /^《[^》]+》$/.test(value);
    const knownTitle = titleHints.some(title => plainHeading(title) === value);
    const beforeScene = sceneHeading(units[1].text) && /^[^：:]{5,}[：:][^：:]+$/.test(value);
    // A plain generated title sits immediately before its first scene. Dialogue or a
    // complete narrative sentence must not disappear just because it opens a script.
    const possibleDialogue = !marked && /^[^：:]{1,4}[：:]/.test(value);
    if (value.length <= 80 && (!possibleDialogue || knownTitle) && !/[。！？!?；;，,“”「」『』]/.test(value) && (marked || knownTitle || beforeScene)) metadata.push({...unit, kind: 'title'});
  }
  const metadataIds = new Set(metadata.map(unit => unit.id));
  return {units, body: units.filter(unit => !metadataIds.has(unit.id)), metadata};
}

/** Display old citations honestly without moving them to a different paragraph. */
export function frameSourceEvidence(script: string, excerpts: string[], titleHints: string[] = []): {text: string; metadata: FrameSourceMetadata[]} {
  return createFrameSourceEvidence(script,titleHints)(excerpts);
}

export function createFrameSourceEvidence(script: string, titleHints: string[] = []) {
  const known = new Map(frameSourceContext(script,titleHints).metadata.map(unit => [unit.text, unit]));
  return (excerpts: string[]): {text: string; metadata: FrameSourceMetadata[]} => {
    const body: string[] = [], metadata: FrameSourceMetadata[] = [];
    for (const line of excerpts.flatMap(text => text.replace(/\r\n?/g, '\n').split('\n')).map(line => line.trim()).filter(Boolean)) {
      const context = known.get(line);
      if (context) {if (!metadata.some(unit => unit.id === context.id)) metadata.push({...context});}
      else body.push(line);
    }
    return {text: body.join('\n'), metadata};
  };
}
import {authoredDialogue} from '../../resources/frame/authored-dialogue.mjs';
