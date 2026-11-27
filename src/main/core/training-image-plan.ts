import type {Store} from './store';
import {sha256} from './files';

export interface TrainingImagePlan {prompt: string; skillHash: string; usageTokens: number;}

/** Freeze the compiled prompt before any paid request, including concurrent clicks and model retry recovery. */
export function createTrainingImagePlanner(store: Pick<Store,'get'|'put'>) {
  const active = new Map<string, Promise<TrainingImagePlan>>();
  return async (identity: unknown[], compile: () => Promise<TrainingImagePlan>): Promise<TrainingImagePlan> => {
    const key = sha256(JSON.stringify(identity));
    const previous = store.get<TrainingImagePlan>('training-image-plan', key);
    if (previous) return {...previous, usageTokens: 0};
    const waiting = active.get(key);
    if (waiting) return {...await waiting, usageTokens: 0};
    const work = (async () => {
      const result = await compile();
      store.put('training-image-plan', key, result);
      return result;
    })();
    active.set(key, work);
    try {return await work;} finally {active.delete(key);}
  };
}
