import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../src/main/core/store';
import {createWorkbenchAssistant, assistantDecisionSchema} from '../src/main/production/assistant';
import type {AssistantToolResult, AssistantWait} from '../src/main/production/assistant-tools';
import type {ProductionRuntime} from '../src/main/production/contracts';
import type {ProductionProject, WechatReply} from '../src/shared/production-types';
import type {SkillQuality} from '../src/shared/types';

/**
 * 「应用风格 Skill 只确认一次」的回归测试。
 *
 * 手机上原先要确认两次：
 *   1. skills.review —— 人工复核 Skill 内容；
 *   2. skills.bind —— 把这一版应用到项目。
 *
 * 这两次确认说的是同一件事：人看过这份内容，并同意用它。
 * 所以：
 *
 *  - **已经复核过且此后没有变化**的 Skill：一次确认即可应用，
 *    写入的必须是确认页上展示的那一版（版本号 + 内容 hash）。
 *  - **没有复核过**的 Skill：不能靠一次确认进项目。
 *    这次确认只完成人工复核，应用仍需要用户再确认一次。
 *  - 复核后内容又变了的（reviewInvalidated）：必须重新复核，
 *    也就是重新走一次上面第二条路。
 *
 * 后端 skills.bind 的独立复核（quality.human === 'approved'）与版本/hash
 * 校验原样保留，这正是「未复核的 Skill 进不了项目」的最后一道闸门。
 */

function tool(action: string, input: Record<string, unknown> = {}, message = '') {
  return {text: JSON.stringify({kind: 'tool', action, input: JSON.stringify(input), message, attachments: 'auto'})};
}

