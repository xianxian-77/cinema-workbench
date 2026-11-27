import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAssistantApprovals, approvalConfirmCode, approvalVersionLabel } from '../src/main/production/assistant-approvals';
import { buildAssistantPrompt, buildRecoveryPrompt } from '../src/main/production/assistant-prompt';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { AssistantTools, Session, ToolCall } from '../src/main/production/assistant-types';
import type { ProductionProject } from '../src/shared/production-types';
/**
 * 「在途确认与修改」的手机端路径。
 *
 * 手机用户只有微信消息这一条通道，所以这一段流程有三个硬要求：
 *
 *  1. **仅凭微信消息就能确定被确认的对象**。
 *     用户看不到 approvalId / fingerprint / version 这些机器标识，
 *     确认卡必须给出人能读懂的「是哪一版」和「怎么指认这张卡」。
 *
 *  2. **模型拿到的是完整凭据**。
 *     凭据原先只出现在一段会被压缩的摘要 JSON 里，
 *     上下文一紧就被截断，模型只能靠猜，然后报「版本不匹配」。
 *
 *  3. **新的修改要求不能被误当成对旧确认卡的答复**。
 *     误放行等于绕过人工确认，这是本段流程最不能出的错。
 *
 * 这三条都只收紧、不放松：审批放行条件（approvalId / fingerprint /
 * version / requestRevision / humanTurn）一个字都没有改。
 */
