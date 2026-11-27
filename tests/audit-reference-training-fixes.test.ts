import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Store } from '../src/main/core/store';
import { createAssistantTools } from '../src/main/production/assistant-tools';
import { handleProjectAction } from './fixtures/project-action';
import { handleReferenceAction } from '../src/main/production/handlers/reference';
import { assistantToolByName } from '../src/main/production/assistant-tool-definitions';
import { stageState } from '../src/main/production/assistant-stage-state';
import { blockerMessage, desktopBlockerIn, desktopBlockerOf } from '../src/main/production/assistant-blockers';
import { assistantIntentMenu, detectAssistantStop } from '../src/shared/assistant-intent';
import { buildAssistantPrompt } from '../src/main/production/assistant-prompt';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import type { Session } from '../src/main/production/assistant-types';
/**
 * 审计发现 A–E 的回归测试。
 *
 * A：skills.bind 必须有审批闸门，且未确认时不得真的应用。
 * B：人工复核被作废时必须显式可见（Skill 侧与参考分析卡侧）。
 * C：参考/训练顺序必须能以机器可读状态读出「现在允许做什么」。
 * D：三个桌面专属阻塞必须用中文说清楚缺什么、去桌面做什么。
 * E：助手不得要求用户输入固定短语，自然语言意图也要能到达同一动作。
 */
