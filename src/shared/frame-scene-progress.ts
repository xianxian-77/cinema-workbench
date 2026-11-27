interface SceneSlot {
  adopted_scene_slot?: boolean;
  scene_index?: number;
  scene_indices?: number[];
  scene_part?: {start_sec:number;end_sec:number;duration_sec:number};
}

/** Only report scene progress for an outline tied to the adopted breakdown. */
export function frameSceneSegmentCounts(slots?: readonly (SceneSlot | undefined)[]): number[] | undefined {
  if (!slots?.length) return;
  const counts:number[] = [];
  let previousEnd = 0;
  for (const slot of slots) {
    if (!slot?.adopted_scene_slot || Array.isArray(slot.scene_indices)) return;
    const range = slot.scene_part;
    if (range && (range.start_sec !== previousEnd || range.end_sec <= range.start_sec || range.end_sec > range.duration_sec)) return;
    if (!range && previousEnd) return;
    // Older saved outlines identify a scene by its local time range, which starts over at zero.
    const scene = slot.scene_index ?? (range?.start_sec ? counts.length : counts.length + 1);
    if (scene === counts.length + 1) counts.push(1);
    else if (scene === counts.length && scene > 0) counts[scene - 1]++;
    else return;
    previousEnd = range && range.end_sec < range.duration_sec ? range.end_sec : 0;
  }
  if (!previousEnd) return counts;
}

/** Mixed-scene allocations need a segment-indexed map because one segment can serve two scenes. */
export function frameSegmentSceneIndices(slots?:readonly (SceneSlot|undefined)[]):number[][]|undefined {
  if(!slots?.some(slot=>Array.isArray(slot?.scene_indices)))return;
  return slots.map(slot=>{
    if(!slot?.adopted_scene_slot)return [];
    const indices=slot.scene_indices??(slot.scene_index===undefined?[]:[slot.scene_index]);
    if(!indices.every(index=>Number.isInteger(index)&&index>0))return [];
    return [...new Set(indices)].sort((a,b)=>a-b);
  });
}
