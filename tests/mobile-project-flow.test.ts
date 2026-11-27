import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Store } from '../src/main/core/store';
import { createAssistantTools } from '../src/main/production/assistant-tools';
import { handleReferenceAction } from '../src/main/production/handlers/reference';
import { handleProjectAction } from './fixtures/project-action';
import { journeyStage, stageScopedToolIndex, stageToolNames } from '../src/main/production/assistant-stage-tools';
import { pendingRequestGuard, pendingRequestGuardIssue } from '../src/main/production/assistant-pending-requests';
import { applySessionObjective, ensureExecutionObjective } from '../src/main/production/assistant-objective';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import type { Session } from '../src/main/production/assistant-types';
/**
 * 五项改动的回归测试：
 * 1. 助手建项目与桌面建项目共用同一条流水线（剧本正文 + 自动草稿启动）。
 * 2. 连续多条用户消息不再死锁，且提示可执行。
 * 3. 工具索引按制作阶段裁剪，能力本身不被删。
 * 4. references.update / references.confirm 返回明确的结构化状态。
 * 5. save() 不再改写 execution；目标只有一个写入口。
 */
async function projectFixture() {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "studio-project-init-")));
    const root = path.join(directory, "projects");
    await fs.mkdir(root, { recursive: true });
    const store = new Store(path.join(directory, "store"));
    let counter = 0;
    const projects = new Map<string, ProductionProject>();
    const runtime = {
        store,
        root,
        uid: () => `project-${++counter}`,
        timestamp: () => new Date().toISOString(),
        getProject: (id: unknown) => {
            const project = projects.get(String(id));
            if (!project)
                throw new Error(`missing project ${String(id)}`);
            return project;
        },
        projectRoot: (id: unknown) => path.join(root, String(id)),
        saveProject: (project: ProductionProject) => {
            const next = { ...project, updatedAt: new Date().toISOString() };
            projects.set(next.id, next);
            store.put('project', next.id, next);
            return next;
        },
        resetStages: () => { },
        busyProjects: new Set<string>(),
        active: new Map<string, AbortController>(),
        isClosed: () => false,
        closeStoreWhenIdle: () => { },
        settings: { image: { size: "1024x1024" } },
        options: {
            dataDir: directory,
            core: {
                call: async () => ({}),
                runProduction: async () => ({ text: JSON.stringify({ script: '真实剧本正文', assets: [], shots: [] }) }),
            },
        },
    } as unknown as ProductionRuntime;
    return { directory, root, runtime, projects, store, cleanup: async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
test('助手建项目与桌面建项目共用同一条流水线：剧本正文就位，自动草稿按策略启动', async () => {
    const f = await projectFixture();
    try {
        const dispatched: Array<{
            action: string;
            payload?: Record<string, unknown>;
        }> = [];
        const tools = createAssistantTools(f.runtime, async (request) => {
            dispatched.push(request);
            if (request.action === 'projects.create') {
                return await handleProjectAction('projects.create', request.payload || {}, f.runtime);
            }
            return {};
        });
        const created = await tools.execute('projects.create', {
            title: '手机建的项目',
            brief: '厨房喜剧',
            script: 'create',
            automationPolicy: { mode: 'draft-auto', maxSubmissions: 3, maxRetries: 1 },
        }, { senderId: 'owner', approved: true }) as {
            value: {
                id: string;
                script: string;
                creation: {
                    scriptPrepared: boolean;
                    scriptIssue?: string;
                };
            };
        };
        assert.equal(created.value.creation.scriptPrepared, true);
        assert.equal(created.value.creation.scriptIssue, undefined);
        assert.equal(created.value.script, '真实剧本正文');
        assert.ok(dispatched.some(request => request.action === 'automation.start'), '自动草稿策略必须在同一轮里启动流水线');
    }
    finally {
        await f.cleanup();
    }
});
test('助手建项目时导入剧本只接受本次附件，并要求先确认真实模型调用', async () => {
    const f = await projectFixture();
    try {
        const attachment = path.join(f.directory, 'script.txt');
        await fs.writeFile(attachment, '第一场：厨房。');
        const tools = createAssistantTools(f.runtime, async (request) => {
            if (request.action === 'projects.create')
                return await handleProjectAction('projects.create', request.payload || {}, f.runtime);
            return {};
        });
        await assert.rejects(tools.execute('projects.create', { title: '导入项目', script: 'import', sourcePath: '/etc/passwd' }, { senderId: 'owner' }), /不能读取任意/);
        assert.equal(tools.requiresApproval('projects.create', { title: 'x', script: 'create' }), true, '创作剧本会产生真实模型调用，必须先确认');
        assert.equal(tools.requiresApproval('projects.create', { title: 'x', script: 'import' }), false, '导入附件不会调用模型');
    }
    finally {
        await f.cleanup();
    }
});
test('连续多条用户消息不再死锁：提示可执行，选定消息后立即放行', () => {
    const session = {
        pendingRequests: [
            { id: 'first', humanTurn: 2, input: { text: '研究影片' } },
            { id: 'second', humanTurn: 3, input: { text: '再改结尾' } },
        ],
        humanTurn: 3,
    } as unknown as Session;
    const issue = pendingRequestGuardIssue(session, 'mutation');
    assert.ok(issue, '未选定消息时必须拦下修改');
    assert.match(issue, /execution\.plan/, '提示必须说明下一步该调用什么');
    assert.match(issue, /first、second/, '提示必须列出可选的消息标识');
    const selected = { ...session, candidateRequestIds: ['first', 'second'] } as unknown as Session;
    assert.equal(pendingRequestGuardIssue(selected, 'mutation'), undefined, '选定消息后必须放行，否则就是死胡同');
    const planned = pendingRequestGuardIssue(session, 'plan', { selectionProvided: true });
    assert.equal(planned, undefined, '已经显式选择消息时不再重复拦截');
    const approval = pendingRequestGuardIssue({ ...session, humanTurn: 4 } as unknown as Session, 'approval');
    assert.ok(approval && /更早的用户要求/.test(approval));
    const guard = pendingRequestGuard(session, 'completion');
    assert.match(guard.issue || '', /未核对/);
});
test('工具索引按制作阶段裁剪，但一个工具都不被删除', () => {
    const names = ['projects.create', 'references.add', 'training.start', 'assets.produce', 'automation.accept', 'projects.get', 'skills.write'];
    const tools = names.map(name => ({ name }));
    for (const stage of ['setup', 'reference', 'training', 'production', 'review'] as const) {
        const scoped = stageScopedToolIndex(tools, stage);
        assert.ok(scoped.scoped.length < scoped.total, `${stage} 阶段应当比完整目录少`);
        assert.equal(scoped.scoped.length + scoped.omitted, scoped.total);
        // 阶段清单里的每个工具都必须出现在索引里（目录里存在的那些）。
        for (const name of stageToolNames(stage)) {
            if (tools.some(tool => tool.name === name))
                assert.ok(scoped.scoped.some(tool => tool.name === name), name);
        }
        // 索引是完整目录的子集：没有任何工具被删除。
        for (const tool of scoped.scoped)
            assert.ok(tools.some(item => item.name === tool.name));
    }
    assert.ok(stageToolNames('setup').includes('projects.create'));
    assert.ok(stageToolNames('reference').includes('references.add'));
    assert.ok(stageToolNames('training').includes('training.start'));
    assert.ok(stageToolNames('production').includes('assets.produce'));
    assert.ok(stageToolNames('review').includes('automation.accept'));
});
test('制作阶段只依据真实项目状态判定，不依赖模型自述', () => {
    const base = { id: 'p', title: '短片', brief: '', styleGoal: '', aspectRatio: '16:9' as const, script: '', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: 0.2, createdAt: 'now', updatedAt: 'now' };
    assert.equal(journeyStage({}, undefined), 'setup');
    assert.equal(journeyStage({}, { ...base }), 'setup');
    assert.equal(journeyStage({}, { ...base, script: '剧本', references: [{ id: 'r', name: 'n', kind: 'url' as const, value: 'https://e.test', startSeconds: 0, confirmed: false, frameIds: [] }] }), 'reference');
    assert.equal(journeyStage({}, { ...base, script: '剧本', skillId: 's1' }), 'production');
    assert.equal(journeyStage({ pending: {} }, { ...base, script: '剧本', skillId: 's1' }), 'review');
    const frameProject = { ...base, frame: { version: 1 as const, programs: [] } };
    assert.equal(journeyStage({}, frameProject), 'production', 'FRAME 项目没有剧本时也应保留完整制作工具');
    assert.equal(journeyStage({ pending: {} }, frameProject), 'production', 'FRAME 有待确认对象时仍应允许 Codex 修正受影响内容');
    assert.ok(!stageToolNames('production').some(name => name.startsWith('frame.storyboard.')));
});
test('references.update 与 references.confirm 返回明确状态，修改后必须重新人工确认', async () => {
    const f = await projectFixture();
    try {
        const project = await handleProjectAction('projects.create', { title: '参考项目' }, f.runtime) as ProductionProject;
        const added = await handleReferenceAction('references.add', {
            projectId: project.id, kind: 'url', value: 'https://example.test/movie.mp4', name: '对标', startSeconds: 0, endSeconds: 10,
        }, f.runtime) as ProductionProject & {
            confirmed?: boolean;
            requiresReview?: boolean;
            status?: string;
        };
        assert.equal(added.confirmed, false);
        assert.equal(added.requiresReview, true);
        assert.equal(added.status, 'pending-review');
        const referenceId = added.references[0].id;
        const confirmed = await handleReferenceAction('references.confirm', {
            projectId: project.id, referenceId, confirmed: true,
        }, f.runtime) as ProductionProject & {
            confirmed?: boolean;
            requiresReview?: boolean;
        };
        assert.equal(confirmed.confirmed, true);
        assert.equal(confirmed.requiresReview, false);
        assert.equal(confirmed.references[0].confirmed, true);
        const updated = await handleReferenceAction('references.update', {
            projectId: project.id, referenceId, patch: { name: '新名称' },
        }, f.runtime) as ProductionProject & {
            confirmed?: boolean;
            requiresReview?: boolean;
            message?: string;
        };
        assert.equal(updated.references[0].confirmed, false, '修改后不能保留已确认状态');
        assert.equal(updated.confirmed, false);
        assert.equal(updated.requiresReview, true);
        assert.match(updated.message || '', /重新人工确认/);
    }
    finally {
        await f.cleanup();
    }
});
test('目标只有一个写入口：保存不再改写执行目标，revision 只在显式写入时变化', () => {
    const session = {
        goal: '旧目标',
        execution: { objective: '旧目标', revision: 3, needsReplan: false, steps: [{ title: 'a', status: 'completed' }], operations: [{ action: 'assets.generate', at: 'now' }] },
        requestState: { revision: 3, requiresChecklist: false, receipts: [] },
    } as unknown as Session;
    const updated = applySessionObjective(session, { objective: '新目标', keepExecutionObjective: true });
    assert.equal(session.goal, '新目标');
    assert.equal(session.execution!.objective, '旧目标', '已提交本轮要求时执行目标保持不变');
    assert.equal(updated!.revision, 3, '本轮要求已提交时 revision 不自增');
    assert.equal(session.execution!.needsReplan, true, '目标改写后计划必须标记为需要重排');
    const fresh = { goal: '只写目标' } as unknown as Session;
    assert.equal(ensureExecutionObjective(fresh), true);
    assert.equal(fresh.execution!.revision, 1);
    assert.equal(ensureExecutionObjective(fresh), false, '补齐只发生一次');
});
