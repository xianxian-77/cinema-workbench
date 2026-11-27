import type { Store } from "../core/store";
import type {ModelGateway} from '../../shared/model-execution';
import type {
  ProductionAdapters,
  ImageResult,
  ProductionProject,
  ProductionSettings,
  ProductionTask,
  WechatBridge,
} from "../../shared/production-types";
import type { createWechatBridge } from "./wechat";
// 纯类型环 T1（审计报告 §5.2.2）：下面这条 import type 会在编译期被擦除，
// 不产生运行时模块边，queue.ts 也不会反向在运行时依赖 contracts.ts。
import type { ProductionQueue } from "./queue";
import type { OpenFilmHost } from "../openfilm-host";

export interface SecretStore {
  get(): Promise<string | undefined>;
  set(value: string): Promise<unknown>;
}

export interface ProductionOptions {
  dataDir: string;
  movieSearchSettings?: import('./movie-search-settings').MovieSearchSettingsPort;
  resourcesDir?: string;
  ffmpeg: string;
  ffprobe: string;
  dreamina?: string;
  dreaminaCanvas?: string;
  imageSecrets: SecretStore;
  videoCodexSecrets?: SecretStore;
  wechatSecrets: SecretStore;
  core: Pick<ModelGateway,'runProduction'> & Partial<Pick<ModelGateway,'runFrame'|'runConversation'>> & {
    call(action: string, input?: unknown): Promise<unknown>;
    settings?(): import('../../shared/types').Settings;
    captureSkillIdentity?(skill: import('../../shared/types').SkillRecord): import('../core/skill-lifecycle').SkillReadIdentity;
    assertSkillIdentity?(expected: readonly import('../core/skill-lifecycle').SkillReadIdentity[]): void;
  };
  movies?: {
    search(query: string): Promise<unknown>;
    detail(sourceId: string, id: string): Promise<unknown>;
  };
  emit(): void;
  adapters?: ProductionAdapters;
  /** Controlled local renderer; injectable for isolated integration tests. */
  previsRenderer?: typeof import('./previs-renderer').renderPrevis;
  createWechat?: typeof createWechatBridge;
  openfilm?: OpenFilmHost;
}

export interface ProductionRuntime {
  store: Store;
  root: string;
  options: ProductionOptions;
  settings: ProductionSettings;
  adapters: ProductionAdapters;
  active: Map<string, AbortController>;
  queryControllers: Map<string, AbortController>;
  busyProjects: Set<string>;
  /** Narrow operations that may run beside another scoped operation in the same project. */
  busyScopes?: Set<string>;
  queue: ProductionQueue;
  uid(): string;
  timestamp(): string;
  getProject(id: unknown): ProductionProject;
  projectRoot(id: unknown): string;
  saveProject(project: ProductionProject): ProductionProject;
  saveTask(task: ProductionTask): ProductionTask;
  recordTaskEvent(id: string, type: string, message: string): ProductionTask;
  withSubmissionLock<T>(key: string, work: () => Promise<T>): Promise<T>;
  getTask(id: unknown): ProductionTask;
  assetOf(
    project: ProductionProject,
    id: unknown,
  ): ProductionProject["assets"][number];
  shotOf(
    project: ProductionProject,
    id: unknown,
  ): ProductionProject["shots"][number];
  normalizeProject(project: ProductionProject): ProductionProject;
  persistSettings(): void;
  setMovieSearchUrl(value: string): Promise<void>;
  resetStages(
    project: ProductionProject,
    from: import("../../shared/production-types").ProductionStage,
  ): void;
  resolveAsset(
    projectId: string,
    requested: string,
  ): Promise<{ filename: string; root: string }>;
  newTask(
    project: ProductionProject,
    kind: ProductionTask["kind"],
    targetId: string,
    prompt: string,
    inputRevisionIds: string[],
    options?: {deferSave: boolean},
  ): ProductionTask;
  skillInstructions(project: ProductionProject): Promise<string>;
  completeVideo(
    task: ProductionTask,
    result: Awaited<ReturnType<ProductionAdapters["videoQuery"]>>,
  ): Promise<ProductionTask>;
  completeImage(task: ProductionTask, result: ImageResult): Promise<ProductionTask>;
  launchTask(
    task: ProductionTask,
    work: (signal: AbortSignal) => Promise<void>,
  ): Promise<void>;
  isClosed(): boolean;
  closeStoreWhenIdle(): void;
  getWechat(): WechatBridge;
  openFilmHost?: OpenFilmHost;
}

export const UNHANDLED = Symbol("production-action-unhandled");
