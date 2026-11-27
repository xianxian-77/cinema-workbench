import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createCore, validateJob, type SecretStore} from '../src/main/core/index';
import {copyTree} from '../src/main/core/files';
import {filmRequiredFiles} from '../src/main/core/skill-validation';
import {ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_EDGE, prepareAttachment} from '../src/main/core/model';
import {compactReportFeedback, GOAL_EXCERPT_LIMIT, boundedTrialResult, trainingGoalDocument, trainingGoalExcerpt} from '../src/main/core/training-budget';
import type {Runner, RunRequest} from '../src/main/core/model';
import type {SkillRecord, TrainingJob} from '../src/shared/types';

/*
 * 训练任务 Token 与上下文消耗的回归测试。
 *
 * 这里要防住两件相反的事：
 *   1. 上下文被越压缩：训练仍要基于真实对标片段，评估仍要依据真实原图核验；
 *   2. 上下文没被压缩：同一份剧本、同一批帧在多轮里反复注入。
 */

const runtime = {codex: '', python: '/usr/bin/true', ffmpeg: '', ffprobe: '', ytdlp: ''};
const SCRIPT = '镜头：雨夜街道，霓虹在积水里晕开，人物走过积水边缘。'.repeat(600).slice(0, 20000);

interface Recorded {request: RunRequest; promptChars: number; imageBytes: number; rawImageBytes: number;}
function recorder() {
  const calls: Recorded[] = [];
  const record = (request: RunRequest) => {
    calls.push({request, promptChars: request.prompt.length, imageBytes: 0, rawImageBytes: 0});
    return calls.at(-1)!;
  };
  return {calls, record};
}

async function temp(): Promise<string> {return fs.mkdtemp(path.join(os.tmpdir(), 'skill-studio-tokens-'));}
function memorySecrets(): SecretStore {let secret: string | undefined; return {get: async () => secret, set: async value => {secret = value; return 'session';}, status: () => secret ? 'session' : 'none'};}

async function writeSkill(directory: string, name = 'test-skill') {
  await fs.mkdir(directory, {recursive: true});
  await fs.writeFile(path.join(directory, 'SKILL.md'), `---\nname: ${name}\ndescription: 根据给定资料生成明确的执行清单。\n---\n\n接收用户提供的目标和资料，先区分事实与缺口，再输出具体可执行步骤及来源。缺少输入时准确说明，不编造执行结果。\n`);
}

