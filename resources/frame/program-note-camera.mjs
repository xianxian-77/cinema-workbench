// Only author-written program planning notes belong here. A segment revision,
// screenplay, quoted line or model-generated prompt is not a source of global settings.
const localScope = /(?:第\s*[零〇一二两三四五六七八九十百\d]+\s*(?:个)?(?:镜|场|段|幕)|(?:本|这|该|当前|此|首|尾|末|上|下|最后一|开头一|结尾一|这一|那一)(?:个)?(?:镜头|片段|段|场|幕)|(?:片头|片尾|开场|收尾|高潮|结尾|序章|尾声)(?:部分|时|段|场|镜头)?|仅在|只在|仅限|仅对)/u;
const hypothetical = /(?:如(?:果|需)|除非|例如|比如|示例|举例|假设|若|可选|建议|尽量|仅供参考|不(?:要|是|再|必|用|需要|要求|限制|限定|强制|规定)|无(?:须|需|硬性要求)|取消|解除|撤销|忽略|作废|并非|不是|是否)/u;
const maxDuration = /(?:单镜(?:头)?|每(?:一)?(?:个)?镜(?:头)?|镜头)(?:的)?(?:时长|持续时间)?\s*(?:最长(?:时长)?(?:不(?:得|能)?超过)?|(?:不(?:得|能)?超过|最多|上限|≤))(?:为|是|设为|为止)?\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:秒|s\b)/iu;
const special = '(?:特殊(?:机位|视角|视点|镜头|拍摄角度))';
const share = '(?:百分之\\s*(\\d+(?:\\.\\d+)?)|(\\d+(?:\\.\\d+)?)\\s*%)';
const minimum = '(?:至少(?:要)?(?:占)?|最少|不少于|不低于|最低(?:占比|比例)?|必须(?:要)?(?:有|占|达到)?|大于等于|≥)';
const directShare = new RegExp(special+'(?:的)?(?:最低)?(?:覆盖率|占比|比例|覆盖比例|占镜数比例|占总镜数(?:的)?)?\\s*(?:'+minimum+'|(?:占(?:全片|总镜数|比)?|占比|比例|为|达到))?\\s*[:：]?\\s*'+share,'iu');
const targetShare = new RegExp('(?:'+minimum+'|全片|整片|整部影片)\\s*'+share+'[^，,。；;\\n]{0,42}'+special,'iu');
const longCount = /超过\s*(\d+(?:\.\d+)?)\s*(?:秒|s\b)[^，,。；;\n]{0,18}?(?:不(?:得|能)?超过|最多(?:只能|可以)?(?:有)?)\s*(\d+)\s*(?:个|镜)/iu;

export function authoredProgramRhythm(notes) {
  const values = new Map();
  function record(key, value, min, max) {
    if (Number.isFinite(value) && value >= min && value <= max) {
      const candidates = values.get(key) || new Set();
      candidates.add(value); values.set(key, candidates);
    }
  }
  // Keep development notes intelligible when a project contains alternative
  // proposals or a scoped exception. Never choose one conflicting value by order.
  const unquoted = String(notes || '').normalize('NFKC')
    .replace(/《[^》]*》|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*"/gu,' ')
    .replace(/(?:说(?:道)?|喊(?:道)?|问(?:道)?|回答(?:道)?|念道)\s*[:：][^。！？!?；;\n]*/gu,' ');
  let local = false;
  for (const sentence of unquoted.split(/[。！？!?；;\n]/u)) {
    if (!sentence.trim() || /^\s*(?:片名|剧名|标题|对白|台词|旁白|字幕|广播词|解说词|示例)\s*[:：]/u.test(sentence)) continue;
    let conditional = false;
    for (const clause of sentence.split(/[,，]/u)) {
      if (/(?:全片|整部影片|整片|全剧|全程|各段均|所有片段|每个片段|全局)/u.test(clause)) local = false;
      if (localScope.test(clause)) local = true;
      if (/(?:如果|假如|假设|例如|比如|示例|举例|除非|若)/u.test(clause)) conditional = true;
      if (local || conditional) continue;
      if (hypothetical.test(clause)) {
        // Explicitly withdrawing a previous unscoped instruction removes it, too.
        if (/(?:取消|解除|撤销|作废|不再要求)/u.test(clause)) {
          if (maxDuration.test(clause) || /镜头时长上限|单镜上限/u.test(clause)) values.delete('maxShotSec');
          if (/特殊(?:机位|视角|视点|镜头)/u.test(clause)) values.delete('specialViewRatio');
          if (longCount.test(clause)) {
            values.delete('longThresholdSec'); values.delete('maxLongShots');
          }
        }
        continue;
      }
      const cap = maxDuration.exec(clause);
      if (cap) record('maxShotSec', Number(cap[1]), 1, 120);
      const ratio = directShare.exec(clause) || targetShare.exec(clause);
      if (ratio && !/(?:至多|不(?:得|能)?超过|最多|上限|低于|少于|小于|≤)\s*(?:百分之)?\d/u.test(clause.replace(/(?:不少于|不低于)/gu,''))) {
        record('specialViewRatio', Number(ratio[1] ?? ratio[2]) / 100, 0, 1);
      }
      const long = longCount.exec(clause);
      if (long) {
        record('longThresholdSec', Number(long[1]), 0, 120);
        record('maxLongShots', Number(long[2]), 0, 10000);
      }
    }
  }
  const result = Object.fromEntries([...values].filter(([,set])=>set.size === 1).map(([key,set])=>[key,[...set][0]]));
  if (result.longThresholdSec === undefined || result.maxLongShots === undefined) {
    delete result.longThresholdSec; delete result.maxLongShots;
  }
  return result;
}
