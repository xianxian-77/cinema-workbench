export type TemplateKind = 'general' | 'film';
export type TemplateChoice = TemplateKind | 'auto';
export type JobStatus = 'queued' | 'running' | 'stopped' | 'failed' | 'review' | 'completed';
export type CheckState = 'unverified' | 'passed' | 'failed';

export interface ModelProfile { reasoningEffort?: import('./video-codex-settings').VideoCodexSettings['reasoningEffort']; textProtocol?: "responses" | "chat-completions"; frameProtocol?: "responses" | "chat-completions"; frameRequestLimits?: import('./frame-request-limits').FrameRequestLimits; baseUrl: string; model: string; hasKey: boolean; }
export interface Settings {
  author: string;
  workspacePath: string;
  provider: ModelProfile;
  nasPath: string;
  nasId: string;
  movieSearchUrl: string;
  keyStorage: 'encrypted' | 'session' | 'none';
}
export interface SourceInput { kind: 'text' | 'file' | 'url'; value: string; name?: string; startSeconds?: number; endSeconds?: number; }
export interface VideoOptions {
  startSeconds: number;
  endSeconds?: number;
  intervalSeconds: number;
  maxFrames: number;
  continuous: boolean;
  samplingMode?: 'interval' | 'distributed';
}
export interface FrameSample { id: string; path: string; seconds: number; sourceId: string; }
export interface PreparedSource {
  id: string; name: string; kind: SourceInput['kind']; original: string;
  status: 'ready' | 'failed' | 'limited'; detail: string;
  localPath?: string; textPath?: string; frames: FrameSample[];
  visualOnly: boolean;
  sampling?: {mode: 'interval' | 'distributed'; requestedInterval: number; actualInterval: number; requestedFrames: number; extractedFrames: number; nextStartSeconds?: number};
}
export interface NewJob {
  title: string; slug: string; template: TemplateChoice; goal: string;
  autoPlan?: boolean; autoPlanHint?: string;
  baseSkillId?: string; supplement?: boolean;
  sources: SourceInput[]; tests: string[]; maxRounds: number;
  videoOptions: VideoOptions;
}
export interface LogEntry { at: string; level: 'info' | 'error' | 'warning'; text: string; }
export interface TestCaseResult { name: string; passed: boolean; detail: string; }
export interface TestReport {
  round: number; structure: CheckState; behavior: CheckState;
  cases: TestCaseResult[]; summary: string; createdAt: string;
  skillVersion?: string;
  coverage?: Partial<Record<"image" | "script" | "video-prompt" | "boundary" | "temporal", CheckState>>;
}
export interface TrainingJob {
  id: string; title: string; status: JobStatus; stage: string;
  round: number; maxRounds: number; createdAt: string; updatedAt: string;
  skillId?: string; error?: string; logs: LogEntry[]; reports: TestReport[];
  sources: PreparedSource[]; request: NewJob; usageTokens?: number;
  progress?: {phase: 'samples' | 'rules' | 'validation'; total: number; saved: number; excluded?: number; remaining: string[]};
  retry?: {attempts: number; retryAt: string; reason: 'rate-limit' | 'network' | 'server' | 'payload'; lastError: string};
  validation?: {version: string; root: string};
}
/**
 * 人工复核被作废的记录。
 *
 * 历史上「重新验证」「修订文字」「补核验帧」都会把此前的人工复核静默重置，
 * 模型和用户都不知道复核已经作废，于是拿着旧结论继续往下走。
 * 这里把作废事实显式带上：作废前状态、原因，以及必须重新人工复核。
 */