type SkillRecord = {
  id: string; title: string; version: string;
  quality: Partial<SkillQuality>;
  reviewInvalidated?: {previousHuman: 'approved'; action: string; reason: string; requiresReview: true};
  [key: string]: unknown;
};

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-single-apply-'));
  const store = new Store(directory);
  const projects = new Map<string, ProductionProject>();
  const records = new Map<string, SkillRecord>();
  const calls: Array<{action: string; input: Record<string, unknown>; approved?: boolean}> = [];
  const notifications: WechatReply[] = [];
  const decisions: Array<{text: string} | ((signal?: AbortSignal, prompt?: string) => Promise<{text: string}>)> = [];
  let counter = 0;
  const runtime = {
    store, root: directory, projectRoot: () => directory,
    options: {
      dataDir: directory, emit() {},
      core: {
        async runConversation(_directory: string, prompt: string, schema: unknown, options?: {signal?: AbortSignal}) {
          assert.equal(schema, assistantDecisionSchema);
          const next = decisions.shift();
          assert.ok(next, 'Unexpected additional model call');
          const output = typeof next === 'function' ? await next(options?.signal, prompt) : next;
          try {
            const decision = JSON.parse(output.text);
            if (['reply', 'complete'].includes(decision.kind) && decision.input === '{}') {
              const session = store.list<any>('assistant-session').find(item => item.input?.text && prompt.includes(item.input.text));
              const latest = session?.pendingRequests?.at(-1)?.id;
              decision.input = JSON.stringify({resolvedRequestIds: latest ? [latest] : []});
              return {text: JSON.stringify(decision)};
            }
          } catch { /* Keep malformed outputs intact. */ }
          return output;
        },
        async call(action: string, input: Record<string, unknown>) {
          if (action === 'skills.get') return {skill: records.get(String(input.id))};
          assert.equal(action, 'jobs.get');
          return records.get(String(input.id));
        },
      },
    },
    timestamp: () => new Date().toISOString(), uid: () => `generated-${++counter}`,
    getProject(id: unknown) {
      const project = projects.get(String(id));
      assert.ok(project, `Missing project ${String(id)}`);
      return project;
    },
    getTask(id: unknown) { return records.get(String(id)); },
    assetOf(project: ProductionProject, id: unknown) { return project.assets.find((asset) => asset.id === id)!; },
    shotOf(project: ProductionProject, id: unknown) { return project.shots.find((shot) => shot.id === id)!; },
    resolveAsset: async (_projectId: string, file: string) => ({filename: path.join(directory, file), root: directory}),
    isClosed: () => false, closeStoreWhenIdle() {},
    getWechat: () => ({sendTo: async (_sender: string, value: WechatReply) => { notifications.push(value); }}),
  } as unknown as ProductionRuntime;

  const protectedActions = new Set(['skills.review', 'skills.bind']);
  const tools = {
    catalogue: [
      {name: 'execution.control'}, {name: 'approval.respond'}, {name: 'execution.plan'}, {name: 'execution.objective'},
      {name: 'projects.select'}, {name: 'projects.get'}, {name: 'skills.inspect'}, {name: 'skills.review'}, {name: 'skills.bind'},
    ].map((item) => ({...item, description: item.name, input: {}, mutates: item.name === 'skills.review' || item.name === 'skills.bind', approval: protectedActions.has(item.name)})),
    isMutation: (action: string) => action === 'skills.review' || action === 'skills.bind',
    requiresApproval: (action: string) => protectedActions.has(action),
    approvalVersion: async () => 'initial-version',
    context: async (projectId?: string) => ({projects: [...projects.values()].map(({id, title}) => ({id, title})), project: projectId ? projects.get(projectId) : undefined}),
    validate: async (action: string, input: Record<string, unknown>, execution: {projectId?: string}) => {
      if (action === 'skills.inspect') return input;
      return {projectId: execution.projectId, ...input};
    },
    waitStatus: async (_waits: AssistantWait[]) => ({pending: false, failed: undefined, value: []}),
    async execute(action: string, input: Record<string, unknown>, execution: {projectId?: string; approved?: boolean}): Promise<AssistantToolResult> {
      calls.push({action, input, approved: execution.approved});
      // 审批闸门：未经用户确认的复核与应用都不得执行。
      assert.ok(!protectedActions.has(action) || execution.approved, 'Human review was bypassed');
      if (action === 'skills.inspect') {
        const skill = records.get(String(input.id))!;
        return {
          value: {
            kind: 'skill-audit', title: skill.title, version: skill.version,
            contentHash: `hash-${skill.version}`, quality: skill.quality,
            reviewInvalidated: skill.reviewInvalidated,
            reports: [], issues: [], instructions: '角色先建立身份母图，再按剧情补充表情、服装、动作。',
            referencePreviews: [], visualReview: 'requires-model-inspection',
          },
        };
      }
      if (action === 'skills.review') {
        const skill = records.get(String(input.id))!;
        skill.quality = {...skill.quality, human: input.approved ? 'approved' : 'pending'};
        return {value: skill};
      }
      if (action === 'skills.bind') {
        // 后端的独立校验：未复核、版本变了、内容变了都不得写入。
        const skill = records.get(String(input.skillId))!;
        assert.equal(skill.quality?.human, 'approved', '未复核的 Skill 不得应用');
        if (input.expectedVersion) assert.equal(skill.version, input.expectedVersion, '版本已变化');
        if (input.expectedHash) assert.equal(`hash-${skill.version}`, input.expectedHash, '内容已变化');
        const project = projects.get(String(input.projectId))!;
        project.skillId = skill.id;
        project.skillVersion = skill.version;
        project.skillHash = String(input.expectedHash || `hash-${skill.version}`);
        return {value: project, projectId: project.id};
      }
      return {value: {status: 'saved'}, projectId: execution.projectId};
    },
  } as unknown as Parameters<typeof createWorkbenchAssistant>[1];

  let assistant = createWorkbenchAssistant(runtime, tools);
  return {
    directory, store, projects, records, calls, decisions, runtime,
    get assistant() { return assistant; },
    addProject(id: string, title: string) {
      const project = {id, title, assets: [], shots: [], script: '', aspectRatio: '16:9'} as unknown as ProductionProject;
      projects.set(id, project);
      store.put('project', id, project);
    },
    pending() {
      return store.list<any>('assistant-session').find(session => session.pending)?.pending;
    },
    restart() { assistant.close(); assistant = createWorkbenchAssistant(runtime, tools); },
    async cleanup() { assistant.close(); await fs.rm(directory, {recursive: true, force: true});},
  };
}

function approvalDecision(f: Awaited<ReturnType<typeof fixture>>, options: {decision?: 'approve' | 'reject'; continue?: boolean; apply?: boolean} = {}) {
  return async () => {
    const pending = f.pending();
    assert.ok(pending, 'The model must respond to an actually displayed pending approval');
    return tool('approval.respond', {
      approvalId: pending.approvalId, version: pending.version, fingerprint: pending.fingerprint,
      requestRevision: pending.requestRevision, decision: options.decision || 'approve', ...options,
    });
  };
}

// ---------------------------------------------------------------------------

