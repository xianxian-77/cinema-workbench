/**
 * 「旧补充草稿不覆盖更新后的 Skill」测试（审计报告 Top 15 第 7 条 / L4）。
 *
 * `src/main/core/skill-supplement.ts:33-42` 的 verify() 用哈希比对保证：
 * 补充任务进行期间如果原 Skill 被改过，旧草稿必须被拒绝，
 * 当前规则保留，旧草稿不得写入。
 *
 * 这里用两种方式覆盖：
 *   1. 直接对 createSkillSupplementGuard 的 capture/remember/verify 做单元断言；
 *   2. 走完整的 core 流程（创建补充任务 → 推进任务 → 断言被拒绝且原规则保留）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCore, type SecretStore } from '../src/main/core/index';
import { createSkillSupplementGuard } from '../src/main/core/skill-supplement';
import { Store } from '../src/main/core/store';
import type { Runner } from '../src/main/core/model';
import type { SkillRecord, TrainingJob } from '../src/shared/types';

const skillText = '---\nname: test-skill\ndescription: 根据给定资料生成明确的执行清单。\n---\n\n接收用户提供的目标和资料，先区分事实与缺口，再输出具体可执行步骤及来源。缺少输入时准确说明，不编造执行结果。\n';

async function temp(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'skill-supplement-'));
}

async function writeSkill(root: string): Promise<void> {
  await fs.mkdir(path.join(root, 'references'), { recursive: true});
  await fs.writeFile(path.join(root, 'SKILL.md'), skillText);
  await fs.writeFile(path.join(root, 'references', '旧研究.md'), '第一版保留的证据');
}

function skillRecord(root: string, version = '0.1.0'): SkillRecord {
  return {
    id: 'skill-1',
    title: '清单助手',
    slug: 'test-skill',
    version,
    template: 'general',
    description: '根据资料生成执行清单',
    root,
    createdAt: '2026-10-30T00:00:00Z',
    updatedAt: '2026-10-30T00:00:00Z',
    quality: {structure: 'passed', behavior: 'passed', human: 'pending', coverage: 'partial'},
  };
}

function job(id: string, baseSkillId: string): TrainingJob {
  return {
    id,
    title: '补充学习',
    status: 'running',
    stage: '生成补充草稿',
    round: 1,
    maxRounds: 3,
    createdAt: '2026-10-30T00:00:00Z',
    updatedAt: '2026-10-30T00:00:00Z',
    logs: [],
    reports: [],
    sources: [],
    request: {
      title: '清单助手',
      slug: 'test-skill',
      template: 'general',
      goal: '补充资料',
      sources: [],
      tests: [],
      maxRounds: 3,
      videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false},
      supplement: true,
      baseSkillId,
    },
  } as TrainingJob;
}

test('原 Skill 未变化时补充任务可以继续', async () => {
  const directory = await temp();
  const root = path.join(directory, 'skill');
  const store = new Store(path.join(directory, 'store'));
  try {
    await writeSkill(root);
    const record = skillRecord(root);
    store.put('skill', record.id, record);
    const guard = createSkillSupplementGuard(store, (id) => {
      const found = store.get<SkillRecord>('skill', String(id));
      if (!found) throw new Error('找不到技能');
      return found;
    });
    const base = await guard.capture(record);
    guard.remember('job-1', base);
    const verified = await guard.verify(job('job-1', record.id));
    assert.equal(verified.id, record.id);
    assert.equal(verified.version, '0.1.0');
  } finally {
    store.close();
    await fs.rm(directory, {recursive: true, force: true});
  }
});

test('原 Skill 内容被修改后旧补充草稿被拒绝，当前规则保留', async () => {
  const directory = await temp();
  const root = path.join(directory, 'skill');
  const store = new Store(path.join(directory, 'store'));
  try {
    await writeSkill(root);
    const record = skillRecord(root);
    store.put('skill', record.id, record);
    const guard = createSkillSupplementGuard(store, (id) => {
      const found = store.get<SkillRecord>('skill', String(id));
      if (!found) throw new Error('找不到技能');
      return found;
    });
    // 任务开始时记住原版本基线。
    guard.remember('job-1', await guard.capture(record));
    // 期间用户在编辑器里改了原 Skill 的正文。
    const changed = `${skillText}\n用户在补充期间新增的创作规则。\n`;
    await fs.writeFile(path.join(root, 'SKILL.md'), changed);
    await assert.rejects(
      guard.verify(job('job-1', record.id)),
      /原 Skill 在补充任务期间已有更新/,
    );
    // 原规则仍然保留，没有被旧草稿覆盖。
    assert.equal(await fs.readFile(path.join(root, 'SKILL.md'), 'utf8'), changed);
    assert.equal(await fs.readFile(path.join(root, 'references', '旧研究.md'), 'utf8'), '第一版保留的证据');
    // 原 Skill 记录的版本号也没有被草稿推进。
    assert.equal(store.get<SkillRecord>('skill', record.id)?.version, '0.1.0');
  } finally {
    store.close();
    await fs.rm(directory, {recursive: true, force: true});
  }
});

test('原 Skill 版本号变化后旧补充草稿同样被拒绝', async () => {
  const directory = await temp();
  const root = path.join(directory, 'skill');
  const store = new Store(path.join(directory, 'store'));
  try {
    await writeSkill(root);
    const record = skillRecord(root);
    store.put('skill', record.id, record);
    const guard = createSkillSupplementGuard(store, (id) => {
      const found = store.get<SkillRecord>('skill', String(id));
      if (!found) throw new Error('找不到技能');
      return found;
    });
    guard.remember('job-1', await guard.capture(record));
    // 只推进版本号，正文不变：仍然必须拒绝。
    const updated = {...record, version: '0.2.0'};
    store.put('skill', record.id, updated);
    await assert.rejects(guard.verify(job('job-1', record.id)), /原 Skill 在补充任务期间已有更新/);
    assert.equal(store.get<SkillRecord>('skill', record.id)?.version, '0.2.0');
  } finally {
    store.close();
    await fs.rm(directory, {recursive: true, force: true});
  }
});

test('历史补充草稿缺少原版本记录时要求基于当前 Skill 重做', async () => {
  const directory = await temp();
  const root = path.join(directory, 'skill');
  const store = new Store(path.join(directory, 'store'));
  try {
    await writeSkill(root);
    const record = skillRecord(root);
    store.put('skill', record.id, record);
    const guard = createSkillSupplementGuard(store, (id) => {
      const found = store.get<SkillRecord>('skill', String(id));
      if (!found) throw new Error('找不到技能');
      return found;
    });
    // 模拟历史任务：没有 supplement-base，但已经有旧草稿。
    store.put('skill-draft', 'job-legacy', {...record, version: '0.1.1'});
    await assert.rejects(
      guard.verify(job('job-legacy', record.id)),
      /历史补充草稿缺少原版本记录/,
    );
    // 旧草稿不得被当成有效产物写入正式库。
    assert.equal(store.get<SkillRecord>('skill', record.id)?.version, '0.1.0');
  } finally {
    store.close();
    await fs.rm(directory, {recursive: true, force: true});
  }
});

test('补充任务成功推进后清除原版本基线', async () => {
  const directory = await temp();
  const root = path.join(directory, 'skill');
  const store = new Store(path.join(directory, 'store'));
  try {
    await writeSkill(root);
    const record = skillRecord(root);
    store.put('skill', record.id, record);
    const guard = createSkillSupplementGuard(store, (id) => {
      const found = store.get<SkillRecord>('skill', String(id));
      if (!found) throw new Error('找不到技能');
      return found;
    });
    guard.remember('job-1', await guard.capture(record));
    assert.ok(store.get('supplement-base', 'job-1'));
    guard.clear('job-1');
    assert.equal(store.get('supplement-base', 'job-1'), undefined);
  } finally {
    store.close();
    await fs.rm(directory, {recursive: true, force: true});
  }
});

test('补充基线哈希随文件内容变化而变化', async () => {
  const directory = await temp();
  const root = path.join(directory, 'skill');
  const store = new Store(path.join(directory, 'store'));
  try {
    await writeSkill(root);
    const record = skillRecord(root);
    const guard = createSkillSupplementGuard(store, (id) => {
      const found = store.get<SkillRecord>('skill', String(id));
      if (!found) throw new Error('找不到技能');
      return found;
    });
    const before = await guard.capture(record);
    await fs.writeFile(path.join(root, 'SKILL.md'), `${skillText}\n新增一行。\n`);
    const after = await guard.capture(record);
    assert.notEqual(before.hash, after.hash);
    assert.equal(before.root, after.root);
    assert.equal(before.version, after.version);
  } finally {
    store.close();
    await fs.rm(directory, {recursive: true, force: true});
  }
});

/**
 * 端到端：走真实的 core 服务。
 * 创建补充任务 → 修改原 Skill 文件 → 推进任务 → 断言被拒绝且原规则保留、旧草稿未写入。
 */
