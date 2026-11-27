import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import sharp from 'sharp';
import {createCore, validateJob, type SecretStore} from '../src/main/core/index';
import {confined, copyTree, createPackage, extractPackage, fileList, readManifest, safeRelative} from '../src/main/core/files';
import {Library} from '../src/main/core/library';
import {Store} from '../src/main/core/store';
import {captureSkillContent} from '../src/main/core/skill-approval';
import {normalizeEndpoint, normalizeHttpUrl} from '../src/main/core/model';
import type {NewJob, PreparedSource, Settings, SkillRecord, TrainingJob} from '../src/shared/types';
import type {Runner} from '../src/main/core/model';
import {filmRequiredFiles} from '../src/main/core/skill-validation';
import {assistantLimits} from '../src/shared/assistant-limits';
import {CodedError, DESKTOP_BLOCKER_CODES} from '../src/shared/desktop-blocker-codes';

const skillText = '---\nname: test-skill\ndescription: 根据给定资料生成明确的执行清单。\n---\n\n接收用户提供的目标和资料，先区分事实与缺口，再输出具体可执行步骤及来源。缺少输入时准确说明，不编造执行结果。\n';
const quality = {structure: 'passed', behavior: 'passed', human: 'approved', coverage: 'partial'} as const;
const runtime = {codex: '', python: '/usr/bin/python3', ffmpeg: '', ffprobe: '', ytdlp: ''};
type PrepareSources = NonNullable<Parameters<typeof createCore>[0]['prepareSources']>;
function request(): NewJob {return {title: '清单助手', slug: 'test-skill', template: 'general', goal: '根据资料生成执行清单', sources: [], tests: [], maxRounds: 3, videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}};}
async function temp(): Promise<string> {return fs.mkdtemp(path.join(os.tmpdir(), 'skill-studio-core-'));}
async function writeSkill(directory: string, name = 'test-skill') {await fs.mkdir(directory, {recursive: true}); await fs.writeFile(path.join(directory, 'SKILL.md'), skillText.replace('name: test-skill', `name: ${name}`));}
async function settle(core: Awaited<ReturnType<typeof createCore>>, id: string, diagnostics?: () => unknown): Promise<TrainingJob> {
  for (let count = 0; count < 300; count++) {
    const job = await core.call('jobs.get', {id}) as TrainingJob;
    if (!['queued', 'running'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const job = await core.call('jobs.get', {id}) as TrainingJob;
  throw new Error(`任务未在测试期限结束：${JSON.stringify({status: job.status, stage: job.stage, round: job.round, reports: job.reports.length, retry: job.retry, error: job.error, logs: job.logs.slice(-8), diagnostics: diagnostics?.()})}`);
}
function memorySecrets(): SecretStore {let secret: string | undefined; return {get: async () => secret, set: async value => {secret = value; return 'session';}, status: () => secret ? 'session' : 'none'};}
async function fixture(directory: string, run: Runner, trash = async (target: string) => fs.rm(target, {recursive: true, force: true}), prepareSources: PrepareSources = async (sources, jobDir) => {
    const prepared: PreparedSource[] = [];
    for (const [index, source] of sources.entries()) {
      const textPath = path.join(jobDir, 'input', `S${String(index + 1).padStart(3, '0')}`, 'source.md');
      await fs.mkdir(path.dirname(textPath), {recursive: true});
      await fs.writeFile(textPath, source.value);
      prepared.push({id: `S${String(index + 1).padStart(3, '0')}`, name: source.name || `来源 ${index + 1}`, kind: source.kind, original: source.value, status: 'ready', detail: '已导入测试资料。', textPath, frames: [], visualOnly: false});
    }
    return prepared;
}, runtimePaths = runtime, generateTrainingImage?: Parameters<typeof createCore>[0]['generateTrainingImage']) {
  const core = await createCore({dataDir: path.join(directory, 'data'), resourcesDir: directory, runtime: runtimePaths, secrets: memorySecrets(), emit: () => {}, trash, prepareSources, runnerFactory: () => run, generateTrainingImage});
  await core.call('settings.save', {author: '测试成员', workspacePath: path.join(directory, 'workspace'), provider: {baseUrl: 'https://models.example/v1', model: 'test-model', apiKey: 'test-only-key'}});
  return core;
}
test('对话中修改文字模型立即供创作和对话共用，留空保留同一服务的密钥', async t => {
  const directory = await temp();
  let stored: string | undefined;
  const used: Array<[string, string]> = [];
  const core = await createCore({
    dataDir: directory, resourcesDir: directory, runtime, emit() {}, prepareSources: async () => [],
    secrets: {get: async () => stored, set: async value => {stored = value; return 'encrypted';}},
    runnerFactory: (settings, key) => async () => {used.push([settings.provider.model, key]); return {text: '你好', usageTokens: 2};},
  });
  t.after(async () => {core.close(); await fs.rm(directory, {recursive: true, force: true});});
  const original = await core.call('settings.save', {
    author: '原署名', workspacePath: path.join(directory, 'workspace'), nasPath: '原共享目录', movieSearchUrl: 'https://films.invalid/',
    provider: {baseUrl: 'https://fixture.invalid/v1', model: '旧模型', apiKey: 'test-only-key', frameRequestLimits: {timeoutMinutes: 25, maxImages: 24, maxImageMiB: 16}},
  }) as Settings;
  const next = await core.call('settings.saveTextModel', {baseUrl: 'https://fixture.invalid/v1', model: '新模型'}) as Settings;
  assert.deepEqual(next, {...original, provider: {...original.provider, model: '新模型'}});
  assert.equal(JSON.stringify(next).includes('test-only-key'), false);
  await core.runFrame(directory, '剧本', {}, {});
  await core.runConversation(directory, '你好', {}, {});
  assert.deepEqual(used, [['新模型', 'test-only-key'], ['新模型', 'test-only-key']]);
  await assert.rejects(core.call('settings.saveTextModel', {baseUrl: 'https://other.invalid/v1', model: '新模型'}), /该服务的 API Key/);
  assert.deepEqual(core.settings(), next);
  stored = undefined;
  await assert.rejects(core.runConversation(directory, '你好', {}, {}), /无法读取已保存的文字模型密钥/);
  const restored = await core.call('settings.saveTextModel', {baseUrl: 'https://other.invalid/v1/chat/completions', model: '另一模型', apiKey: 'fixture-new-key'}) as Settings;
  assert.equal(restored.provider.textProtocol, 'chat-completions');
  assert.equal(restored.provider.baseUrl, 'https://other.invalid/v1');
  assert.equal(restored.provider.hasKey, true);
});

test('FRAME 创作通过内置执行器读取参考图与完整输出合同，忽略旧 HTTP 协议选择', async () => {
  const directory = await temp();
  const calls: Parameters<Runner>[0][] = [];
  const core = await fixture(directory, async input => {calls.push(input); return {text: '{"variants":[]}', usageTokens: 12};});
  try {
    const settings = core.settings();
    await core.call('settings.save', {...settings, provider: {...settings.provider, frameProtocol: 'chat-completions'}});
    const schema = JSON.parse(await fs.readFile(path.resolve('resources/frame/content/script-breakdown/assets/output.schema.json'), 'utf8'));
    const controller = new AbortController();
    const images = [path.join(directory, 'reference.png')];
    await sharp({create:{width:2,height:2,channels:3,background:'#abc'}}).png().toFile(images[0]);
    const work = path.join(directory, 'project/frame');
    const result = await core.runFrame(work, '保留剧本原文，按五阶段节奏拆解。', schema, {images, signal: controller.signal, maxTokens: 12288});
    assert.equal(result.text, '{"variants":[]}');
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(call.directory, work);
    assert.equal((await fs.stat(work)).isDirectory(), true);
    assert.deepEqual(call.images, images);
    assert.match(call.prompt, /保留剧本原文，按五阶段节奏拆解/);
    assert.ok(call.prompt.includes(JSON.stringify(schema)), '完整原合同交给 Codex，包含严格输出格式无法接受的 oneOf');
    assert.equal(call.schema, undefined, '业务端保持原合同校验，不把宽合同发送为严格 outputSchema');
    assert.equal(call.readOnly, true);
    assert.equal(call.restartConversation, true);
    assert.equal(call.conversationConfigDirectory, path.join(directory, 'data/frame-runtime/codex'));
    assert.equal(call.workbenchTools, undefined, '不进入制作助手的直接 HTTP 分支');
    assert.ok(call.signal);
    assert.equal(call.signal.aborted, false);
    controller.abort();
    assert.equal(call.signal.aborted, true);
    await assert.rejects(core.runFrame(work, '已停止的请求', schema, {signal: controller.signal}), {name: 'AbortError'});
    assert.equal(calls.length, 1, '已停止的请求不会调用模型');
    core.close();
    await assert.rejects(core.runFrame(work, '退出后禁止继续', schema), /正在退出/);
    assert.equal(calls.length, 1);
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('FRAME 总时限说明失败阶段，保留主动取消与实际业务错误', async t => {
  const directory = await temp();
  let failure: unknown;
  let signal: AbortSignal | undefined;
  let abortRun: (() => void) | undefined;
  const core = await fixture(directory, async input => {
    signal = input.signal;
    abortRun?.();
    if (signal?.aborted) throw signal.reason;
    throw failure;
  });
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeout = t.mock.method(AbortSignal, 'timeout', (ms: number) => ms === 20 * 60 * 1000 ? deadline.signal : originalTimeout(ms));
  try {
    abortRun = () => deadline.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    await assert.rejects(core.runFrame(path.join(directory, 'frame'), '应用完整 Skill', {}), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /内置 Codex 内容生成阶段等待超过 20 分钟/);
      assert.match(error.message, /尚未进入图片或即梦视频提交/);
      assert.doesNotMatch(error.message, /The operation was aborted/);
      return true;
    });
    assert.equal(signal?.aborted, true);
    timeout.mock.restore();
    abortRun = undefined;
    failure = new Error('stream disconnected before completion: idle timeout waiting for SSE');
    await assert.rejects(core.runFrame(path.join(directory, 'frame'), '继续', {}), /内容生成阶段等待流式响应超时/);
    failure = new Error('fixture schema invalid');
    await assert.rejects(core.runFrame(path.join(directory, 'frame'), '继续', {}), error => error === failure);
    const canceled = new AbortController();
    const reason = new Error('用户已停止');
    abortRun = () => canceled.abort(reason);
    await assert.rejects(core.runFrame(path.join(directory, 'frame'), '继续', {}, {signal: canceled.signal}), error => error === reason);
  } finally {timeout.mock.restore(); core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('路径校验拒绝 traversal、绝对路径和符号链接', async () => {
  const directory = await temp();
  try {
    for (const value of ['../outside', '/etc/passwd', 'a/../../x', 'a\\b', 'C:/secrets', 'a//b']) assert.throws(() => safeRelative(value));
    await fs.symlink(os.tmpdir(), path.join(directory, 'escape'));
    await assert.rejects(confined(directory, 'escape/file.txt', true), /符号链接/);
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});
test('ZIP 往返校验保留中文资料并排除视频与密钥', async () => {
  const directory = await temp();
  try {
    const source = path.join(directory, 'source'); await writeSkill(source);
    await fs.mkdir(path.join(source, 'references')); await fs.writeFile(path.join(source, 'references/资料.md'), '真实研究资料');
    await fs.writeFile(path.join(source, 'movie.mp4'), 'not a video'); await fs.writeFile(path.join(source, '.env'), 'API_KEY=secret');
    const output = path.join(directory, 'skill.zip'); await createPackage(source, output);
    const imported = await extractPackage(output, path.join(directory, 'imported'));
    assert.equal((await readManifest(imported)).name, 'test-skill');
    assert.equal(await fs.readFile(path.join(imported, 'references/资料.md'), 'utf8'), '真实研究资料');
    assert.equal((await fileList(imported)).some(file => file.path.endsWith('.mp4') || file.path === '.env'), false);
    await fs.writeFile(path.join(source, 'leak.md'), 'test-only-secret');
    await assert.rejects(createPackage(source, path.join(directory, 'leak.zip'), 'test-only-secret'), /密钥/);
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});
test('ZIP 逐文件校验发现被篡改内容', async () => {
  const directory = await temp();
  try {
    const source = path.join(directory, 'source'); await writeSkill(source);
    const archive = path.join(directory, 'source.zip'); await createPackage(source, archive);
    const zip = new AdmZip(archive); zip.updateFile('test-skill/SKILL.md', Buffer.from(skillText + '\nchanged')); zip.writeZip(archive);
    await assert.rejects(extractPackage(archive, path.join(directory, 'import')), /校验失败/);
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});
test('SVG 标注可作为源码读取、保存新版本并接受打包文本检查', async () => {
  const directory = await temp();
  const source = path.join(directory, 'source-skill');
  await writeSkill(source);
  await fs.mkdir(path.join(source, 'assets'));
  await fs.writeFile(path.join(source, 'assets/annotation.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>');
  const core = await fixture(directory, async () => ({text: 'unused', usageTokens: 0}));
  try {
    const imported = await core.call('skills.import', {path: source}) as SkillRecord;
    const original = await core.call('skills.read', {id: imported.id, path: 'assets/annotation.svg'});
    assert.match(String(original), /<circle/);
    const revised = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>';
    const saved = await core.call('skills.write', {id: imported.id, path: 'assets/annotation.svg', content: revised}) as SkillRecord;
    assert.equal(await core.call('skills.read', {id: saved.id, path: 'assets/annotation.svg'}), revised);
    assert.notEqual(saved.version, imported.version);
    await fs.writeFile(path.join(source, 'assets/annotation.svg'), '<svg>test-only-secret</svg>');
    await assert.rejects(createPackage(source, path.join(directory, 'leak.zip'), 'test-only-secret'), /密钥/);
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('本地技能可以移入废纸篓删除，原始导入目录保持不变', async () => {
  const directory = await temp();
  const source = path.join(directory, 'source-skill');
  await writeSkill(source);
  const fake: Runner = async () => ({text: 'unused', usageTokens: 0});
  const core = await fixture(directory, fake);
  try {
    const imported = await core.call('skills.import', {path: source}) as SkillRecord;
    await core.call('skills.delete', {id: imported.id});
    const bootstrap = await core.call('bootstrap') as {skills: SkillRecord[]};
    assert.equal(bootstrap.skills.length, 0);
    await assert.rejects(fs.stat(imported.root));
    assert.equal(await fs.readFile(path.join(source, 'SKILL.md'), 'utf8'), skillText);
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('训练请求拒绝无效模型目标和无界采样参数', () => {
  assert.equal(validateJob(request()).maxRounds, 3);
  const automatic = validateJob({...request(), title: '', slug: '', goal: '', template: 'auto', autoPlan: true, sources: [{kind: 'text', value: '一份真实资料'}]});
  assert.equal(automatic.autoPlan, true);
  assert.equal(automatic.template, 'auto');
  assert.throws(() => validateJob({...request(), title: '', slug: '', goal: '', template: 'auto', autoPlan: true}));
  assert.throws(() => validateJob({...request(), slug: '../escape'}));
  assert.throws(() => validateJob({...request(), maxRounds: 10}));
  assert.throws(() => validateJob({...request(), videoOptions: {...request().videoOptions, maxFrames: 99999}}));
  assert.equal(normalizeEndpoint('https://models.example/v1/responses'), 'https://models.example/v1');
  assert.throws(() => normalizeEndpoint('https://secret@models.example/v1'));
  assert.equal(normalizeHttpUrl('https://tv.example.test/search'), 'https://tv.example.test/search');
  assert.throws(() => normalizeHttpUrl('file:///etc/passwd'));
  assert.throws(() => normalizeHttpUrl('https://user:secret@tv.example.test/'));
});
test('只导入素材时由 AI 生成技能名称、用途与模板', async () => {
  const directory = await temp();
  const sourceText = path.join(directory, '素材.md');
  await fs.writeFile(sourceText, '品牌文案的审校方法：检查语气、结构与事实依据。');
  const fake: Runner = async input => {
    if (input.prompt.startsWith('你在为用户自动规划')) {
      return {text: JSON.stringify({title: '品牌文案审校助手', slug: 'brand-copy-review', goal: '审校品牌文案的语气、结构与事实边界，并给出修改依据。', template: 'general', reason: '素材是一份文案审校方法。'}), usageTokens: 3};
    }
    if (input.prompt.startsWith('你是 Skill Studio')) {
      await writeSkill(path.join(input.directory, 'output/brand-copy-review'), 'brand-copy-review');
      await fs.writeFile(path.join(input.directory, 'output/brand-copy-review/tests.json'), JSON.stringify({cases: [{name: '实际审校', prompt: '审校这段文案', expected: '给出修改与依据'}, {name: '事实缺口', prompt: '资料未提供事实', expected: '说明缺口'}]}));
      return {text: '已根据自动方案写入技能。', usageTokens: 3};
    }
    if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map(row => ({name: row.name, passed: true, detail: '实际结果满足要求'})), summary: '自动方案生成的技能通过试跑'}), usageTokens: 3};
    }
    await fs.writeFile(path.join(input.directory, 'result.md'), '已审校并给出依据。');
    return {text: '已输出结果。', usageTokens: 3};
  };
  const core = await createCore({dataDir: path.join(directory, 'data'), resourcesDir: directory, runtime, secrets: memorySecrets(), emit: () => {}, prepareSources: async (_sources, jobDir) => {
    const target = path.join(jobDir, 'input/S001/source.md');
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.copyFile(sourceText, target);
    return [{id: 'S001', name: '素材.md', kind: 'text', original: sourceText, status: 'ready', detail: '已导入文字资料。', textPath: target, frames: [], visualOnly: false}];
  }, runnerFactory: () => fake});
  await core.call('settings.save', {author: '测试成员', workspacePath: path.join(directory, 'workspace'), provider: {baseUrl: 'https://models.example/v1', model: 'test-model', apiKey: 'test-only-key'}});
  try {
    const created = await core.call('jobs.create', {title: '', slug: '', template: 'auto', goal: '', autoPlan: true, autoPlanHint: '重点看判断标准', sources: [{kind: 'text', value: '品牌文案审校'}], tests: [], maxRounds: 1, videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}}) as TrainingJob;
    const job = await settle(core, created.id);
    assert.equal(job.status, 'review');
    assert.equal(job.title, '品牌文案审校助手');
    assert.equal(job.request.slug, 'brand-copy-review');
    assert.equal(job.request.template, 'general');
    assert.equal(job.request.autoPlan, false);
    const skill = await core.call('skills.get', {id: job.skillId}) as {skill: SkillRecord};
    assert.equal(skill.skill.slug, 'brand-copy-review');
    assert.match(skill.skill.root, /output\/brand-copy-review$/);
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('已结束任务可以替换文字和链接并重新训练，也可以移入废纸篓删除', async () => {
  const directory = await temp();
  const fake: Runner = async input => {
    if (input.prompt.startsWith('你是 Skill Studio')) {
      await writeSkill(path.join(input.directory, 'output/test-skill'));
      await fs.writeFile(path.join(input.directory, 'output/test-skill/tests.json'), JSON.stringify({cases: [{name: '实际任务', prompt: '整理清单', expected: '有清单'}, {name: '输入缺口', prompt: '资料不存在', expected: '说明缺口'}]}));
      return {text: '已写入技能。', usageTokens: 1};
    }
    if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map(row => ({name: row.name, passed: true, detail: '实际输出通过'})), summary: '通过'}), usageTokens: 1};
    }
    await fs.writeFile(path.join(input.directory, 'result.md'), '真实输出');
    return {text: '完成', usageTokens: 1};
  };
  const core = await fixture(directory, fake);
  try {
    const created = await core.call('jobs.create', request()) as TrainingJob;
    assert.equal((await settle(core, created.id)).status, 'review');
    const updated = await core.call('jobs.update', {id: created.id, text: '替换后的文字', urls: ['https://example.com/new-video']}) as TrainingJob;
    assert.equal(updated.status, 'queued');
    const retrained = await settle(core, created.id);
    assert.equal(retrained.status, 'review');
    assert.equal(retrained.request.sources[0].kind, 'text');
    assert.equal(retrained.request.sources[0].value, '替换后的文字');
    assert.equal(retrained.request.sources[1].value, 'https://example.com/new-video');
    await new Promise(resolve => setTimeout(resolve, 10));
    await core.call('jobs.delete', {id: created.id});
    const bootstrap = await core.call('bootstrap') as {jobs: TrainingJob[]; skills: SkillRecord[]};
    assert.equal(bootstrap.jobs.length, 0);
    assert.equal(bootstrap.skills.length, 0);
    await assert.rejects(fs.stat(path.join(directory, 'workspace', 'jobs', created.id)));
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('追加样本把最新学习要求传入实际训练，保留旧版本并生成新版本', async () => {
  const directory = await temp();
  const source = path.join(directory, 'source-skill');
  await writeSkill(source);
  await fs.mkdir(path.join(source, 'references'), {recursive: true});
  await fs.writeFile(path.join(source, 'references/旧研究.md'), '第一版保留的证据');
  await fs.writeFile(path.join(source, 'tests.json'), JSON.stringify({cases: [
    {name: '继续使用', prompt: '根据现有研究整理结论', expected: '保留旧结论并完成任务'},
    {name: '证据边界', prompt: '说明没有证据的部分', expected: '如实说明缺少依据'}
  ]}));
  let releaseGeneration: (() => void) | undefined;
  let generationStarted: (() => void) | undefined;
  let generationPrompt = '';
  const instruction = '原有影片只用于表演和故事节奏；新增影片用于写实微观世界、巨物和巨构视觉。';
  const generationGate = new Promise<void>(resolve => {releaseGeneration = resolve;});
  const started = new Promise<void>(resolve => {generationStarted = resolve;});
  const fake: Runner = async input => {
    if (input.prompt.includes('这是增量补充')) {
      generationPrompt = input.prompt;
      generationStarted?.();
      await generationGate;
      await fs.writeFile(path.join(input.directory, 'output/test-skill/references/SUP-001.md'), '新增夜景证据');
      return {text: '已保留旧证据并加入新证据。', usageTokens: 1};
    }
    if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map(row => ({name: row.name, passed: true, detail: '实际输出通过'})), summary: '新旧证据均可使用'}), usageTokens: 1};
    }
    await fs.writeFile(path.join(input.directory, 'result.md'), '已根据现有和新增证据完成。');
    return {text: '完成', usageTokens: 1};
  };
  const core = await fixture(directory, fake);
  try {
    const imported = await core.call('skills.import', {path: source}) as SkillRecord;
    const created = await core.call('skills.supplement', {
      id: imported.id,
      instruction,
      sources: [{kind: 'text', value: '补充夜景画面与人物走位。', name: '补充研究'}],
      videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}
    }) as TrainingJob;
    assert.equal(created.request.supplement, true);
    assert.equal(created.request.baseSkillId, imported.id);
    assert.ok(created.request.goal.includes(imported.description));
    assert.ok(created.request.goal.includes(instruction));
    assert.deepEqual(created.request.sources, [{kind: 'text', value: '补充夜景画面与人物走位。', name: '补充研究', startSeconds: undefined, endSeconds: undefined}]);
    await started;
    assert.ok(generationPrompt.includes(instruction));
    assert.ok(generationPrompt.includes(imported.description));
    assert.equal((await core.call('jobs.get', {id: created.id}) as TrainingJob).request.goal, created.request.goal);
    assert.equal(await fs.readFile(path.join(imported.root, 'references/旧研究.md'), 'utf8'), '第一版保留的证据');
    assert.equal((await core.call('skills.get', {id: imported.id}) as {skill: SkillRecord}).skill.version, '0.1.0');

    releaseGeneration?.();
    const finished = await settle(core, created.id);
    assert.equal(finished.status, 'review');
    const updated = (await core.call('skills.get', {id: imported.id}) as {skill: SkillRecord}).skill;
    assert.equal(updated.version, '0.1.1');
    assert.equal(updated.sourceJobId, finished.id);
    assert.equal(finished.reports.at(-1)?.skillVersion, updated.version);
    await assert.rejects(core.call('skills.supplement', {
      id: updated.id,
      instruction: '换一种说法再次研究同一来源',
      sources: [{kind: 'text', value: '补充夜景画面与人物走位。', name: '补充研究'}],
      videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}
    }), /同一来源的补充研究已生成待复核版本/);
    await core.call('skills.review', {id: updated.id, approved: true});
    assert.equal((await core.call('jobs.get', {id: finished.id}) as TrainingJob).status, 'completed');
    await core.call('skills.review', {id: updated.id, approved: false});
    assert.equal((await core.call('jobs.get', {id: finished.id}) as TrainingJob).status, 'review');
    assert.notEqual(updated.root, imported.root);
    assert.equal(await fs.readFile(path.join(updated.root, 'references/旧研究.md'), 'utf8'), '第一版保留的证据');
    assert.equal(await fs.readFile(path.join(updated.root, 'references/SUP-001.md'), 'utf8'), '新增夜景证据');
    assert.equal(await fs.readFile(path.join(imported.root, 'references/旧研究.md'), 'utf8'), '第一版保留的证据');
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('无效或超限的增量学习要求不会建立任务或读取素材', async () => {
  const directory = await temp();
  const source = path.join(directory, 'source-skill');
  await writeSkill(source);
  let sourceReads = 0;
  const core = await fixture(directory, async () => ({text: 'unused', usageTokens: 0}), undefined, async () => {
    sourceReads += 1;
    return [];
  });
  try {
    const imported = await core.call('skills.import', {path: source}) as SkillRecord;
    const input = {id: imported.id, sources: [{kind: 'text', value: '新增资料'}], videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}};
    for (const instruction of ['', ' ', null, 12, true, {}, [], 'x'.repeat(assistantLimits.supplementInstruction + 1)]) {
      await assert.rejects(core.call('skills.supplement', {...input, instruction}), /补充学习要求/);
    }
    await assert.rejects(core.call('skills.supplement', {...input, goal: '不应静默丢弃的未知字段'}), /不接受字段 goal/);
    assert.equal(sourceReads, 0);
    assert.equal((await core.call('bootstrap') as {jobs: TrainingJob[]}).jobs.length, 0);
    assert.equal((await core.call('skills.get', {id: imported.id}) as {skill: SkillRecord}).skill.version, imported.version);
    assert.equal(await fs.readFile(path.join(imported.root, 'SKILL.md'), 'utf8'), skillText);
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('停止补充后修改原技能，继续旧草稿不会覆盖新规则', async () => {
  const directory = await temp();
  const source = path.join(directory, 'source-skill');
  await writeSkill(source);
  let generationStarted: (() => void) | undefined;
  const started = new Promise<void>(resolve => {generationStarted = resolve;});
  const fake: Runner = async input => {
    generationStarted?.();
    await new Promise<void>((_resolve, reject) => input.signal!.addEventListener('abort', () => reject(input.signal!.reason), {once: true}));
    return {text: 'stopped', usageTokens: 0};
  };
  const core = await fixture(directory, fake);
  try {
    const imported = await core.call('skills.import', {path: source}) as SkillRecord;
    const created = await core.call('skills.supplement', {id: imported.id, sources: [{kind: 'text', value: '新增证据'}], videoOptions: request().videoOptions}) as TrainingJob;
    await started;
    await core.call('jobs.stop', {id: created.id});
    assert.equal((await settle(core, created.id)).status, 'stopped');
    const content = `${skillText}\n停止补充后用户明确新增的创作规则。\n`;
    const edited = await core.call('skills.write', {id: imported.id, path: 'SKILL.md', content}) as SkillRecord;
    await assert.rejects(core.call('jobs.resume', {id: created.id}), /原 Skill.*已有更新/);
    const current = (await core.call('skills.get', {id: imported.id}) as {skill: SkillRecord}).skill;
    assert.equal(current.root, edited.root);
    assert.equal(current.version, edited.version);
    assert.equal(await fs.readFile(path.join(current.root, 'SKILL.md'), 'utf8'), content);
    assert.equal((await core.call('jobs.get', {id: created.id}) as TrainingJob).status, 'stopped');
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('补充生成期间原文件被修改时，内容校验阻止旧草稿发布', async () => {
  const directory = await temp();
  const source = path.join(directory, 'source-skill');
  await writeSkill(source);
  let importedRoot = '';
  const changed = `${skillText}\n用户在编辑器中保存的新要求。\n`;
  const fake: Runner = async input => {
    if (input.prompt.includes('这是增量补充')) {
      await fs.writeFile(path.join(importedRoot, 'SKILL.md'), changed);
      return {text: '已生成补充草稿', usageTokens: 1};
    }
    if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map(row => ({name: row.name, passed: true, detail: '通过'})), summary: '通过'}), usageTokens: 1};
    }
    await fs.writeFile(path.join(input.directory, 'result.md'), '根据实际资料给出结论。');
    return {text: '真实结果已保存', usageTokens: 1};
  };
  const core = await fixture(directory, fake);
  try {
    const imported = await core.call('skills.import', {path: source}) as SkillRecord;
    importedRoot = imported.root;
    const created = await core.call('skills.supplement', {id: imported.id, sources: [{kind: 'text', value: '新增证据'}], videoOptions: request().videoOptions}) as TrainingJob;
    const finished = await settle(core, created.id);
    assert.equal(finished.status, 'failed');
    assert.match(finished.error || '', /原 Skill.*已有更新/);
    const current = (await core.call('skills.get', {id: imported.id}) as {skill: SkillRecord}).skill;
    assert.equal(current.root, importedRoot);
    assert.equal(current.version, imported.version);
    assert.equal(await fs.readFile(path.join(current.root, 'SKILL.md'), 'utf8'), changed);
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('并发追加同一技能只建立一个补充任务', async () => {
  const directory = await temp();
  const source = path.join(directory, 'source-skill');
  await writeSkill(source);
  const core = await fixture(directory, async input => {
    await new Promise<void>((_resolve, reject) => {
      if (input.signal!.aborted) reject(input.signal!.reason);
      else input.signal!.addEventListener('abort', () => reject(input.signal!.reason), {once: true});
    });
    return {text: 'stopped', usageTokens: 0};
  });
  try {
    const imported = await core.call('skills.import', {path: source}) as SkillRecord;
    const input = {id: imported.id, sources: [{kind: 'text', value: '新增证据'}], videoOptions: request().videoOptions};
    const results = await Promise.allSettled([core.call('skills.supplement', input), core.call('skills.supplement', input)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected').length, 1);
    const jobs = (await core.call('bootstrap') as {jobs: TrainingJob[]}).jobs;
    assert.equal(jobs.length, 1);
    await core.call('jobs.stop', {id: jobs[0].id});
    assert.equal((await settle(core, jobs[0].id)).status, 'stopped');
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('电影技能追加时拒绝改动或遗漏旧证据', async () => {
  const directory = await temp();
  const source = path.join(directory, 'film-skill');
  await writeSkill(source);
  const evidence = {
    image: 'assets/原始帧/OLD-1.png',
    annotated_image: 'assets/构图标注/OLD-1.jpg',
    card: 'references/逐帧分析/OLD-1.md',
    composition_card: 'references/构图分析/OLD-1.md',
    atmosphere_card: 'references/情绪色彩氛围分析/OLD-1.md',
    performance_card: 'references/人物表演分析/OLD-1.md'
  };
  for (const relative of Object.values(evidence)) {
    await fs.mkdir(path.dirname(path.join(source, relative)), {recursive: true});
    await fs.writeFile(path.join(source, relative), `旧证据 ${relative}`);
  }
  await fs.mkdir(path.join(source, 'references'), {recursive: true});
  await fs.writeFile(path.join(source, 'references/library.json'), JSON.stringify({frames: [{id: 'OLD-1', ...evidence}]}));
  let supplementAttempts = 0;
  const fake: Runner = async input => {
    if (input.prompt.includes('这是增量补充')) {
      supplementAttempts += 1;
      if (supplementAttempts === 1) {
        await fs.writeFile(path.join(input.directory, 'output/test-skill', evidence.image), '模型误改了旧原图');
      } else {
        await fs.writeFile(path.join(input.directory, 'output/test-skill/references/SUP-001.md'), '重试后新增的证据');
      }
      return {text: '已追加。', usageTokens: 1};
    }
    if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map(row => ({name: row.name, passed: true, detail: '实际输出通过'})), summary: '新旧证据均可用'}), usageTokens: 1};
    }
    await fs.writeFile(path.join(input.directory, 'result.md'), '已使用新旧证据完成。');
    return {text: '完成', usageTokens: 1};
  };
  await copyTree(path.join(process.cwd(), 'resources/templates/film-style-dna-workflow'), path.join(directory, 'templates/film-style-dna-workflow'));
  const prepareSources: PrepareSources = async (sources, jobDir) => {
    const frame = path.join(jobDir, 'input/S001/new.png');
    await fs.mkdir(path.dirname(frame), {recursive: true});
    await sharp({create: {width: 16, height: 16, channels: 3, background: '#888888'}}).png().toFile(frame);
    return sources.map((source, index) => ({id: `S${String(index + 1).padStart(3, '0')}`, name: source.name || '新增来源', kind: source.kind, original: source.value, status: 'ready', detail: '已导入新证据。', textPath: undefined, frames: [{id: 'SUP-001', path: frame, seconds: 1, sourceId: 'S001'}], visualOnly: false}));
  };
  const core = await fixture(directory, fake, undefined, prepareSources, {...runtime, python: '/usr/bin/true'});
  try {
    const imported = await core.call('skills.import', {path: source}) as SkillRecord;
    assert.equal(imported.template, 'film');
    const created = await core.call('skills.supplement', {
      id: imported.id,
      sources: [{kind: 'text', value: '补充一个新场景'}],
      videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}
    }) as TrainingJob;
    const failed = await settle(core, created.id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error || '', /旧证据被改动/);
    assert.equal(await fs.readFile(path.join(imported.root, evidence.image), 'utf8'), `旧证据 ${evidence.image}`);
    assert.equal((await core.call('skills.get', {id: imported.id}) as {skill: SkillRecord}).skill.version, '0.1.0');
    await core.call('jobs.resume', {id: created.id});
    assert.equal((await settle(core, created.id)).status, 'review');
    const updated = (await core.call('skills.get', {id: imported.id}) as {skill: SkillRecord}).skill;
    assert.equal(updated.version, '0.1.1');
    assert.equal(await fs.readFile(path.join(updated.root, 'references/SUP-001.md'), 'utf8'), '重试后新增的证据');
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('电影训练在独立原图试跑中硬性拦截假通过，下一轮按真实缺口修复', async () => {
  const directory = await temp();
  const template = path.join(process.cwd(), 'resources/templates/film-style-dna-workflow');
  const required = await filmRequiredFiles(template);
  await copyTree(template, path.join(directory, 'templates/film-style-dna-workflow'));
  const original = await sharp({create: {width: 12, height: 8, channels: 3, background: '#aabbcc'}}).png().toBuffer();
  let round = 0;
  let trialCalls = 0;
  let assessorCalls = 0;
  let imageCalls = 0;
  const generatedImages: string[] = [];
  const evaluationDirectories = new Set<string>();
  const fake: Runner = async input => {
    if (input.readOnly) return {text: JSON.stringify({prompt:'由完整规则编写的验证画面'}), usageTokens:1};
    if (input.prompt.startsWith('你是 Skill Studio')) {
      round += 1;
      assert.ok(input.prompt.includes('references/场景地图.md'));
      const target = path.join(input.directory, 'output/test-skill');
      for (const relative of required) {
        if (round === 1 && relative === 'references/场景地图.md') continue;
        const filename = path.join(target, relative);
        await fs.mkdir(path.dirname(filename), {recursive: true});
        await fs.writeFile(filename, `F001 真实研究：${relative}`);
      }
      await writeSkill(target);
      await fs.mkdir(path.join(target, 'assets'), {recursive: true});
      await fs.writeFile(path.join(target, 'assets/F001.png'), original);
      await fs.writeFile(path.join(target, 'references/library.json'), JSON.stringify({frames: [{id: 'F001', image: 'assets/F001.png'}]}));
      if (round === 2) assert.ok(input.prompt.includes('证据门未通过'));
      return {text: '实际写入研究。', usageTokens: 1};
    }
    evaluationDirectories.add(input.directory);
    assert.equal(input.images?.length, input.schema ? 2 : input.prompt.includes('用例类型：image')?2:1);
    assert.ok(input.images![0].startsWith(await fs.realpath(input.directory) + path.sep));
    assert.deepEqual(await fs.readFile(input.images![0]), original);
    if (!input.schema&&input.prompt.includes('用例类型：image')) {
      assert.ok(input.images![1].includes(`${path.sep}visual-validation${path.sep}`));
      assert.deepEqual(await fs.readFile(input.images![1]), original);
    }
    const context = JSON.parse(await fs.readFile(path.join(input.directory, 'evidence-context.json'), 'utf8'));
    assert.deepEqual(context.attachedFrameIds, ['F001']);
    assert.ok(!JSON.stringify(context).includes(directory));
    if (input.schema) {
      assessorCalls += 1;
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8'));
      if (round === 1) assert.ok(cases.filter((item: {kind:string})=>item.kind==='image').every((item: {evidenceErrors: string[]}) => item.evidenceErrors.length));
      return {text: JSON.stringify({cases: cases.map((item: {name: string}) => ({name: item.name, passed: true, detail: '模型声称符合'})), summary: '评估文字声称符合'}), usageTokens: 1};
    }
    trialCalls += 1;
    await fs.writeFile(path.join(input.directory, 'result.md'), round === 1 ? '原图不在当前目录，无法独立核验，但是符合。' : 'F001 可见冷色背景，已按实际画面分析。');
    if (round === 2) await fs.writeFile(path.join(input.directory, 'evidence-review.json'), JSON.stringify({inspectedFrameIds: ['F001'], unavailableFrameIds: [], limitations: '仅核验 F001，未覆盖全片。'}));
    return {text: '试跑完成', usageTokens: 1};
  };
  const prepare: PrepareSources = async (_sources, jobDir) => {
    const frame = path.join(jobDir, 'input/S001/original.png');
    await fs.mkdir(path.dirname(frame), {recursive: true}); await fs.writeFile(frame, original);
    return [{id: 'S001', name: '实际参考帧', kind: 'file', original: frame, status: 'ready', detail: '真实图像', frames: [{id: 'F001', path: frame, seconds: 0, sourceId: 'S001'}], visualOnly: true}];
  };
  const core = await fixture(directory, fake, undefined, prepare, {...runtime, python: '/usr/bin/true'}, async input => {
    imageCalls += 1;
    assert.equal(input.references.length, 0);
    assert.ok(input.outputDir.includes(`${path.sep}visual-validation`));
    const output = path.join(input.outputDir, 'generated.png');
    await fs.mkdir(input.outputDir, {recursive: true});
    await fs.writeFile(output, original);
    generatedImages.push(output);
    return output;
  });
  try {
    const created = await core.call('jobs.create', {...request(), template: 'film', maxRounds: 2}) as TrainingJob;
    const job = await settle(core, created.id, () => ({round, trialCalls, assessorCalls, imageCalls, evaluationDirectories: evaluationDirectories.size}));
    assert.equal(job.status, 'review', job.error);
    assert.equal(job.reports.length, 2);
    assert.equal(job.reports[0].structure, 'failed');
    assert.equal(job.reports[0].behavior, 'failed');
    assert.ok(job.reports[0].cases.some((item) => item.detail.includes('references/场景地图.md') && !item.passed));
    assert.equal(job.reports[1].structure, 'passed');
    assert.equal(job.reports[1].behavior, 'passed');
    assert.equal(trialCalls, 8);
    assert.equal(imageCalls, 2);
    assert.equal(assessorCalls, 2);
    assert.equal(evaluationDirectories.size, 10);
    for (const image of generatedImages) assert.equal((await fs.stat(image)).isFile(), true);
    const skill = (await core.call('skills.get', {id: job.skillId}) as {skill: SkillRecord}).skill;
    assert.deepEqual(await fs.readFile(path.join(skill.root, 'assets/F001.png')), original);
    assert.equal(skill.quality.human, 'pending');
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('真实文件生成与独立用例执行后才进入待复核，重启记录仍在', async () => {
  const directory = await temp(); const runDirectories: string[] = [];
  const fake: Runner = async input => {
    runDirectories.push(input.directory);
    if (input.prompt.startsWith('你是 Skill Studio')) {
      await writeSkill(path.join(input.directory, 'output/test-skill'));
      await fs.writeFile(path.join(input.directory, 'output/test-skill/tests.json'), JSON.stringify({cases: [{name: '实际任务', prompt: '整理清单', expected: '有清单'}, {name: '输入缺口', prompt: '资料不存在', expected: '说明缺少资料'}]}));
      return {text: '已写入实际技能文件。', usageTokens: 10};
    }
    if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map(row => ({name: row.name, passed: true, detail: '实际文件有具体清单或输入缺口说明'})), summary: '两项实际任务通过'}), usageTokens: 10};
    }
    await fs.writeFile(path.join(input.directory, 'result.md'), '1. 明确目标\n2. 核对来源\n3. 如实列出缺少的输入');
    return {text: '已输出文件。', usageTokens: 10};
  };
  const core = await fixture(directory, fake);
  try {
    const created = await core.call('jobs.create', request()) as TrainingJob;
    const job = await settle(core, created.id);
    assert.equal(job.status, 'review'); assert.equal(job.round, 1); assert.equal(job.reports[0].behavior, 'passed');
    assert.equal(new Set(runDirectories).size, 4);
    const approved = await core.call('skills.review', {id: job.skillId, approved: true}) as SkillRecord;
    assert.equal(approved.quality.human, 'approved');
    await core.call('skills.review', {id: approved.id, approved: false});
    const revoked = await core.call('jobs.get', {id: job.id}) as TrainingJob;
    assert.equal(revoked.status, 'review');
    assert.equal(revoked.reports[0].behavior, 'passed');
    await core.call('skills.review', {id: approved.id, approved: true});
    const edited = await core.call('skills.write', {id: approved.id, path: 'SKILL.md', content: skillText + '\n新增可操作步骤。'}) as SkillRecord;
    assert.equal(edited.version, '0.1.1'); assert.equal(edited.quality.human, 'pending'); assert.equal(edited.quality.behavior, 'unverified');
    assert.equal(await fs.readFile(path.join(approved.root, 'SKILL.md'), 'utf8'), skillText);
    const validation = await core.call('skills.validate', {id: edited.id}) as TrainingJob;
    const checked = await settle(core, validation.id);
    assert.equal(checked.status, 'review');
    assert.equal(checked.reports[0].skillVersion, edited.version);
    const current = (await core.call('skills.get', {id: edited.id}) as {skill: SkillRecord}).skill;
    assert.equal(current.sourceJobId, validation.id);
    assert.equal(current.quality.human, 'pending');
    assert.equal(current.quality.behavior, 'passed');
    assert.equal(current.root, edited.root);
    assert.equal(current.version, edited.version);
    assert.equal(await fs.readFile(path.join(current.root, 'SKILL.md'), 'utf8'), skillText + '\n新增可操作步骤。');
    assert.equal((await core.call('jobs.get', {id: job.id}) as TrainingJob).reports[0].skillVersion, approved.version);
    core.close();
    const reopened = await createCore({dataDir: path.join(directory, 'data'), resourcesDir: directory, runtime, secrets: memorySecrets(), emit: () => {}, prepareSources: async () => []});
    assert.equal((await reopened.call('jobs.get', {id: job.id}) as TrainingJob).status, 'completed'); reopened.close();
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});

test('电影 Skill 手工提示词仍先编译完整规则，再把用户参考图传给图片服务', async () => {
  const directory = await temp();
  const skillRoot = path.join(directory, 'film-skill');
  const reference = path.join(directory, 'character.png');
  await fs.mkdir(path.join(skillRoot, 'references'), {recursive: true});
  await fs.mkdir(path.join(skillRoot, 'assets'), {recursive: true});
  await fs.writeFile(path.join(skillRoot, 'SKILL.md'), '---\nname: film-skill\ndescription: 生成电影画面提示词。\n---\n\n根据分镜描述生成电影画面提示词，并遵守技能中的视觉规则。\n');
  await sharp({create: {width: 8, height: 8, channels: 3, background: '#aabbcc'}}).png().toFile(path.join(skillRoot, 'assets/frame.png'));
  await fs.writeFile(path.join(skillRoot, 'references/library.json'), JSON.stringify({frames: [{id: 'F001', image: 'assets/frame.png'}]}));
  await sharp({create: {width: 12, height: 12, channels: 3, background: '#cc8877'}}).png().toFile(reference);
  let runnerCalls = 0;
  let generatedPrompt = '';
  const core = await fixture(directory, async input => { runnerCalls += 1; assert.equal(input.readOnly,true); assert.match(input.prompt,/完整 Markdown 规则/); return {text:JSON.stringify({prompt:'保留角色外观的原创验证画面'}),usageTokens:1}; }, undefined, undefined, runtime, async input => {
    generatedPrompt = input.prompt;
    assert.equal(input.references.length, 1);
    assert.ok(input.references[0].includes(`${path.sep}uploaded-references${path.sep}01.png`));
    assert.match(input.prompt, /用户上传的参考图/);
    const output = path.join(input.outputDir, 'generated.png');
    await fs.mkdir(input.outputDir, {recursive: true});
    await fs.writeFile(output, await fs.readFile(reference));
    return output;
  });
  const store = new Store(path.join(directory, 'data'));
  store.put('skill', 'film-skill-id', {id: 'film-skill-id', title: '电影 Skill', slug: 'film-skill', version: '1.0.0', template: 'film', description: '生成电影画面提示词。', root: skillRoot, createdAt: '', updatedAt: '', quality});
  store.close();
  try {
    const result = await core.call('skills.try', {id: 'film-skill-id', prompt: '保留角色外观，站在巨大金属结构旁，角色显得非常渺小。', brief: '一眼震撼、巨构美学、角色非常渺小。', visualMode: 'giant-architecture', references: [reference]}) as {text: string; referenceCount: number; images: string[]};
    assert.equal(result.referenceCount, 1);
    assert.match(result.text, /带入 1 张用户参考图/);
    assert.deepEqual(result.images, ['visual-validation/generated.png']);
    assert.equal(runnerCalls, 1);
    assert.doesNotMatch(generatedPrompt, /主体位于画面边缘或环境缝隙/);
    assert.doesNotMatch(generatedPrompt, /参考图中的角色只用于固定身份/);
    assert.match(generatedPrompt, /角色图只用于保持角色身份/);
    await core.call('skills.try', {id: 'film-skill-id', prompt: '两只小虫从巨大碗沿逃向水槽', brief: '两只小虫在巨物厨房逃跑', projectContext: `创作目标：巨物厨房。${'长剧本内容'.repeat(1000)}`, references: [reference]});
    assert.doesNotMatch(generatedPrompt, /单只角色全身通常不超过画面高度/);
    assert.doesNotMatch(generatedPrompt, /禁止把虫子放大成手掌大小/);
    assert.doesNotMatch(generatedPrompt, /长剧本内容/);
  } finally { core.close(); await fs.rm(directory, {recursive: true, force: true}); }
});

test('普通真人电影验证先理解项目世界模型，不自动套用巨构比例', async () => {
  const directory = await temp();
  const skillRoot = path.join(directory, 'film-skill');
  await fs.mkdir(path.join(skillRoot, 'references'), {recursive: true});
  await fs.mkdir(path.join(skillRoot, 'assets'), {recursive: true});
  await fs.writeFile(path.join(skillRoot, 'SKILL.md'), '---\nname: film-skill\ndescription: 生成电影画面提示词。\n---\n\n根据项目剧本和媒介选择合适的观看位置、尺度与光线，生成可执行电影画面提示词。\n');
  await fs.writeFile(path.join(skillRoot, 'references/library.json'), JSON.stringify({frames: []}));
  const plannerRequests: string[] = [];
  const core = await fixture(directory, async input => {
    plannerRequests.push(input.prompt);
    return {text: JSON.stringify({prompt: '普通真人电影：厨房中景，保持人物与环境正常比例。'}), usageTokens: 1};
  });
  const store = new Store(path.join(directory, 'data'));
  store.put('skill', 'film-skill-id', {id: 'film-skill-id', title: '电影 Skill', slug: 'film-skill', version: '1.0.0', template: 'film', description: '生成电影画面提示词。', root: skillRoot, createdAt: '', updatedAt: '', quality});
  store.close();
  try {
    const result = await core.call('skills.tryPrompt', {
      id: 'film-skill-id',
      brief: '厨房里厨师收拾残局的普通真人电影中景',
      projectContext: '媒介：真人电影。观看位置：与厨师同高的肩后机位。主体与环境保持正常比例，冰箱只是狭窄空间中的遮挡物。视觉命题：疲惫而克制。',
    }) as {prompt: string};
    const request = plannerRequests.at(-1) || '';
    assert.equal(result.prompt, '普通真人电影：厨房中景，保持人物与环境正常比例。');
    assert.match(request, /媒介：真人电影/);
    assert.match(request, /不从关键词自动追加巨构要求/);
    assert.match(request, /否定要求、心理上的渺小和桌面微缩模型/);
    assert.doesNotMatch(request, /主体位于画面边缘或环境缝隙/);
    assert.doesNotMatch(request, /角色全身通常只占画面高度约 3%/);
    assert.doesNotMatch(request, /巨型结构或巨大日常物体占据画面至少 60%/);
  } finally { core.close(); await fs.rm(directory, {recursive: true, force: true}); }
});

test('明确要求巨物感时，默认模式也要求主体与环境的可见比例证据', async () => {
  const directory = await temp();
  const skillRoot = path.join(directory, 'film-skill');
  await fs.mkdir(path.join(skillRoot, 'references'), {recursive: true});
  await fs.mkdir(path.join(skillRoot, 'assets'), {recursive: true});
  await fs.writeFile(path.join(skillRoot, 'SKILL.md'), '---\nname: film-skill\ndescription: 生成电影画面提示词。\n---\n\n根据当前项目选择尺度与观看位置。\n');
  await fs.writeFile(path.join(skillRoot, 'references/library.json'), JSON.stringify({frames: []}));
  const plannerRequests: string[] = [];
  const core = await fixture(directory, async input => {
    plannerRequests.push(input.prompt);
    return {text: JSON.stringify({prompt: '小虫子从碗底裂缝逃过，碗壁遮挡远处虫体。'}), usageTokens: 1};
  });
  const store = new Store(path.join(directory, 'data'));
  store.put('skill', 'film-skill-id', {id: 'film-skill-id', title: '电影 Skill', slug: 'film-skill', version: '1.0.0', template: 'film', description: '生成电影画面提示词。', root: skillRoot, createdAt: '', updatedAt: '', quality});
  store.close();
  try {
    await core.call('skills.tryPrompt', {id: 'film-skill-id', brief: '两只小虫在厨房里逃跑，要有巨物感', projectContext: '厨房器具对虫子是巨大的障碍，观众跟随虫子的身体高度。'});
    const request = plannerRequests.at(-1) || '';
    assert.match(request, /两只小虫在厨房里逃跑，要有巨物感/);
    assert.match(request, /同平面参照物、接触面/);
    assert.doesNotMatch(request, /单只角色全身通常不超过画面高度/);
    assert.doesNotMatch(request, /禁止把虫子放大成手掌大小/);
    assert.doesNotMatch(request, /桌面上的可爱摆拍/);
    await core.call('skills.tryPrompt', {id: 'film-skill-id', brief: '碗沿逃跑镜头', projectContext: '创作目标：两只小虫在巨物厨房里求生。'});
    assert.match(plannerRequests.at(-1) || '', /不规定每镜固定占画比例/);
  } finally { core.close(); await fs.rm(directory, {recursive: true, force: true}); }
});

test('验证中断可恢复，但后续验证或版本修改后不能恢复历史任务', async () => {
  const directory = await temp();
  const source = path.join(directory, 'source');
  await writeSkill(source);
  let fail = true;
  const fake: Runner = async input => {
    if (fail) throw new Error('测试验证调用中断');
    if (input.schema) {
      const rows = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: rows.map(row => ({name: row.name, passed: true, detail: '当前文件符合预期'})), summary: '验证通过'}), usageTokens: 1};
    }
    await fs.writeFile(path.join(input.directory, 'result.md'), '列出可操作步骤，输入不足时如实说明。');
    return {text: '完成', usageTokens: 1};
  };
  const core = await fixture(directory, fake);
  try {
    const skill = await core.call('skills.import', {path: source}) as SkillRecord;
    const first = await core.call('skills.validate', {id: skill.id}) as TrainingJob;
    assert.equal((await settle(core, first.id)).status, 'failed');
    await assert.rejects(core.call('jobs.update', {id: first.id, text: '替换验证任务输入'}), /验证任务/);
    fail = false;
    await core.call('jobs.resume', {id: first.id});
    assert.equal((await settle(core, first.id)).status, 'review');
    fail = true;
    const old = await core.call('skills.validate', {id: skill.id}) as TrainingJob;
    assert.equal((await settle(core, old.id)).status, 'failed');
    const latest = await core.call('skills.validate', {id: skill.id}) as TrainingJob;
    assert.equal((await settle(core, latest.id)).status, 'failed');
    await assert.rejects(core.call('jobs.resume', {id: old.id}), /不要恢复历史验证/);
    await core.call('skills.write', {id: skill.id, path: 'SKILL.md', content: skillText + '\n修订后的处理步骤。'});
    await assert.rejects(core.call('jobs.resume', {id: latest.id}), /不要恢复历史验证/);
    const current = (await core.call('skills.get', {id: skill.id}) as {skill: SkillRecord}).skill;
    assert.equal(current.version, '0.1.1');
    assert.equal(current.quality.human, 'pending');
    assert.equal(await fs.readFile(path.join(current.root, 'SKILL.md'), 'utf8'), skillText + '\n修订后的处理步骤。');
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('当前版本验证合并并发请求，运行期间不允许编辑、删除或提前人审', async () => {
  const directory = await temp();
  const source = path.join(directory, 'source');
  await writeSkill(source);
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => {release = resolve;});
  let generations = 0;
  const fake: Runner = async input => {
    if (input.prompt.startsWith('你是 Skill Studio')) {generations++; throw new Error('验证不能重新生成内容');}
    if (input.schema) {
      const rows = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: rows.map(row => ({name: row.name, passed: true, detail: '实际结果符合要求'})), summary: '当前文件通过试跑'}), usageTokens: 1};
    }
    await gate;
    await fs.writeFile(path.join(input.directory, 'result.md'), '根据资料列出真实步骤，缺失输入明确说明。');
    return {text: '完成', usageTokens: 1};
  };
  const core = await fixture(directory, fake);
  try {
    const imported = await core.call('skills.import', {path: source}) as SkillRecord;
    const [first, duplicate] = await Promise.all([core.call('skills.validate', {id: imported.id}), core.call('skills.validate', {id: imported.id})]) as TrainingJob[];
    assert.equal(first.id, duplicate.id);
    const pending = (await core.call('skills.get', {id: imported.id}) as {skill: SkillRecord}).skill;
    assert.equal(pending.sourceJobId, first.id);
    assert.equal(pending.quality.human, 'pending');
    assert.equal(pending.quality.behavior, 'unverified');
    await assert.rejects(core.call('skills.write', {id: imported.id, path: 'SKILL.md', content: skillText}), /正在训练或验证/);
    await assert.rejects(core.call('skills.review', {id: imported.id, approved: true}), /正在训练或验证/);
    await assert.rejects(core.call('skills.delete', {id: imported.id}), /正在训练或验证/);
    release();
    const job = await settle(core, first.id);
    assert.equal(job.status, 'review');
    assert.equal(job.reports[0].skillVersion, imported.version);
    assert.equal(generations, 0);
    assert.equal(await fs.readFile(path.join(imported.root, 'SKILL.md'), 'utf8'), skillText);
    const skill = (await core.call('skills.get', {id: imported.id}) as {skill: SkillRecord}).skill;
    assert.equal(skill.quality.human, 'pending');
    assert.equal(skill.sourceJobId, job.id);
    await core.call('skills.review', {id: imported.id, approved: true});
    assert.equal((await core.call('jobs.get', {id: job.id}) as TrainingJob).status, 'completed');
  } finally {release(); core.close(); await fs.rm(directory, {recursive: true, force: true});}
});

test('没有实际试跑文件时不能通过，三轮结束保留失败报告', async () => {
  const directory = await temp();
  const fake: Runner = async input => {
    if (input.prompt.startsWith('你是 Skill Studio')) await writeSkill(path.join(input.directory, 'output/test-skill'));
    if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map(row => ({name: row.name, passed: true, detail: 'claimed success'})), summary: 'claimed success'}), usageTokens: 1};
    }
    return {text: '我已经完成了。', usageTokens: 1};
  };
  const core = await fixture(directory, fake);
  try {
    const created = await core.call('jobs.create', request()) as TrainingJob;
    const job = await settle(core, created.id);
    assert.equal(job.round, 3); assert.equal(job.reports.length, 3); assert.equal(job.reports[2].behavior, 'failed');
    await assert.rejects(core.call('skills.review', {id: job.skillId, approved: true}), /失败/);
    const before=(await core.call('skills.get',{id:job.skillId}) as {skill:SkillRecord}).skill;
    await assert.rejects(core.call('skills.review',{id:job.skillId,approved:true,expectedVersion:'stale',acceptBehaviorFailures:true}),/版本已变化/);
    const approved=await core.call('skills.review',{id:job.skillId,approved:true,expectedVersion:before.version,acceptBehaviorFailures:true}) as SkillRecord;
    assert.equal(approved.quality.human,'approved');assert.equal(approved.quality.behavior,'failed');
    assert.equal(approved.review?.acceptedBehaviorFailures,true);assert.equal(approved.review?.version,before.version);
    const reviewedJob=await core.call('jobs.get',{id:job.id}) as TrainingJob;
    assert.equal(reviewedJob.status,'completed');assert.equal(reviewedJob.reports.at(-1)?.behavior,'failed');
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('停止中断模型调用并允许恢复，不重复覆盖已完成资料', async () => {
  const directory = await temp(); let held = true;
  const fake: Runner = async input => {
    if (held) {
      await new Promise<void>((_, reject) => {input.signal?.addEventListener('abort', () => reject(new Error('aborted')), {once: true}); if (input.signal?.aborted) reject(new Error('aborted'));});
    }
    if (input.prompt.startsWith('你是 Skill Studio')) await writeSkill(path.join(input.directory, 'output/test-skill'));
    else if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map(row => ({name: row.name, passed: true, detail: '实际输出通过'})), summary: '通过'}), usageTokens: 1};
    } else await fs.writeFile(path.join(input.directory, 'result.md'), '真实输出');
    return {text: '完成', usageTokens: 1};
  };
  const core = await fixture(directory, fake);
  try {
    const created = await core.call('jobs.create', request()) as TrainingJob;
    await new Promise(resolve => setTimeout(resolve, 30)); await core.call('jobs.stop', {id: created.id});
    assert.equal((await settle(core, created.id)).status, 'stopped'); held = false;
    await core.call('jobs.resume', {id: created.id}); assert.equal((await settle(core, created.id)).status, 'review');
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('失败任务恢复只补读失败来源，保留成功来源与稳定证据并继续原任务', async () => {
  const directory = await temp();
  const reads = new Map<string, number>();
  let generationAttempts = 0;
  const fake: Runner = async input => {
    if (input.prompt.startsWith('你是 Skill Studio')) {
      if (++generationAttempts === 1) throw new Error('测试中断生成');
      await writeSkill(path.join(input.directory, 'output/test-skill'));
    } else if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map(row => ({name: row.name, passed: true, detail: '实际输出通过'})), summary: '通过'}), usageTokens: 1};
    } else await fs.writeFile(path.join(input.directory, 'result.md'), '真实输出');
    return {text: '完成', usageTokens: 1};
  };
  const prepare: PrepareSources = async (inputs, jobDir, _options, _signal, _progress, existing = []) => {
    const sources: PreparedSource[] = [];
    for (const [index, input] of inputs.entries()) {
      const id = `S${String(index + 1).padStart(3, '0')}`;
      const previous = existing.find(source => source.id === id && source.status !== 'failed');
      if (previous) { sources.push({...previous, detail: '不得覆盖原成功来源元数据'}); continue; }
      const count = (reads.get(id) || 0) + 1; reads.set(id, count);
      const folder = path.join(jobDir, 'input', id);
      await fs.mkdir(folder, {recursive: true});
      const frame = path.join(folder, `${id}-F0001.jpg`);
      await fs.writeFile(frame, `稳定证据-${id}-${count}`);
      sources.push({id, name: input.name || id, kind: input.kind, original: input.value, status: id === 'S002' && count === 1 ? 'failed' : 'ready', detail: id === 'S002' && count === 1 ? 'TLS -9806' : '实际资料已读取', frames: [{id: `${id}-F0001`, path: frame, seconds: 2, sourceId: id}], visualOnly: true});
    }
    return sources;
  };
  let core = await fixture(directory, fake, undefined, prepare);
  try {
    const created = await core.call('jobs.create', {...request(), maxRounds: 1, sources: [{kind: 'url', value: 'https://example.test/good.mp4'}, {kind: 'url', value: 'https://example.test/retry.m3u8'}]}) as TrainingJob;
    const failed = await settle(core, created.id);
    assert.match(failed.error || '', /测试中断生成/);
    const preserved = structuredClone(failed.sources[0]);
    const originalBytes = await fs.readFile(preserved.frames[0].path);
    const sourceFile = path.join(directory, 'workspace', 'jobs', created.id, 'source-materials.json');
    const initialMaterials = JSON.parse(await fs.readFile(sourceFile, 'utf8')) as PreparedSource[];
    assert.deepEqual(initialMaterials[1].frames, []);
    core.close(); core = await fixture(directory, fake, undefined, prepare);
    await core.call('jobs.resume', {id: created.id});
    const resumed = await settle(core, created.id);
    assert.equal(resumed.status, 'review');
    assert.equal(resumed.id, created.id);
    assert.deepEqual(resumed.sources[0], preserved);
    assert.deepEqual(await fs.readFile(preserved.frames[0].path), originalBytes);
    assert.equal(reads.get('S001'), 1); assert.equal(reads.get('S002'), 2);
    assert.equal(resumed.sources[1].id, 'S002');
    assert.equal(resumed.sources[1].frames[0].id, 'S002-F0001');
    assert.equal((await core.call('bootstrap') as {jobs: TrainingJob[]}).jobs.length, 1);
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('所有来源失败可直接继续原任务重读，错误保留来源原因且修正输入无需新建任务', async () => {
  const directory = await temp(); let preparations = 0; let modelCalls = 0;
  const fake: Runner = async input => {
    modelCalls++;
    if (input.prompt.startsWith('你是 Skill Studio')) await writeSkill(path.join(input.directory, 'output/test-skill'));
    else if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map(row => ({name: row.name, passed: true, detail: '真实输出'})), summary: '通过'}), usageTokens: 1};
    } else await fs.writeFile(path.join(input.directory, 'result.md'), '真实输出');
    return {text: '完成', usageTokens: 1};
  };
  const prepare: PrepareSources = async (inputs, _directory, _options, _signal, _progress, existing = []) => {
    preparations++;
    if (preparations === 2) assert.equal(existing[0].status, 'failed');
    return inputs.map((input, index) => ({id: `S${String(index + 1).padStart(3, '0')}`, name: '参考影片', kind: input.kind, original: input.value, status: input.value.includes('fixed') ? 'ready' : 'failed', detail: 'TLS -9806：远端握手失败', frames: [], visualOnly: false}));
  };
  const core = await fixture(directory, fake, undefined, prepare);
  try {
    const created = await core.call('jobs.create', {...request(), sources: [{kind: 'url', value: 'https://example.test/broken.m3u8'}]}) as TrainingJob;
    assert.match((await settle(core, created.id)).error || '', /S001.*TLS -9806.*可直接继续本任务/);
    await core.call('jobs.resume', {id: created.id});
    assert.equal((await settle(core, created.id)).status, 'failed');
    assert.equal(preparations, 2); assert.equal(modelCalls, 0);
    await core.call('jobs.update', {id: created.id, text: '', urls: ['https://example.test/fixed.md']});
    const updated = await settle(core, created.id);
    assert.equal(updated.id, created.id); assert.equal(updated.status, 'review');
    assert.equal((await core.call('bootstrap') as {jobs: TrainingJob[]}).jobs.length, 1);
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('电影训练不能用失败来源的残留帧、空帧或缺失帧假通过', async () => {
  const directory = await temp(); let modelCalls = 0;
  const fake: Runner = async () => {modelCalls++; throw new Error('不应进入模型');};
  const prepare: PrepareSources = async (inputs, jobDir) => {
    const residual = path.join(jobDir, 'input', 'residual.jpg');
    await fs.writeFile(residual, '残留但失败的资料');
    return inputs.map((input, index) => {
      const id = `S${String(index + 1).padStart(3, '0')}`;
      return {id, name: '无可用画面', kind: input.kind, original: input.value, status: index ? 'ready' : 'failed', detail: '采样失败', frames: index === 3 ? [] : [{id: `${id}-F0001`, path: index === 1 ? path.join(jobDir, 'missing.jpg') : residual, seconds: 0, sourceId: id}], visualOnly: true};
    });
  };
  const core = await fixture(directory, fake, undefined, prepare);
  try {
    const created = await core.call('jobs.create', {...request(), template: 'film', sources: [{kind: 'url', value: 'https://example.test/failed.m3u8'}, {kind: 'file', value: '/missing.jpg'}, {kind: 'file', value: '/corrupt.jpg'}, {kind: 'text', value: '仅文字无图片'}]}) as TrainingJob;
    const failed = await settle(core, created.id);
    assert.equal(failed.status, 'failed'); assert.match(failed.error || '', /尚未取得有效帧/); assert.equal(modelCalls, 0);
    await core.call('jobs.resume', {id: created.id});
    assert.equal((await settle(core, created.id)).status, 'failed'); assert.equal(modelCalls, 0);
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});
test('NAS 发布锁、不可变版本、完整标记及下载校验', async () => {
  const directory = await temp(); const nas = path.join(directory, '共享技能库'); await fs.mkdir(nas);
  let settings: Settings = {author: '成员甲', workspacePath: directory, provider: {baseUrl: '', model: '', hasKey: false}, keyStorage: 'none', nasPath: '', nasId: '', movieSearchUrl: 'https://tv.example.test/'};
  const library = new Library({settings: () => settings, saveSettings: value => {settings = value;}, secret: async () => undefined});
  try {
    assert.equal((await library.test(nas)).passed, true);
    const source = path.join(directory, 'skill'); await writeSkill(source);
    const skill: SkillRecord = {id: 'test-skill-id', title: '测试', slug: 'test-skill', version: '0.1.0', template: 'general', description: '测试', root: source, createdAt: '', updatedAt: '', quality};
    skill.review = {version: skill.version, at: 'now', behavior: 'passed', acceptedBehaviorFailures: false, contentHash: (await captureSkillContent(skill)).hash};
    const attempts = await Promise.allSettled([library.publish(skill, '1.0.0', '初版'), library.publish(skill, '1.0.0', '并发')]);
    assert.equal(attempts.filter(row => row.status === 'fulfilled').length, 1);
    const releases = await library.releases(); assert.equal(releases.length, 1);
    await assert.rejects(library.publish(skill, '1.0.0', '覆盖'), /已经存在/);
    const versionRoot = path.dirname(releases[0].packagePath!);
    await fs.rm(path.join(versionRoot, 'READY')); assert.equal((await library.releases()).length, 0);
    await fs.writeFile(path.join(versionRoot, 'READY'), releases[0].sha256);
    await fs.appendFile(releases[0].packagePath!, 'corrupted'); await assert.rejects(library.packageFor(releases[0].releaseId), /校验失败/);
    settings = {...settings, nasId: 'different-library'}; await assert.rejects(library.releases(), /标识不匹配/);
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});

test('行为测试未通过时仅允许发布已明确接受的同版 Skill，并保留失败记录', async () => {
  const directory = await temp(), nas = path.join(directory, '共享技能库');
  await fs.mkdir(nas);
  let settings: Settings = {author: '成员甲', workspacePath: directory, provider: {baseUrl: '', model: '', hasKey: false}, keyStorage: 'none', nasPath: '', nasId: '', movieSearchUrl: ''};
  const library = new Library({settings: () => settings, saveSettings: value => {settings = value;}, secret: async () => undefined});
  try {
    assert.equal((await library.test(nas)).passed, true);
    const source = path.join(directory, 'skill'); await writeSkill(source);
    const skill: SkillRecord = {id: 'failed-behavior-skill', title: '测试', slug: 'test-skill', version: '0.1.5', template: 'general', description: '测试', root: source, createdAt: '', updatedAt: '', quality: {...quality, behavior: 'failed'}};
    await assert.rejects(library.publish(skill, '0.1.5', '未接受'), /明确接受当前版本/);
    skill.review = {version: '0.1.4', at: 'earlier', behavior: 'failed', acceptedBehaviorFailures: true};
    await assert.rejects(library.publish(skill, '0.1.5', '旧版复核'), /明确接受当前版本/);
    skill.review = {version: skill.version, at: 'now', behavior: 'failed', acceptedBehaviorFailures: true, contentHash: (await captureSkillContent(skill)).hash};
    const release = await library.publish(skill, '0.1.5', '行为未通过项已人工接受');
    assert.equal(release.quality.behavior, 'failed');
    assert.equal(release.review?.acceptedBehaviorFailures, true);
    assert.equal(release.review?.version, skill.version);
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});

for (const mode of ['missing', 'temporary', 'unconfigured'] as const) test(`电影验证合并后保留任务状态与桌面错误码：${mode}`, async () => {
  const directory = await temp(), skillRoot = path.join(directory, 'film-skill');
  await fs.mkdir(path.join(skillRoot, 'references'), {recursive: true});
  await fs.writeFile(path.join(skillRoot, 'SKILL.md'), '---\nname: film-skill\ndescription: 电影画面测试。\n---\n保留本次项目事实并落实完整电影规则。');
  await fs.writeFile(path.join(skillRoot, 'references/library.json'), JSON.stringify({frames: []}));
  const core = await fixture(directory, async input => {
    assert.match(input.prompt, /完整 Markdown 规则/);
    return {text: JSON.stringify({prompt: '静止的厨房台面，保留本次空间关系。'}), usageTokens: 1};
  }, undefined, undefined, runtime, mode === 'missing' ? undefined : async () => {
    if (mode === 'unconfigured') throw new CodedError(DESKTOP_BLOCKER_CODES.imageService, 'fixture service unavailable');
    throw Object.assign(new Error('fixture temporary failure'), {taskId: 'image-retry-id', status: 'failed'});
  });
  const store = new Store(path.join(directory, 'data'));
  store.put('skill', 'film-skill-id', {id: 'film-skill-id', title: '电影 Skill', slug: 'film-skill', version: '1.0.0', template: 'film', description: '电影画面测试。', root: skillRoot, createdAt: '', updatedAt: '', quality});store.close();
  try {
    const result = await core.call('skills.try', {id: 'film-skill-id', brief: '厨房台面', requestKey: 'stable-trial'}) as {status: string; blockerCode?: string; taskId?: string; requestKey: string; images: string[]; skillHash: string};
    assert.equal(result.status, 'failed');assert.equal(result.requestKey, 'stable-trial');assert.deepEqual(result.images, []);assert(result.skillHash);
    assert.equal(result.blockerCode, mode === 'temporary' ? undefined : DESKTOP_BLOCKER_CODES.imageService);
    assert.equal(result.taskId, mode === 'temporary' ? 'image-retry-id' : undefined);
  } finally {core.close();await fs.rm(directory, {recursive:true,force:true});}
});
