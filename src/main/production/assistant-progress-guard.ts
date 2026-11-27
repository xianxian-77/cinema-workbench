import {createHash} from 'node:crypto';
import {assistantLimits} from '../../shared/assistant-limits';

export interface AssistantProgressState {
  stagnant: number;
  readAttempts: number;
  observations: Array<{key: string; output: string}>;
  mutations?: string[];
}

export type AssistantProgressObservation = {
  kind: 'tool';
  action: string;
  input: unknown;
  result: unknown;
  mutation: boolean;
  waiting?: boolean;
} | {kind: 'refusal'; reason: string};

export interface AssistantProgressResult {
  state: AssistantProgressState;
  decision: 'continue' | 'warn' | 'stop';
  reason?: string;
}

function fingerprint(value: unknown): string {
  const seen = new WeakSet<object>();
  function canonical(item: unknown): unknown {
    if (!item || typeof item !== 'object') return typeof item === 'bigint' ? String(item) : item;
    if (seen.has(item)) return '[circular]';
    seen.add(item);
    const result = Array.isArray(item) ? item.map(canonical) : Object.fromEntries(Object.entries(item).sort(([first], [second]) => first.localeCompare(second)).map(([key, entry]) => [key, canonical(entry)]));
    seen.delete(item);
    return result;
  }
  return createHash('sha256').update(JSON.stringify(canonical(value)) ?? 'undefined').digest('hex');
}

export function observeAssistantProgress(previous: AssistantProgressState | undefined, observation: AssistantProgressObservation): AssistantProgressResult {
  const state: AssistantProgressState = {
    stagnant: previous?.stagnant || 0,
    readAttempts: previous?.readAttempts || 0,
    observations: (previous?.observations || []).slice(-assistantLimits.progressObservations),
    mutations: (previous?.mutations || []).slice(-assistantLimits.progressObservations),
  };
  if (observation.kind === 'tool' && observation.waiting) return {state, decision: 'continue'};
  const metadata = observation.kind === 'tool' && (observation.action.startsWith('execution.') || observation.action === 'approval.respond');
  let repeatedMutation = false;
  if (observation.kind === 'tool' && observation.mutation && !metadata) {
    const key = fingerprint({action: observation.action, input: observation.input});
    repeatedMutation = state.mutations!.includes(key);
    state.mutations = [...state.mutations!.filter(entry => entry !== key), key].slice(-assistantLimits.progressObservations);
    if (!repeatedMutation) return {state: {...state, stagnant: 0, readAttempts: 0}, decision: 'continue'};
  }
  state.readAttempts += 1;
  if (observation.kind === 'refusal' || metadata || repeatedMutation) state.stagnant += 1;
  else {
    const key = fingerprint({action: observation.action, input: observation.input});
    const output = fingerprint(observation.result);
    const last = state.observations.find(entry => entry.key === key);
    const changed = last ? last.output !== output : !state.observations.some(entry => entry.output === output);
    state.stagnant = changed ? 0 : state.stagnant + 1;
    state.observations = [...state.observations.filter(entry => entry.key !== key), {key, output}].slice(-assistantLimits.progressObservations);
  }
  if (state.stagnant >= assistantLimits.progressStop || state.readAttempts >= assistantLimits.progressReadStop) {
    return {state, decision: 'stop', reason: '多轮执行仍未推进交付，已暂停并保留现有结果。请说明仍缺少的必要资料或具体阻碍，再选择下一步。'};
  }
  if (state.stagnant >= assistantLimits.progressWarning || state.readAttempts >= assistantLimits.progressReadWarning) {
    return {state, decision: 'warn', reason: '连续检查尚未推进交付。请沿用已有事实，完成可执行步骤；若缺少必要资料，请明确说明并结束本轮等待用户补充。'};
  }
  return {state, decision: 'continue'};
}
