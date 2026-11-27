/**
 * 通道 A 的一批并行只读调用。
 *
 * 这份测试锁定四件事：
 *
 *  1. 模型在一轮里返回多个**只读** function_call 时，宿主全部执行，顺序稳定；
 *  2. 批里混入需要审批的工具 → 被拦截，不执行，并弹确认卡；
 *  3. 批里混入 mutates 工具 → 整批降级为串行，绝不与只读调用并行；
 *  4. 批里某一项参数校验失败 → 跳过它，其余照常执行，失败原因回报给模型；
 *
 * 另外锁定两条硬约束：`execution.control` / `approval.respond` 不出现在并行批里，
 * 以及单 function_call 的旧行为完全不变。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { createWorkbenchAssistant } from '../src/main/production/assistant';
import { batchDecisionOf, decisionOf } from '../src/main/production/assistant-protocol';
import { assistantToolByName, fieldsObject } from '../src/main/production/assistant-tool-definitions';
import { assistantParallelLimits, isParallelAssistantAction } from '../src/shared/assistant-parallel';
import type { AssistantTools, Session } from '../src/main/production/assistant-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
const answer = (message: string) => ({ text: JSON.stringify({ kind: 'reply', action: '', input: '{}', message, attachments: 'none' }) });
/** 一批原生函数调用：模型接口侧把多个 function_call 编码成这一批。 */
function batch(calls: Array<{
    action: string;
    input: Record<string, unknown>;
}>) {
    return {
        text: JSON.stringify({ kind: 'tools', calls: calls.map(call => ({ action: call.action, input: JSON.stringify(call.input) })) }),
        toolCalls: calls.map(call => ({ action: call.action, input: JSON.stringify(call.input) })),
    };
}
async function fixture() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-parallel-'));
    const store = new Store(directory);
    // 项目里放一个真实资产：`assets.adopt` 的确认页要能读到资产与版本。
    const project = {
        id: 'project-1', title: '并行项目', script: '', shots: [], references: [], timeline: [], aspectRatio: '16:9',
        assets: [{ id: 'asset-1', name: '道具', adoptedRevisionId: 'revision-1', revisions: [{ id: 'revision-1', number: 1, imagePath: 'asset-1.png' }] }],
    } as unknown as ProductionProject;
    store.put('project', project.id, project);
    const calls: Array<{
        action: string;
        input: Record<string, unknown>;
        approved?: boolean;
    }> = [];
    const prompts: string[] = [];
    const decisions: Array<{
        text: string;
        toolCalls?: Array<{
            action: string;
            input: string;
        }>;
    }> = [];
    let counter = 0;
    const runtime = {
        store, root: directory, projectRoot: () => directory,
        options: { dataDir: directory, emit() { }, core: {
                runConversation: async (_directory: string, prompt: string) => {
                    prompts.push(prompt);
                    const next = decisions.shift();
                    assert.ok(next, '模型调用次数超出预期');
                    return next;
                },
                call: async () => ({ id: 'job-1', status: 'completed' }),
            } },
        timestamp: () => new Date().toISOString(), uid: () => `generated-${++counter}`,
        getProject: (id: unknown) => { assert.equal(id, project.id); return project; },
        getTask: () => { throw new Error('没有任务'); },
        isClosed: () => false, closeStoreWhenIdle() { },
        getWechat: () => ({ sendTo: async () => { } }),
        resolveAsset: async (_projectId: string, file: string) => ({ filename: path.join(directory, file), root: directory }),
    } as unknown as ProductionRuntime;
    // 工具目录里同时有只读、写操作和需要确认的操作。
    const actions = ['projects.get', 'assets.list', 'shots.list', 'tasks.list', 'assets.adopt', 'scripts.save'];
    const mutations = new Set(['scripts.save']);
    const approvals = new Set(['assets.adopt']);
    const tools = {
        catalogue: actions.map(name => ({
            name, description: name,
            input: fieldsObject(assistantToolByName.get(name)!.fields).schema,
            mutates: mutations.has(name),
            approval: approvals.has(name),
            core: false,
        })),
        isMutation: (action: string) => mutations.has(action),
        requiresApproval: (action: string) => approvals.has(action),
        approvalVersion: async () => 'stable-version',
        context: async () => ({ project, projects: [{ id: project.id, title: project.title }] }),
        waitStatus: async () => ({ pending: false, value: [] }),
        validate: async (action: string, input: Record<string, unknown>) => {
            assert.ok(actions.includes(action), `未知工具 ${action}`);
            // assets.list 缺 projectId 时校验失败，用来锁住失败隔离规则。
            if (action === 'assets.list' && !input.projectId)
                throw new Error('缺少字段 projectId');
            return { ...input, projectId: project.id };
        },
        execute: async (action: string, input: Record<string, unknown>, execution: {
            approved?: boolean;
        }): Promise<{
            value: unknown;
            projectId?: string;
        }> => {
            calls.push({ action, input, approved: execution.approved });
            assert.ok(!approvals.has(action) || execution.approved, '人工确认被绕过了');
            return { value: { id: 'result-1', action }, projectId: project.id };
        },
    } as unknown as AssistantTools;
    const assistant = createWorkbenchAssistant(runtime, tools);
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
        directory, store, calls, prompts, decisions, project, stored,
        assistant, settled,
        async cleanup() { assistant.close(); await settled(); store.close(); await fs.rm(directory, { recursive: true, force: true }); },
    };
}
// ---------------------------------------------------------------------------
test('一轮里返回多个只读调用时全部执行，且顺序与模型给出的顺序一致', async () => {
    const f = await fixture();
    try {
        f.decisions.push(batch([
            { action: 'projects.get', input: { scope: 'all' } },
            { action: 'shots.list', input: {} },
            { action: 'tasks.list', input: {} },
        ]));
        f.decisions.push(answer('已查看资产与镜头。'));
        await f.assistant.handle({ senderId: 'owner', text: '把资产列一下，镜头也看看' });
        await f.settled();
        assert.deepEqual(f.calls.map(call => call.action), ['projects.get', 'shots.list', 'tasks.list']);
        // 只读调用没有被当成需要确认的操作。
        assert.equal(f.stored()?.status, 'idle');
    }
    finally {
        await f.cleanup();
    }
});
test('一批里混入需要审批的工具时被拦下：不执行，并弹确认卡', async () => {
    const f = await fixture();
    try {
        f.decisions.push(batch([
            { action: 'shots.list', input: {} },
            { action: 'assets.adopt', input: { assetId: 'asset-1', revisionId: 'revision-1' } },
        ]));
        const reply = await f.assistant.handle({ senderId: 'owner', text: '看看镜头并采用资产' });
        await f.settled();
        // 需要确认的那一项没有执行。
        assert.equal(f.calls.filter(call => call.action === 'assets.adopt').length, 0);
        // 会话进入待确认状态。
        const pending = f.stored()?.pending;
        assert.ok(pending, '必须真的进入审批闸门');
        assert.equal(pending.action, 'assets.adopt');
        assert.equal(f.stored()?.status, 'review');
        assert.match(reply.text, /请查看当前产物后直接说明是否同意/);
    }
    finally {
        await f.cleanup();
    }
});
test('一批里混入 mutates 工具时整批降级为串行，写操作照常单独过闸门', async () => {
    const f = await fixture();
    try {
        f.decisions.push(batch([
            { action: 'shots.list', input: {} },
            { action: 'scripts.save', input: { text: '新剧本' } },
        ]));
        f.decisions.push(answer('已保存。'));
        await f.assistant.handle({ senderId: 'owner', text: '看看镜头并更新剧本' });
        await f.settled();
        // 两项都执行了，但写操作没有被并行放行：仍然走的是同一套串行闸门。
        assert.deepEqual(f.calls.map(call => call.action), ['shots.list', 'scripts.save']);
        const system = (f.stored()?.history || []).filter(entry => entry.role === 'system').map(entry => entry.text).join('\n');
        assert.match(system, /整批改为逐项串行/);
    }
    finally {
        await f.cleanup();
    }
});
test('一批里某一项参数校验失败时跳过它，其余照常执行，失败原因回报给模型', async () => {
    const f = await fixture();
    try {
        f.decisions.push(batch([
            { action: 'assets.list', input: {} }, // 缺 projectId → 校验失败
            { action: 'shots.list', input: {} },
            { action: 'tasks.list', input: {} },
        ]));
        f.decisions.push(answer('已继续查看其余项。'));
        await f.assistant.handle({ senderId: 'owner', text: '列一下资产、镜头和任务' });
        await f.settled();
        // 失败的那一项没有执行，其余两项照常执行完了。
        assert.deepEqual(f.calls.map(call => call.action), ['shots.list', 'tasks.list']);
        const system = (f.stored()?.history || []).filter(entry => entry.role === 'system').map(entry => entry.text).join('\n');
        assert.match(system, /assets\.list/);
        assert.match(system, /缺少字段 projectId/);
    }
    finally {
        await f.cleanup();
    }
});
test('execution.control 与 approval.respond 永远不在并行批里', () => {
    for (const action of ['execution.control', 'approval.respond', 'execution.plan', 'execution.objective', 'tools.describe']) {
        assert.equal(isParallelAssistantAction(action), false, `${action} 不得并行`);
    }
    // 只读工具可以并行。
    for (const action of ['projects.get', 'assets.list', 'shots.list', 'tasks.list', 'movies.search']) {
        assert.equal(isParallelAssistantAction(action), true, `${action} 应当可以并行`);
    }
    // 契约标记为写操作、需要审批或核心层的工具都不可以并行。
    assert.equal(isParallelAssistantAction('scripts.save', { mutates: true }), false);
    assert.equal(isParallelAssistantAction('assets.adopt', { mutates: true, approval: true }), false);
    assert.equal(isParallelAssistantAction('jobs.list', { core: true }), false);
});
test('单 function_call 的旧行为完全不变：仍然是一条单决策', async () => {
    const f = await fixture();
    try {
        f.decisions.push({ text: JSON.stringify({ kind: 'tool', action: 'shots.list', input: JSON.stringify({}), message: '', attachments: 'none' }) });
        f.decisions.push(answer('已查看镜头。'));
        await f.assistant.handle({ senderId: 'owner', text: '看看镜头' });
        await f.settled();
        assert.deepEqual(f.calls.map(call => call.action), ['shots.list']);
    }
    finally {
        await f.cleanup();
    }
});
test('模型不能用文字凭空造出一批调用：kind=tools 的文本不是合法决策', () => {
    // 面向模型的文本协议里没有 "tools" 这个 kind。
    assert.throws(() => decisionOf(JSON.stringify({ kind: 'tools', calls: [{ action: 'shots.list', input: '{}' }] })));
    // 批次校验本身也要求顶层只有 kind 与 calls 两项。
    assert.throws(() => batchDecisionOf({ kind: 'tools', calls: [{ action: 'shots.list', input: '{}' }], extra: true }));
    assert.throws(() => batchDecisionOf({ kind: 'tools', calls: [] }));
    assert.throws(() => batchDecisionOf({ kind: 'tools', calls: [{ action: 'shots.list' }] }));
    // 合法批次可以通过。
    const parsed = batchDecisionOf({ kind: 'tools', calls: [{ action: 'shots.list', input: '{}' }] });
    assert.equal(parsed.calls.length, 1);
});
test('超过单批上限的调用只执行前若干项，其余留到下一轮', async () => {
    const f = await fixture();
    try {
        const many = Array.from({ length: assistantParallelLimits.batch + 3 }, (_value, index) => ({ action: 'shots.list', input: { index } }));
        f.decisions.push(batch(many));
        f.decisions.push(answer('已查看。'));
        await f.assistant.handle({ senderId: 'owner', text: '把镜头都看看' });
        await f.settled();
        assert.equal(f.calls.length, assistantParallelLimits.batch);
    }
    finally {
        await f.cleanup();
    }
});