test('已复核且未变化的 Skill：一次确认即可应用，写入的是确认页展示的那一版', async () => {
  const f = await fixture();
  try {
    f.addProject('project-1', '厨房项目');
    f.records.set('style-1', {id: 'style-1', title: '厨房喜剧风格', version: '1.0.0', quality: {structure: 'passed', behavior: 'passed', human: 'approved'}});
    // 用户说「把它用上」，模型直接走 skills.bind（没有先走 skills.review）。
    f.decisions.push(tool('skills.bind', {projectId: 'project-1', skillId: 'style-1'}));
    const preview = await f.assistant.handle({senderId: 'owner', text: '把它用上'});
    // 确认页必须说清是哪个版本、哪个项目。
    assert.match(preview.text, /厨房喜剧风格/);
    assert.match(preview.text, /v1\.0\.0/);
    assert.match(preview.text, /应用目标：厨房项目/);
    assert.match(preview.text, /已通过人工复核/);
    // 展示之前不得真的写入。
    assert.equal(f.calls.filter(call => call.action === 'skills.bind').length, 0);
    assert.equal(f.projects.get('project-1')!.skillId, undefined);

    f.decisions.push(approvalDecision(f));
    const applied = await f.assistant.handle({senderId: 'owner', text: '确认应用'});
    assert.match(applied.text, /本次确认已完成/);
    // 只有一次确认：既没有复核动作，也没有第二次待确认。
    assert.equal(f.calls.filter(call => call.action === 'skills.review').length, 0);
    assert.equal(f.calls.filter(call => call.action === 'skills.bind').length, 1);
    assert.equal(f.pending(), undefined);
    // 写入的版本与内容 hash 就是确认页上展示的那一份。
    const binding = f.calls.find(call => call.action === 'skills.bind')!;
    assert.equal(binding.input.expectedVersion, '1.0.0');
    assert.equal(binding.input.expectedHash, 'hash-1.0.0');
    assert.equal(binding.input.projectId, 'project-1');
    assert.equal(f.projects.get('project-1')!.skillId, 'style-1');
    assert.equal(f.projects.get('project-1')!.skillVersion, '1.0.0');
  } finally {await f.cleanup();}
});

test('未复核的 Skill：一次确认不得进项目，这次确认只完成人工复核，应用还要再确认一次', async () => {
  const f = await fixture();
  try {
    f.addProject('project-1', '厨房项目');
    f.records.set('style-1', {id: 'style-1', title: '厨房喜剧风格', version: '1.0.0', quality: {structure: 'passed', behavior: 'passed', human: 'pending'}});
    f.decisions.push(tool('skills.bind', {projectId: 'project-1', skillId: 'style-1'}));
    const preview = await f.assistant.handle({senderId: 'owner', text: '把它用上'});
    assert.match(preview.text, /尚未通过人工复核/);
    assert.match(preview.text, /还需要再确认一次/);
    assert.equal(f.calls.filter(call => call.action === 'skills.bind').length, 0);

    f.decisions.push(approvalDecision(f));
    await f.assistant.handle({senderId: 'owner', text: '确认'});
    // 关键断言：这一次确认之后，项目里还没有风格。
    assert.equal(f.projects.get('project-1')!.skillId, undefined, '未复核的 Skill 不得靠一次确认进项目');
    assert.equal(f.calls.filter(call => call.action === 'skills.bind').length, 0, '未复核的 Skill 不得被写入');
    // 这次确认只完成了人工复核。
    assert.equal(f.calls.filter(call => call.action === 'skills.review').length, 1);
    assert.equal(f.records.get('style-1')!.quality.human, 'approved');
    // 应用仍然要用户再确认一次。
    const pending = f.pending();
    assert.ok(pending, '应用仍需要用户再确认一次');
    assert.equal(pending.action, 'skills.bind');
    assert.match(pending.message, /应用目标：厨房项目/);
    assert.match(pending.message, /v1\.0\.0/);

    f.decisions.push(approvalDecision(f));
    const applied = await f.assistant.handle({senderId: 'owner', text: '确认应用'});
    assert.match(applied.text, /本次确认已完成/);
    assert.equal(f.calls.filter(call => call.action === 'skills.bind').length, 1);
    assert.equal(f.projects.get('project-1')!.skillId, 'style-1');
  } finally {await f.cleanup();}
});