async function fixture() {
    const project = { id: 'project-1', title: '厨房', script: '', references: [],
        assets: [{ id: 'asset-1', kind: 'character', name: '红虫', description: '', prompt: '',
                revisions: [{ id: 'rev-1', number: 1, imagePath: 'red.png', prompt: '', changeRequest: '', createdAt: '' }] }] } as unknown as ProductionProject;
    const session = { id: 'session-1', senderId: 'owner', projectId: project.id, epoch: 1, humanTurn: 1, status: 'review',
        requestState: { revision: 3, requiresChecklist: false, receipts: [] }, history: [], waits: [], uncertain: [],
        input: { text: '确认', senderId: 'owner' } } as unknown as Session;
    const calls: Array<{
        call: ToolCall;
        approved?: boolean;
    }> = [];
    let version = 'current';
    let snapshot = { version: '1.0.0', contentHash: 'hash-1' };
    const runtime = { getProject: () => project, resolveAsset: async () => ({ filename: '/tmp/red.png' }),
        options: { core: { call: async () => ({ skill: { quality: { human: 'approved' } } }) } } } as unknown as ProductionRuntime;
    const tools = { approvalVersion: async () => version, catalogue: [], execute: async () => ({ value: snapshot }) } as unknown as AssistantTools;
    const approvals = createAssistantApprovals({ runtime, tools, get: () => session, current: (_sender, epoch) => epoch === session.epoch ? session : undefined,
        save: value => value, history: (value, role, text) => { value.history.push({ role, text }); },
        reply: (value, text) => { value.lastReply = { text }; return value.lastReply; }, flush: async () => { },
        invoke: async (_value, call, approved) => { calls.push({ call, approved }); return { value: { saved: true } }; }, rememberPresentation: async () => { },
    });
    session.pending = await approvals.prompt(session, { action: 'assets.adopt', input: { projectId: project.id, assetId: 'asset-1', revisionId: 'rev-1' } }, '请确认这版资产');
    const response = () => ({ approvalId: session.pending!.approvalId, version: session.pending!.version, fingerprint: session.pending!.fingerprint, requestRevision: session.pending!.requestRevision, decision: 'approve' });
    const humanReply = (text = '确认') => { session.epoch++; session.humanTurn = (session.humanTurn || 0) + 1; session.input = { text, senderId: 'owner' }; };
    return { session, calls, approvals, response, humanReply, setVersion: (value: string) => { version = value; }, setSnapshot: (value: typeof snapshot) => { snapshot = value; } };
}
test('确认卡在微信消息里就能读懂是哪一版，并给出人能复述的确认码', async () => {
    const f = await fixture();
    const card = f.session.pending!;
    // 第一行就是「这是什么确认」，不是工具名或内部标识。
    assert.match(card.message, /【待确认】采用资产版本/);
    // 机器标识不进微信消息：它们是校验用的，不是给人看的。
    assert.ok(!card.message.includes(card.approvalId!), '审批标识不应出现在微信正文里');
    assert.ok(!card.message.includes(card.fingerprint!), '指纹不应出现在微信正文里');
    // 人可读的确认码必须在，并且能被复述。
    assert.ok(card.confirmCode && /^[0-9A-F]{8}$/.test(card.confirmCode), '确认码必须是可复述的短标识');
    assert.ok(card.message.includes(card.confirmCode!), '确认码必须出现在确认卡正文里');
    // 哈希类版本号要变成人能读的短标识，而不是一整串哈希。
    assert.match(card.message, /内容标识：[0-9A-F]{1,8}\n/);
    // 语义化版本号原样保留。
    assert.deepEqual(approvalVersionLabel('v1.2.3'), { label: 'v1.2.3', kind: '版本号' });
    assert.deepEqual(approvalVersionLabel('2.5'), { label: 'v2.5', kind: '版本号' });
});
test('同一个确认码对同一张卡稳定，换一张卡就换码', async () => {
    const f = await fixture();
    const first = f.session.pending!.confirmCode!;
    assert.equal(approvalConfirmCode(f.session.pending!.approvalId!), first);
    assert.notEqual(approvalConfirmCode('another-approval-id'), first);
});
test('待确认对象被唯一确定：提示里逐字给出四份凭据，且不被压缩截断', async () => {
    const f = await fixture();
    const pending = f.session.pending!;
    const session = { goal: '完成厨房短片', projectId: 'project-1', humanTurn: 4, pending, history: [], dirtyProjects: [], dirtySkills: [], dirtyTrials: [], auditedErrors: [], images: [], uncertain: [] } as never;
    // 用一个**很大**的历史与项目上下文制造预算紧张：
    // 凭据所在的块如果还在被压缩的摘要里，这时就会被截断。
    const context = { project: { id: 'project-1', title: '厨房', script: '长剧本'.repeat(4000), assets: Array.from({ length: 60 }, (_v, i) => ({ id: `asset-${i}`, kind: 'character', name: `角色${i}`, description: '描述'.repeat(200), revisions: [] })), shots: [] } };
    for (const prompt of [buildAssistantPrompt(session, context, []), buildRecoveryPrompt(session, context, [])]) {
        // 四份凭据逐字出现，模型可以直接复制。
        assert.ok(prompt.includes(`approvalId=${pending.approvalId}`), '提示必须逐字给出 approvalId');
        assert.ok(prompt.includes(`fingerprint=${pending.fingerprint}`), '提示必须逐字给出 fingerprint');
        assert.ok(prompt.includes(`version=${pending.version}`), '提示必须逐字给出 version');
        assert.ok(prompt.includes(`requestRevision=${pending.requestRevision}`), '提示必须逐字给出 requestRevision');
        // 确认码也告诉模型，用户引用它时指的就是这张卡。
        assert.ok(prompt.includes(pending.confirmCode!), '提示必须给出确认码');
    }
});
test('待确认与新修改要求并存时，新要求不被误当作对旧审批的答复', async () => {
    const f = await fixture();
    // 用户在手机上发的是一条新的修改要求，不是「确认」。
    f.humanReply('把第 3 个镜头改成雨夜');
    const card = f.session.pending!;
    await f.approvals.respond(f.session, { ...f.response(), decision: 'revise', evidence: '改成雨夜' });
    assert.equal(f.session.status, 'running');
    // 最关键：一次都不能执行。
    assert.equal(f.calls.length, 0, '新要求绝不能放行旧审批');
    // 旧卡没有被撤掉：用户改完之后还要拿新一版来确认。
    assert.ok(f.session.pending, '新要求不应撤掉待确认卡');
    assert.equal(f.session.pending!.approvalId, card.approvalId);
    // 而且旧卡的凭据仍然只能用「确认」这类明确答复来放行。
    f.humanReply('确认');
    await f.approvals.respond(f.session, f.response());
    assert.equal(f.calls.length, 1);
});
test('明确引用确认码的答复放行的是当前这张卡', async () => {
    const f = await fixture();
    const code = f.session.pending!.confirmCode!;
    f.humanReply(`确认 ${code}`);
    await f.approvals.respond(f.session, f.response());
    assert.equal(f.calls.length, 1, '引用确认码的明确答复应当放行当前卡');
});
test('审批对象过期时用户收到明确的作废说明，并换成指向当前产物的新卡', async () => {
    const f = await fixture();
    const old = f.session.pending!;
    // 展示之后产物变了。
    f.setVersion('changed-version');
    const handled = await f.approvals.reconcile(f.session, true);
    assert.equal(handled, true, '过期必须被主动处理');
    // 用户收到的是「作废 + 原因 + 新卡」，不是静默丢弃。
    const text = f.session.lastReply!.text;
    assert.match(text, /【已作废】/);
    assert.match(text, /确认卡展示之后产物发生了变化/);
    assert.match(text, /那次确认没有执行/);
    // 旧卡的凭据彻底失效，换成一张新卡。
    const replacement = f.session.pending!;
    assert.notEqual(replacement.approvalId, old.approvalId, '作废后必须换新卡');
    assert.notEqual(replacement.confirmCode, old.confirmCode);
    assert.equal(replacement.version, 'changed-version', '新卡必须绑定当前产物版本');
    assert.equal(f.calls.length, 0, '作废不能执行任何操作');
    // 旧卡凭据再也放行不了任何东西。
    await assert.rejects(f.approvals.respond(f.session, { approvalId: old.approvalId, version: old.version, fingerprint: old.fingerprint, requestRevision: old.requestRevision, decision: 'approve' }), /不匹配|尚未展示/);
    assert.equal(f.calls.length, 0);
});
test('过期作废后用户重新确认的是新卡，且必须重新表态', async () => {
    const f = await fixture();
    f.setVersion('changed-version');
    await f.approvals.reconcile(f.session, true);
    const replacement = f.session.pending!;
    // 用户在新卡展示之前的那句「确认」不能拿来批准新卡。
    await assert.rejects(f.approvals.respond(f.session, { approvalId: replacement.approvalId, version: replacement.version, fingerprint: replacement.fingerprint, requestRevision: replacement.requestRevision, decision: 'approve' }), /新用户答复/);
    assert.equal(f.calls.length, 0);
    // 用户在新卡之后重新表态，才放行。
    f.humanReply('确认');
    await f.approvals.respond(f.session, { approvalId: replacement.approvalId, version: replacement.version, fingerprint: replacement.fingerprint, requestRevision: replacement.requestRevision, decision: 'approve' });
    assert.equal(f.calls.length, 1);
});
test('审批校验一个字都没有放松：四份凭据仍必须逐字匹配', async () => {
    for (const key of ['approvalId', 'version', 'fingerprint', 'requestRevision'] as const) {
        const f = await fixture();
        f.humanReply('确认');
        await assert.rejects(f.approvals.respond(f.session, { ...f.response(), [key]: key === 'requestRevision' ? 999 : 'forged' }), /不匹配/);
        assert.equal(f.calls.length, 0, `${key} 必须仍然被严格校验`);
    }
    // 确认码不能替代任何一份凭据：它不参与校验。
    const f = await fixture();
    f.humanReply('确认');
    await assert.rejects(f.approvals.respond(f.session, { ...f.response(), approvalId: f.session.pending!.confirmCode }), /不匹配/);
    assert.equal(f.calls.length, 0, '确认码不得成为可用的审批标识');
});
test('semantic approval instructions distinguish approve-with-follow-up, revision and continuation', async () => {
    const f = await fixture();
    const prompt = buildAssistantPrompt({ ...f.session, dirtyProjects: [], dirtySkills: [], dirtyTrials: [], auditedErrors: [], images: [] } as never, { project: f.session.projectId }, []);
    assert.match(prompt, /先修改当前对象时用 revise/);
    assert.match(prompt, /followUp=true/);
    assert.match(prompt, /继续本身不代表批准/);
});
test('重启后绑定仍有效的待确认卡继续有效，并明确告知用户它还在等回复', async () => {
    const f = await fixture();
    const card = f.session.pending!;
    // 模拟重启：会话从存储里恢复，待确认卡还在。
    f.approvals.prepare(f.session, true);
    // 卡片没有被静默丢弃。
    assert.ok(f.session.pending, '绑定有效的待确认卡不能在重启后被丢掉');
    assert.equal(f.session.pending!.approvalId, card.approvalId);
    // 用户被明确告知「它还在等你回复」。
    const text = f.session.lastReply!.text;
    assert.match(text, /仍在等待确认/);
    assert.match(text, new RegExp(card.confirmCode!));
    assert.match(text, /没有被执行，也没有被作废/);
    // 而且他回一句「确认」仍然能放行这张卡。
    f.humanReply('确认');
    await f.approvals.respond(f.session, f.response());
    assert.equal(f.calls.length, 1, '重启后仍然有效的卡必须还能被确认');
});
test('采用全部资产时，卡面列出每个资产将被采用的具体版本序号', async () => {
    const f = await fixture();
    // 换一张「采用全部」动作的卡，走真实的产品路径。
    const card = await f.approvals.prompt(f.session, { action: 'assets.adoptAll', input: { projectId: 'project-1' } }, '请确认采用全部资产版本');
    // 卡面必须点名每个资产的版本序号，用户才知道确认的是哪几版。
    assert.match(card.message, /红虫 · 第 1 版/);
    assert.match(card.message, /共 1 项资产/);
});
test('重启时绑定已失效的待确认卡被作废，并说明原因', async () => {
    const f = await fixture();
    // 绑定失效：要求版本已经变了。
    f.session.requestState!.revision = 99;
    f.approvals.prepare(f.session, true);
    assert.equal(f.session.pending, undefined);
    assert.equal(f.session.status, 'interrupted');
    assert.match(f.session.lastReply!.text, /旧待确认已失效/);
    assert.equal(f.calls.length, 0, '失效的卡不得在重启后被执行');
});
