const nonDialogueLabels = /^(?:标题|片名|主题|概述|梗概|时长|总时长|预计时长|目标时长|时间|地点|场景|场次|人物|角色|道具|画面|动作|景别|机位|运镜|焦距|镜头|镜头编号|声音|音效|音乐|配乐|风格|色彩|材质|背景|说明|备注|连续性|字幕|屏幕文字|叠字|节奏|旁注|来源|内景|外景|INT\.?|EXT\.?)(?:\s*\d.*)?$/i;
const speechCue = /(?:回答|低语|嘟囔|说道|问道|喊道|说|问|答|喊|叫|念|道)\s*[:：]?\s*$/u;
const narrationLabel = /^(?:原对白|对白|对话|台词)$/u;
const quoted = /“([^”\n]+)”|「([^」\n]+)」|『([^』\n]+)』|"([^"\n]+)"/gu;

function speakerFromPrefix(prefix, speakers, previous) {
  const clause = prefix.trim().split(/[。！？!?；;，,]/u).at(-1).trim();
  const cue = clause.match(speechCue);
  const label = clause.match(/^([^：:\n]{1,60})[:：]\s*$/u)?.[1]?.trim();
  if (!cue && !label) return undefined;
  let speaker = cue ? clause.slice(0, cue.index).trim() : label;
  speaker = speaker.replace(/(?:轻声|小声|大声|低声|又|接着|继续|笑着|哭着)$/u, '').trim();
  const known = [...speakers].sort((a,b)=>b.length-a.length).find(name=>speaker === name || speaker.endsWith(name));
  if (known) return known;
  if (!speaker) return previous || '原剧本';
  if (nonDialogueLabels.test(speaker) || /(?:写着|写道|显示|标着|印着|字样|文字|内容|原文|说明)$/u.test(speaker) || /^\d|^(?:第)?[一二三四五六七八九十百]+(?:幕|场|章|节)/u.test(speaker)) return undefined;
  return narrationLabel.test(speaker) ? '原剧本' : speaker;
}

/** UTF-16 ranges point only to authored speech, excluding quotes and following action. */
export function authoredDialogue(text, speakers = []) {
  const result = [];
  let lineOffset = 0;
  for (const line of text.split(/\n/u)) {
    let previous, consumed = 0;
    const matches = [...line.matchAll(quoted)];
    for (const match of matches) {
      const speaker = speakerFromPrefix(line.slice(consumed, match.index), speakers, previous);
      if (speaker) {
        const speech = match.slice(1).find(value=>value!==undefined);
        result.push({speaker,text:speech,start:lineOffset+match.index+1,end:lineOffset+match.index+1+speech.length});
        previous = speaker;
      }
      consumed = match.index + match[0].length;
    }
    if (!matches.length) {
      const label = line.match(/^\s*([^：:\n]{1,60})[:：]\s*(\S[\s\S]*)$/u);
      const speaker = label && speakerFromPrefix(label[1]+':', speakers);
      if (speaker && !/^(?:https?|ftp)$/i.test(speaker)) {
        const start = line.indexOf(label[2], line.indexOf(label[0]) + label[0].indexOf(label[1]) + label[1].length);
        result.push({speaker,text:label[2].trimEnd(),start:lineOffset+start,end:lineOffset+start+label[2].trimEnd().length});
      }
    }
    lineOffset += line.length + 1;
  }
  return result;
}
