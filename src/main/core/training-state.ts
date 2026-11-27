import type {SkillQuality, SkillRecord} from '../../shared/types';
import type {Store} from './store';
import {ensure} from './files';

export interface TrainingCheckpoint {round: number; generated: boolean;}
export interface TrainingState {
  root(id: string): string;
  setRoot(id: string, directory: string): void;
  clearRoot(id: string): void;
  checkpoint(id: string): TrainingCheckpoint | undefined;
  saveCheckpoint(id: string, checkpoint: TrainingCheckpoint): void;
  clearCheckpoint(id: string): void;
  draft(id: string): SkillRecord | undefined;
  saveDraft(id: string, skill: SkillRecord): void;
  clearDraft(id: string): void;
}

export const unverifiedQuality: Readonly<SkillQuality> = {structure: 'unverified', behavior: 'unverified', coverage: 'partial', human: 'pending'};

export function createTrainingState(store: Pick<Store,'get'|'put'|'delete'>): TrainingState {
  return {
    root(id) {const location = store.get<string>('job-path', id); ensure(location, '任务目录记录不存在'); return location;},
    setRoot: (id, directory) => store.put('job-path', id, directory),
    clearRoot: id => store.delete('job-path', id),
    checkpoint: id => store.get<TrainingCheckpoint>('checkpoint', id),
    saveCheckpoint: (id, checkpoint) => store.put('checkpoint', id, checkpoint),
    clearCheckpoint: id => store.delete('checkpoint', id),
    draft: id => store.get<SkillRecord>('skill-draft', id),
    saveDraft: (id, skill) => store.put('skill-draft', id, skill),
    clearDraft: id => store.delete('skill-draft', id),
  };
}
