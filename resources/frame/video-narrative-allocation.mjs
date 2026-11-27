import {intersectSourceRanges} from './source-coordinates.mjs';

function unionOfRanges(ranges) {
  const result = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = result.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else result.push({...range});
  }
  return result;
}

function uncoveredText(source, span, coverage) {
  let cursor = span.start;
  for (const range of coverage) {
    if (range.end <= cursor) continue;
    if (range.start >= span.end) break;
    if (range.start > cursor) {
      const gap = source.slice(cursor, range.start);
      if (/[\p{L}\p{N}]/u.test(gap)) return gap.slice(0, 48);
    }
    cursor = Math.max(cursor, range.end);
    if (cursor >= span.end) return '';
  }
  const tail = source.slice(cursor, span.end);
  return /[\p{L}\p{N}]/u.test(tail) ? tail.slice(0, 48) : '';
}

// Validate the director's allocation. Time windows for progress are derived only
// after accepting the proposed cuts; they never feed back into the segment plan.
export function validateNarrativeAllocation(request, segments, bindings, origins) {
  const {approved_shots: shots, narrative_scenes: scenes} = request.production_context;
  const sceneByShot = new Map();
  scenes.forEach((scene, i) => {
    for (const id of scene.shot_ids || []) sceneByShot.set(id, i + 1);
  });
  const originById = new Map(origins.map(origin => [origin.unit_id, origin]));
  const source = request.source_script.text;
  const exactBindings = bindings.filter(binding => binding.status === 'exact');
  const boundStory = unionOfRanges(exactBindings.flatMap(binding => binding.ranges));
  const covered = new Set();
  const allRanges = [];
  const lastUse = new Map();
  let ownershipError;
  let lastShot = 0;
  const error = (message, index) => ({valid:false, errors:[{code:'video_program.allocation', path:index === undefined ? '/segments' : '/segments/'+index, message}]});
  for (const [i, segment] of segments.entries()) {
    const indices = segment.approved_shot_indices;
    if (!Array.isArray(indices) || (shots.length && !indices.length)) return error('请列出本段实际推进的已采用镜头编号。', i);
    const absolute = segment.source_ranges.flatMap(range => {
      const origin = originById.get(range.unit_id);
      return origin?.status === 'exact' ? [{start:origin.start+range.start, end:origin.start+range.end}] : [];
    });
    allRanges.push(...absolute);
    const sceneNumbers = new Set();
    for (const [j, n] of indices.entries()) {
      if (!Number.isInteger(n) || n < 1 || n > shots.length || n < lastShot || (j && n === lastShot)) return error('已采用镜头编号须有效、按剧情顺序排列；只有接续上段表演才可跨段共用镜头。', i);
      const binding = bindings[n-1];
      const local = binding?.status === 'exact' ? absolute.filter(a => binding.ranges.some(b => a.start < b.end && b.start < a.end)) : absolute;
      if (binding?.status === 'exact' && !local.length) return error('本段原文与所选镜头 '+n+' 的出处不符。', i);
      const previous = lastUse.get(n);
      if (previous && local.length && previous.end > local[0].start) {
        const continuing = segment.start_state && segment.end_state && segment.start_state !== segment.end_state && previous.brief !== segment.brief;
        if (!continuing || local.at(-1).end < previous.end) return error('镜头 '+n+' 再次引用前段原文。请划分逐字原文范围；持续表演共用出处时，请明确本段承接的状态与新变化。', i);
      }
      lastUse.set(n,{end:local.at(-1)?.end ?? 0,brief:segment.brief});
      lastShot=n;
      covered.add(n);
      const sceneNumber=sceneByShot.get(shots[n-1].id);
      if (sceneNumber) sceneNumbers.add(sceneNumber);
    }
    // Background outside all known shots is valid context. Inside a known
    // shot, only its owners may perform it. Shared ranges have multiple owners.
    const owners = indices.map(n => bindings[n - 1]);
    if (!ownershipError && owners.length && owners.every(binding => binding?.status === 'exact')) {
      const owned = unionOfRanges(owners.flatMap(binding => binding.ranges));
      for (const span of intersectSourceRanges(absolute, boundStory)) {
        const foreignText = uncoveredText(source, span, owned);
        if (foreignText) {
          ownershipError=error('本段引用了其他镜头的原文「'+foreignText+'」。请核对归属镜头和本段范围。', i);
          break;
        }
      }
    }
    segment.adopted_scene_slot=true;
    if (sceneNumbers.size===1) {
      segment.scene_index=[...sceneNumbers][0];
      const scene=scenes[segment.scene_index-1];
      if (scene.id) segment.scene_id=scene.id;
    } else segment.scene_indices=[...sceneNumbers];
  }
  const missing=shots.flatMap((_,i)=>covered.has(i+1)?[]:[i+1]);
  if (missing.length) return error('缺少已采用镜头 '+missing.join('、')+'，请把对应事件分配到片段。');
  if (ownershipError) return ownershipError;
  // Compare only the text actually bound to adopted shots. Headings and visual
  // settings outside these spans remain context and need no dedicated screen time.
  const united=unionOfRanges(allRanges);
  for (const binding of exactBindings) {
    for (const span of binding.ranges) {
      const missingText=uncoveredText(source,span,united);
      if (missingText) return error('镜头 '+binding.shot_index+' 的原文未覆盖完整，请核对「'+missingText+'」。');
    }
  }
  for (let i=0;i<segments.length;) {
    const start=i++, first=segments[start];
    if (!first.scene_index) continue;
    while (i<segments.length && segments[i].scene_index===first.scene_index) i++;
    const group=segments.slice(start,i), total=group.reduce((n,s)=>n+s.duration_sec,0);
    let elapsed=0;
    group.forEach((segment,j)=>{
      segment.part_index=j+1;
      segment.part_count=group.length;
      if(group.length>1) segment.scene_part={start_sec:elapsed,end_sec:elapsed+segment.duration_sec,duration_sec:total};
      elapsed+=segment.duration_sec;
    });
  }
  return {valid:true};
}
