import {TrainingService} from './training-service';
import {createTrainingExecution} from './training-execution';
import {createTrainingEvaluation} from './training-evaluation';
import {createSkillTrialService} from './skill-trials';
import {createTrainingState, unverifiedQuality} from './training-state';
import {object, requiredString, validateJob} from './training-input';
import {measureModel} from './model-metrics';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Action, Bootstrap, DependencyStatus, PreparedSource, Settings, SkillDetail, SkillRecord, SkillRelease, SourceInput, StudioEvent, TrainingJob, VideoOptions} from '../../shared/types';
import {Store} from './store';
import {assertSkillApprovedContent} from './skill-approval';
import {TrainingRepository} from './training-repository';
import {SkillLifecycle, type SkillReadIdentity} from './skill-lifecycle';
import {createModelGateway} from '../model-gateway';
import {Library} from './library';
import {nasLocations} from './nas-locations';
import {createNasConnection} from './nas-connection';
import {confined, copyTree, createPackage, ensure, extractPackage, fileList, nextVersion, readManifest} from './files';
import {createRunner, normalizeHttpUrl, providerProbe, type Runner, type RuntimePaths} from './model';
import {skillReviewState} from '../../shared/skill-review';
import type {TrainingImageRequest} from '../../shared/training-image-types';
import {createTrainingImagePlanner} from './training-image-plan';
import {createSkillSupplementGuard, validateSupplementInstruction} from './skill-supplement';
import {requireTextModelKey, updateTextModel} from './text-model-settings';

export {validateJob} from './training-input';

export interface SecretStore {get(): Promise<string | undefined>; set(value: string): Promise<'encrypted' | 'session'>; status?(): 'encrypted' | 'session' | 'none';}
export type {TrainingImageRequest} from '../../shared/training-image-types';
export interface CoreOptions {
  dataDir: string; resourcesDir: string; runtime: RuntimePaths;
  emit: (event: StudioEvent) => void; secrets: SecretStore;
  prepareSources: (sources: SourceInput[], jobDir: string, options: VideoOptions, signal: AbortSignal, progress: (text: string) => void, existing?: PreparedSource[]) => Promise<PreparedSource[]>;
  dependencies?: () => Promise<DependencyStatus[]>;
  nasAutoConnect?: boolean;
  videoCodexConnection?: () => Promise<Required<Pick<Settings['provider'], 'baseUrl'|'model'|'reasoningEffort'>> & {apiKey:string}>;
  runnerFactory?: (settings: Settings, key: string, runtime: RuntimePaths) => Runner;
  probe?: typeof providerProbe;
  retryTiming?: {now: () => number; schedule: (callback: () => void, delay: number) => () => void};
  trainingConcurrency?: number;
  trash?: (target: string) => Promise<void>;
  generateTrainingImage?: (input: TrainingImageRequest) => Promise<string>;
  resolveTrainingReferences?: (projectId: string, assetIds: string[]) => Promise<string[]>;
}
const now = () => new Date().toISOString();

