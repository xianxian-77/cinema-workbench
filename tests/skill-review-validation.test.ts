import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createCore} from '../src/main/core/index';
import {Store} from '../src/main/core/store';
import type {Runner} from '../src/main/core/model';
import type {SkillRecord, TrainingJob} from '../src/shared/types';

const skillText = '---\nname: review-fixture\ndescription: 简短用途摘要\n---\n根据真实资料区分事实与推断，保留项目明确的角色、对白与结局，不把通用示例当作当前项目事实。';
const fullGoal = '完整项目事实：' + '保留原有剧本与创作约束。'.repeat(600) + '\n结尾对白必须是“明天见”，不得新增人物。';
function gate() {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => {release = resolve;});
  return {waiting, release};
}
const successfulRunner: Runner = async input => {
  if (input.schema) {
    const rows = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as Array<{name: string}>;
    return {text: JSON.stringify({cases: rows.map(row => ({name: row.name, passed: true, detail: '隔离模拟已核对结果'})), summary: '隔离模拟通过'}), usageTokens: 0};
  }
  await fs.writeFile(path.join(input.directory, 'result.md'), '依据完整规则与训练目标输出的隔离模拟结果。');
  return {text: 'written', usageTokens: 0};
};
async function fixture(t: TestContext, run: Runner = successfulRunner) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-review-validation-'));
  const root = path.join(directory, 'skill');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'SKILL.md'), skillText);
  const store = new Store(path.join(directory, 'data'));
  const skill: SkillRecord = {id: 'skill-one', title: '验证风格', slug: 'review-fixture', template: 'general', root, version: '0.1.0', description: '简短用途摘要', createdAt: '', updatedAt: '', quality: {structure: 'passed', behavior: 'passed', coverage: 'partial', human: 'pending'}};
  store.put('skill', skill.id, skill);
  let key = '';
  const core = await createCore({dataDir: path.join(directory, 'data'), resourcesDir: path.resolve('resources'), runtime: {codex: '', python: '/usr/bin/true', ffmpeg: '', ffprobe: '', ytdlp: ''}, secrets: {get: async () => key, set: async value => {key = value; return 'session';}}, emit() {}, prepareSources: async () => [], runnerFactory: () => run});
  await core.call('settings.save', {author: 'fixture', workspacePath: path.join(directory, 'work'), provider: {baseUrl: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture-only'}});
  t.after(async () => {core.close(); store.close(); await fs.rm(directory, {recursive: true, force: true});});
  const current = async () => (await core.call('skills.get', {id: skill.id}) as {skill: SkillRecord}).skill;
  return {directory, store, skill, core, current};
}
async function settle(core: Awaited<ReturnType<typeof createCore>>, id: string): Promise<TrainingJob> {
  for (let count = 0; count < 300; count++) {
    const job = await core.call('jobs.get', {id}) as TrainingJob;
    if (!['queued', 'running'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('隔离任务未结束');
}
/** Pause real file IO, allowing another API call to finish inside the original async operation. */
function holdFile(t: TestContext, method: 'readFile' | 'copyFile', filename: string, occurrence = 1) {
  const reached = gate(), resume = gate();
  const original = fs[method];
  let count = 0;
  (fs as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
    if (String(args[0]) === filename && ++count === occurrence) {
      (fs as unknown as Record<string, unknown>)[method] = original;
      reached.release();
      await resume.waiting;
    }
    return (original as (...values: unknown[]) => Promise<unknown>)(...args);
  };
  t.after(() => {(fs as unknown as Record<string, unknown>)[method] = original; resume.release();});
  return {reached: reached.waiting, release: resume.release};
}

test('复核结构检查期间保存新版，旧复核不能覆盖新版或恢复旧审批', async t => {
  const f = await fixture(t);
  const held = holdFile(t, 'readFile', path.join(await fs.realpath(f.skill.root), 'SKILL.md'), 2);
  const review = f.core.call('skills.review', {id: f.skill.id, approved: true});
  const rejected = assert.rejects(review, /已有更新/);
  await held.reached;
  const edited = await f.core.call('skills.write', {id: f.skill.id, path: 'SKILL.md', content: skillText + '\n保留此手工修改。'}) as SkillRecord;
  held.release(); await rejected;
  assert.equal((await f.current()).root, edited.root);
  assert.equal((await f.current()).version, '0.1.1');
  assert.equal((await f.current()).quality.human, 'pending');
  assert.match(await fs.readFile(path.join(edited.root, 'SKILL.md'), 'utf8'), /保留此手工修改/);
});

test('复核期间原目录内容变化但版本号不变，也不能确认旧检查结果', async t => {
  const f = await fixture(t);
  const filename = path.join(await fs.realpath(f.skill.root), 'SKILL.md');
  const held = holdFile(t, 'readFile', filename, 2);
  const review = f.core.call('skills.review', {id: f.skill.id, approved: true});
  const rejected = assert.rejects(review, /文件在复核期间已有修改/);
  await held.reached;
  await fs.writeFile(filename, skillText + '\n外部修改的新规则。');
  held.release(); await rejected;
  assert.equal((await f.current()).quality.human, 'pending');
});

test('同版本同毫秒撤销确认，较早的确认不能重新把 Skill 标为已复核', async t => {
  const fixedTime = '2026-11-02T00:00:00.000Z';
  const originalISOString = Date.prototype.toISOString;
  Date.prototype.toISOString = () => fixedTime;
  t.after(() => {Date.prototype.toISOString = originalISOString;});
  const f = await fixture(t);
  f.store.put('skill', f.skill.id, {...f.skill, updatedAt: fixedTime});
  const before = await f.current();
  const held = holdFile(t, 'readFile', path.join(await fs.realpath(f.skill.root), 'SKILL.md'), 2);
  const review = f.core.call('skills.review', {id: f.skill.id, approved: true});
  const rejected = assert.rejects(review, /已有更新/);
  await held.reached;
  await f.core.call('skills.review', {id: f.skill.id, approved: false});
  assert.deepEqual(await f.current(), before, '撤销可以保持相同时间戳与字段，仍必须使旧确认失效');
  held.release(); await rejected;
  assert.equal((await f.current()).quality.human, 'pending');
  await f.core.call('skills.review', {id: f.skill.id, approved: true});
  assert.equal((await f.current()).quality.human, 'approved');
  await f.core.call('skills.review', {id: f.skill.id, approved: false});
  assert.equal((await f.current()).quality.human, 'pending');
});

for (const operation of ['review', 'write'] as const) test(`并发验证启动后，等待中的 ${operation} 不能覆盖验证归属或审批状态`, async t => {
  const entered = gate(), resume = gate();
  const f = await fixture(t, async input => {entered.release(); await resume.waiting; return successfulRunner(input);});
  const filename = path.join(await fs.realpath(f.skill.root), 'SKILL.md');
  const held = holdFile(t, operation === 'review' ? 'readFile' : 'copyFile', filename, operation === 'review' ? 2 : 1);
  const pending = f.core.call(`skills.${operation}`, {id: f.skill.id, approved: true, path: 'SKILL.md', content: skillText + '\n并发旧编辑。'});
  const rejected = assert.rejects(pending, /已有更新|正在训练或验证/);
  await held.reached;
  const validation = await f.core.call('skills.validate', {id: f.skill.id}) as TrainingJob;
  await entered.waiting;
  held.release(); await rejected;
  const current = await f.current();
  assert.equal(current.sourceJobId, validation.id);
  assert.equal(current.root, f.skill.root);
  assert.equal(current.quality.human, 'pending');
  resume.release();
  assert.equal((await settle(f.core, validation.id)).status, 'review');
});

test('两个并发文件保存不能让较晚返回的旧副本覆盖已保存修改', async t => {
  const f = await fixture(t);
  const held = holdFile(t, 'copyFile', path.join(await fs.realpath(f.skill.root), 'SKILL.md'));
  const first = f.core.call('skills.write', {id: f.skill.id, path: 'SKILL.md', content: skillText + '\n较早编辑。'});
  const rejected = assert.rejects(first, /已有更新/);
  await held.reached;
  const latest = await f.core.call('skills.write', {id: f.skill.id, path: 'notes.md', content: '后提交的修改必须保留。'}) as SkillRecord;
  held.release(); await rejected;
  assert.equal((await f.current()).root, latest.root);
  assert.match(await fs.readFile(path.join(latest.root, 'notes.md'), 'utf8'), /必须保留/);
});

test('手改后和重复验证均保留完整原训练目标，并把全文交给试跑工作区', async t => {
  const f = await fixture(t);
  const original: TrainingJob = {id: 'original-training', title: '原训练', status: 'review', stage: '完成', round: 1, maxRounds: 1, createdAt: '', updatedAt: '', skillId: f.skill.id, sources: [], reports: [], logs: [], request: {title: f.skill.title, slug: f.skill.slug, template: 'general', goal: fullGoal, sources: [], tests: [], maxRounds: 1, videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false}}};
  f.store.put('job', original.id, original);
  f.store.put('skill', f.skill.id, {...f.skill, sourceJobId: original.id});
  for (let repeat = 0; repeat < 2; repeat++) {
    await f.core.call('skills.write', {id: f.skill.id, path: 'SKILL.md', content: skillText + `\n第 ${repeat + 1} 次修订。`});
    const validation = await f.core.call('skills.validate', {id: f.skill.id}) as TrainingJob;
    assert.equal(validation.request.goal, fullGoal);
    const completed = await settle(f.core, validation.id);
    assert.equal(completed.status, 'review', completed.error);
    const evaluation = path.join(f.directory, 'work', 'jobs', validation.id, 'evaluation-1');
    const [runId] = await fs.readdir(evaluation);
    for (const area of ['case-1', 'case-2', 'assessment']) {
      const document = await fs.readFile(path.join(evaluation, runId, area, 'training-goal.md'), 'utf8');
      assert.ok(document.includes(fullGoal));
    }
  }
});

test('没有原训练任务的导入 Skill 仍使用用途描述验证', async t => {
  const f = await fixture(t);
  const validation = await f.core.call('skills.validate', {id: f.skill.id}) as TrainingJob;
  assert.equal(validation.request.goal, f.skill.description);
  assert.equal((await settle(f.core, validation.id)).status, 'review');
});
