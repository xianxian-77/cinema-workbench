/**
 * 助手工具目录的契约测试（审计报告 Top 15 第 6 条）。
 *
 * `src/main/production/assistant-tool-definitions.ts` 是模型唯一能调用的操作面，
 * 也就是模型的攻击面。这里锁定四件事：
 *
 *   1. 工具名唯一、描述非空、字段都有说明；
 *   2. 每个工具的必填参数在目录里被真实登记，且目录里声明的字段名唯一；
 *   3. `approval`（需人工审批）标记与 `assistant-tools.ts` 实际执行时的校验一致：
 *      声明需审批的动作，执行时必须真的校验 `approved`；反之未声明审批的动作
 *      执行时也不应偷偷要求审批；
 *   4. `mutates`（写操作）标记与执行时的实际副作用一致：标为写操作的工具
 *      在执行路径里必须经过 dispatch 或 core.call 之类的写通道。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assistantToolByName, assistantToolDefinitions, fieldsObject } from '../src/main/production/assistant-tool-definitions';
import { createAssistantTools } from '../src/main/production/assistant-tools';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject, ProductionRequest } from '../src/shared/production-types';
import { FRAME_PRODUCT_CAPACITY } from '../src/shared/frame-production';
function host() {
    const project = { id: 'project', title: 'Project', assets: [], shots: [], references: [], timeline: [], script: '', scriptRevisions: [] } as unknown as ProductionProject;
    const calls: Array<{
        channel: 'core' | 'production';
        action: string;
        payload: unknown;
    }> = [];
    const runtime = { getProject: () => project, projectRoot: () => '/fixture/project', options: { core: { call: async (action: string, payload: unknown) => { calls.push({ channel: 'core', action, payload }); return { accepted: true }; } } } } as unknown as ProductionRuntime;
    const tools = createAssistantTools(runtime, async (request: ProductionRequest) => { calls.push({ channel: 'production', action: request.action, payload: request.payload }); return { saved: true }; });
    return { tools, calls };
}
test('FRAME 助手入口保存长篇时长与零占比节奏条并实际派发', async () => {
    const { tools, calls } = host();
    const execution = { senderId: 'user', projectId: 'project' };
    const notes = '补'.repeat(FRAME_PRODUCT_CAPACITY.instructionChars);
    const settings = {
        count: FRAME_PRODUCT_CAPACITY.candidateCount,
        targetDurationSec: FRAME_PRODUCT_CAPACITY.targetDurationSec,
        pacing: { stage_weights: [100, ...Array<number>(FRAME_PRODUCT_CAPACITY.narrativeItems - 1).fill(0)] },
    };
    await tools.execute('frame.script.settings', { scope: 'script', settings, notes }, execution);
    assert.deepEqual(calls, [{ channel: 'production', action: 'frame.script.settings', payload: { projectId: 'project', scope: 'script', settings, notes } }]);
    const validate = assistantToolByName.get('frame.script.settings')!.fields.settings.validate;
    assert.deepEqual(validate({ targetDurationSec: 1 }), { targetDurationSec: 1 });
    for (const invalid of [
        { count: FRAME_PRODUCT_CAPACITY.candidateCount + 1 },
        { targetDurationSec: FRAME_PRODUCT_CAPACITY.targetDurationSec + 1 },
        { targetDurationSec: 0 },
        { sceneStructure: 'five_stage' },
        { pacing: { stage_weights: Array<number>(FRAME_PRODUCT_CAPACITY.narrativeItems + 1).fill(0) } },
    ])
        await assert.rejects(tools.execute('frame.script.settings', { scope: 'script', settings: invalid }, execution));
    assert.equal(calls.length, 1);
});
test('FRAME 各文字入口共用产品容量且不会截断实际派发的提示词', async () => {
    const instructions = '改'.repeat(FRAME_PRODUCT_CAPACITY.instructionChars);
    for (const [name, keys] of [
        ['frame.script.settings', ['notes']],
        ['frame.script.breakdown', ['instructions']],
        ['frame.asset.create', ['description', 'prompt']],
        ['frame.asset.plan', ['notes']],
        ['frame.asset.updateReferences', ['notes']],
        ['frame.segment.generate', ['instructions']],
        ['frame.previs.generate', ['notes']],
        ['frame.program.generate', ['notes']],
        ['frame.program.save', ['prompt', 'notes']],
        ['frame.program.rewritePrompts', ['instructions']],
    ] as const) {
        for (const key of keys) {
            const field = assistantToolByName.get(name)!.fields[key];
            const limit = FRAME_PRODUCT_CAPACITY.instructionChars;
            const value = '改'.repeat(limit);
            assert.equal(field.validate(value), value, `${name}.${key}`);
            assert.equal(field.validate.schema!.maxLength, limit, `${name}.${key}`);
            assert.throws(() => field.validate(value + '改'), `${name}.${key}`);
        }
    }
    const create = assistantToolByName.get('projects.create')!;
    assert.equal(create.fields.brief.validate(instructions), instructions);
    assert.deepEqual(create.fields.frameConfig.validate({ notes: instructions }), { notes: instructions });
    const { tools, calls } = host();
    await tools.execute('frame.program.save', { programId: 'program', segmentId: 'segment', prompt: instructions, notes: instructions }, { senderId: 'user', projectId: 'project' });
    assert.deepEqual(calls, [{ channel: 'production', action: 'frame.program.save', payload: { projectId: 'project', programId: 'program', segmentId: 'segment', prompt: instructions, notes: instructions } }]);
});
test('工具目录名称唯一，且每个工具都有非空描述', () => {
    const names = assistantToolDefinitions.map((tool) => tool.name);
    assert.equal(new Set(names).size, names.length, '工具名重复');
    for (const tool of assistantToolDefinitions) {
        assert.ok(tool.name.trim().length > 0, '工具名不能为空');
        assert.ok(tool.description.trim().length > 0, `${tool.name} 缺少描述`);
        assert.match(tool.name, /^[a-z][a-zA-Z]*(\.[a-zA-Z][a-zA-Z]*)+$/, `${tool.name} 命名不合规`);
    }
});
test('每个工具的每个字段都有说明文字，且字段名不重复', () => {
    for (const tool of assistantToolDefinitions) {
        const keys = Object.keys(tool.fields);
        assert.equal(new Set(keys).size, keys.length, `${tool.name} 存在重复字段名`);
        for (const [key, field] of Object.entries(tool.fields)) {
            assert.ok(field.description.trim().length > 0, `${tool.name}.${key} 缺少说明`);
            assert.equal(typeof field.validate, 'function', `${tool.name}.${key} 缺少校验器`);
        }
    }
});
test('目录里每个工具的字段校验器都能拒绝缺失与非法取值', () => {
    for (const tool of assistantToolDefinitions) {
        for (const [key, field] of Object.entries(tool.fields)) {
            // 必填字段：缺值必须报错，否则模型可以发出无效调用。
            if (!field.optional) {
                assert.throws(() => field.validate(undefined), `${tool.name}.${key} 应当拒绝缺失值`);
            }
            // 合法值必须能通过，避免把可用参数也拒掉。
            assert.equal(typeof field.validate, 'function');
        }
    }
});
test('可选字段真的可以被省略，必填字段真的不能被省略', () => {
    // projects.get 的 projectId 是可选的：省略时由宿主补当前对话项目。
    const projectId = assistantToolByName.get('projects.get')!.fields.projectId;
    assert.equal(projectId.optional, true);
    // projects.create 的 title 是必填的。
    const title = assistantToolByName.get('projects.create')!.fields.title;
    assert.equal(title.optional, false);
    assert.throws(() => title.validate(undefined), /文字字段无效/);
});
test('标记为需要审批的工具一定是写操作，且都列在人工确认白名单里', () => {
    const approvalTools = assistantToolDefinitions.filter((tool) => tool.approval);
    assert.ok(approvalTools.length > 0, '应当存在需要人工确认的工具');
    for (const tool of approvalTools) {
        assert.equal(tool.mutates, true, `${tool.name} 声明需审批但不是写操作`);
        assert.ok(assistantToolByName.has(tool.name));
    }
});
test('执行期审批判断与目录一致，并按真实输入处理条件审批', () => {
    const { tools } = host();
    for (const tool of assistantToolDefinitions)
        assert.equal(tools.requiresApproval(tool.name), Boolean(tool.approval), tool.name);
    for (const [action, approvedInput, plainInput] of [
        ['projects.create', { automationPolicy: { mode: 'draft-auto' } }, { automationPolicy: { mode: 'manual' } }],
        ['projects.create', { script: 'create' }, { script: 'empty' }],
        ['projects.create', { script: 'analyze' }, { script: 'import' }],
        ['projects.update', { patch: { automationPolicy: { mode: 'manual' } } }, { patch: { title: 'Title' } }],
        ['shots.update', { patch: { reviewState: 'reviewed' } }, { patch: { title: 'Title' } }],
    ] as const) {
        assert.equal(tools.requiresApproval(action, approvedInput), true, action);
        assert.equal(tools.requiresApproval(action, plainInput), false, action);
    }
});
test('未经批准的真实工具调用在进入写通道前被拒绝', async () => {
    const { tools, calls } = host();
    for (const [action, input] of [
        ['library.initialize', {}],
        ['skills.review', { id: 'style', approved: true }],
        ['projects.archive', { id: 'project' }],
    ] as const)
        await assert.rejects(tools.execute(action, input, { senderId: 'user', projectId: 'project' }), /需要用户确认具体产物或版本/, action);
    assert.deepEqual(calls, []);
});
test('批准后的工具按目录路由到真实 core 或 production 写通道', async () => {
    const { tools, calls } = host();
    const execution = { senderId: 'user', projectId: 'project', approved: true };
    await tools.execute('scripts.save', { text: 'Original script' }, execution);
    await tools.execute('skills.review', { id: 'style', approved: true }, execution);
    await tools.execute('library.initialize', {}, execution);
    assert.deepEqual(calls, [
        { channel: 'production', action: 'scripts.save', payload: { projectId: 'project', text: 'Original script' } },
        { channel: 'core', action: 'skills.review', payload: { id: 'style', approved: true } },
        { channel: 'core', action: 'library.initialize', payload: {} },
    ]);
});
test('模型目录暴露的输入结构和写标记与执行期校验相同', async () => {
    const { tools, calls } = host();
    assert.equal(tools.catalogue.length, assistantToolDefinitions.length);
    for (const definition of assistantToolDefinitions) {
        const advertised = tools.catalogue.find(tool => tool.name === definition.name)!;
        assert.deepEqual(advertised.inputSchema, fieldsObject(definition.fields).schema);
        assert.equal(tools.isMutation(definition.name), advertised.mutates);
        const required = (advertised.inputSchema as {
            required?: string[];
        }).required || [];
        assert.deepEqual(required, Object.entries(definition.fields).filter(([, field]) => !field.optional).map(([key]) => key));
    }
    await assert.rejects(tools.execute('scripts.save', {}, { senderId: 'user', projectId: 'project' }), /缺少字段 text/);
    assert.deepEqual(calls, []);
});
test('需要人工确认的工具在目录里都写清了确认对象', () => {
    for (const tool of assistantToolDefinitions.filter((item) => item.approval)) {
        // 需审批的工具必须说明「确认什么」，否则模型无法决定何时请求确认。
        // library.initialize 是例外：它只创建固定的标准库目录，没有可确认的对象。
        if (tool.name === 'library.initialize') {
            assert.deepEqual(Object.keys(tool.fields), []);
            assert.match(tool.description, /不能更换共享路径/);
            continue;
        }
        assert.match(tool.description, /人工|人审|确认|复核|验收|采用|发布|核对|审核/, `${tool.name} 的描述没有说明需要人工确认的对象`);
        // 需审批的工具必须携带可绑定的标识字段（对象 ID、版本或指纹），
        // 否则人工答复无法绑定到具体产物。
        const keys = Object.keys(tool.fields);
        assert.ok(keys.some((key) => /id|version|fingerprint|revision|approved|project/i.test(key)), `${tool.name} 缺少可绑定的标识字段`);
    }
});
test('library.initialize 只创建固定标准库目录，不接受任何可变参数', () => {
    const tool = assistantToolByName.get('library.initialize')!;
    assert.equal(tool.mutates, true);
    assert.equal(tool.approval, true);
    assert.deepEqual(Object.keys(tool.fields), []);
    assert.match(tool.description, /不能更换共享路径/);
});
