import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { createWorkbenchAssistant } from '../src/main/production/assistant';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { AssistantTools, Session } from '../src/main/production/assistant-types';
import type { ProductionProject } from '../src/shared/production-types';
import type { ProductionTask } from '../src/shared/production-types';
import { assistantLimits } from '../src/shared/assistant-limits';
import { sessionId, signature } from '../src/main/production/assistant-protocol';
import { assistantToolByName, fieldsObject } from '../src/main/production/assistant-tool-definitions';
const decision = (kind: string, action = '', input: Record<string, unknown> = {}, message = '') => ({ text: JSON.stringify({ kind, action, input: JSON.stringify(input), message, attachments: 'none' }) });
const tool = (action: string, input: Record<string, unknown> = {}) => decision('tool', action, input);
const answer = (message: string, resolvedRequestIds: string[] = []) => decision('reply', '', { resolvedRequestIds }, message);
type Planner = (prompt: string, signal?: AbortSignal) => Promise<{
    text: string;
}> | {
    text: string;
};
async function fixture(validatePlans = false) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'assistant-followthrough-'));
    const store = new Store(directory);
    const project = { id: 'project-1', title: '隔离回归项目', script: '', assets: [], shots: [], references: [], timeline: [], aspectRatio: '16:9' } as unknown as ProductionProject;
    store.put('project', project.id, project);
    const calls: Array<{
        action: string;
        input: Record<string, unknown>;
    }> = [];
    const prompts: string[] = [];
    const conversationOptions: Array<{
        conversationVersion?: string;
        restartConversation?: boolean;
        continuationPrompt?: string;
    }> = [];
    // 工具的参数结构由模型接口的原生函数定义承载，不在工作手册里重复。
    const nativeTools: Array<{
        name: string;
        input: unknown;
    }> = [];
    let counter = 0;
    let planner: Planner = () => answer('已保存原制作目标。');
    let invalid = false;
    let clockTime = Date.now();
    const runtime = {
        store, root: directory, projectRoot: () => directory,
        options: { dataDir: directory, emit() { }, core: {
                runConversation: async (_directory: string, prompt: string, _schema: unknown, options?: {
                    signal?: AbortSignal;
                    conversationVersion?: string;
                    restartConversation?: boolean;
                    continuationPrompt?: string;
                    workbenchTools?: Array<{
                        name: string;
                        input: unknown;
                    }>;
                }) => { prompts.push(prompt); conversationOptions.push({ conversationVersion: options?.conversationVersion, restartConversation: options?.restartConversation, continuationPrompt: options?.continuationPrompt }); nativeTools.push(...(options?.workbenchTools || [])); return planner(prompt, options?.signal); },
                call: async () => ({ id: 'job-1', status: 'completed' }),
            } },
        timestamp: () => new Date(clockTime).toISOString(), uid: () => `generated-${++counter}`,
        getProject: (id: unknown) => { assert.equal(id, project.id); return project; },
        getTask: (id: string) => { const task = store.get('task', id); assert.ok(task, '没有任务'); return task; },
        isClosed: () => false, closeStoreWhenIdle() { },
        getWechat: () => ({ sendTo: async () => { } }),
        resolveAsset: async (_projectId: string, file: string) => ({ filename: path.join(directory, file), root: directory }),
    } as unknown as ProductionRuntime;
    const actions = ['projects.get', 'jobs.get', 'skills.write', 'execution.plan', 'execution.control', 'approval.respond', 'assets.adoptAll', 'frame.state', 'frame.program.generate', 'frame.program.resume', 'frame.video.generate', 'tasks.confirm', 'tasks.get'];
    const tools = {
        catalogue: actions.map(name => ({ name, description: name, input: {}, inputSchema: fieldsObject(assistantToolByName.get(name)!.fields).schema, mutates: name === 'skills.write', approval: name === 'assets.adoptAll' })),
        isMutation: (action: string) => action === 'skills.write',
        requiresApproval: (action: string) => action === 'assets.adoptAll',
        approvalVersion: async () => 'stable-version',
        context: async () => ({ project, projects: [{ id: project.id, title: project.title }] }),
        waitStatus: async () => ({ pending: false, value: [] }),
        validate: async (action: string, input: Record<string, unknown>, context: {
            projectId?: string;
        }) => {
            assert.ok(actions.includes(action));
            if (invalid)
                throw new Error(`参数无效 ${input.index}`);
            if (validatePlans && action === 'execution.plan')
                return fieldsObject(assistantToolByName.get(action)!.fields)(input);
            return { ...input, ...(action === 'execution.control' || action === 'execution.plan' ? {} : { projectId: context.projectId }) };
        },
        execute: async (action: string, input: Record<string, unknown>) => {
            calls.push({ action, input });
            if (action === 'execution.plan')
                return { value: { ...input, kind: 'execution-plan' } };
            if (action === 'projects.get')
                return { value: { id: project.id, title: project.title }, projectId: project.id };
            if (action === 'skills.write')
                return { value: { id: 'skill-1', version: calls.length }, projectId: project.id };
            return { value: { id: 'job-1', status: 'completed' } };
        },
    } as unknown as AssistantTools;
    let assistant = createWorkbenchAssistant(runtime, tools);
    const stored = () => store.list<Session>('assistant-session')[0];
    async function settled() {
        for (let attempt = 0; attempt < 400; attempt++) {
            if (!assistant.isBusy())
                return;
            await new Promise(resolve => setTimeout(resolve, 2));
        }
        assert.fail('调度器未能结束当前有限执行块');
    }
    return {
        directory, store, calls, prompts, conversationOptions, project, stored, runtime, tools, nativeTools,
        get assistant() { return assistant; },
        planner(value: Planner) { planner = value; },
        invalid(value: boolean) { invalid = value; },
        advance(ms: number) { clockTime += ms; },
        restart() { assert.equal(assistant.isBusy(), false); assistant.close(); assistant = createWorkbenchAssistant(runtime, tools); },
        settled,
        async finishReady() {
            for (let chunk = 0; chunk < 20 && stored()?.status === 'ready'; chunk++) {
                await assistant.tick();
                await settled();
            }
            assert.notEqual(stored()?.status, 'ready', '没有进度的执行不能无限重新排队');
        },
        async cleanup() { assistant.close(); await settled(); store.close(); await fs.rm(directory, { recursive: true, force: true }); },
    };
}
test('真实调度器交替读取相同结果，跨执行块与重启仍有限停止', async () => {
    const f = await fixture();
    try {
        let reads = 0;
        f.planner(() => ++reads % 2 ? tool('projects.get', { scope: 'progress' }) : tool('jobs.get', { id: 'job-1' }));
        await f.assistant.handle({ senderId: 'owner', text: '完成原制作目标' });
        assert.equal(f.stored().status, 'ready');
        f.restart();
        await f.finishReady();
        assert.equal(f.stored().status, 'blocked');
        assert.ok(reads <= assistantLimits.progressStop + 3);
        const count = f.calls.length;
        await f.assistant.tick();
        await f.settled();
        assert.equal(f.calls.length, count);
    }
    finally {
        await f.cleanup();
    }
});
test('重复查询工具说明跨调度与重启有限停止，首次展开仍可执行实际操作', async () => {
    const f = await fixture();
    try {
        f.planner(() => tool('tools.describe', { name: 'projects.get' }));
        await f.assistant.handle({ senderId: 'owner', text: '检查项目' });
        f.restart();
        await f.finishReady();
        assert.equal(f.stored().status, 'blocked');
        assert.ok(f.prompts.length <= assistantLimits.progressStop + 2);
        const count = f.prompts.length;
        await f.assistant.tick();
        await f.settled();
        assert.equal(f.prompts.length, count);
    }
    finally {
        await f.cleanup();
    }
    const f2 = await fixture();
    try {
        let round = 0;
        f2.planner(() => ++round === 1 ? tool('tools.describe', { name: 'projects.get' }) : round === 2 ? tool('projects.get') : answer('已读取项目'));
        await f2.assistant.handle({ senderId: 'owner', text: '检查项目' });
        assert.equal(f2.stored().status, 'idle');
        assert.equal(f2.calls[0].action, 'projects.get');
    }
    finally {
        await f2.cleanup();
    }
});
for (const evidence of ['new-confirmed', 'old-confirmed', 'new-unknown', 'new-completed-query', 'new-pending-query', 'legacy-no-baseline'] as const)
    test(`FRAME结果不明操作重启后仅通过已核实新任务解除保护: ${evidence}`, async () => {
        const f = await fixture();
        try {
            const original = { action: 'frame.video.generate', input: { projectId: f.project.id, segmentId: 'segment' } };
            const task = { id: 'original-task', projectId: f.project.id, targetId: 'segment', targetType: 'segment', kind: 'video', status: 'unknown', frame: { programId: 'program', segmentId: 'segment', inputSignature: 'signature' }, prompt: '', inputRevisionIds: [], createdAt: 'now', updatedAt: 'now' } as ProductionTask;
            if (evidence === 'old-confirmed')
                f.store.put('task', task.id, task);
            f.tools.isMutation = action => action === 'frame.video.generate' || action === 'tasks.confirm';
            const execute = f.tools.execute;
            f.tools.execute = async (action, input, context) => {
                if (action === original.action) {
                    f.calls.push({ action, input });
                    f.store.put('task', task.id, task);
                    throw Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' });
                }
                if (action === 'tasks.confirm' || action === 'tasks.get') {
                    const current = f.store.get<ProductionTask>('task', task.id)!;
                    if (evidence === 'new-completed-query')
                        Object.assign(current, { status: 'completed', remoteResolution: 'completed' });
                    else if (evidence === 'new-pending-query')
                        Object.assign(current, { status: 'pending', remoteId: 'original-remote' });
                    else if (evidence !== 'new-unknown')
                        Object.assign(current, { status: 'failed', remoteResolution: 'not-submitted' });
                    f.store.put('task', current.id, current);
                    return { value: current, projectId: f.project.id };
                }
                return execute(action, input, context);
            };
            f.planner(() => tool(original.action, original.input));
            await f.assistant.handle({ senderId: 'owner', text: '提交当前片段', workspaceProjectId: f.project.id });
            assert.equal(f.stored().status, 'interrupted');
            assert.equal(f.stored().uncertainCalls?.length, 1);
            if (evidence === 'legacy-no-baseline') {
                const session = f.stored();
                delete session.uncertainCalls![0].recovery;
                f.store.put('assistant-session', session.id, session);
            }
            f.restart();
            let round = 0;
            f.planner(() => ++round === 1 ? tool(evidence.endsWith('query') ? 'tasks.get' : 'tasks.confirm', { id: task.id, resolution: 'not-submitted' }) : answer('保留核实结果'));
            await f.assistant.handle({ senderId: 'owner', text: '核对原任务后保留结果', workspaceProjectId: f.project.id });
            const resolved = evidence === 'new-confirmed' || evidence.endsWith('query');
            assert.equal(f.stored().uncertainCalls?.length, resolved ? 0 : 1);
            assert.equal(f.stored().uncertain.length, resolved ? 0 : 1);
            if (evidence === 'new-pending-query') {
                assert.equal(f.stored().status, 'waiting');
                assert.deepEqual(f.stored().waits, [{ kind: 'task', id: task.id }]);
            }
            assert.equal(f.calls.filter(call => call.action === original.action).length, 1);
        }
        finally {
            await f.cleanup();
        }
    });