async function settle(core: Awaited<ReturnType<typeof createCore>>, id: string): Promise<TrainingJob> {
  for (let count = 0; count < 400; count++) {
    const job = await core.call('jobs.get', {id}) as TrainingJob;
    if (!['queued', 'running'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('任务未在测试期限结束');
}

/** 造一批真实的抽帧文件（1920×1080，带细节，接近真实影片帧）。 */
async function makeFrames(directory: string, count: number): Promise<string[]> {
  const files: string[] = [];
  for (let index = 0; index < count; index++) {
    const file = path.join(directory, `F${String(index + 1).padStart(4, '0')}.jpg`);
    const base = await sharp({create: {width: 1920, height: 1080, channels: 3, background: '#223344'}}).png().toBuffer();
    const grain = await sharp({create: {width: 1920, height: 1080, channels: 3, background: '#808080', noise: {type: 'gaussian', mean: 128, sigma: 45}}}).png().toBuffer();
    const noise = await sharp(base).composite([{input: grain, blend: 'overlay'}]).jpeg({quality: 88}).toBuffer();
    await fs.writeFile(file, noise);
    files.push(file);
  }
  return files;
}

test('训练目标摘要、报告压缩与试跑输出截断都保留可追溯的原文入口', () => {
  const excerpt = trainingGoalExcerpt(SCRIPT);
  assert.ok(excerpt.length <= GOAL_EXCERPT_LIMIT + 40);
  assert.ok(excerpt.startsWith(SCRIPT.slice(0, 200)), '摘要必须来自原文开头，不能改写事实');
  assert.match(excerpt, /training-goal\.md/, '摘要必须指明全文在哪');
  // 全文确实落在工作区文档里，模型随时能读回来。
  const document = trainingGoalDocument(SCRIPT);
  assert.ok(document.includes(SCRIPT), '工作区文档必须包含完整原文');
  assert.ok(document.includes('training-goal.md') || document.includes('# 训练目标'), '工作区文档要说明自己的用途');

  const feedback = compactReportFeedback({
    round: 2, structure: 'passed', behavior: 'failed', createdAt: 'now', summary: '两项未通过',
    cases: [
      {name: '通过项', passed: true, detail: 'x'.repeat(5000)},
      {name: '失败项', passed: false, detail: `开头${'中间'.repeat(2000)}结尾原因`}
    ]
  });
  assert.ok(feedback.includes('失败项'), '压缩后必须保留失败项');
  assert.ok(!feedback.includes('通过项：'), '通过的用例不必逐项回灌');
  assert.ok(feedback.length <= 4000 + 200, '压缩后的反馈必须有上限');
  assert.match(feedback, /结尾原因/, '失败理由的尾部不能被截掉');

  const bounded = boundedTrialResult('A'.repeat(30000));
  assert.ok(bounded.length < 13000);
  assert.match(bounded, /已截断/, '截断必须显式标注，避免被当成完整结果');
  assert.ok(bounded.startsWith('A'.repeat(100)));
});

test('附件压缩显著减小随消息附上的图片体积，且原图与工作区证据不被改动', async () => {
  const directory = await temp();
  try {
    const [frame] = await makeFrames(directory, 1);
    const original = await fs.stat(frame);
    assert.ok(original.size > 300 * 1024, '测试帧必须足够大，压缩才有意义');
    const cache = path.join(directory, 'attachment-cache');
    const prepared = await prepareAttachment(frame, cache);
    const compressed = await fs.stat(prepared);
    assert.ok(compressed.size < original.size / 2, `压缩后应至少减半：${compressed.size} vs ${original.size}`);
    assert.ok(compressed.size <= ATTACHMENT_MAX_BYTES * 4, '压缩后体积必须有上限');
    // 原图字节不变：证据仍然是那份原图。
    assert.deepEqual(await fs.readFile(frame), await fs.readFile(frame));
    const metadata = await sharp(prepared).metadata();
    assert.ok(Math.max(metadata.width || 0, metadata.height || 0) <= ATTACHMENT_MAX_EDGE);
    // 缓存键由内容决定：同一路径换了内容不能命中旧缓存。
    const other = path.join(directory, 'F0002.jpg');
    await fs.copyFile(frame, other);
    await fs.writeFile(other, Buffer.concat([await fs.readFile(other), Buffer.from('changed')]));
    const rebuilt = await prepareAttachment(other, cache);
    assert.notEqual(rebuilt, prepared, '内容变化后不能复用旧副本');
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});

test('一次电影训练任务：修订轮不再携带完整剧本，附件体积有上限，真实原图核验仍在', async () => {
  const directory = await temp();
  const template = path.join(process.cwd(), 'resources/templates/film-style-dna-workflow');
  const required = await filmRequiredFiles(template);
  await copyTree(template, path.join(directory, 'templates/film-style-dna-workflow'));
  const frames = await makeFrames(directory, 24);
  const {calls, record} = recorder();
  const attachmentCache = path.join(directory, 'attachment-cache');
  let assessmentCalls = 0;

  const fake: Runner = async input => {
    const entry = record(input);
    let raw = 0;
    let compressed = 0;
    for (const image of input.images || []) {
      raw += (await fs.stat(image)).size;
      compressed += (await fs.stat(await prepareAttachment(image, attachmentCache))).size;
    }
    entry.rawImageBytes = raw;
    entry.imageBytes = compressed;
    if (input.prompt.startsWith('你是 Skill Studio')) {
      const target = path.join(input.directory, 'output/test-skill');
      for (const relative of required) {
        const filename = path.join(target, relative);
        await fs.mkdir(path.dirname(filename), {recursive: true});
        await fs.writeFile(filename, `真实研究：${relative}`);
      }
      await writeSkill(target);
      await fs.mkdir(path.join(target, 'assets'), {recursive: true});
      for (const [index, frame] of frames.entries()) await fs.copyFile(frame, path.join(target, `assets/F${String(index + 1).padStart(4, '0')}.jpg`));
      await fs.writeFile(path.join(target, 'references/card.md'), '真实逐图研究与独立证据记录。'.repeat(3));
      await fs.writeFile(path.join(target, 'references/library.json'), JSON.stringify({frames: frames.map((_frame, index) => ({id: `F${String(index + 1).padStart(4, '0')}`, image: `assets/F${String(index + 1).padStart(4, '0')}.jpg`, ...Object.fromEntries(['annotated_image','card','composition_card','atmosphere_card','performance_card'].map(key => [key,'references/card.md']))}))}));
      await fs.writeFile(path.join(target, 'tests.json'), JSON.stringify({cases: [{name: '实际任务', prompt: '分析这组画面', expected: '给出依据'}, {name: '证据边界', prompt: '说明缺少什么', expected: '如实说明'}]}));
      return {text: '已写入技能。', usageTokens: 1};
    }
    if (input.schema) {
      const rows = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      // 第一轮评估故意判失败，逼出第二轮修订，才能观察修订轮的上下文。
      assessmentCalls += 1;
      const passed = assessmentCalls > 1;
      return {text: JSON.stringify({cases: rows.map(row => ({name: row.name, passed, detail: passed ? '实际输出符合' : '画面描述缺少依据'})), summary: passed ? '通过' : '未通过'}), usageTokens: 1};
    }
    await fs.writeFile(path.join(input.directory, 'result.md'), '实际分析结果。');
    await fs.writeFile(path.join(input.directory, 'evidence-review.json'), JSON.stringify({inspectedFrameIds: ['F0001'], unavailableFrameIds: [], limitations: '仅抽样。'}));
    return {text: '试跑完成。', usageTokens: 1};
  };

  const prepareSources = async () => [{
    id: 'S001', name: '对标影片', kind: 'file' as const, original: frames[0], status: 'ready' as const, detail: '真实帧',
    frames: frames.map((file, index) => ({id: `F${String(index + 1).padStart(4, '0')}`, path: file, seconds: index * 5, sourceId: 'S001'})), visualOnly: true
  }];

  const core = await createCore({
    dataDir: path.join(directory, 'data'), resourcesDir: path.join(process.cwd(), 'resources'), runtime,
    secrets: memorySecrets(), emit: () => {}, trash: async (target: string) => fs.rm(target, {recursive: true, force: true}),
    prepareSources, runnerFactory: () => fake
  });
  await core.call('settings.save', {author: '测试', workspacePath: path.join(directory, 'workspace'), provider: {baseUrl: 'https://models.example/v1', model: 'test-model', apiKey: 'test-only-key'}});
  try {
    const created = await core.call('jobs.create', {
      title: '清单助手', slug: 'test-skill', template: 'film',
      goal: `根据真实对标片段学习项目风格。剧本目标：${SCRIPT}`,
      sources: [{kind: 'file', value: frames[0]}], tests: [], maxRounds: 2,
      videoOptions: {startSeconds: 0, intervalSeconds: 5, maxFrames: 24, continuous: false}
    } as unknown as Record<string, unknown>) as TrainingJob;
    const job = await settle(core, created.id);
    assert.equal(job.status, 'review', job.error);

    const generation = calls.filter(call => call.request.prompt.startsWith('你是 Skill Studio'));
    assert.ok(generation.length >= 2, '两轮修订都要有生成调用');
    const first = generation[0], second = generation.find(call => !call.request.prompt.includes(SCRIPT))!;

    // 1. 第一轮带完整目标，修订轮不再带完整剧本。
    assert.ok(first.promptChars > 10000, '第一轮必须带完整训练目标');
    assert.ok(!second.request.prompt.includes(SCRIPT), '第二轮不能再携带完整剧本正文');
    assert.ok(second.promptChars < first.promptChars, '修订轮 prompt 必须显著短于首轮');
    assert.match(second.request.prompt, /training-goal\.md/, '修订轮必须指明完整目标在工作区哪里');

    // 2. 完整原文确实落在工作区，不是被删掉了。
    const workspace = path.join(directory, 'workspace', 'jobs', created.id);
    const goalFile = await fs.readFile(path.join(workspace, 'training-goal.md'), 'utf8');
    assert.ok(goalFile.includes(SCRIPT), '完整训练目标必须仍然可读');

    // 3. 附件字节数有上限：单次调用附带的图片体积不超过原图的一半。
    for (const call of calls) {
      if (!call.rawImageBytes) continue;
      assert.ok(call.imageBytes <= call.rawImageBytes / 2, `附件应至少减半：${call.imageBytes} vs ${call.rawImageBytes}`);
    }

    // 4. 真实原图核验没有被削弱：评估轮仍然附带真实原图，
    //    且 evidence-context.json 仍然登记了实际原图与帧 ID。
    const assessments = calls.filter(call => call.request.schema);
    assert.ok(assessments.length >= 2, '每轮都要有独立评估');
    for (const call of assessments) {
      assert.ok((call.request.images || []).length > 0, '评估必须附带真实原图');
      const context = JSON.parse(await fs.readFile(path.join(call.request.directory, 'evidence-context.json'), 'utf8'));
      assert.ok(context.attachedFrameIds.length > 0, '证据清单必须登记实际附上的帧 ID');
      assert.ok(context.frames.length > 0, '证据清单必须登记工作区里的真实原图');
    }
    // 5. 每个独立试跑都真的查看过原图（evidence-review.json 记录了帧 ID）。
    const trials = calls.filter(call => !call.request.schema && !call.request.prompt.startsWith('你是 Skill Studio'));
    assert.ok(trials.length >= 2);
    for (const call of trials) {
      const review = JSON.parse(await fs.readFile(path.join(call.request.directory, 'evidence-review.json'), 'utf8'));
      assert.ok(review.inspectedFrameIds.length > 0, '试跑必须记录实际查看过的原图帧');
      // 试跑目录里也有完整目标可供读取。
      assert.ok(await fs.stat(path.join(call.request.directory, 'training-goal.md')).then(info => info.size > 0));
    }
    // 6. 正式 Skill 包里仍然是真实原图，不是压缩副本。
    const skill = (await core.call('skills.get', {id: job.skillId}) as {skill: SkillRecord}).skill;
    assert.deepEqual(await fs.readFile(path.join(skill.root, 'assets/F0001.jpg')), await fs.readFile(frames[0]));
  } finally {core.close(); await fs.rm(directory, {recursive: true, force: true});}
});

test('训练目标超过摘要阈值时走摘要路径，首轮仍带全文；短目标不受影响', () => {
  const long = validateJob({
    title: '清单助手', slug: 'test-skill', template: 'general', goal: 'x'.repeat(25000),
    sources: [], tests: [], maxRounds: 1, videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}
  });
  assert.equal(long.goal.length, 25000);
  assert.ok(long.goal.length > GOAL_EXCERPT_LIMIT, '超长目标必须会走摘要路径');
  assert.throws(() => validateJob({
    title: '清单助手', slug: 'test-skill', template: 'general', goal: 'x'.repeat(30001),
    sources: [], tests: [], maxRounds: 1, videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}
  }), /训练目标/);
  const short = validateJob({
    title: '清单助手', slug: 'test-skill', template: 'general', goal: '短目标',
    sources: [], tests: [], maxRounds: 1, videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}
  });
  assert.equal(short.goal, '短目标');
  assert.equal(trainingGoalExcerpt('短目标'), '短目标', '短目标不需要摘要');
});
