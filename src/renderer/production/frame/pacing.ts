export const framePacingStages = ['建立', '推进', '变化', '高潮', '余韵'] as const;
export const defaultFrameWeights = [15, 20, 25, 25, 15];

/** Narrative stage names follow the actual stage count so extra stages stay nameable. */
export function pacingStageLabels(count: number): string[] {
  const total = Math.max(0, Math.floor(count));
  return Array.from({length: total}, (_, index) => framePacingStages[index] ?? `阶段${index + 1}`);
}

/**
 * The name of one narrative stage, addressed by its real stage number.
 * A sparse stage list keeps the position of the stage: stage 5 is still 「余韵」
 * even when stages 1–4 were skipped, so the label never shifts onto another stage.
 */
export function pacingStageLabel(count: number, stage: number): string {
  return pacingStageLabels(count)[stage - 1] ?? `阶段${stage}`;
}

export function frameWeights(value: unknown): number[] {
  return Array.isArray(value) && value.length > 0 && value.every(weight => Number.isInteger(weight) && weight >= 0) && value.reduce((sum, weight) => sum + weight, 0) === 100 ? [...value] : [...defaultFrameWeights];
}

export function pacingBoundaries(weights: number[]): number[] {
  const base = frameWeights(weights);
  return base.slice(0, -1).map((_, index) => base.slice(0, index + 1).reduce((sum, weight) => sum + weight, 0));
}

/** Crossing a neighbour collapses that phase; a later drag can restore it. */
export function movePacingBoundary(weights: number[], index: number, percent: number): number[] {
  const base = frameWeights(weights);
  const boundaryCount = base.length - 1;
  if (!Number.isInteger(index) || index < 0 || index >= boundaryCount || !Number.isFinite(percent)) return base;
  const boundaries = pacingBoundaries(base);
  boundaries[index] = Math.max(0, Math.min(100, Math.round(percent)));
  for (let i = index - 1; i >= 0; i--) boundaries[i] = Math.min(boundaries[i], boundaries[i + 1]);
  for (let i = index + 1; i < boundaryCount; i++) boundaries[i] = Math.max(boundaries[i], boundaries[i - 1]);
  return [...boundaries, 100].map((value, i) => value - (i ? boundaries[i - 1] : 0));
}

/** Kept for older callers; boundary edits may now collapse a stage to zero. */
export function minimumSceneWeight(total?:number|null):number {
  return total && Number.isFinite(total) && total>0 ? Math.min(20,Math.max(1,Math.ceil(100/total))) : 1;
}
export function moveFiveSceneBoundary(weights:number[],index:number,percent:number,_total?:number|null):number[] {
  return movePacingBoundary(weights,index,percent);
}

export function resizePacingStages(weights:number[],count:number):number[] {
  const base=frameWeights(weights);
  if(!Number.isInteger(count)||count<1)return base;
  if(count>=base.length)return [...base,...Array.from({length:count-base.length},()=>0)];
  return [...base.slice(0,count-1),base.slice(count-1).reduce((sum,weight)=>sum+weight,0)];
}

/** Largest remainders keep whole seconds equal to the requested total. */
export function pacingSeconds(total: number, weights: number[]): number[] {
  const duration = Math.max(0, Math.round(total));
  const base = frameWeights(weights);
  // The remainder must be computed with the same integer arithmetic as the main
  // process (frameStageBudgets). A floating point remainder such as 59.9999999999999943
  // sorts below an exact 60 and hands the extra second to a different stage, so the
  // renderer would offer a stage the main process never delivers.
  const seconds = base.map(weight => Math.floor(duration * weight / 100));
  const order = base.map((weight, index) => ({index, remainder: duration * weight % 100})).sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let left = duration - seconds.reduce((sum, value) => sum + value, 0), i = 0; i < left; i++) seconds[order[i].index]++;
  return seconds;
}

/**
 * The narrative stages this project actually delivers, derived the same way the
 * main process derives them: a stage is delivered when its weight is positive and
 * its largest-remainder budget is at least one second.
 *
 * The main process skips a zero-weight stage and a stage whose share floors down
 * to zero seconds, so the renderer must skip them too; otherwise the shot desk
 * would offer stages that no scene and no shot ever carries. A skipped stage
 * keeps its position, so the returned list holds real stage numbers.
 *
 * `duration` is the budget the main process spends: the requested target length
 * when the project has one, otherwise the actual length of the delivered shots.
 */
export function pacingDeliveredStages(weights: number[], duration: number | null | undefined): number[] {
  const base = frameWeights(weights);
  const budgets = duration !== null && duration !== undefined && Number.isFinite(duration) && duration > 0
    ? pacingSeconds(duration, base)
    : undefined;
  return base.flatMap((weight, index) => weight > 0 && (!budgets || budgets[index] > 0) ? [index + 1] : []);
}

/** Separate nearby grips vertically so zero-length phases remain reachable. */
export function pacingGripLayout(weights: number[], width: number) {
  const groups: Array<Array<{index: number; x: number}>> = [];
  const boundaries = pacingBoundaries(frameWeights(weights));
  boundaries.forEach((value, index) => {
    const x = Math.max(13, Math.min(width - 13, value * width / 100)), group = groups.at(-1);
    if (group && x - group[group.length - 1].x < 28) group.push({index, x});
    else groups.push([{index, x}]);
  });
  const height=Math.max(68,Math.max(...groups.map(group=>group.length))*26+8);
  const tops=Array.from({length:boundaries.length},()=>0);
  groups.forEach(group=>group.forEach(({index},order)=>{tops[index]=group.length===1?height-29:Math.round((height-group.length*26)/2+order*26);}));
  return {height,tops};
}