async function coreFixture(directory: string, run: Runner) {
  let secret: string | undefined;
  const secrets: SecretStore = {
    get: async () => secret,
    set: async (value: string) => {secret = value; return 'session';},
    status: () => secret ? 'session' : 'none',
  };
  const core = await createCore({
    dataDir: path.join(directory, 'data'),
    resourcesDir: directory,
    runtime: {codex: '', python: '/usr/bin/python3', ffmpeg: '', ffprobe: '', ytdlp: ''},
    secrets,
    emit: () => {},
    trash: async (target: string) => fs.rm(target, {recursive: true, force: true}),
    prepareSources: async (sources, jobDir) => sources.map((source, index) => ({
      id: `S${String(index + 1).padStart(3, '0')}`,
      name: source.name || `来源 ${index + 1}`,
      kind: source.kind,
      original: source.value,
      status: 'ready',
      detail: '已导入测试资料。',
      textPath: path.join(jobDir, 'input', `S${String(index + 1).padStart(3, '0')}`, 'source.md'),
      frames: [],
      visualOnly: false,
    })),
    runnerFactory: () => run,
  });
  await core.call('settings.save', {
    author: '测试成员',
    workspacePath: path.join(directory, 'workspace'),
    provider: {baseUrl: 'https://models.example/v1', model: 'test-model', apiKey: 'test-only-key'},
  });
  return core;
}

