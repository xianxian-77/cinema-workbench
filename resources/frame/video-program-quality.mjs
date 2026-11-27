// Explicit current requests only; these are planning budgets, never rejection gates.
export function videoRhythmLimits(request) {
  const text = String(request.notes || '');
  const max = text.match(/(?:单镜|每镜|镜头)[^。；\n]{0,10}?(?:最长|不超过|最多|上限)[为是\s]*(\d+(?:\.\d+)?)\s*(?:秒|s\b)/iu);
  const long = text.match(/超过\s*(\d+(?:\.\d+)?)\s*(?:秒|s\b)[^。；\n]{0,18}?(?:不超过|不能超过|不得超过|最多(?:只能|可以)?(?:有)?)\s*(\d+)\s*(?:个|镜)/iu);
  const special = text.match(/(?:至少|不少于|必须(?:要)?有)\s*(?:百分之)?(\d+(?:\.\d+)?)\s*%?[^。；\n]{0,30}特殊视角/u);
  const ratio = special ? Number(special[1])/100 : undefined;
  return {...(ratio !== undefined && ratio>=0 && ratio<=1 ? {specialViewRatio:ratio} : {}), ...(max ? {maxShotSec:Number(max[1])} : {}), ...(long ? {longThresholdSec:Number(long[1]), maxLongShots:Number(long[2])} : {})};
}
const exceeds = (actual, limit) => actual-limit > 1e-6;
const durations = segment => (segment.output?.timeline || []).map(shot => shot.end_sec-shot.start_sec);
export function videoSegmentBudget(request, outline, index, completed = []) {
  const limits = videoRhythmLimits(request), threshold = limits.longThresholdSec;
  if (limits.specialViewRatio !== undefined) {
    limits.specialViewScope = 'whole_program';
    limits.specialViewBasis = 'planning_only_not_verified';
    // Round once for the whole outline, never once per segment. A shot_plan
    // is a candidate design, not evidence that any special view was achieved.
    const plans = outline.segments.map(segment => segment.shot_plan);
    if (plans.length && plans.every(plan => Array.isArray(plan) && plan.length > 0 && plan.every(shot=>shot&&Number.isFinite(shot.duration_sec)&&shot.duration_sec>0&&typeof shot.event==='string'&&shot.event.trim()))) {
      limits.plannedProgramShotCount = plans.reduce((total, plan) => total + plan.length, 0);
      limits.plannedProgramSpecialShotTarget = Math.ceil(limits.plannedProgramShotCount * limits.specialViewRatio);
    }
  }
  if (threshold === undefined) return limits;
  const used = completed.flatMap(durations).filter(n => exceeds(n,threshold)).length;
  const remaining = Math.max(0, limits.maxLongShots-used);
  const pending = outline.segments.slice(index), total = pending.reduce((n,s) => n+s.duration_sec,0);
  // Reserve the remaining budget across future segments instead of granting it to each segment.
  const allocated = pending.map((s,i) => ({i, raw:total ? remaining*s.duration_sec/total : 0}));
  let rest = remaining-allocated.reduce((n,s) => n+Math.floor(s.raw),0);
  const order = [...allocated].sort((a,b)=>(b.raw%1)-(a.raw%1)||a.i-b.i);
  const bonuses = new Set(order.slice(0,rest).map(s=>s.i));
  return {...limits, usedLongShots:used, remainingLongShots:remaining, segmentMaxLongShots:Math.floor(allocated[0]?.raw || 0)+(bonuses.has(0)?1:0)};
}
export function videoProgramQuality(value, request, {outline,index,completed=[]} = {}) {
  const issues = [], limits = outline && index >= 0 ? videoSegmentBudget(request,outline,index,completed) : videoRhythmLimits(request);
  const parts = value.segments || [value], times = parts.flatMap(durations);
  if (limits.maxShotSec && times.some(n=>exceeds(n,limits.maxShotSec))) issues.push(`单镜最长要求${limits.maxShotSec}秒，实际有${times.filter(n=>exceeds(n,limits.maxShotSec)).length}镜超出；保留事件并重新切镜和分配秒数。`);
  const maxLong = limits.segmentMaxLongShots ?? limits.maxLongShots;
  if (maxLong !== undefined && times.filter(n=>exceeds(n,limits.longThresholdSec)).length>maxLong) issues.push(`本${outline?'段':'集'}超过${limits.longThresholdSec}秒的镜头最多${maxLong}个，实际${times.filter(n=>exceeds(n,limits.longThresholdSec)).length}个；后续段仍需保留预算。`);
  return issues;
}

export function videoSourceReviewWarnings(request,referenceIds) {
  return (request.production_context?.asset_story_review||[]).filter(review=>!referenceIds||referenceIds.includes(review.asset_id)).map(review=>`资产「${review.subject}」的新剧情描述与已有设计需要核对：${review.current_story_description}；旧描述：${review.saved_asset_description}。保留当前图片与历史，不以旧设计覆盖新剧情，也不声称图片已符合修改。`);
}