test('复核后内容又变了的 Skill：复核已作废，必须重新复核才能应用', async () => {
  const f = await fixture();
  try {
    f.addProject('project-1', '厨房项目');
    // 复核过，之后重新验证把复核作废并回到待复核。
    f.records.set('style-1', {
      id: 'style-1', title: '厨房喜剧风格', version: '1.1.0',
      quality: {structure: 'passed', behavior: 'passed', human: 'pending'},
      reviewInvalidated: {previousHuman: 'approved', action: 'skills.validate', reason: '已重新验证当前版本，此前的人工复核已被重置。', requiresReview: true},
    });
    f.decisions.push(tool('skills.bind', {projectId: 'project-1', skillId: 'style-1'}));
    const preview = await f.assistant.handle({senderId: 'owner', text: '把它用上'});
    assert.match(preview.text, /尚未通过人工复核/);
    assert.match(preview.text, /此前的人工复核已被重置/);
    assert.match(preview.text, /v1\.1\.0/);

    f.decisions.push(approvalDecision(f));
    await f.assistant.handle({senderId: 'owner', text: '确认'});
    assert.equal(f.projects.get('project-1')!.skillId, undefined, '复核作废后不得靠一次确认进项目');
    assert.equal(f.calls.filter(call => call.action === 'skills.bind').length, 0);

    f.decisions.push(approvalDecision(f));
    const applied = await f.assistant.handle({senderId: 'owner', text: '确认应用'});
    assert.match(applied.text, /本次确认已完成/);
    const binding = f.calls.find(call => call.action === 'skills.bind')!;
    assert.equal(binding.input.expectedVersion, '1.1.0');
    assert.equal(binding.input.expectedHash, 'hash-1.1.0');
  } finally {await f.cleanup();}
});

test('确认页展示的版本与项目目标一致：应用写入的是展示的那一版，而不是当前最新值', async () => {
  const f = await fixture();
  try {
    f.addProject('project-1', '厨房项目');
    f.records.set('style-1', {id: 'style-1', title: '厨房喜剧风格', version: '1.0.0', quality: {structure: 'passed', behavior: 'passed', human: 'approved'}});
    f.decisions.push(tool('skills.bind', {projectId: 'project-1', skillId: 'style-1'}));
    await f.assistant.handle({senderId: 'owner', text: '把它用上'});
    const shown = f.pending();
    assert.ok(shown, '必须先展示待确认对象');
    // 展示之后 Skill 内容变了：确认必须按展示的那一版核对，不得写入新版本。
    f.records.get('style-1')!.version = '1.0.1';
    f.decisions.push(approvalDecision(f));
    const applied = await f.assistant.handle({senderId: 'owner', text: '确认应用'});
    // 后端核对失败时必须明确说没有写入，而不是悄悄应用新版本。
    assert.match(applied.text, /应用未完成/);
    assert.match(applied.text, /未写入任何新版本/);
    assert.equal(f.projects.get('project-1')!.skillId, undefined);
    const binding = f.calls.find(call => call.action === 'skills.bind')!;
    assert.equal(binding.input.expectedVersion, '1.0.0', '写入的必须是确认页展示的那一版');
    assert.equal(binding.input.expectedHash, 'hash-1.0.0');
  } finally {await f.cleanup();}
});

test('人工复核页里同时要求应用：复核与应用是同一次确认，不会写两次', async () => {
  const f = await fixture();
  try {
    f.addProject('project-1', '厨房项目');
    f.records.set('style-1', {id: 'style-1', title: '厨房喜剧风格', version: '1.0.0', quality: {structure: 'passed', behavior: 'passed', human: 'pending'}});
    f.decisions.push(tool('skills.review', {id: 'style-1', approved: true}));
    const preview = await f.assistant.handle({senderId: 'owner', text: '复审并应用这个 skill'});
    assert.match(preview.text, /应用目标：厨房项目/);
    assert.match(preview.text, /v1\.0\.0/);
    assert.equal(f.calls.filter(call => call.action === 'skills.review' || call.action === 'skills.bind').length, 0);

    f.decisions.push(approvalDecision(f, {apply: true}));
    const applied = await f.assistant.handle({senderId: 'owner', text: '确认并应用'});
    assert.match(applied.text, /本次确认已完成/);
    assert.equal(f.calls.filter(call => call.action === 'skills.review').length, 1, '复核只做一次');
    assert.equal(f.calls.filter(call => call.action === 'skills.bind').length, 1, '应用只做一次');
    const binding = f.calls.find(call => call.action === 'skills.bind')!;
    assert.equal(binding.input.expectedVersion, '1.0.0');
    assert.equal(binding.input.expectedHash, 'hash-1.0.0');
    assert.equal(f.pending(), undefined);
  } finally {await f.cleanup();}
});