test('FRAME规划提交断线后查询持久新任务恢复等待，旧任务或无证据不释放保护', async () => {
    for (const action of ['frame.program.generate', 'frame.program.resume'])
        for (const created of [true, false]) {
            const f = await fixture();
            try {
                f.project.frame = { promptTaskId: 'old-prompt' } as NonNullable<ProductionProject['frame']>;
                const task = { id: action.endsWith('resume') ? 'old-prompt' : 'new-prompt', projectId: f.project.id, status: 'running' };
                f.store.put('frame-prompt-task', 'old-prompt', { id: 'old-prompt', projectId: f.project.id, status: 'interrupted' });
                f.tools.isMutation = requested => requested === action;
                const execute = f.tools.execute;
                f.tools.execute = async (action, input, context) => {
                    if (action === 'frame.program.generate' || action === 'frame.program.resume') {
                        f.calls.push({ action, input });
                        if (created) {
                            f.project.frame!.promptTaskId = task.id;
                            f.store.put('frame-prompt-task', task.id, task);
                        }
                        throw Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' });
                    }
                    if (action === 'frame.state')
                        return { value: { promptTask: task }, projectId: f.project.id };
                    return execute(action, input, context);
                };
                f.planner(() => tool(action, { projectId: f.project.id }));
                await f.assistant.handle({ senderId: 'owner', text: '编制制作方案', workspaceProjectId: f.project.id });
                assert.equal(f.stored().uncertain.length, 1);
                f.restart();
                let round = 0;
                f.planner(() => ++round === 1 ? tool('frame.state', { projectId: f.project.id }) : answer('保留核实结果'));
                await f.assistant.handle({ senderId: 'owner', text: '只查询原方案任务', workspaceProjectId: f.project.id });
                assert.equal(f.stored().uncertain.length, created ? 0 : 1);
                if (created) {
                    assert.equal(f.stored().status, 'waiting');
                    assert.deepEqual(f.stored().waits, [{ kind: 'prompt', id: task.id }]);
                }
                assert.equal(f.calls.filter(call => call.action === action).length, 1);
            }
            finally {
                await f.cleanup();
            }
        }
});
test('应用退出时保留FRAME提交前基线，重启查询实际新任务恢复等待', async () => {
    const f = await fixture();
    try {
        await f.assistant.handle({ senderId: 'owner', text: '查看项目', workspaceProjectId: f.project.id });
        const session = f.stored();
        session.inFlight = { id: 'flight-before-exit', action: 'frame.program.generate', input: { projectId: f.project.id }, mutates: true, recovery: { taskIds: [], promptTaskId: 'old-prompt' } };
        f.store.put('assistant-session', session.id, session);
        f.project.frame = { promptTaskId: 'new-prompt' } as NonNullable<ProductionProject['frame']>;
        f.store.put('frame-prompt-task', 'new-prompt', { id: 'new-prompt', projectId: f.project.id, status: 'running' });
        f.restart();
        assert.equal(f.stored().status, 'interrupted');
        assert.deepEqual(f.stored().uncertainCalls![0].recovery, { taskIds: [], promptTaskId: 'old-prompt' });
        f.planner(() => tool('frame.state', { projectId: f.project.id }));
        await f.assistant.handle({ senderId: 'owner', text: '查询原任务', workspaceProjectId: f.project.id });
        assert.equal(f.stored().uncertain.length, 0);
        assert.equal(f.stored().status, 'waiting');
        assert.deepEqual(f.stored().waits, [{ kind: 'prompt', id: 'new-prompt' }]);
        assert.equal(f.calls.filter(call => call.action === 'frame.program.generate').length, 0);
    }
    finally {
        await f.cleanup();
    }
});
test('制作助手初始、续接与格式恢复都携带完整冻结 Skill 正文和引用规则', async () => {
    const f = await fixture();
    try {
        const skillRoot = path.join(f.directory, 'frozen-style');
        await fs.mkdir(path.join(skillRoot, 'references'), { recursive: true });
        const rules = '# 项目风格\n' + 'STYLE_RULE '.repeat(5000) + '\nSKILL_END_SENTINEL\n[摄影规则](references/camera.md)';
        const reference = 'REFERENCE_RULE '.repeat(1200) + '\nCAMERA_END_SENTINEL';
        await fs.writeFile(path.join(skillRoot, 'SKILL.md'), rules);
        await fs.writeFile(path.join(skillRoot, 'references/camera.md'), reference);
        Object.assign(f.project, { skillSnapshotPath: 'frozen-style', skillId: 'frozen-skill', skillVersion: '1.2.3', skillHash: 'frozen-hash' });
        let attempts = 0;
        f.planner(() => ++attempts === 1 ? tool('projects.get', { scope: 'script' }) : attempts === 2 ? { text: 'invalid decision JSON' } : answer('完整规则已用于本轮创作规划。'));
        await f.assistant.handle({ senderId: 'owner', text: '按项目风格检查剧本再编写提示词' });
        assert.equal(f.prompts.length, 3);
        for (const [index, prompt] of f.prompts.entries()) {
            assert.ok(prompt.includes(rules), `第 ${index + 1} 轮缺少完整主规则`);
            assert.ok(prompt.includes(reference), `第 ${index + 1} 轮缺少完整引用规则`);
            assert.ok(f.conversationOptions[index].continuationPrompt!.includes(rules));
            assert.ok(f.conversationOptions[index].continuationPrompt!.includes(reference));
            assert.match(prompt, /frozen-hash/);
        }
        assert.equal(f.conversationOptions[2].restartConversation, true);
        assert.deepEqual(f.calls.map(item => item.action), ['projects.get']);
    }
    finally {
        await f.cleanup();
    }
});
test('制作助手新轮次读取当前冻结版本，未绑定不沿用旧风格，读取失败不静默省略', async () => {
    const f = await fixture();
    try {
        for (const version of ['one', 'two']) {
            await fs.mkdir(path.join(f.directory, version));
            await fs.writeFile(path.join(f.directory, version, 'SKILL.md'), `FROZEN_${version}_RULES`);
        }
        f.project.skillSnapshotPath = 'one';
        await f.assistant.handle({ senderId: 'owner', text: '检查本集风格' });
        assert.match(f.prompts.at(-1)!, /FROZEN_one_RULES/);
        f.project.skillSnapshotPath = 'two';
        await f.assistant.handle({ senderId: 'owner', text: '继续按刚切换的风格检查' });
        assert.match(f.prompts.at(-1)!, /FROZEN_two_RULES/);
        assert.doesNotMatch(f.prompts.at(-1)!, /FROZEN_one_RULES/);
        delete f.project.skillSnapshotPath;
        await f.assistant.handle({ senderId: 'owner', text: '检查现在的风格设置' });
        assert.match(f.prompts.at(-1)!, /当前项目未绑定风格 Skill/);
        assert.doesNotMatch(f.prompts.at(-1)!, /FROZEN_two_RULES/);
        const count = f.prompts.length;
        f.project.skillSnapshotPath = 'missing-style';
        const reply = await f.assistant.handle({ senderId: 'owner', text: '按绑定风格继续' });
        assert.equal(f.prompts.length, count);
        assert.match(reply.text, /暂时无法继续/);
    }
    finally {
        await f.cleanup();
    }
});
test('Skill 读取期间切换绑定会重新读取，旧规则不会进入模型', async () => {
    const f = await fixture();
    try {
        for (const version of ['before', 'after']) {
            await fs.mkdir(path.join(f.directory, version));
            await fs.writeFile(path.join(f.directory, version, 'SKILL.md'), `RULE_${version}`);
        }
        f.project.skillSnapshotPath = 'before';
        f.runtime.projectRoot = () => { f.project.skillSnapshotPath = 'after'; f.runtime.projectRoot = () => f.directory; return f.directory; };
        await f.assistant.handle({ senderId: 'owner', text: '检查项目风格' });
        assert.equal(f.prompts.length, 1);
        assert.match(f.prompts[0], /RULE_after/);
        assert.doesNotMatch(f.prompts[0], /RULE_before/);
    }
    finally {
        await f.cleanup();
    }
});
for (const change of ['switch', 'unbind'] as const)
    test(`模型等待期间${change === 'switch' ? '切换' : '解除'} Skill 后不执行旧决策`, async () => {
        const f = await fixture();
        let release!: (value: {
            text: string;
        }) => void;
        try {
            for (const version of ['before', 'after']) {
                await fs.mkdir(path.join(f.directory, version));
                await fs.writeFile(path.join(f.directory, version, 'SKILL.md'), `RULE_${version}`);
            }
            Object.assign(f.project, { skillSnapshotPath: 'before', skillHash: 'unchanged-hash' });
            let entered!: () => void;
            const started = new Promise<void>(resolve => { entered = resolve; });
            f.planner(() => f.prompts.length === 1 ? (entered(), new Promise(resolve => { release = resolve; })) : answer('已按当前风格重新规划。'));
            const pending = f.assistant.handle({ senderId: 'owner', text: '按当前风格完善资产提示词' });
            await started;
            if (change === 'switch')
                f.project.skillSnapshotPath = 'after';
            else
                delete f.project.skillSnapshotPath;
            release(tool('skills.write', { id: 'old-skill', content: '不能执行旧风格决策' }));
            await pending;
            assert.equal(f.calls.length, 0);
            assert.equal(f.prompts.length, 2);
            assert.match(f.prompts[1], change === 'switch' ? /RULE_after/ : /当前项目未绑定风格 Skill/);
            assert.doesNotMatch(f.prompts[1], /RULE_before/);
            assert.equal(f.conversationOptions[1].restartConversation, false);
            assert.equal(f.conversationOptions[1].conversationVersion, f.conversationOptions[0].conversationVersion);
        }
        finally {
            release?.(answer('已停止'));
            await f.cleanup();
        }
    });