export interface SkillReviewInvalidation {
  /** 作废前的人工复核状态。 */
  previousHuman: 'pending' | 'approved';
  /** 触发作废的动作。 */
  action: string;
  /** 面向用户的中文原因。 */
  reason: string;
  /** 是否必须重新人工复核。 */
  requiresReview: true;
}
export interface SkillQuality {
  structure: CheckState; behavior: CheckState;
  coverage: 'partial' | 'declared'; human: 'pending' | 'approved';
}
export interface SkillRecord {
  id: string; title: string; slug: string; version: string; template: TemplateKind;
  description: string; root: string; createdAt: string; updatedAt: string;
  sourceJobId?: string; quality: SkillQuality;
  review?: {version: string; at: string; behavior: CheckState; acceptedBehaviorFailures: boolean; contentHash?: string};
  /** 最近一次作废人工复核的事实（写入 Skill 记录，供助手与用户看到）。 */
  reviewInvalidated?: SkillReviewInvalidation;
}
export interface FileEntry { path: string; bytes: number; }
export interface SkillDetail { skill: SkillRecord; files: FileEntry[]; }
export interface SkillRelease {
  skillId: string; slug: string; title: string; version: string; releaseId: string;
  author: string; createdAt: string; description: string; sha256: string;
  template: TemplateKind; filesCount: number; quality: SkillQuality;
  review?: SkillRecord['review'];
  packagePath?: string;
}
export interface DependencyStatus { name: string; ready: boolean; path: string; detail: string; state?: 'installing' | 'failed'; }
export interface ProviderTestResult { kind: 'text' | 'generation' | 'tools' | 'vision'; passed: boolean; detail: string; }
export interface Bootstrap {
  /** Main-process startup identity, never a saved or renderer-controlled setting. */
  readonly testMode?: boolean;
  settings: Settings; jobs: TrainingJob[]; skills: SkillRecord[];
  releases: SkillRelease[]; dependencies: DependencyStatus[]; version: string;
}
export interface NasTestResult { passed: boolean; detail: string; libraryId?: string; blockerCode?: string; }
export interface NasLocation { name: string; path: string; }
export interface NasConnectionStatus {
  state: 'idle' | 'searching' | 'connected' | 'multiple' | 'offline';
  detail: string;
  servers?: string[];
}
export interface MovieLocation { url: string; local: boolean; version?: string; }
export type LibraryFolderKind = 'projects' | 'assets' | 'skills';
export interface LibraryFolder { kind: LibraryFolderKind; path: string; exists: boolean; }
export interface LibraryOverview {
  connected: boolean; root: string; initialized: boolean; folders: LibraryFolder[];
  detail: string; libraryId?: string;
  /** 不可用时的稳定错误码；手机端按码识别桌面专属阻塞，不看文案。 */
  blockerCode?: string;
}

