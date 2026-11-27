export interface ProgramErrorPresentation {
  reasons: string[];
  /** The exact saved error, including source quotations and technical fields. */
  details: string;
}

type ErrorRecord = Record<string, unknown>;
const record = (value: unknown): value is ErrorRecord => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());

// Saved errors can be plain JSON or an Error message followed by a JSON report.
// Read a balanced value rather than using a greedy regexp over quoted source text.
function structuredError(raw: string): unknown {
  try { return JSON.parse(raw); } catch { /* Try the report after the host's prefix. */ }
  const start = raw.search(/[\[{]/u);
  if (start < 0) return undefined;
  const stack: string[] = [];
  let quoted = false, escaped = false;
  for (let index = start; index < raw.length; index++) {
    const char = raw[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '[' || char === '{') stack.push(char);
    else if (char === ']' || char === '}') {
      const opening = stack.pop();
      if (opening !== (char === ']' ? '[' : '{')) return undefined;
      if (!stack.length) {
        try { return JSON.parse(raw.slice(start, index + 1)); } catch { return undefined; }
      }
    }
  }
  return undefined;
}

const knownReasons: Record<string, string> = {
  'source_constraint.one_take': '一镜到底的镜头安排未通过校验。',
  'source_constraint.screen_text': '画面文字未通过原稿要求校验。',
  'source_constraint.no_music': '配乐安排未通过原稿要求校验。',
  'source_constraint.event_duration': '事件时长未通过原稿要求校验。',
  'source_constraint.sound_count': '声音次数未通过原稿要求校验。',
  'video_program.json': '返回的制作方案格式不完整。',
  'video_program.schema': '返回的制作方案缺少必要内容。',
  'video_program.timing': '制作方案的时长未通过校验。',
  'video_program.references': '制作方案的图片引用未通过校验。',
  'video_program.coverage': '制作方案的原文覆盖未通过校验。',
  'video_program.dialogue': '制作方案的对白未通过校验。',
};

function errorReason(value: ErrorRecord): string | undefined {
  const code = typeof value.code === 'string' ? value.code : '';
  let message = text(value.message) ? value.message.trim() : knownReasons[code];
  if (!message) return undefined;
  // source-constraints appends this exact quote to its human-readable reason.
  // Remove only the duplicated known suffix, never a quote inside the reason.
  if (code.startsWith('source_constraint.') && record(value.source) && text(value.source.unit_id) && text(value.source.text)) {
    const suffix = `；原文 ${value.source.unit_id}「${value.source.text}」`;
    if (message.endsWith(suffix)) message = message.slice(0, -suffix.length).trim();
  }
  const path = typeof value.path === 'string' ? value.path : '';
  const locations = [...path.matchAll(/\/(segments|timeline)\/(\d+)(?=\/|$)/gu)];
  if (locations.length) message = `${locations.map(([,kind,index])=>`${kind==='segments'?'片段':'镜头'} ${Number(index)+1}`).join(' · ')}：${message}`;
  return message;
}

function collectReasons(value: unknown, depth = 0): string[] {
  if (depth > 6) return [];
  if (Array.isArray(value)) return value.flatMap(item => collectReasons(item, depth + 1));
  if (text(value)) return [value.trim()];
  if (!record(value)) return [];
  // Traverse error envelopes only: source / request / candidate are evidence,
  // not additional errors and must never be surfaced as inferred diagnoses.
  const children = ['errors', 'error', 'cause'].flatMap(key => collectReasons(value[key], depth + 1));
  if (children.length) return children;
  const reason = errorReason(value);
  return reason ? [reason] : [];
}

/** Display-only; never modifies stored errors, rules, retry state or user data. */
export function formatProgramError(raw: string): ProgramErrorPresentation {
  if (/^(?:AbortError:\s*)?This operation was aborted[.!]?$/i.test(raw.trim())) {
    return {reasons: ['编写已中断，已完成片段保留。'], details: raw};
  }
  const structured = structuredError(raw);
  const reasons = structured === undefined ? [] : collectReasons(structured);
  return {
    reasons: [...new Set(reasons.length ? reasons : [structured === undefined ? raw.trim() || '未能完成编写。' : '未能完成编写，请查看完整错误信息。'])],
    details: raw,
  };
}
