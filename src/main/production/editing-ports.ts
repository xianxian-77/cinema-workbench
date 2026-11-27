import type { Store } from '../core/store';
import type { OpenFilmHost } from '../openfilm-host';
import type { ModelGateway } from '../../shared/model-execution';
import type { ProductionProject, ProductionStage, ProductionTask } from '../../shared/production-types';

export interface TimelineValidationPort {
  store: Pick<Store, 'get'>;
  options: {ffmpeg: string; ffprobe: string};
  resolveAsset(projectId: string, requested: string): Promise<{filename: string; root: string}>;
}

export interface OpenFilmPort extends TimelineValidationPort {
  store: Pick<Store, 'get' | 'query' | 'list'>;
  getProject(id: unknown): ProductionProject;
  projectRoot(id: unknown): string;
}

interface ExportTaskPort {
  saveProject(project: ProductionProject): ProductionProject;
  getTask(id: unknown): ProductionTask;
  newTask(project: ProductionProject, kind: 'export', targetId: string, prompt: string, inputRevisionIds: string[]): ProductionTask;
  saveTask(task: ProductionTask): ProductionTask;
  launchTask(task: ProductionTask, work: (signal: AbortSignal) => Promise<void>): Promise<void>;
  resetStages(project: ProductionProject, from: ProductionStage): void;
  uid(): string;
}

export interface OpenFilmActionPort extends OpenFilmPort, ExportTaskPort {
  store: Pick<Store, 'get' | 'query' | 'list' | 'put'>;
  options: TimelineValidationPort['options'] & {
    resourcesDir?: string;
    core: Pick<ModelGateway, 'runProduction'> & Partial<Pick<ModelGateway, 'runConversation' | 'runFrame'>>;
  };
  openFilmHost?: Pick<OpenFilmHost, 'open' | 'inspect' | 'render'>;
  timestamp(): string;
  recordTaskEvent(id: string, type: string, message: string): ProductionTask;
  withSubmissionLock<T>(key: string, work: () => Promise<T>): Promise<T>;
}

export interface TimelineActionPort extends TimelineValidationPort, ExportTaskPort {
  getProject(id: unknown): ProductionProject;
  projectRoot(id: unknown): string;
  shotOf(project: ProductionProject, id: unknown): ProductionProject['shots'][number];
}
