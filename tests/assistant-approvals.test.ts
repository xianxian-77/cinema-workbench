import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAssistantApprovals } from '../src/main/production/assistant-approvals';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { AssistantTools, Session, ToolCall } from '../src/main/production/assistant-types';
import type { ProductionProject } from '../src/shared/production-types';
async function fixture() {
    const project = { id: 'project-1', title: '厨房', script: '', assets: [], shots: [], references: [] } as unknown as ProductionProject;
    const session = { id: 'session-1', senderId: 'owner', projectId: project.id, epoch: 1, humanTurn: 1, status: 'review', requestState: { revision: 3, requiresChecklist: false, receipts: [] }, history: [], waits: [], uncertain: [] } as unknown as Session;
    const calls: Array<{
        call: ToolCall;
        approved?: boolean;
    }> = [];
    let version = 'current';
    let snapshot = { version: '1.0.0', contentHash: 'hash-1' };
    const runtime = { getProject: () => project, options: { core: { call: async () => ({ skill: { quality: { human: 'approved' } } }) } } } as unknown as ProductionRuntime;
    const tools = { approvalVersion: async () => version, catalogue: [], execute: async () => ({ value: snapshot }) } as unknown as AssistantTools;
    const approvals = createAssistantApprovals({ runtime, tools, get: () => session, current: (_sender, epoch) => epoch === session.epoch ? session : undefined,
        save: value => value, history: (value, role, text) => { value.history.push({ role, text }); },
        reply: (value, text) => { value.lastReply = { text }; return value.lastReply; }, flush: async () => { },
        invoke: async (_value, call, approved) => { calls.push({ call, approved }); return { value: { saved: true } }; }, rememberPresentation: async () => { },
    });
    session.pending = await approvals.prompt(session, { action: 'projects.archive', input: { id: project.id } }, '归档当前项目');
    const response = () => ({ approvalId: session.pending!.approvalId, version: session.pending!.version, fingerprint: session.pending!.fingerprint, requestRevision: session.pending!.requestRevision, decision: 'approve' });
    const humanReply = () => { session.epoch++; session.humanTurn = (session.humanTurn || 0) + 1; };
    return { session, calls, approvals, response, humanReply, setVersion: (value: string) => { version = value; }, setSnapshot: (value: typeof snapshot) => { snapshot = value; } };
}
test('同一人类回合创建的审批不能由模型自行批准，后台恢复也不能伪造用户答复', async () => {
    const f = await fixture();
    await assert.rejects(f.approvals.respond(f.session, f.response()), /新的?用户答复|新用户答复/);
    f.session.epoch++;
    await assert.rejects(f.approvals.respond(f.session, f.response()), /新用户答复/);
    assert.equal(f.calls.length, 0);
    f.humanReply();
    await f.approvals.respond(f.session, f.response());
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].approved, true);
    assert.equal(f.session.pending, undefined);
});
test('审批必须同时匹配项目、要求版本、操作指纹和随机审批标识', async () => {
    for (const key of ['approvalId', 'version', 'fingerprint', 'requestRevision'] as const) {
        const f = await fixture();
        f.humanReply();
        await assert.rejects(f.approvals.respond(f.session, { ...f.response(), [key]: key === 'requestRevision' ? 9 : 'forged' }), /不匹配/);
        assert.equal(f.calls.length, 0);
    }
    const f = await fixture();
    f.humanReply();
    f.session.requestState!.revision++;
    await assert.rejects(f.approvals.respond(f.session, f.response()), /已变化/);
    assert.equal(f.calls.length, 0);
});
test('产物变化后展示新审批，当前答复不能接着批准新版本', async () => {
    const f = await fixture();
    f.humanReply();
    f.setVersion('changed');
    const first = f.session.pending!.approvalId;
    const reply = await f.approvals.respond(f.session, f.response());
    assert.match(reply!.text, /产物已变化/);
    assert.notEqual(f.session.pending!.approvalId, first);
    assert.equal(f.calls.length, 0);
    await assert.rejects(f.approvals.respond(f.session, f.response()), /新用户答复/);
});
test('拒绝不会执行审批操作，继续只控制后续执行状态', async () => {
    const f = await fixture();
    f.humanReply();
    await f.approvals.respond(f.session, { ...f.response(), decision: 'reject', continue: true });
    assert.equal(f.calls.length, 0);
    assert.equal(f.session.status, 'running');
    assert.equal(f.session.pending, undefined);
});
test('语义拒绝不执行或应用当前操作，不依赖固定拒绝措辞', async () => {
    for (const text of ['不确认', '不同意', '取消']) {
        const f = await fixture();
        f.humanReply();
        f.session.input = { senderId: 'owner', text };
        await f.approvals.respond(f.session, { ...f.response(), decision: 'reject', evidence: text, apply: true });
        assert.equal(f.calls.length, 0, text);
        assert.equal(f.session.pending, undefined);
        assert.match(f.session.lastReply!.text, /已取消/);
    }
});
test('旧审批不能越过尚未核对的较早用户制作要求', async () => {
    const f = await fixture();
    f.humanReply();
    f.session.pendingRequests = [
        { id: 'film', humanTurn: 1, input: { text: '参考影片完成写实巨物风格研究' } },
        { id: 'approval', humanTurn: f.session.humanTurn!, input: { text: '同意' } },
    ];
    await assert.rejects(f.approvals.respond(f.session, f.response()), /更早的用户要求尚未核对/);
    assert.equal(f.calls.length, 0);
    assert.ok(f.session.pending);
    assert.equal(f.session.pendingRequests[0].input.text, '参考影片完成写实巨物风格研究');
    f.session.pendingRequests = [f.session.pendingRequests[1]];
    await f.approvals.respond(f.session, f.response());
    assert.equal(f.calls.length, 1);
});
test('历史审批在启动时失效并中断等待，不自动生成或执行新任务', async () => {
    const f = await fixture();
    delete f.session.pending!.approvalId;
    f.approvals.prepare(f.session, true);
    assert.equal(f.session.status, 'interrupted');
    assert.equal(f.session.pending, undefined);
    assert.match(f.session.lastReply!.text, /旧待确认已失效/);
    assert.equal(f.calls.length, 0);
});
test('工作台复核的新技能版本不会同步为旧待审批版本已经通过', async () => {
    const f = await fixture();
    f.session.pending = await f.approvals.prompt(f.session, { action: 'skills.review', input: { id: 'skill-1', approved: true } }, '复核当前技能');
    f.setSnapshot({ version: '1.0.1', contentHash: 'hash-2' });
    assert.equal(await f.approvals.reconcile(f.session, false), false);
    assert.ok(f.session.pending);
    f.setSnapshot({ version: '1.0.0', contentHash: 'hash-1' });
    assert.equal(await f.approvals.reconcile(f.session, false), true);
    assert.equal(f.session.pending, undefined);
});