async function projectFixture() {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "studio-audit-fixes-")));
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
        resolveAsset: async (_id: unknown, filePath: string) => ({ filename: path.join(root, filePath) }),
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
                call: async (action: string, payload: Record<string, unknown>) => {
                    if (action === 'skills.get')
                        return { skill: { id: payload.id, version: 'v1', quality: { human: 'approved' }, root: path.join(directory, 'skill') } };
                    return {};
                },
                runProduction: async () => ({ text: JSON.stringify({ script: '剧本', assets: [], shots: [] }) }),
            },
        },
    } as unknown as ProductionRuntime;
    return { directory, root, runtime, projects, store, cleanup: async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
// ---------------------------------------------------------------- Finding A
test('A：skills.bind 声明为需要用户确认，且未确认时不会真的把 Skill 应用到项目', async () => {
    const definition = assistantToolByName.get('skills.bind');
    assert.ok(definition, '缺少 skills.bind 工具定义');
    assert.equal(definition.approval, true, '应用 Skill 是不可逆替换动作，必须有审批闸门');
    assert.equal(definition.mutates, true);
    const f = await projectFixture();
    try {
        const applied: string[] = [];
        const tools = createAssistantTools(f.runtime, async (request) => {
            applied.push(request.action);
            if (request.action === 'projects.create')
                return await handleProjectAction('projects.create', request.payload || {}, f.runtime);
            return {};
        });
        const project = await handleProjectAction('projects.create', { title: '应用项目' }, f.runtime) as ProductionProject;
        assert.equal(tools.requiresApproval('skills.bind', { projectId: project.id, skillId: 'skill-1' }), true);
        // 没有用户确认时，闸门必须拦下，应用不会发生。
        await assert.rejects(tools.execute('skills.bind', { projectId: project.id, skillId: 'skill-1' }, { senderId: 'owner' }), /需要用户确认/);
        assert.equal(applied.includes('skills.bind'), false, '未确认时不得提交应用动作');
        assert.equal(f.runtime.getProject(project.id).skillId, undefined, '未确认时项目风格不得被替换');
    }
    finally {
        await f.cleanup();
    }
});
// ---------------------------------------------------------------- Finding B
test('B：重新验证 Skill 会显式说明人工复核已被作废（助手工具返回值）', async () => {
    const f = await projectFixture();
    try {
        const record: {
            id: string;
            title: string;
            slug: string;
            version: string;
            template: 'film';
            description: string;
            root: string;
            createdAt: string;
            updatedAt: string;
            quality: {
                structure: 'passed';
                behavior: 'passed';
                coverage: 'partial';
                human: 'approved' | 'pending';
            };
            reviewInvalidated?: {
                previousHuman: 'approved';
                action: string;
                reason: string;
                requiresReview: true;
            };
        } = {
            id: 'skill-1', title: '风格', slug: 'style', version: 'v1', template: 'film',
            description: '', root: path.join(f.directory, 'skill'), createdAt: 'now', updatedAt: 'now',
            quality: { structure: 'passed', behavior: 'passed', coverage: 'partial', human: 'approved' },
        };
        const core = f.runtime.options.core as {
            call: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
        };
        core.call = async (action: string) => {
            if (action === 'skills.get')
                return { skill: record, files: [] };
            if (action === 'skills.validate') {
                record.quality = { ...record.quality, human: 'pending' };
                record.reviewInvalidated = {
                    previousHuman: 'approved',
                    action: 'skills.validate',
                    reason: '已重新验证当前版本，此前的人工复核已被重置，验证完成后必须重新人工复核。',
                    requiresReview: true,
                };
                return { id: 'job-1', status: 'queued', stage: '验证当前版本' };
            }
            return {};
        };
        const tools = createAssistantTools(f.runtime, async () => ({}));
        const result = await tools.execute('skills.validate', { id: 'skill-1' }, { senderId: 'owner' }) as {
            value: {
                reviewInvalidated?: {
                    requiresReview: boolean;
                    previousHuman: string;
                    reason: string;
                };
            };
        };
        assert.ok(result.value.reviewInvalidated, '重新验证必须在返回值里显式说明复核已作废');
        assert.equal(result.value.reviewInvalidated.requiresReview, true);
        assert.equal(result.value.reviewInvalidated.previousHuman, 'approved');
        assert.match(result.value.reviewInvalidated.reason, /人工复核/);
    }
    finally {
        await f.cleanup();
    }
});
test('B：修改四维分析与改变帧确定性都会显式作废已通过的人工复核', async () => {
    const f = await projectFixture();
    try {
        const project = await handleProjectAction('projects.create', { title: '分析项目' }, f.runtime) as ProductionProject;
        const withFrames = f.runtime.saveProject({
            ...project,
            referenceFrames: [{ id: 'frame-1', referenceId: 'ref-1', timecode: '00:00:12', imagePath: 'frames/1.png', status: 'ready', certainty: 'verified' }] as unknown as ProductionProject['referenceFrames'],
            analysisCards: [{ id: 'card-1', frameId: 'frame-1', lighting: '柔光', composition: '中景', atmosphere: '安静', performance: '克制', reviewed: true, certainty: 'verified' }] as unknown as ProductionProject['analysisCards'],
        });
        const cardId = withFrames.analysisCards![0].id;
        const reviewed = await handleReferenceAction('analysis.review', { projectId: withFrames.id, cardId, reviewed: true }, f.runtime) as ProductionProject & {
            reviewStatus?: {
                reviewed: boolean;
            };
        };
        assert.equal(reviewed.reviewStatus?.reviewed, true);
        const edited = await handleReferenceAction('analysis.save', {
            projectId: withFrames.id, frameId: 'frame-1', patch: { lighting: '硬光' },
        }, f.runtime) as ProductionProject & {
            reviewInvalidated?: {
                requiresReview: boolean;
                ids: string[];
                message: string;
            };
        };
        assert.equal(edited.analysisCards![0].reviewed, false, '修改内容后复核状态必须被重置');
        assert.ok(edited.reviewInvalidated, '修改内容必须显式说明复核已作废');
        assert.equal(edited.reviewInvalidated.requiresReview, true);
        assert.deepEqual(edited.reviewInvalidated.ids, [cardId]);
        assert.match(edited.reviewInvalidated.message, /重新人工复核/);
        // 重新复核后再改帧确定性，同样必须作废。
        const again = await handleReferenceAction('analysis.review', { projectId: withFrames.id, cardId, reviewed: true }, f.runtime) as ProductionProject;
        assert.equal(again.analysisCards![0].reviewed, true);
        const changed = await handleReferenceAction('evidence.review', {
            projectId: withFrames.id, frameId: 'frame-1', certainty: 'inferred',
        }, f.runtime) as ProductionProject & {
            reviewInvalidated?: {
                ids: string[];
            };
        };
        assert.equal(changed.analysisCards![0].reviewed, false, '帧确定性变化必须重置依赖它的复核');
        assert.ok(changed.reviewInvalidated, '帧确定性变化必须显式说明复核已作废');
        assert.deepEqual(changed.reviewInvalidated!.ids, [cardId]);
    }
    finally {
        await f.cleanup();
    }
});
// ---------------------------------------------------------------- Finding C
test('C：参考训练顺序能读成机器可读状态，并指出尚未满足的前置', () => {
    const base = {
        id: 'p', title: '短片', brief: '', styleGoal: '', aspectRatio: '16:9' as const,
        script: '剧本', scriptRevisions: [], references: [],
        assets: [], shots: [], timeline: [], musicVolume: 0.2, createdAt: 'now', updatedAt: 'now',
    } as unknown as ProductionProject;
    const state = stageState(base, ['references.add', 'training.start']);
    const ids = state.steps.map((step) => step.id);
    assert.deepEqual(ids, [
        'candidate', 'playable', 'registered', 'confirmed',
        'trained', 'synced', 'verified', 'analyzed', 'reviewed',
    ], '步骤顺序必须与运行手册一致');
    assert.equal(state.steps.find((step) => step.id === 'confirmed')!.done, false);
    assert.ok(state.blockedBy.length > 0, '必须列出尚未满足的前置');
    assert.ok(state.nextActions.length > 0, '必须给出现在该做什么');
    assert.match(state.nextActions[0], /references\.add|movies\.search|references\.confirm/);
    assert.ok(state.stageLabel.length > 0);
    // 参考已确认之后，下一步应当落到训练上。
    const confirmed = stageState({ ...base, references: [{ id: 'r1', confirmed: true }] } as unknown as ProductionProject, []);
    assert.equal(confirmed.steps.find((step) => step.id === 'confirmed')!.done, true);
    assert.match(confirmed.nextActions.join('；'), /training\.start/);
});
// ---------------------------------------------------------------- Finding D
test('D：三个桌面专属阻塞都能被识别，并给出「缺什么、去桌面做什么」的中文说明', () => {
    const nas = desktopBlockerOf('NAS 未挂载；请先在访达重新连接，不能发布到同名本地文件夹');
    assert.ok(nas);
    assert.equal(nas.id, 'nas-not-mounted');
    assert.match(blockerMessage(nas), /访达/);
    assert.match(blockerMessage(nas), /桌面工作台|在 Mac 上/);
    const movie = desktopBlockerOf('没有已启用的影片源，请在影片检索的源管理中选择来源。');
    assert.ok(movie);
    assert.equal(movie.id, 'movie-source-disabled');
    assert.match(blockerMessage(movie), /影片检索/);
    assert.match(blockerMessage(movie), /源管理/);
    const image = desktopBlockerOf('影视工作台图片服务尚未准备好，请先配置图片服务后重试。');
    assert.ok(image);
    assert.equal(image.id, 'image-service-not-ready');
    assert.match(blockerMessage(image), /图片服务/);
    assert.match(blockerMessage(image), /设置/);
    // 影片检索与视觉验证把失败写在返回值里而不是抛异常，也必须能被扫描出来。
    assert.ok(desktopBlockerIn({ query: 'x', movies: [], detail: '没有已启用的影片源，请在影片检索的源管理中选择来源。' }));
    assert.ok(desktopBlockerIn({ result: '[视觉验证未完成]\n影视工作台图片服务尚未准备好，请先配置图片服务后重试。' }));
    assert.equal(desktopBlockerIn({ detail: '正常结果' }), undefined);
});
test('D：影片检索命中阻塞时，手机端拿到的是明确的桌面操作说明而不是笼统错误', async () => {
    const f = await projectFixture();
    try {
        const tools = createAssistantTools(f.runtime, async () => ({}));
        (f.runtime.options as {
            movies?: unknown;
        }).movies = {
            search: async () => ({ query: 'x', sources: [], movies: [], failures: [], detail: '没有已启用的影片源，请在影片检索的源管理中选择来源。' }),
            detail: async () => { throw new Error('影片服务没有返回数据。'); },
        };
        await assert.rejects(tools.execute('movies.search', { query: 'x' }, { senderId: 'owner' }), /没有已启用的影片源[\s\S]*源管理/);
    }
    finally {
        await f.cleanup();
    }
});
// ---------------------------------------------------------------- Finding E
test('E：意图对照表是给模型的菜单，措辞是「可能的意思」而不是断言用户意图', () => {
    const menu = assistantIntentMenu();
    // 菜单必须给出「意思 → 工具」的映射，且指向真实工具名。
    assert.match(menu, /skills\.validate/);
    assert.match(menu, /skills\.review/);
    assert.match(menu, /skills\.bind/);
    assert.match(menu, /execution\.control/);
    // 不得把任何一行写成「用户就是想要 X」——那是把猜测当事实。
    assert.doesNotMatch(menu, /用户意图[：:]/);
    assert.doesNotMatch(menu, /本轮用户/);
    // 不得教用户固定短语。
    assert.doesNotMatch(menu, /验证当前Skill|复审当前Skill|应用到当前项目/);
});
test('E：确定性的暂停判定只认整句停止指令，带后续要求的句子交给模型', () => {
    // 明确要求停下：命中。
    for (const text of ['暂停', '停止', '先停一下', '好的，先停一下', '嗯，先停一下', '停下来', '别做了', '别继续了', '不要继续', '暂停一下', '请暂停']) {
        assert.equal(detectAssistantStop(text), true, text);
    }
    // 明确否定：不命中。
    for (const text of ['不要停', '别停下', '不用暂停', '不需要暂停']) {
        assert.equal(detectAssistantStop(text), false, text);
    }
    // 后面还跟着别的要求：不命中（否则会把后半句丢掉）。
    for (const text of ['先停一下，我要重新确认剧本', '暂停生成', '先停一下等一下', '暂停一下然后继续']) {
        assert.equal(detectAssistantStop(text), false, text);
    }
    // 普通的非停止消息：不命中。
    for (const text of ['继续', '把它用上', '帮我把它用上', '今天天气不错', '']) {
        assert.equal(detectAssistantStop(text), false, text);
    }
});
test('E：提示词不再注入正则判定出来的用户意图', () => {
    const session = {
        goal: '做一条短片',
        projectId: 'p1',
        humanTurn: 3,
        input: { text: '好的，验证一下当前版本' },
        history: [],
        dirtyProjects: [], dirtySkills: [], dirtyTrials: [], auditedErrors: [], images: [],
    } as unknown as Session;
    const prompt = buildAssistantPrompt(session, { capabilities: {} }, []);
    // 旧的「本轮用户意图：…」断言式注入必须消失。
    assert.doesNotMatch(prompt, /本轮用户意图/);
    assert.doesNotMatch(prompt, /对应动作/);
    // 用户原话仍然完整进入提示，交给模型自己理解。
    assert.match(prompt, /好的，验证一下当前版本/);
    assert.doesNotMatch(prompt, /请回复“验证当前Skill”/);
    assert.doesNotMatch(prompt, /请发送“应用到当前项目”/);
});