async function settle(core: Awaited<ReturnType<typeof createCore>>, id: string): Promise<TrainingJob> {
  for (let count = 0; count < 300; count++) {
    const current = await core.call('jobs.get', {id}) as TrainingJob;
    if (!['queued', 'running'].includes(current.status)) return current;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('任务未在测试期限结束');
}

test('完整流程：补充期间原 Skill 被改，旧草稿被拒绝且原规则保留', async () => {
  const directory = await temp();
  const source = path.join(directory, 'source-skill');
  await writeSkill(source);
  const changed = `${skillText}\n用户在补充期间新增的创作规则。\n`;
  let importedRoot = '';
  const fake: Runner = async (input) => {
    if (input.prompt.includes('这是增量补充')) {
      // 模拟「用户在补充任务进行期间改了原 Skill」。
      await fs.writeFile(path.join(importedRoot, 'SKILL.md'), changed);
      return {text: '已生成补充草稿', usageTokens: 1};
    }
    if (input.schema) {
      const cases = JSON.parse(await fs.readFile(path.join(input.directory, 'results.json'), 'utf8')) as {name: string}[];
      return {text: JSON.stringify({cases: cases.map((row) => ({name: row.name, passed: true, detail: '通过'})), summary: '通过'}), usageTokens: 1};
    }
    await fs.writeFile(path.join(input.directory, 'result.md'), '根据实际资料给出结论。');
    return {text: '真实结果已保存', usageTokens: 1};
  };
  const core = await coreFixture(directory, fake);
  try {
    const imported = await core.call('skills.import', {path: source}) as SkillRecord;
    importedRoot = imported.root;
    const created = await core.call('skills.supplement', {
      id: imported.id,
      sources: [{kind: 'text', value: '新增证据'}],
      videoOptions: {startSeconds: 0, intervalSeconds: 30, maxFrames: 12, continuous: false},
    }) as TrainingJob;
    const finished = await settle(core, created.id);
    // 任务必须因「原 Skill 已有更新」失败，而不是悄悄用旧草稿覆盖新规则。
    assert.equal(finished.status, 'failed');
    assert.match(finished.error || '', /原 Skill.*已有更新/);
    // 原规则保留。
    const current = (await core.call('skills.get', {id: imported.id}) as {skill: SkillRecord}).skill;
    assert.equal(current.root, importedRoot);
    assert.equal(current.version, imported.version);
    assert.equal(await fs.readFile(path.join(current.root, 'SKILL.md'), 'utf8'), changed);
    assert.equal(await fs.readFile(path.join(current.root, 'references', '旧研究.md'), 'utf8'), '第一版保留的证据');
    // 旧草稿没有被写入正式库。
    assert.notEqual(current.version, '0.1.1');
  } finally {
    core.close();
    await fs.rm(directory, {recursive: true, force: true});
  }
});
