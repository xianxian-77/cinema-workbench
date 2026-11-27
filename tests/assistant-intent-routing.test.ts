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
 * 意图由模型判断的回归测试。
 *
 * 旧实现用一张正则表把用户消息匹配成意图，再把结论注入提示词。
 * 这份测试证明三件事：
 *
 *  1. 不是固定短语的自然说法（「把它用上」「复审一下当前的 Skill」）
 *     仍然能到达正确的工具与审批闸门。
 *  2. 同一句话同时提到多个动作时，路由由模型决定，
 *     不再由正则表的数组顺序决定。
 *  3. 明确叫停时走确定性的暂停路径，不依赖模型这一轮是否来得及返回。
 */

function tool(action: string, input: Record<string, unknown> = {}, message = "") {
  return {text: JSON.stringify({kind: 'tool', action, input: JSON.stringify(input), message, attachments: 'auto'})};
}
function response(message: string, attachments: 'auto' | 'none' = 'auto') {
  return {text: JSON.stringify({kind: 'reply', action: '', input: '{}', message, attachments})};
}
async function until(condition: () => boolean, message = '后台执行未结束') {
  for (let count = 0; count < 200; count++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-intent-'));
  const store = new Store(directory);
  const projects = new Map<string, ProductionProject>();
  const records = new Map<string, {id?: string; status?: string; skillId?: string; error?: string; title?: string; quality?: Partial<SkillQuality>; version?: string; sourceJobId?: string; [key: string]: unknown}>();
  const calls: Array<{action: string; input: Record<string, unknown>; approved?: boolean}> = [];
  const notifications: WechatReply[] = [];
  const modelPrompts: Array<{directory: string; prompt: string; workbenchGuide?: string}> = [];
  const decisions: Array<{text: string} | ((signal?: AbortSignal, prompt?: string) => Promise<{text: string}>)> = [];
  let counter = 0;
  let version = 'initial-version';
  let approvalChecks = 0;
  const runtime = {
    store, root: directory, projectRoot: () => directory,
    options: {
      dataDir: directory, emit() {},
      core: {
        async runConversation(directory: string, prompt: string, schema: unknown, options?: {signal?: AbortSignal; workbenchGuide?: string}) {
          assert.equal(schema, assistantDecisionSchema);
          modelPrompts.push({directory, prompt, workbenchGuide: options?.workbenchGuide});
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
  const definitions = [
    'execution.control', 'approval.respond', 'execution.plan', 'execution.objective',
    'projects.create', 'projects.select', 'projects.get', 'scripts.import', 'scripts.save',
    'skills.review', 'skills.validate', 'skills.bind', 'skills.inspect', 'jobs.get', 'products.inspect',
  ];
  const mutations = new Set(['projects.create', 'scripts.import', 'scripts.save', 'skills.review', 'skills.validate', 'skills.bind']);
  const protectedActions = new Set(['skills.review', 'skills.bind']);
  const tools = {
    catalogue: definitions.map((name) => ({name, description: name, input: {}, mutates: mutations.has(name), approval: protectedActions.has(name)})),
    isMutation: (action: string) => mutations.has(action),
    requiresApproval: (action: string) => protectedActions.has(action),
    approvalVersion: async () => { approvalChecks++; return version; },
    context: async (projectId?: string) => ({projects: [...projects.values()].map(({id, title}) => ({id, title})), project: projectId ? projects.get(projectId) : undefined}),
    validate: async (action: string, input: Record<string, unknown>, execution: {projectId?: string}) => {
      assert.ok(definitions.includes(action), 'Unknown tool must be rejected');
      return action === 'projects.create' ? input : {projectId: execution.projectId, ...input};
    },
    waitStatus: async (_waits: AssistantWait[]) => ({pending: false, failed: undefined, value: []}),
    async execute(action: string, input: Record<string, unknown>, execution: {projectId?: string; approved?: boolean}): Promise<AssistantToolResult> {
      calls.push({action, input, approved: execution.approved});
      assert.ok(!protectedActions.has(action) || execution.approved, 'Human review was bypassed');
      if (action === 'skills.review') {
        const skill = records.get(String(input.id))!;
        skill.quality = {...skill.quality, human: input.approved ? 'approved' : 'pending'};
        return {value: skill};
      }
      if (action === 'skills.bind') {
        const skill = records.get(String(input.skillId))!;
        assert.equal(skill.quality?.human, 'approved', '未复核的 Skill 不得应用');
        const project = projects.get(String(input.projectId))!;
        project.skillId = skill.id;
        project.skillVersion = skill.version;
        return {value: project, projectId: project.id};
      }
      if (action === 'skills.validate') {
        records.set('validation-1', {id: 'validation-1', skillId: String(input.id), status: 'running'});
        return {value: records.get('validation-1'), waitFor: [{kind: 'job', id: 'validation-1'}]};
      }
      if (action === 'skills.inspect') {
        return {value: {kind: 'skill-audit', title: records.get(String(input.id))?.title, version: records.get(String(input.id))?.version, contentHash: `content-${version}`, quality: records.get(String(input.id))?.quality, reports: [], issues: [], visualReview: 'requires-model-inspection'}};
      }
      if (action === 'projects.get') {
        const project = projects.get(String(input.projectId))!;
        return {value: {...project, assets: project.assets}, projectId: project.id};
      }
      return {value: {status: 'saved'}, projectId: 'project-1'};
    },
  } as unknown as Parameters<typeof createWorkbenchAssistant>[1];
  let assistant = createWorkbenchAssistant(runtime, tools);
  return {
    directory, store, projects, records, calls, notifications, modelPrompts, decisions, runtime,
    get assistant() { return assistant; },
    get approvalChecks() { return approvalChecks; },
    setVersion(value: string) { version = value; },
    addProject(id: string, title: string) {
      const project = {id, title, assets: [], shots: [], script: '', aspectRatio: '16:9'} as unknown as ProductionProject;
      projects.set(id, project);
      store.put('project', id, project);
    },
    restart() { assistant.close(); assistant = createWorkbenchAssistant(runtime, tools); },
    async cleanup() { assistant.close(); await until(() => !assistant.isBusy()); store.close(); await fs.rm(directory, {recursive: true, force: true}); },
  };
}

function approvalDecision(f: Awaited<ReturnType<typeof fixture>>, options: {decision?: 'approve' | 'reject'; continue?: boolean; apply?: boolean} = {}) {
  return async () => {
    const pending = f.store.list<any>('assistant-session').find(session => session.pending)?.pending;
    assert.ok(pending, 'The model must respond to an actually displayed pending approval');
    return tool('approval.respond', {approvalId: pending.approvalId, version: pending.version, fingerprint: pending.fingerprint, requestRevision: pending.requestRevision, decision: options.decision || 'approve', ...options});
  };
}

// ---------------------------------------------------------------------------

test('「把它用上」这种自然说法经模型判断后到达 skills.bind 的审批闸门', {timeout: 20000}, async () => {
  const f = await fixture();
  try {
    f.addProject('project-1', '自然语言项目');
    f.records.set('style-1', {id: 'style-1', title: '厨房喜剧风格', version: '1.0.0', quality: {structure: 'passed', behavior: 'passed', human: 'pending'}});
    f.projects.get('project-1')!.skillId = 'style-1';
    f.decisions.push(response('原目标已保存。'));
    await f.assistant.handle({senderId: 'owner', text: '厨房项目做一条短片'});
    // 用户说的是「把它用上」，不是任何固定口令。
    f.decisions.push(tool('skills.review', {id: 'style-1', approved: true}));
    const preview = await f.assistant.handle({senderId: 'owner', text: '把它用上'});
    assert.match(preview.text, /厨房喜剧风格/);
    // 模型把「把它用上」理解成复核+应用，展示的是待确认对象，不是命令回显。
    assert.match(preview.text, /应用目标：自然语言项目/);
    const pending = f.store.list<any>('assistant-session').find(session => session.pending)?.pending;
    assert.ok(pending, '必须真的进入审批闸门');
    assert.equal(pending.action, 'skills.review');
    // 展示确认之前不得真的写入项目。
    assert.equal(f.calls.filter(call => call.action === 'skills.bind').length, 0);
    assert.equal(f.projects.get('project-1')!.skillId, 'style-1');
    // 确认之后才绑定，且绑定带上用户确认过的版本。
    f.decisions.push(approvalDecision(f, {apply: true}));
    const applied = await f.assistant.handle({senderId: 'owner', text: '嗯就这样'});
    assert.match(applied.text, /本次确认已完成/);
    const binding = f.calls.find(call => call.action === 'skills.bind')!;
    assert.ok(binding, '确认后必须真的绑定');
    assert.equal(binding.approved, true);
    assert.equal(binding.input.expectedVersion, '1.0.0');
    assert.equal(f.projects.get('project-1')!.skillId, 'style-1');
  } finally {await f.cleanup();}
});

test('一句话里同时出现「复审」和「验证」时，路由由模型决定而不是正则表顺序', {timeout: 20000}, async () => {
  const f = await fixture();
  try {
    f.addProject('project-1', '多动作项目');
    f.records.set('style-1', {id: 'style-1', title: '厨房喜剧风格', version: '1.0.0', quality: {structure: 'passed', behavior: 'passed', human: 'pending'}});
    f.decisions.push(response('原目标已保存。'));
    await f.assistant.handle({senderId: 'owner', text: '厨房项目做一条短片'});
    // 这一句同时提到两个动作；模型选择复核，提示词里不得有正则给出的断言。
    f.decisions.push(tool('skills.review', {id: 'style-1', approved: true}));
    const result = await f.assistant.handle({senderId: 'owner', text: '复审一下当前的 Skill，顺便验证一下'});
    assert.match(result.text, /厨房喜剧风格/);
    const pending = f.store.list<any>('assistant-session').find(session => session.pending)?.pending;
    assert.ok(pending, '模型选择的动作必须真的进入审批闸门');
    assert.equal(pending.action, 'skills.review');
    // 旧实现里这句话会先命中 validate 规则；现在动作完全由模型决定。
    assert.equal(f.calls.filter(call => call.action === 'skills.validate').length, 0);
    // 提示词里不得再出现「本轮用户意图」这种断言式结论。
    assert.doesNotMatch(f.modelPrompts.at(-1)!.prompt, /本轮用户意图/);
    // 但意图对照表必须随运行手册一起下发，供模型自己映射。
    assert.match(f.modelPrompts.at(-1)!.workbenchGuide || '', /skills\.review/);
    assert.match(f.modelPrompts.at(-1)!.workbenchGuide || '', /用户意图与对应动作/);
  } finally {await f.cleanup();}
});

test('运行手册里的意图对照表是「可能的意思 → 动作」，不教固定短语', {timeout: 20000}, async () => {
  const f = await fixture();
  try {
    f.addProject('project-1', '手册项目');
    f.decisions.push(response('好的。'));
    await f.assistant.handle({senderId: 'owner', text: '看看接下来该怎么走'});
    const guide = f.modelPrompts.at(-1)!.workbenchGuide || '';
    assert.match(guide, /用户意图与对应动作/);
    assert.match(guide, /可能意思/);
    // 不能出现把猜测当事实的断言句式。
    assert.doesNotMatch(guide, /本轮用户意图[：:]/);
    // 不能教用户固定口令。
    assert.doesNotMatch(guide, /验证当前Skill|复审当前Skill|应用到当前项目/);
  } finally {await f.cleanup();}
});

test('用户明确叫停时走确定性的暂停路径，不依赖模型这一轮是否来得及返回', {timeout: 20000}, async () => {
  const f = await fixture();
  try {
    let started = false;
    f.decisions.push(async (signal) => {
      started = true;
      return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), {once: true}));
    });
    await f.assistant.receive({senderId: 'owner', text: '厨房项目做一条短片'});
    await until(() => started);
    // 模型这一轮还在中途，用户的叫停必须立刻生效。
    const stopped = await f.assistant.receive({senderId: 'owner', text: '好的，先停一下'});
    assert.match(stopped.text, /已暂停/);
    await until(() => !f.assistant.isBusy() && f.assistant.status('owner')?.status === 'paused');
    assert.equal(f.assistant.status('owner')?.status, 'paused');
    // 确定性的暂停路径不发起新的模型轮次。
    assert.equal(f.modelPrompts.length, 1);
    assert.equal(f.calls.length, 0);
  } finally {await f.cleanup();}
});

test('带后续要求的「先停一下」不被截断成一次暂停，交给模型在同一轮处理', {timeout: 20000}, async () => {
  const f = await fixture();
  try {
    f.addProject('project-1', '后续要求项目');
    f.decisions.push(response('原目标已保存。'));
    await f.assistant.handle({senderId: 'owner', text: '厨房项目做一条短片'});
    const before = f.modelPrompts.length;
    f.decisions.push(response('已停下，同时我重新确认了剧本，之前的进度保留。'));
    const result = await f.assistant.handle({senderId: 'owner', text: '先停一下，我要重新确认剧本'});
    // 这一轮必须到达模型，后半句不能被丢掉。
    assert.equal(f.modelPrompts.length, before + 1);
    assert.match(result.text, /重新确认/);
    assert.match(f.modelPrompts.at(-1)!.prompt, /先停一下，我要重新确认剧本/);
  } finally {await f.cleanup();}
});

test('确定性暂停只回一条确认，且不把通知开关留在关闭状态', {timeout: 20000}, async () => {
  const f = await fixture();
  try {
    let started = false;
    f.decisions.push(async (signal) => {
      started = true;
      return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), {once: true}));
    });
    await f.assistant.receive({senderId: 'owner', text: '厨房项目做一条短片'});
    await until(() => started);
    await f.assistant.receive({senderId: 'owner', text: '先停一下'});
    await until(() => !f.assistant.isBusy() && f.assistant.status('owner')?.status === 'paused');
    const session = f.store.list<any>('assistant-session')[0];
    // 同一条用户消息已经在 receive() 的返回值里回过一次，
    // 暂停确认不能再排进待发队列，否则微信里会收到两遍。
    assert.equal(session.outbox.length, 0, '暂停确认不得重复进入待发队列');
    // 但通知开关必须恢复：关掉它会让之后的后续回报再也送不出去。
    assert.equal(session.notifyReplies, true, '通知开关不得留在关闭状态');
  } finally {await f.cleanup();}
});