export async function createCore(options: CoreOptions) {
  const store = new Store(options.dataDir);
  const jobs = new TrainingRepository(store);
  const imagePlan = createTrainingImagePlanner(store);
  let closed = false;
  const defaults: Settings = {author: '', workspacePath: path.join(options.dataDir, 'workspace'), provider: {baseUrl: '', model: '', hasKey: false}, nasPath: '', nasId: '', movieSearchUrl: 'http://127.0.0.1:8787/', keyStorage: 'none'};
  let settings = store.get<Settings>('settings', 'main') || defaults;
  const sessionKey = await options.secrets.get();
  settings = {...defaults, ...settings, provider: {...defaults.provider, ...settings.provider, hasKey: Boolean(sessionKey)}, keyStorage: sessionKey ? options.secrets.status?.() || settings.keyStorage : settings.keyStorage === 'encrypted' ? 'encrypted' : 'none'};
  const saveSettings = (value: Settings) => {settings = value; store.put('settings', 'main', value);};
  const library = new Library({settings: () => settings, saveSettings, secret: () => options.secrets.get()});
  const nas = createNasConnection({
    enabled: options.nasAutoConnect === true,
    binding: () => settings,
    saveBinding: binding => saveSettings({...settings, ...binding}),
    endpoint: id => store.get<{url: string; relativePath: string}>('nas-endpoint', id),
    saveEndpoint: (id, endpoint) => store.put('nas-endpoint', id, endpoint),
    changed: () => options.emit({type: 'library'}),
    closed: () => closed,
  });
  const skills = new SkillLifecycle(store, options.emit, skillId => jobs.list().some(job => job.skillId === skillId && ['queued', 'running'].includes(job.status)));
  const getSkill = (id: unknown): SkillRecord => skills.get(id);
  const getJob = (id: unknown): TrainingJob => training.get(id);
  const trainingState = createTrainingState(store);
  const jobRoot = (id: string): string => {getJob(id); return trainingState.root(id);};
  const saveSkill = (skill: SkillRecord) => skills.save(skill);
  const skillMutation = (skill: SkillRecord) => skills.snapshot(skill);
  const assertSkillMutation = (skillId: string, expected: ReturnType<typeof skillMutation>) => skills.assertCurrent(skillId, expected);
  const saveJob = (job: TrainingJob) => training.save(job);
  const supplementGuard = createSkillSupplementGuard(store, getSkill);
  function modelRunner(profile: Settings['provider'], key: string): Runner {
    const execute = options.runnerFactory ? options.runnerFactory({...settings, provider:profile}, key, options.runtime) : createRunner(profile, key, options.runtime);
    return request => measureModel(request, () => execute(request), metric => store.put('model-call', metric.id, metric));
  }
  const runner = async () => {
    const key = await options.secrets.get();
    requireTextModelKey(settings, key);
    return modelRunner(settings.provider, key);
  };
  const videoCodex = async () => {
    ensure(options.videoCodexConnection, '请在设置中配置视频 Codex');
    const {apiKey, ...connection} = await options.videoCodexConnection();
    const profile = {...connection, hasKey: Boolean(apiKey)};
    return {profile, key: apiKey, runner: modelRunner(profile, apiKey)};
  };
  const trials = createSkillTrialService({
    dataDir: options.dataDir,
    resourcesDir: options.resourcesDir,
    workspacePath: () => settings.workspacePath,
    runner,
    imagePlan,
    generateImage: options.generateTrainingImage,
    resolveReferences: options.resolveTrainingReferences,
  });
  const training = new TrainingService({
    jobs,
    emit: options.emit,
    runner,
    execute: (job, run, signal) => execution.run(job, run, signal),
    skill: getSkill,
    verifySupplement: supplementGuard.verify,
    secret: () => options.secrets.get(),
    concurrency: options.trainingConcurrency,
    timing: options.retryTiming,
    onDrained: () => store.close(),
  });
  const evaluation = createTrainingEvaluation({
    resourcesDir: options.resourcesDir,
    python: options.runtime.python,
    jobRoot,
    saveJob,
    log: (job, text) => training.log(job, text),
    trials,
    imagePlan,
    generateImage: options.generateTrainingImage,
  });
  const execution = createTrainingExecution({
    resourcesDir: options.resourcesDir,
    state: trainingState,
    progress: {save: saveJob, log: (job, text, level) => training.log(job, text, level)},
    skills: {get: getSkill, save: saveSkill},
    verifySupplement: supplementGuard.verify,
    prepareSources: options.prepareSources,
    evaluation,
    probeVision: !options.runnerFactory || options.probe ? async (directory, signal) =>
      (options.probe || providerProbe)('vision', settings.provider, (await options.secrets.get())!, options.runtime, directory, {signal, throwOnFailure: true}) : undefined,
  });
  async function importSkill(source: string, release?: SkillRelease): Promise<SkillRecord> {
    const scratch = path.join(options.dataDir, 'imports', randomUUID());
    await fs.mkdir(scratch, {recursive: true});
    try {
      const info = await fs.lstat(source);
      ensure(!info.isSymbolicLink(), '不支持导入符号链接');
      const sourceRoot = info.isDirectory() ? source : await extractPackage(source, path.join(scratch, 'unpacked'));
      const metadata = await readManifest(sourceRoot);
      const id = release?.skillId || randomUUID();
      const importedVersion = release?.version || '0.1.0';
      const target = path.join(settings.workspacePath, 'skills', id, `${importedVersion}-${randomUUID().slice(0, 8)}`, metadata.name);
      await copyTree(sourceRoot, target);
      const imported: SkillRecord = {id: randomUUID(), title: release?.title || metadata.name, slug: metadata.name, version: importedVersion, template: release?.template || (await fs.stat(path.join(target, 'references/library.json')).then(() => 'film' as const).catch(() => 'general' as const)), description: metadata.description, root: target, createdAt: now(), updatedAt: now(), quality: {...unverifiedQuality}};
      store.put('origin', imported.id, {skillId: id, releaseId: release?.releaseId});
      const checked = await evaluation.structure(imported);
      imported.quality.structure = checked.every(item => item.passed) ? 'passed' : 'failed';
      saveSkill(imported); return imported;
    } finally {await fs.rm(scratch, {recursive: true, force: true}).catch(() => {});}
  }
  async function textModelUpdate(profile: Record<string, unknown>, requireConnection: boolean) {
    const {connection, changed} = await updateTextModel(settings, profile, options.secrets, requireConnection);
    if (changed) store.put('provider', 'tests', []);
    return connection;
  }
  async function call(action: Action | string, payload?: unknown): Promise<unknown> {
    ensure(!closed, '应用正在退出');
    const input = payload === undefined ? {} : object(payload);
    switch (action) {
      case 'bootstrap': {
        const result: Bootstrap = {settings, jobs: jobs.list(true), skills: store.list<SkillRecord>('skill'), releases: store.get<SkillRelease[]>('cache', 'releases') || [], dependencies: await options.dependencies?.() || [], version: '0.1.0'};
        return result;
      }
      case 'jobs.taskIndex': {
        const jobs = store.query<{payload: string}>(`SELECT json_object(
          'id',json_extract(payload,'$.id'),'title',json_extract(payload,'$.title'),
          'status',json_extract(payload,'$.status'),'skillId',json_extract(payload,'$.skillId'),
          'stage',json_extract(payload,'$.stage'),'updatedAt',json_extract(payload,'$.updatedAt'),
          'retry',json_extract(payload,'$.retry'),
          'reports',json(COALESCE((SELECT json_group_array(json_object('round',json_extract(report.value,'$.round'),'createdAt',json_extract(report.value,'$.createdAt'),'skillVersion',json_extract(report.value,'$.skillVersion'),'structure',json_extract(report.value,'$.structure'),'behavior',json_extract(report.value,'$.behavior'),'cases',json(COALESCE((SELECT json_group_array(json_object('name',json_extract(value,'$.name'),'passed',json(CASE WHEN json_extract(value,'$.passed') THEN 'true' ELSE 'false' END))) FROM json_each(report.value,'$.cases')),'[]')))) FROM (SELECT value FROM json_each(records.payload,'$.reports') ORDER BY json_extract(value,'$.round') DESC,json_extract(value,'$.createdAt') DESC LIMIT 1) report),'[]')),
          'sources',json(COALESCE((SELECT json_group_array(json_object('name',json_extract(value,'$.name'),'status',json_extract(value,'$.status'),'detail',substr(json_extract(value,'$.detail'),1,2000))) FROM json_each(records.payload,'$.sources')),'[]')),
          'logs',json('[]')) AS payload FROM records WHERE kind='job'`).map(row => JSON.parse(row.payload));
        const skills = store.query<{payload: string}>(`SELECT json_object('id',json_extract(payload,'$.id'),'version',json_extract(payload,'$.version'),'sourceJobId',json_extract(payload,'$.sourceJobId'),'quality',json_extract(payload,'$.quality')) AS payload FROM records WHERE kind='skill'`).map(row => JSON.parse(row.payload));
        return {jobs, skills};
      }
      case 'settings.saveTextModel': {
        const connection = await textModelUpdate({baseUrl: input.baseUrl, model: input.model, apiKey: input.apiKey}, true);
        saveSettings({...settings, ...connection});
        return settings;
      }
      case 'settings.save': {
        const profile = object(input.provider);
        const workspacePath = requiredString(input.workspacePath, '工作目录', 3000);
        ensure(path.isAbsolute(workspacePath) && !workspacePath.startsWith('/Volumes/'), '训练工作目录须为本机绝对路径，NAS 仅用于正式库');
        const requestedNasPath = typeof input.nasPath === 'string' && input.nasPath !== settings.nasPath ? input.nasPath : undefined;
        const movieSearchUrl = typeof input.movieSearchUrl === 'string' && input.movieSearchUrl.trim()
          ? normalizeHttpUrl(input.movieSearchUrl, '影片检索地址') : settings.movieSearchUrl;
        await fs.mkdir(workspacePath, {recursive: true});
        const connection = await textModelUpdate(profile, false);
        const nasPath = requestedNasPath ?? settings.nasPath;
        const bindingChanged = nasPath !== settings.nasPath;
        saveSettings({author: typeof input.author === 'string' ? input.author.slice(0, 120) : '', workspacePath, ...connection, nasPath,
          nasId: bindingChanged ? '' : settings.nasId, movieSearchUrl});
        nas.bindingChanged(bindingChanged);
        return settings;
      }
      case 'provider.test': {
        ensure(['text', 'generation', 'tools', 'vision'].includes(String(input.kind)), '测试类型无效');
        const result = await providerProbe(input.kind as 'text' | 'generation' | 'tools' | 'vision', settings.provider, await options.secrets.get() || '', options.runtime, path.join(options.dataDir, 'probes', randomUUID()));
        const previous = store.get<{kind: string; passed: boolean; detail: string}[]>('provider', 'tests') || [];
        store.put('provider', 'tests', previous.filter(item => item.kind !== result.kind).concat(result)); return result;
      }
      case 'jobs.create': {
        const request = validateJob(payload);
        await runner();
        const job: TrainingJob = {id: randomUUID(), title: request.title, status: 'queued', stage: '已加入本地任务', round: 0, maxRounds: request.maxRounds, createdAt: now(), updatedAt: now(), logs: [], reports: [], sources: [], request};
        const directory = path.join(settings.workspacePath, 'jobs', job.id);
        trainingState.setRoot(job.id, directory); saveJob(job);
        training.start(job.id); return job;
      }
      case 'jobs.get': return getJob(input.id);
      case 'jobs.stop': return training.stop(input.id);
      case 'jobs.resume': return training.resume(input.id, input.restartRetry);
      case 'jobs.update': {
        const job = getJob(input.id);
        ensure(!job.validation, '这是当前文件的验证任务，请在风格资产修改文件后重新验证；需要补充来源时使用追加样本');
        ensure(!training.isActive(job.id) && !['queued', 'running'].includes(job.status), '请先停止任务，再修改输入');
        ensure(options.trash, '当前环境不支持移动任务到废纸篓');
        const text = typeof input.text === 'string' ? input.text.trim().slice(0, 100000) : '';
        const rawUrls = Array.isArray(input.urls) ? input.urls : [];
        ensure(rawUrls.length <= 100 && rawUrls.every(value => typeof value === 'string' && value.length <= 3000), '链接格式无效');
        const urls = rawUrls.map(value => normalizeHttpUrl(value, '参考链接'));
        ensure(input.template === undefined || input.template === 'general' || input.template === 'film', '训练流程无效');
        ensure(input.maxFrames === undefined || (Number.isInteger(input.maxFrames) && Number(input.maxFrames) >= 1 && Number(input.maxFrames) <= 300), '采样帧数应为 1–300');
        const files = job.request.sources.filter(source => source.kind === 'file');
        const sources: SourceInput[] = [
          ...(text ? [{kind: 'text' as const, value: text, name: '文字描述'}] : []),
          ...urls.map(value => ({kind: 'url' as const, value})),
          ...files
        ];
        ensure(sources.length > 0, '请至少保留文字、链接或本地素材中的一项');
        const directory = jobRoot(job.id);
        const previousSkill = job.skillId ? store.get<SkillRecord>('skill', job.skillId) : undefined;
        await options.trash(directory);
        if (previousSkill) {
          const relative = path.relative(directory, previousSkill.root);
          if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
            store.delete('skill', previousSkill.id);
            options.emit({type: 'skills', id: previousSkill.id});
          }
        }
        trainingState.clearCheckpoint(job.id);
        trainingState.clearDraft(job.id);
        supplementGuard.clear(job.id);
        job.sources = [];
        job.reports = [];
        job.round = 0;
        job.skillId = undefined;
        job.status = 'queued';
        job.stage = '输入已更新，准备重新训练';
        job.error = undefined;
        job.retry = undefined;
        job.request.sources = sources;
        if (input.template === 'general' || input.template === 'film') job.request.template = input.template;
        if (input.maxFrames !== undefined) job.request.videoOptions.maxFrames = Number(input.maxFrames);
        saveJob(job);
        training.start(job.id);
        return job;
      }
      case 'jobs.delete': {
        const job = getJob(input.id);
        ensure(!training.isActive(job.id) && !['queued', 'running'].includes(job.status), '请先停止任务再删除');
        ensure(options.trash, '当前环境不支持移动任务到废纸篓');
        const directory = jobRoot(job.id);
        const previousSkill = job.skillId ? store.get<SkillRecord>('skill', job.skillId) : undefined;
        await options.trash(directory);
        if (previousSkill) {
          const relative = path.relative(directory, previousSkill.root);
          if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
            store.delete('skill', previousSkill.id);
            options.emit({type: 'skills', id: previousSkill.id});
          }
        }
        trainingState.clearRoot(job.id);
        trainingState.clearCheckpoint(job.id);
        trainingState.clearDraft(job.id);
        supplementGuard.clear(job.id);
        jobs.delete(job.id);
        options.emit({type: 'job', id: job.id});
        return;
      }
      case 'skills.get': {const skill = getSkill(input.id); return {skill, files: await fileList(skill.root)} satisfies SkillDetail;}
      case 'skills.check': {const skill = getSkill(input.id); return {skill, checks: await evaluation.structure(skill)};}
      case 'skills.read': {
        const skill = getSkill(input.id); const file = await confined(skill.root, requiredString(input.path, '文件路径', 2000));
        const stat = await fs.stat(file); ensure(stat.size <= 2 * 1024 * 1024 && /\.(md|txt|json|yaml|yml|toml|py|js|mjs|ts|sh|html|css|svg)$/i.test(file), '此文件不能作为文本编辑');
        return fs.readFile(file, 'utf8');
      }
      case 'skills.write': {
        const skill = getSkill(input.id); const relative = requiredString(input.path, '文件路径', 2000);
        const mutation = skillMutation(skill);
        ensure(!jobs.list().some(job => job.skillId === skill.id && ['queued', 'running'].includes(job.status)), '此 Skill 正在训练或验证，请等待完成或先停止任务');
        ensure(typeof input.content === 'string' && input.content.length <= 2 * 1024 * 1024, '文件内容无效或过大');
        ensure(/\.(md|txt|json|yaml|yml|toml|py|js|mjs|ts|sh|html|css|svg)$/i.test(relative), '不支持此文件类型');
        await confined(skill.root, relative, true);
        const newRoot = path.join(settings.workspacePath, 'skills', skill.id, `${nextVersion(skill.version)}-${randomUUID().slice(0, 8)}`, skill.slug);
        await copyTree(skill.root, newRoot);
        const target = await confined(newRoot, relative, true);
        await fs.mkdir(path.dirname(target), {recursive: true}); await fs.writeFile(target, input.content);
        const metadata = await readManifest(newRoot); ensure(metadata.name === skill.slug, '修改入口时请保持技能标识不变');
        const edited = {...skill, root: newRoot, version: nextVersion(skill.version), updatedAt: now(), description: metadata.description, quality: {...unverifiedQuality}};
        const checks = await evaluation.structure(edited); edited.quality.structure = checks.every(item => item.passed) ? 'passed' : 'failed';
        assertSkillMutation(skill.id, mutation);
        // 任何一次文字修订都会作废既有人工复核。这件事必须显式告诉调用方，
        // 否则模型会拿着已经作废的复核结论继续绑定或发布。
        edited.reviewInvalidated = skill.quality.human === 'approved'
          ? {previousHuman: 'approved', action: 'skills.write', reason: 'Skill 文字已修订为新版本，此前的人工复核不再适用，必须重新验证并重新人工复核。', requiresReview: true}
          : undefined;
        saveSkill(edited); return edited;
      }
      case 'skills.import': return importSkill(requiredString(input.path, '导入路径', 3000));
      case 'skills.export': {
        const skill = getSkill(input.id); const output = path.join(settings.workspacePath, 'exports', `${skill.slug}-${skill.version}-${randomUUID().slice(0, 8)}.zip`);
        const result = await createPackage(skill.root, output, await options.secrets.get()); return {path: output, sha256: result.sha256};
      }
      case 'skills.review': {
        const skill = getSkill(input.id); ensure(typeof input.approved === 'boolean', '确认状态无效');
        ensure(input.expectedVersion===undefined || input.expectedVersion===skill.version, 'Skill 版本已变化，请查看当前版本后重新复核');
        const mutation = skillMutation(skill);
        ensure(!jobs.list().some(job => job.skillId === skill.id && ['queued', 'running'].includes(job.status)), '此 Skill 正在训练或验证，请等待完成或先停止任务');
        let contentHash: string | undefined;
        if (input.approved) {
          const before = await supplementGuard.capture(skill);
          assertSkillMutation(skill.id, mutation);
          const checks = await evaluation.structure(skill); skill.quality.structure = checks.every(item => item.passed) ? 'passed' : 'failed';
          ensure(skill.quality.structure === 'passed', `结构检查未通过：${checks.filter(item => !item.passed).map(item => item.detail).join('；')}`);
          ensure(skill.quality.behavior !== 'failed' || input.acceptBehaviorFailures===true, '行为测试有失败项；查看报告后可明确接受当前版本，失败记录仍会保留');
          const after = await supplementGuard.capture(skill);
          ensure(after.root === before.root && after.version === before.version && after.hash === before.hash, 'Skill 文件在复核期间已有修改，请重新检查当前内容后确认');
          contentHash = after.hash;
        }
        assertSkillMutation(skill.id, mutation);
        skill.review = input.approved ? {version:skill.version,at:now(),behavior:skill.quality.behavior,acceptedBehaviorFailures:skill.quality.behavior==='failed',contentHash} : undefined;
        skill.quality.human = input.approved ? 'approved' : 'pending'; skill.updatedAt = now(); saveSkill(skill);
        if (skill.sourceJobId) {
          const job = jobs.get(skill.sourceJobId);
          if (job && ['review', 'completed'].includes(job.status) && skillReviewState(job, skill).current) {
            job.status = input.approved ? 'completed' : 'review';
            job.stage = input.approved ? skill.quality.behavior==='failed' ? '已人工接受当前版本 · 行为仍有未通过项' : '已完成人工确认' : '人工确认已撤销，等待重新复核';
            saveJob(job);
          }
        }
        return skill;
      }
      case 'skills.validate': {
        const skill = getSkill(input.id);
        const mutation = skillMutation(skill);
        const existing = jobs.list().find(job => job.skillId === skill.id && ['queued', 'running'].includes(job.status));
        if (existing) return existing;
        await runner();
        const pending = jobs.list().find(job => job.skillId === skill.id && ['queued', 'running'].includes(job.status));
        if (pending) return pending;
        assertSkillMutation(skill.id, mutation);
        const source = skill.sourceJobId ? jobs.get(skill.sourceJobId) : undefined;
        const request = validateJob({...source?.request, ...(!source ? {sources: [], tests: [], videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}} : {}), title: skill.title, slug: skill.slug, template: skill.template, goal: source?.request.goal || skill.description || skill.title, autoPlan: false, supplement: false, baseSkillId: undefined, maxRounds: 1});
        const job: TrainingJob = {id: randomUUID(), title: `${skill.title} · 版本验证`, status: 'queued', stage: '验证当前版本，保留内容', round: 0, maxRounds: 1, createdAt: now(), updatedAt: now(), skillId: skill.id, sources: structuredClone(source?.sources || []), request, reports: [], logs: [], validation: {version: skill.version, root: skill.root}};
        trainingState.setRoot(job.id, path.join(settings.workspacePath, 'jobs', job.id));
        saveJob(job);
        // 重新验证会把人工复核重置为待复核。这件事必须显式告诉调用方，
        // 否则模型会以为「验证通过」等于「仍然已复核」。
        saveSkill({...skill, sourceJobId: job.id, updatedAt: now(), quality: {...skill.quality, behavior: 'unverified', human: 'pending'}, reviewInvalidated: skill.quality.human === 'approved'
          ? {previousHuman: 'approved', action: 'skills.validate', reason: '已重新验证当前版本，此前的人工复核已被重置，验证完成后必须重新人工复核。', requiresReview: true}
          : undefined});
        training.start(job.id);
        return job;
      }
      case 'skills.delete': {
        const skill = getSkill(input.id);
        ensure(!jobs.list().some(job => job.skillId === skill.id && ['queued', 'running'].includes(job.status)), '此 Skill 正在训练或验证，请等待完成或先停止任务');
        ensure(options.trash, '当前环境不支持移动技能到废纸篓');
        const sourceJob = skill.sourceJobId ? jobs.get(skill.sourceJobId) : undefined;
        ensure(!sourceJob || !training.isActive(sourceJob.id), '对应训练任务正在运行，请先停止任务');
        await options.trash(skill.root);
        store.delete('skill', skill.id);
        store.delete('origin', skill.id);
        if (sourceJob?.skillId === skill.id) {
          sourceJob.skillId = undefined;
          sourceJob.status = 'stopped';
          sourceJob.stage = '本地风格资产已删除，可从输入重新研究';
          saveJob(sourceJob);
        }
        options.emit({type: 'skills', id: skill.id});
        return;
      }
      case 'skills.supplement': {
        const instruction = validateSupplementInstruction(input);
        const base = getSkill(input.id);
        ensure(!jobs.list().some(job => job.skillId === base.id && ['queued', 'running'].includes(job.status)), '此 Skill 正在训练或验证，请等待完成或先停止任务');
        ensure(Array.isArray(input.sources) && input.sources.length > 0, '请至少加入一份补充素材');
        const request = validateJob({
          title: base.title,
          slug: base.slug,
          template: base.template,
          goal: instruction ? `原技能目标：${base.description}\n\n本次补充学习要求（优先满足，保留未冲突的原技能规则）：\n${instruction}` : base.description,
          sources: input.sources,
          tests: [],
          maxRounds: 1,
          videoOptions: input.videoOptions,
          supplement: true,
          baseSkillId: base.id
        });
        const sourceJob = base.sourceJobId ? jobs.get(base.sourceJobId) : undefined;
        const sameSources = sourceJob?.request?.sources.length === request.sources.length &&
          sourceJob.request.sources.every((source, index) => {
            const next = request.sources[index];
            return source.kind === next.kind && source.value === next.value &&
              source.startSeconds === next.startSeconds && source.endSeconds === next.endSeconds;
          });
        ensure(!(sourceJob?.status === 'review' && sourceJob.request?.supplement && sameSources),
          '同一来源的补充研究已生成待复核版本，请先检查现有结果');
        await runner();
        const baseIdentity = await supplementGuard.capture(base);
        const currentBase = getSkill(base.id);
        ensure(currentBase.root === base.root && currentBase.version === base.version, 'Skill 已变化，请基于当前版本重新追加样本');
        ensure(!jobs.list().some(job => job.skillId === base.id && ['queued', 'running'].includes(job.status)), '此 Skill 正在训练或验证，请等待完成或先停止任务');
        const job: TrainingJob = {
          id: randomUUID(),
          title: `${base.title} · 补充样本`,
          status: 'queued',
          stage: '已加入增量补充任务',
          round: 0,
          maxRounds: 1,
          createdAt: now(),
          updatedAt: now(),
          skillId: base.id,
          logs: [],
          reports: [],
          sources: [],
          request
        };
        const directory = path.join(settings.workspacePath, 'jobs', job.id);
        supplementGuard.remember(job.id, baseIdentity);
        trainingState.setRoot(job.id, directory);
        saveJob(job);
        training.start(job.id);
        return job;
      }
      case 'skills.tryPrompt': return trials.preview(getSkill(input.id), input);
      case 'skills.try': return trials.trySkill(getSkill(input.id), input);
      case 'library.test': return nas.connectManually(() => library.test(requiredString(input.path, 'NAS 路径', 3000)));
      case 'library.connection': return nas.get();
      case 'library.reconnect': return nas.reconnect(true);
      case 'library.locations': return nasLocations();
      case 'library.overview': return library.overview();
      case 'library.initialize': {
        const overview = await library.initialize(); options.emit({type: 'library'}); return overview;
      }
      case 'library.refresh': {
        const releases = await library.releases(); store.put('cache', 'releases', releases); options.emit({type: 'library'}); return releases;
      }
      case 'library.publish': {
        const skill = getSkill(input.id); const mutation = skillMutation(skill);
        await assertSkillApprovedContent(skill);
        const checks = await evaluation.structure(skill); ensure(checks.every(item => item.passed), '结构发生变化，请重新检查后发布');
        assertSkillMutation(skill.id, mutation);
        const origin = store.get<{skillId: string}>('origin', skill.id);
        const release = await library.publish({...skill, id: origin?.skillId || skill.id}, requiredString(input.version, '版本号', 100), typeof input.notes === 'string' ? input.notes.slice(0, 10000) : '', () => assertSkillMutation(skill.id, mutation));
        options.emit({type: 'library'}); return release;
      }
      case 'library.download': {
        const release = await library.packageFor(requiredString(input.releaseId, '版本标识', 100));
        return importSkill(release.packagePath!, release);
      }
      default: throw new Error(`未实现的本地接口：${action}`);
    }
  }
  training.initialize();
  return {call, settings: () => settings, jobRoot, reconnectNas: nas.reconnect,
    movieSearchSettings: {get: () => settings.movieSearchUrl, set: (value: string) => {
      const movieSearchUrl = normalizeHttpUrl(value, '影片检索地址');
      saveSettings({...settings, movieSearchUrl});
      options.emit({type: 'production'});
    }},
    captureSkillIdentity: (skill: SkillRecord) => skills.captureIdentity(skill),
    assertSkillIdentity: (expected: readonly SkillReadIdentity[]) => skills.assertIdentity(expected),
    ...createModelGateway({dataDir:options.dataDir,resourcesDir:options.resourcesDir,isClosed:()=>closed,runner,videoCodex,recordMetric:metric=>store.put('model-call',metric.id,metric),connection:async()=>({profile:settings.provider,key:await options.secrets.get()})}),
    close: () => {
      if (closed) return;
      closed = true;
      nas.selectionChanged();
      training.close();
    },
  };
}
