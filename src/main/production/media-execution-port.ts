import type {ProductionTask, ProductionProject, ProductionAdapters, ImageResult, VideoReferenceInput} from '../../shared/production-types';

export interface PrevisImageInputs {
  assetIds: readonly string[];
  revisionIds: readonly string[];
  paths: readonly string[];
}

export interface VideoAcceptancePort {
  options: {ffmpeg: string; ffprobe: string};
  getProject(id: unknown): ProductionProject;
  getTask(id: unknown): ProductionTask;
  saveTask(task: ProductionTask): ProductionTask;
  resolveAsset(projectId: string, requested: string): Promise<{filename: string; root: string}>;
}

export interface MediaExecutionPort {
  frameVideoSource?(taskId:string):{projectId:string;program:NonNullable<ProductionProject['frame']>['programs'][number]}|undefined;
  resourcesDir?: string;
  ffmpeg: string;
  ffprobe: string;
  getProject(id: unknown): ProductionProject;
  getTask(id: unknown): ProductionTask;
  saveTask(task: ProductionTask): ProductionTask;
  projectTasks(projectId: string): ProductionTask[];
  projectRoot(id: unknown): string;
  resolveAsset(projectId: string, requested: string): Promise<{filename: string; root: string}>;
  applySkill(task: ProductionTask, signal: AbortSignal): Promise<void>;
  assertSkillCurrent(task: ProductionTask): void;
  reserveSubmission(taskId: string): void;
  validatePrevis(projectId: string, video: VideoReferenceInput, duration: number, signal?: AbortSignal, images?: PrevisImageInputs): Promise<string>;
  recordTaskEvent(id: string, type: string, message: string): ProductionTask;
  submitImage(input: Parameters<ProductionAdapters['imageGenerate']>[0]): Promise<ImageResult>;
  submitVideo: ProductionAdapters['videoSubmit'];
  completeImage(task: ProductionTask, result: ImageResult): Promise<ProductionTask>;
  completeVideo(task: ProductionTask, result: Awaited<ReturnType<ProductionAdapters['videoSubmit']>>): Promise<ProductionTask>;
  isClosed(): boolean;
}

export function videoAcceptancePort(port: MediaExecutionPort): VideoAcceptancePort {
  return {
    options: {ffmpeg: port.ffmpeg, ffprobe: port.ffprobe},
    getProject: port.getProject,
    getTask: port.getTask,
    saveTask: port.saveTask,
    resolveAsset: port.resolveAsset,
  };
}