export interface ApiContract {
  'production.call': {input: import('./production-types').ProductionRequest; output: unknown};
  'production.asset': {input: {projectId: string; path: string}; output: string};
  'production.mediaBytes': {input: {projectId: string; path: string}; output: Uint8Array};
  'production.download': {input: {projectId: string; path: string; name?: string}; output: string | null};
  bootstrap: {input: undefined; output: Bootstrap};
  'settings.saveTextModel': {input: {baseUrl: string; model: string; apiKey?: string}; output: Settings};
  'settings.save': {input: {author: string; workspacePath: string; nasPath?: string; movieSearchUrl?: string; provider: {baseUrl: string; model: string; apiKey?: string; frameProtocol?: "responses" | "chat-completions"; frameRequestLimits?: import('./frame-request-limits').FrameRequestLimits}}; output: Settings};
  'provider.test': {input: {kind: ProviderTestResult['kind']}; output: ProviderTestResult};
  'dialog.files': {input: {kind?: 'sources' | 'zip' | 'scripts' | 'images' | 'videos' | 'frame'} | undefined; output: string[]};
  'dialog.referenceImages': {input:undefined; output:{path:string; thumbnail:string}[]};
  'dialog.directory': {input: {purpose: 'nas'} | undefined; output: string | null};
  'jobs.create': {input: NewJob; output: TrainingJob};
  'jobs.get': {input: {id: string}; output: TrainingJob};
  'jobs.stop': {input: {id: string}; output: TrainingJob};
  'jobs.resume': {input: {id: string; restartRetry?: boolean}; output: TrainingJob};
  'jobs.update': {input: {id: string; text: string; urls: string[]; maxFrames?: number; template?: TemplateKind}; output: TrainingJob};
  'jobs.delete': {input: {id: string}; output: void};
  'jobs.asset': {input: {id: string; path: string}; output: string};
  'skills.get': {input: {id: string}; output: SkillDetail};
  'skills.read': {input: {id: string; path: string}; output: string};
  'skills.preview': {input: {id: string; path: string}; output: string};
  'skills.write': {input: {id: string; path: string; content: string}; output: SkillRecord};
  'skills.import': {input: {path: string}; output: SkillRecord};
  'skills.export': {input: {id: string}; output: {path: string; sha256: string}};
  'skills.review': {input: {id: string; approved: boolean; expectedVersion?: string; acceptBehaviorFailures?: boolean}; output: SkillRecord};
  'skills.validate': {input: {id: string}; output: TrainingJob};
  'skills.delete': {input: {id: string}; output: void};
  'skills.supplement': {input: {id: string; sources: SourceInput[]; videoOptions: VideoOptions; instruction?: string}; output: TrainingJob};
  'skills.tryPrompt': {input: {id: string; projectId?: string; brief?: string; projectContext?: string; references?: string[]; referenceAssetIds?: string[]; visualMode?: 'default' | 'giant-architecture'}; output: {prompt: string}};
  'skills.try': {input: {id: string; projectId?: string; requestKey?: string; prompt?: string; brief?: string; projectContext?: string; references?: string[]; referenceAssetIds?: string[]; visualMode?: 'default' | 'giant-architecture'}; output: {text: string; prompt: string; images: string[]; imageUrls?: string[]; referenceCount?: number; files: FileEntry[]; root: string; requestKey?: string; taskId?: string; skillId?: string; skillVersion?: string; skillHash?: string; status?: import('./training-image-types').TrainingImageStatus; error?: string; blockerCode?: string}};
  'skills.asset': {input: {id: string; path: string}; output: string};
  'library.test': {input: {path: string}; output: NasTestResult};
  'library.connection': {input: undefined; output: NasConnectionStatus};
  'library.reconnect': {input: undefined; output: NasConnectionStatus};
  'library.locations': {input: undefined; output: NasLocation[]};
  'library.overview': {input: undefined; output: LibraryOverview};
  'library.initialize': {input: undefined; output: LibraryOverview};
  'library.refresh': {input: undefined; output: SkillRelease[]};
  'library.publish': {input: {id: string; version: string; notes: string}; output: SkillRelease};
  'library.download': {input: {releaseId: string}; output: SkillRecord};
  'library.assetImportFiles': {input: undefined; output: string[]};
  'library.assetPreview': {input: {locator: import('./library-assets').LibraryAssetLocator}; output: string};
  'library.assetDownload': {input: {locator: import('./library-assets').LibraryAssetLocator; name: string}; output: string | null};
  'system.open': {input: {path: string}; output: void};
  'system.dependencies': {input: undefined; output: DependencyStatus[]};
  'system.repairDependencies': {input: undefined; output: DependencyStatus[]};
  'movies.open': {input: undefined; output: void};
  'movies.prepare': {input: undefined; output: MovieLocation};
  'movies.reference': {input: {url: string}; output: {url: string}};
}
export type Action = keyof ApiContract;
export type Input<K extends Action> = ApiContract[K]['input'];
export type Output<K extends Action> = ApiContract[K]['output'];
export interface StudioEvent { type: 'job' | 'skills' | 'library' | 'movie' | 'production' | 'runtime'; id?: string; url?: string; }
export interface StudioBridge {
  call<K extends Action>(action: K, input?: Input<K>): Promise<Output<K>>;
  onEvent(listener: (event: StudioEvent) => void): () => void;
  pathForFile(file: File): string;
}
declare global { interface Window { studio: StudioBridge; } }