test('模型池排队期间 Skill 变化不会把排队时的旧规则提交模型', async () => {
    const f = await fixture();
    const releases: Array<(value: {
        text: string;
    }) => void> = [];
    try {
        for (const version of ['before', 'after']) {
            await fs.mkdir(path.join(f.directory, version));
            await fs.writeFile(path.join(f.directory, version, 'SKILL.md'), `RULE_${version}`);
        }
        f.project.skillSnapshotPath = 'before';
        f.planner(() => f.prompts.length <= 2 ? new Promise(resolve => { releases.push(resolve); }) : answer('使用新的规则完成本轮核对。'));
        const first = f.assistant.handle({ senderId: 'first', text: '检查风格' });
        const second = f.assistant.handle({ senderId: 'second', text: '检查风格' });
        while (releases.length < 2)
            await new Promise(resolve => setImmediate(resolve));
        let thirdLoaded!: () => void;
        const loaded = new Promise<void>(resolve => { thirdLoaded = resolve; });
        f.runtime.projectRoot = () => { thirdLoaded(); return f.directory; };
        const third = f.assistant.handle({ senderId: 'third', text: '检查风格' });
        await loaded;
        await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(f.prompts.length, 2);
        f.project.skillSnapshotPath = 'after';
        for (const release of releases)
            release(answer('旧规则回复应丢弃'));
        await Promise.all([first, second, third]);
        assert.equal(f.prompts.length, 5);
        for (const prompt of f.prompts.slice(2)) {
            assert.match(prompt, /RULE_after/);
            assert.doesNotMatch(prompt, /RULE_before/);
        }
        assert.equal(f.calls.length, 0);
    }
    finally {
        for (const release of releases)
            release(answer('已停止'));
        await f.cleanup();
    }
});
test('操作参数异步校验期间 Skill 变化后重新规划，不提交陈旧工具参数', async () => {
    const f = await fixture();
    let release!: () => void;
    try {
        let entered!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        const original = f.tools.validate;
        f.tools.validate = async (...args) => { entered(); await new Promise<void>(resolve => { release = resolve; }); return original(...args); };
        f.planner(() => f.prompts.length === 1 ? tool('skills.write', { id: 'old-skill', content: '旧规则内容' }) : answer('已按新的风格目标重新规划。'));
        const pending = f.assistant.handle({ senderId: 'owner', text: '完善风格规则' });
        await started;
        f.project.styleGoal = '新的纪实光影';
        release();
        await pending;
        assert.equal(f.calls.length, 0);
        assert.equal(f.prompts.length, 2);
        assert.match(f.prompts[1], /新的纪实光影/);
    }
    finally {
        release?.();
        await f.cleanup();
    }
});
test('不同项目与分集的助手只读取各自项目冻结 Skill，分集沿用所属项目规则', async () => {
    const f = await fixture();
    try {
        const otherRoot = path.join(f.directory, 'other-project');
        for (const [root, rules] of [[f.directory, 'OWN_PROJECT_RULES'], [otherRoot, 'OTHER_PROJECT_RULES']]) {
            await fs.mkdir(path.join(root, 'style'), { recursive: true });
            await fs.writeFile(path.join(root, 'style', 'SKILL.md'), rules);
        }
        Object.assign(f.project, { skillSnapshotPath: 'style', script: '第一集专属剧本', episodeNumber: 1 });
        const episode = { ...f.project, id: 'episode-2', parentProjectId: f.project.id, episodeNumber: 2, episodeTitle: '第二集', script: '第二集专属剧本' };
        const other = { ...f.project, id: 'other-project', title: '其他项目', script: '其他项目专属剧本' };
        const projects = new Map([f.project, episode, other].map(project => [project.id, project]));
        for (const project of projects.values())
            f.store.put('project', project.id, project);
        f.runtime.getProject = id => { const project = projects.get(String(id)); assert.ok(project); return project; };
        f.runtime.projectRoot = id => id === other.id ? otherRoot : f.directory;
        f.tools.context = async (id) => ({ project: projects.get(id!), projects: [...projects.values()].map(({ id, title }) => ({ id, title })) });
        for (const project of [f.project, episode, other]) {
            await f.assistant.handle({ senderId: 'owner', text: '检查当前剧本风格', workspaceProjectId: project.id });
            const prompt = f.prompts.at(-1)!;
            assert.match(prompt, new RegExp(project.script));
            assert.ok(prompt.includes(`项目：${project.id}；`));
            assert.match(prompt, project.id === other.id ? /OTHER_PROJECT_RULES/ : /OWN_PROJECT_RULES/);
            assert.doesNotMatch(prompt, project.id === other.id ? /OWN_PROJECT_RULES/ : /OTHER_PROJECT_RULES/);
        }
    }
    finally {
        await f.cleanup();
    }
});
test('模型忽略取消时，暂停仍释放逻辑执行，迟到响应不能提交修改', async () => {
    const f = await fixture();
    let release!: (value: {
        text: string;
    }) => void;
    try {
        let entered!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        f.planner(() => { entered(); return new Promise(resolve => { release = resolve; }); });
        const work = f.assistant.handle({ senderId: 'owner', text: '完成原目标' });
        await started;
        const current = f.stored();
        f.assistant.control(current.id, f.project.id, false);
        const ended = await Promise.race([work.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 250))]);
        assert.equal(ended, true, 'SDK忽略signal时，暂停也必须有限结束逻辑执行');
        assert.equal(f.assistant.isBusy(), false);
        release(tool('skills.write', { id: 'stale', content: '迟到且不该写入' }));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(f.calls.length, 0);
        assert.equal(f.stored().status, 'paused');
    }
    finally {
        release?.(answer('迟到结果'));
        await f.cleanup();
    }
});
test('忽略signal的模型超时不锁死会话，真实未结束的两个请求也不能无限释放配额', async () => {
    const f = await fixture();
    const releases: Array<(value: {
        text: string;
    }) => void> = [];
    try {
        let starts = 0;
        f.planner(() => { starts++; return new Promise(resolve => { releases.push(resolve); }); });
        for (let index = 0; index < 2; index++) {
            const work = f.assistant.handle({ senderId: 'owner', text: index ? '再检查当前实际情况' : '完成目标' });
            for (let attempt = 0; attempt < 200 && starts <= index; attempt++)
                await new Promise(resolve => setTimeout(resolve, 2));
            assert.equal(starts, index + 1);
            f.advance(300001);
            await f.assistant.tick();
            const ended = await Promise.race([work.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 250))]);
            assert.equal(ended, true, '原生模型超时后必须释放逻辑会话');
            assert.equal(f.assistant.isBusy(), false);
            f.advance(3600000);
        }
        const third = f.assistant.handle({ senderId: 'owner', text: '查看当前进度' });
        const ended = await Promise.race([third.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 250))]);
        assert.equal(ended, true, '两个底层模型均未退出时，应明确阻塞并保留进度，不能永远排队');
        assert.equal(starts, 2, '逻辑取消不能假释放底层并发配额而无限新建执行器');
        assert.equal(f.stored().status, 'blocked');
        assert.match(f.stored().lastReply!.text, /进程.*退出.*重启/);
        assert.notEqual(f.conversationOptions[0].conversationVersion, f.conversationOptions[1].conversationVersion, '取消后的新规划必须切换真实 core identity，绕开旧会话锁与迟到 checkpoint');
        releases[0](tool('skills.write', { id: 'stale', content: '过期规划不得执行' }));
        await new Promise(resolve => setImmediate(resolve));
        let resumed = 0;
        f.planner(() => {
            starts++;
            return ++resumed === 1 ? tool('projects.get') : answer('已核对当前进度。');
        });
        await f.assistant.handle({ senderId: 'owner', text: '底层已退出后重新检查进度' });
        assert.equal(resumed, 2, '真实底层进程退出后应释放配额并可继续规划');
        assert.equal(f.calls.some(call => call.action === 'skills.write'), false, '旧 generation 的迟到输出不能提交业务修改');
        assert.notEqual(f.conversationOptions[1].conversationVersion, f.conversationOptions[2].conversationVersion);
        assert.equal(f.conversationOptions[2].conversationVersion, f.conversationOptions[3].conversationVersion, '正常工具轮次应继续复用同一 generation，避免每轮重建上下文');
    }
    finally {
        for (const release of releases)
            release(answer('底层迟到结果'));
        await f.cleanup();
    }
});
test('重复恢复控制与交替非法参数均不能绕过真实调度器的停滞保护', async () => {
    for (const invalid of [false, true]) {
        const f = await fixture();
        try {
            let attempts = 0;
            f.invalid(invalid);
            f.planner(() => invalid ? tool('projects.get', { index: ++attempts }) : (++attempts, tool('execution.control', { mode: 'resume' })));
            await f.assistant.handle({ senderId: 'owner', text: '继续完成目标' });
            await f.finishReady();
            assert.equal(f.stored().status, 'blocked');
            assert.ok(attempts <= assistantLimits.progressStop + 1);
            assert.equal(f.calls.length, 0);
            if (invalid) {
                assert.match(f.stored().lastReply!.text, /具体原因.*参数无效/s);
                assert.doesNotMatch(f.stored().lastReply!.text, /请补充缺失资料/);
                assert.ok(f.stored().history.some(entry => entry.role === 'tool' && entry.text.includes(`参数无效 ${attempts}`)), '最后一次失败也必须入库');
            }
        }
        finally {
            await f.cleanup();
        }
    }
});
test('计划参数缺失时返回完整结构并可修正，不靠猜字段或漏掉影片要求', async () => {
    const f = await fixture(true);
    try {
        await f.assistant.handle({ senderId: 'owner', text: '生成资产' });
        let stage = 0;
        const instruction = '仅借鉴表演节奏，视觉改为写实微观世界，研究指定影片的巨物与巨构美学';
        f.planner(async (_prompt) => {
            stage++;
            const requirements = [{ title: '调整视觉且排除动画画风', kind: 'result', status: 'pending', evidenceIds: [] }, { title: '实际研究指定影片', kind: 'source-analysis', status: 'pending', evidenceIds: [], sourceName: '指定影片' }];
            const plan = { revision: f.stored().execution!.revision + (f.stored().candidateRequest ? 1 : 0), steps: [{ title: '核对视觉要求与影片来源', status: 'in_progress' }], requirements };
            if (stage === 1)
                return tool('execution.plan', { ...plan, requirements: requirements.map(({ evidenceIds, ...requirement }) => requirement) });
            if (stage === 2) {
                const saved = f.stored();
                assert.ok(saved.history.some(entry => entry.role === 'system' && entry.text.includes('"evidenceIds"') && entry.text.includes('"source-analysis"')));
                // 缺少 evidenceIds 时，模型的原生函数定义必须能让它看到完整必填结构，
                // 才能一次就补对字段，而不是靠猜。
                const planSchema = f.nativeTools.find(tool => tool.name === 'execution.plan')?.input as {
                    properties?: {
                        requirements?: {
                            items?: {
                                required?: string[];
                            };
                        };
                    };
                } | undefined;
                assert.deepEqual(planSchema?.properties?.requirements?.items?.required, ['title', 'kind', 'status', 'evidenceIds']);
                // 工作手册里只保留索引，不再重复整份参数契约。
                const guide = await fs.readFile(path.join(f.directory, 'production', 'assistant', saved.id, sessionId(saved.projectId || 'unselected'), 'AGENTS.md'), 'utf8');
                assert.doesNotMatch(guide, /"required":\["title","kind","status","evidenceIds"\]/);
                return tool('execution.plan', plan);
            }
            return answer('尚未取得指定影片的可用来源，研究仍待完成。');
        });
        await f.assistant.handle({ senderId: 'owner', text: instruction });
        assert.equal(f.calls.filter(call => call.action === 'execution.plan').length, 1);
        assert.equal(f.stored().planningRequest?.text, instruction);
        assert.equal(f.stored().requestState?.requirements?.length, 2);
        assert.equal(f.calls.some(call => call.action === 'assets.adoptAll'), false);
    }
    finally {
        await f.cleanup();
    }
});
test('继续制作不重播旧快速查看，未结清要求不能直接宣告完成', async () => {
    const f = await fixture();
    try {
        await f.assistant.handle({ senderId: 'owner', text: '生成资产' });
        const saved = f.stored();
        saved.input = { senderId: 'owner', text: '快速查看结果' };
        saved.pendingRequests = [{ id: 'style-request', humanTurn: 2, input: { text: '改为写实微观风格并研究指定影片' } }];
        saved.candidateRequest = saved.pendingRequests[0].input;
        saved.candidateRequestIds = ['style-request'];
        f.store.put('assistant-session', saved.id, saved);
        let attempts = 0;
        f.planner(prompt => {
            attempts++;
            assert.match(prompt, /继续自动制作，优先完成尚未处理的用户要求/);
            assert.match(prompt, /改为写实微观风格并研究指定影片/);
            return attempts === 1 ? decision('complete', '', {}, '快速查看结果已完成') : tool('projects.get');
        });
        f.assistant.control(saved.id, saved.projectId, true);
        await f.settled();
        assert.ok(attempts >= 2);
        assert.ok(f.calls.some(call => call.action === 'projects.get'));
        assert.equal(f.stored().pendingRequests?.[0]?.id, 'style-request');
        assert.notEqual(f.stored().status, 'idle');
    }
    finally {
        await f.cleanup();
    }
});
test('待执行制作要求与新追问并存时允许查看，答复后仍保留原要求', async () => {
    const f = await fixture();
    try {
        await f.assistant.handle({ senderId: 'owner', text: '生成资产' });
        const instruction = '修改 Skill 并研究指定影片';
        await f.assistant.handle({ senderId: 'owner', text: instruction });
        let stage = 0;
        f.planner(() => ++stage === 1 ? tool('projects.get', { scope: 'progress' }) : answer('当前进度已读取，制作要求仍未完成。', [f.stored().pendingRequests!.at(-1)!.id]));
        const viewed = await f.assistant.handle({ senderId: 'owner', text: '快速查看结果' });
        assert.match(viewed.text, /当前进度已读取/);
        assert.equal(f.calls.filter(call => call.action === 'projects.get').length, 1);
        assert.equal(f.stored().pendingRequests?.length, 1);
        assert.equal(f.stored().pendingRequests?.[0].input.text, instruction);
        assert.equal(f.calls.some(call => call.action === 'skills.write' || call.action === 'assets.adoptAll'), false);
    }
    finally {
        await f.cleanup();
    }
});
test('重复成功写相同参数即使版本不断变化，真实调度也会停止', async () => {
    const f = await fixture();
    try {
        f.planner(() => tool('skills.write', { id: 'skill-1', content: '完全相同的内容' }));
        await f.assistant.handle({ senderId: 'owner', text: '整理 Skill' });
        await f.finishReady();
        assert.equal(f.stored().status, 'blocked');
        assert.ok(f.calls.length <= assistantLimits.progressStop + 1);
    }
    finally {
        await f.cleanup();
    }
});
test('草稿未就绪时反复提前完成，真实调度不会无限重新排队', async () => {
    const f = await fixture();
    try {
        f.project.automationPolicy = { mode: 'draft-auto', maxSubmissions: 20, maxRetries: 1 };
        let attempts = 0;
        f.planner(() => { attempts++; return decision('complete', '', {}, '已完成。'); });
        await f.assistant.handle({ senderId: 'owner', text: '完成草稿' });
        await f.finishReady();
        assert.equal(f.stored().status, 'blocked');
        assert.ok(attempts <= assistantLimits.progressStop + 1);
    }
    finally {
        await f.cleanup();
    }
});
test('规划途中快速追问不丢原动作，迟到旧规划不能写入；重启继续仍核对原影片要求', async () => {
    const f = await fixture();
    try {
        await f.assistant.handle({ senderId: 'owner', text: '生成资产并采用全部图片' });
        const previous = f.stored();
        const adoption = { action: 'assets.adoptAll', input: { projectId: f.project.id } };
        previous.pending = { ...adoption, approvalId: 'old-adoption', version: 'stable-version', fingerprint: signature(adoption), humanTurn: previous.humanTurn, requestRevision: previous.requestState!.revision, projectId: f.project.id, message: '旧资产待采用' };
        previous.status = 'review';
        f.store.put('assistant-session', previous.id, previous);
        let started!: () => void;
        const running = new Promise<void>(resolve => { started = resolve; });
        f.planner((_prompt, signal) => new Promise(resolve => { started(); signal?.addEventListener('abort', () => resolve(tool('skills.write', { id: 'stale-skill', content: '不该执行' })), { once: true }); }));
        const instruction = '写实风格、巨物巨构美学；研究用户指定影片并补充到 Skill，不能只写片名。';
        const work = f.assistant.handle({ senderId: 'owner', text: instruction });
        await running;
        f.planner(() => answer('正在核对上一条要求，尚未执行研究。', [f.stored().pendingRequests!.at(-1)!.id]));
        const question = f.assistant.handle({ senderId: 'owner', text: '现在在干什么？' });
        await Promise.all([work, question]);
        await f.settled();
        assert.equal(f.calls.length, 0);
        assert.equal(f.stored().pendingRequests?.[0].input.text, instruction);
        f.restart();
        let stage = 0;
        f.planner(() => {
            stage++;
            if (stage === 1)
                return tool('execution.control', { mode: 'resume' });
            if (stage === 2)
                return tool('execution.plan', { revision: f.stored().execution!.revision + 1, requests: { ids: [f.stored().pendingRequests![0].id] }, steps: [{ title: '补充并研究影片', status: 'in_progress' }], requirements: [{ title: '研究指定影片', kind: 'source-analysis', sourceName: '用户指定影片', status: 'pending', evidenceIds: [] }] });
            if (stage === 3)
                return tool('assets.adoptAll');
            return answer('仍缺少指定影片的可用来源，未转入旧图片采用。');
        });
        await f.assistant.handle({ senderId: 'owner', text: '接着处理刚才未完成的要求' });
        assert.equal(f.stored().planningRequest?.text, instruction);
        assert.equal(f.calls.some(call => call.action === 'assets.adoptAll' || call.action === 'skills.write'), false);
        assert.equal(f.stored().pending, undefined);
        assert.ok(f.prompts.at(-1)?.includes(instruction));
    }
    finally {
        await f.cleanup();
    }
});
test('未分类的新制作要求仍在队列时，不能直接批准旧目标的采用', async () => {
    const f = await fixture();
    try {
        await f.assistant.handle({ senderId: 'owner', text: '生成资产并采用全部图片' });
        const current = f.stored();
        const adoption = { action: 'assets.adoptAll', input: { projectId: f.project.id } };
        current.pending = { ...adoption, approvalId: 'old-adoption', version: 'stable-version', fingerprint: signature(adoption), humanTurn: current.humanTurn, requestRevision: current.requestState!.revision, projectId: f.project.id, message: '旧资产待采用' };
        f.store.put('assistant-session', current.id, current);
        f.planner(() => answer('研究新影片的要求已保存，尚未处理。'));
        await f.assistant.handle({ senderId: 'owner', text: '先研究新参考影片并融入 Skill，再决定图片采用' });
        let attempt = 0;
        f.planner(() => {
            if (++attempt === 1) {
                const pending = f.stored().pending!;
                return tool('approval.respond', { approvalId: pending.approvalId, version: pending.version, fingerprint: pending.fingerprint, requestRevision: pending.requestRevision, decision: 'approve' });
            }
            return answer('新影片要求尚未核对，这次没有执行旧图片采用。', [f.stored().pendingRequests!.at(-1)!.id]);
        });
        await f.assistant.handle({ senderId: 'owner', text: '继续完成刚才的要求' });
        assert.equal(f.calls.filter(call => call.action === 'assets.adoptAll').length, 0);
        assert.equal(f.stored().pendingRequests?.[0].input.text, '先研究新参考影片并融入 Skill，再决定图片采用');
    }
    finally {
        await f.cleanup();
    }
});
test('选择预览之外的旧长要求后必须先重读全文规划，才能提交实际修改', async () => {
    const f = await fixture();
    try {
        await f.assistant.handle({ senderId: 'owner', text: '原制作目标' });
        const marker = '关键排除项：不要学习影片人物外貌，只研究空间尺度';
        const instruction = '研究参考影片。' + '前段资料'.repeat(3000) + marker + '后段资料'.repeat(3000);
        f.planner(() => answer('暂存这条要求，等你补充。'));
        await f.assistant.handle({ senderId: 'owner', text: instruction });
        let stage = 0;
        f.planner(prompt => {
            stage++;
            const ids = f.stored().pendingRequests?.map(request => request.id).slice(0, 1) || [];
            const otherIds = f.stored().pendingRequests?.slice(1).map(request => request.id) || [];
            if (stage === 1) {
                assert.equal(prompt.includes(marker), false);
                return tool('execution.plan', { revision: f.stored().execution!.revision + 1, requests: { ids, supersedes: otherIds }, steps: [{ title: '读取后补充', status: 'in_progress' }], requirements: [{ title: '所选要求', kind: 'result', status: 'pending', evidenceIds: [] }] });
            }
            if (stage === 2) {
                assert.ok(prompt.includes(marker), '实际修改前必须看到完整原文里的排除项');
                assert.equal(f.calls.length, 0, '仅切换预览不能提交计划或修改');
                return tool('execution.plan', { revision: f.stored().execution!.revision + 1, requests: { ids, supersedes: otherIds }, steps: [{ title: marker, status: 'in_progress' }], requirements: [{ title: marker, kind: 'result', status: 'pending', evidenceIds: [] }] });
            }
            if (stage === 3)
                return tool('skills.write', { id: 'skill-1', content: marker });
            return answer('已保留空间尺度的借鉴范围，尚未宣布研究完成。');
        });
        await f.assistant.handle({ senderId: 'owner', text: '选第一条继续处理，最后这句话只用于说明选择' });
        assert.equal(stage, 4, JSON.stringify({ status: f.stored().status, lastReply: f.stored().lastReply, calls: f.calls.map(call => call.action), history: f.stored().history.slice(-3) }));
        assert.equal(f.calls.filter(call => call.action === 'execution.plan').length, 1);
        assert.equal(f.calls.filter(call => call.action === 'skills.write').length, 1);
        assert.equal(f.stored().planningRequest?.text, instruction);
    }
    finally {
        await f.cleanup();
    }
});
test('实际接收队列满额不会覆盖输入、回合和旧要求，结构化暂停仍可使用', async () => {
    const f = await fixture();
    try {
        await f.assistant.handle({ senderId: 'owner', text: '原制作目标' });
        f.planner(() => answer('已说明当前情况，但这条制作要求仍需处理。'));
        for (let index = 0; index < assistantLimits.pendingRequests; index++)
            await f.assistant.handle({ senderId: 'owner', text: `尚未结清的要求 ${index}` });
        const before = f.stored();
        const rejected = await f.assistant.handle({ senderId: 'owner', text: '不能覆盖旧要求的第十三条' });
        const after = f.stored();
        assert.match(rejected.text, /完整保留/);
        assert.deepEqual(after.input, before.input);
        assert.equal(after.epoch, before.epoch);
        assert.equal(after.humanTurn, before.humanTurn);
        assert.deepEqual(after.pendingRequests, before.pendingRequests);
        assert.deepEqual(after.candidateRequest, before.candidateRequest);
        f.assistant.control(after.id, f.project.id, false);
        assert.equal(f.stored().status, 'paused');
        assert.deepEqual(f.stored().pendingRequests, before.pendingRequests);
    }
    finally {
        await f.cleanup();
    }
});
