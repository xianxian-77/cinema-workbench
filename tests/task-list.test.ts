import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { listTaskCenter } from '../src/main/production/task-list';
import { handleTaskHistory } from '../src/main/production/task-history';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject, ProductionTask } from '../src/shared/production-types';
import type { TrainingJob, SkillRecord } from '../src/shared/types';
import type { Session } from '../src/main/production/assistant-types';
import { videoShotGroup, shotVideoCandidate } from '../src/renderer/production/project-status';
import { productionErrorMessage } from '../src/renderer/app/production-errors';
import { createCore } from '../src/main/core/index';
import { collectCenterTasks } from '../src/shared/task-center-state';
import { parseProductionResult } from '../src/shared/production-command-validation';
const time = (index: number) => new Date(Date.UTC(2026, 9, 30, 0, index)).toISOString();
function project(id: string): ProductionProject {
    return { id, title: `Project ${id}`, brief: '', styleGoal: '', script: 'PRIVATE_SCRIPT', scriptRevisions: [], references: [], assets: [{ id: 'asset', name: 'Hero', kind: 'character', prompt: 'PRIVATE_ASSET_PROMPT', description: '', revisions: [] }], shots: [{ id: 'shot', order: 1, title: 'Entrance', scriptSegment: '', duration: 4, prompt: '', assetIds: ['asset'], stale: false }], timeline: [], musicVolume: 0.2, createdAt: time(0), updatedAt: time(0) };
}
function media(id: string, index: number, patch: Partial<ProductionTask> = {}): ProductionTask {
    return { id, projectId: 'one', targetId: 'shot', kind: 'video', status: 'completed', prompt: `ONLY_CURRENT_PAGE_${id}`, inputRevisionIds: [], createdAt: time(index), updatedAt: time(index), ...patch };
}
async function fixture() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-task-pages-'));
    const store = new Store(directory);
    for (const id of ['one', 'two'])
        store.put('project', id, project(id));
    const jobs: TrainingJob[] = [];
    const skills: SkillRecord[] = [];
    const reads = { tasks: [] as string[], jobs: [] as string[], projects: [] as string[] };
    const runtime = { store, timestamp: () => time(100), options: { emit() { }, core: { call: async (action: string, input?: {
                    id: string;
                }) => {
                    if (action === 'jobs.taskIndex' || action === 'bootstrap')
                        return { jobs, skills };
                    if (action === 'jobs.get') {
                        reads.jobs.push(input!.id);
                        return jobs.find(job => job.id === input!.id);
                    }
                    throw new Error(action);
                } } }, getTask(id: string) { reads.tasks.push(id); return store.get<ProductionTask>('task', id)!; }, getProject(id: string) { reads.projects.push(id); return store.get<ProductionProject>('project', id)!; } } as unknown as ProductionRuntime;
    return { store, runtime, jobs, reads, close: async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
test('后端将三类任务统一排序分页，只加载当前页详情，不传整份项目正文与资产提示词', async () => {
    const f = await fixture();
    try {
        for (let index = 0; index < 45; index++)
            f.store.put('task', String(index), media(String(index), index));
        f.jobs.push({ id: 'research', title: 'Research', status: 'running', skillId: undefined, updatedAt: time(46), sources: [], reports: [], logs: [] } as unknown as TrainingJob);
        f.store.put('assistant-session', 'assistant', { id: 'assistant', projectId: 'one', status: 'running', goal: 'Film goal', input: { text: 'Current request' }, waits: [], uncertain: [], updatedAt: time(47) } as unknown as Session);
        const first = await listTaskCenter({ filter: 'all', page: 1 }, f.runtime);
        assert.equal(first.total, 47);
        assert.equal(first.items.length, 20);
        assert.equal(first.pageCount, 3);
        assert.equal(first.items[0].kind, 'assistant');
        assert.equal(first.items[1].kind, 'training');
        assert.equal(f.reads.tasks.length, 18);
        assert.deepEqual(f.reads.jobs, ['research']);
        assert.deepEqual(f.reads.projects, []);
        assert.ok(first.items.some(item => item.title.includes('Entrance')));
        const serialized = JSON.stringify(first);
        assert.doesNotMatch(serialized, /PRIVATE_SCRIPT|PRIVATE_ASSET_PROMPT|ONLY_CURRENT_PAGE_0\"/);
        f.reads.tasks.length = 0;
        f.reads.jobs.length = 0;
        const last = await listTaskCenter({ filter: 'all', page: 999 }, f.runtime);
        assert.equal(last.page, 3);
        assert.equal(last.items.length, 7);
        assert.equal(f.reads.tasks.length, 7);
        assert.deepEqual(f.reads.jobs, []);
        assert.equal(new Set([...first.items, ...last.items].map(item => item.key)).size, 27);
        const second = await listTaskCenter({ filter: 'all', page: 2 }, f.runtime);
        assert.equal(new Set([...first.items, ...second.items, ...last.items].map(item => item.key)).size, 47);
        const compact = await listTaskCenter({ filter: 'all', page: 1, pageSize: 7 }, f.runtime);
        assert.equal(compact.items.length, 7);
        assert.equal(compact.pageCount, 7);
        assert.equal(compact.offset, 0);
        const offsetPage = await listTaskCenter({ filter: 'all', offset: 7, pageSize: 7 }, f.runtime);
        assert.equal(offsetPage.page, 2);
        assert.equal(offsetPage.offset, 7);
        assert.equal(offsetPage.items.length, 7);
    }
    finally {
        await f.close();
    }
});
test('项目范围、需处理与清理历史过滤一致，清理后自动缩页且新任务重新出现', async () => {
    const f = await fixture();
    try {
        for (let index = 0; index < 21; index++)
            f.store.put('task', String(index), media(String(index), index));
        f.store.put('task', 'unknown', media('unknown', 30, { status: 'cancelled', submissionState: 'submitted', remoteId: 'remote' }));
        f.store.put('task', 'failed', media('failed', 31, { status: 'failed' }));
        f.store.put('task', 'two', media('two', 32, { projectId: 'two', status: 'pending' }));
        f.store.put('assistant-session', 'approval', { id: 'approval', projectId: 'one', status: 'complete', goal: 'Goal', pending: { action: 'assets.adopt', message: 'Confirm' }, uncertain: [], updatedAt: time(33) } as unknown as Session);
        const attention = await listTaskCenter({ filter: 'attention', scopeProjectId: 'one' }, f.runtime);
        assert.equal(attention.total, 3);
        assert.equal(attention.counts.active, 0);
        assert.equal(attention.counts.done, 21);
        assert.equal(attention.clearableKeys.length, 21);
        assert.ok(!attention.clearableKeys.includes('media:unknown'));
        await handleTaskHistory('taskHistory.archive', { keys: attention.clearableKeys }, f.runtime);
        const after = await listTaskCenter({ filter: 'all', page: 2, scopeProjectId: 'one' }, f.runtime);
        assert.equal(after.page, 1);
        assert.equal(after.total, 3);
        assert.equal(after.clearedKeys.length, 21);
        const cleared = await listTaskCenter({ filter: 'all', cleared: true, page: 2, scopeProjectId: 'one' }, f.runtime);
        assert.equal(cleared.total, 21);
        assert.equal(cleared.items.length, 1);
        f.store.put('task', '0', media('0', 40, { status: 'pending' }));
        const restarted = await listTaskCenter({ filter: 'active', scopeProjectId: 'one' }, f.runtime);
        assert.equal(restarted.total, 1);
        assert.equal(restarted.items[0].key, 'media:0');
        assert.equal(restarted.clearedKeys.length, 20);
        const independent = await listTaskCenter({ filter: 'all', scopeProjectId: 'unassigned' }, f.runtime);
        assert.equal(independent.total, 0);
        f.jobs.push({ id: 'independent', title: 'Independent', status: 'running', updatedAt: time(42), sources: [], reports: [], logs: [] } as unknown as TrainingJob);
        const withIndependent = await listTaskCenter({ filter: 'all', scopeProjectId: 'unassigned' }, f.runtime);
        assert.deepEqual(withIndependent.items.map(item => item.key), ['training:independent']);
        assert.equal(withIndependent.counts.active, 1);
        assert.deepEqual(withIndependent.clearableKeys, []);
        assert.deepEqual(withIndependent.clearedKeys, []);
    }
    finally {
        await f.close();
    }
});
test('任务分页摘要和详情都保留未完成要求，不把临时查看当作制作目标', async () => {
    const f = await fixture();
    try {
        const text = '调整写实微观风格并研究指定影片';
        f.store.put('assistant-session', 'assistant', { id: 'assistant', projectId: 'one', status: 'blocked', goal: '生成资产', input: { text: '快速查看结果' }, pendingRequests: [{ id: 'request', humanTurn: 1, input: { text } }], uncertain: [], updatedAt: time(47) } as unknown as Session);
        const page = await listTaskCenter({ filter: 'attention' }, f.runtime);
        assert.equal(page.items[0].title, text);
        assert.equal(page.items[0].kind === 'assistant' && page.items[0].source.currentRequest, text);
        assert.doesNotMatch(JSON.stringify(page), /PRIVATE_SCRIPT|PRIVATE_ASSET_PROMPT/);
    }
    finally {
        await f.close();
    }
});
test('旧任务的笼统停机提示显示已记录的参数错误', async () => {
    const f = await fixture();
    try {
        f.store.put('assistant-session', 'assistant', { id: 'assistant', projectId: 'one', status: 'blocked', goal: '生成资产', lastReply: { text: '多次核对仍未取得可交付的新结果，已保留进度并停止空转。请补充缺失资料或调整未完成的要求。' }, history: [{ role: 'tool', text: JSON.stringify({ action: 'execution.plan', error: { message: '缺少字段 requirements' } }) }], uncertain: [], updatedAt: time(47) } as unknown as Session);
        const page = await listTaskCenter({ filter: 'attention' }, f.runtime);
        assert.match(page.items[0].next, /执行计划参数未通过校验：缺少字段 requirements/);
        assert.equal(page.items[0].kind === 'assistant' && page.items[0].source.lastReply?.includes('请补充缺失资料'), true);
    }
    finally {
        await f.close();
    }
});
test('历史空错误不会破坏任务中心返回契约，也不会改写原任务', async () => {
    const f = await fixture();
    try {
        f.store.put('frame-prompt-task', 'legacy-null-error', {
            id: 'legacy-null-error', projectId: 'one', status: 'interrupted', phase: 'interrupted', segmentIndex: 1,
            inputSignature: 'input', notes: '', completedSegments: 1, totalSegments: null, programId: 'program', route: 'direct', error: null, createdAt: time(10), updatedAt: time(10),
        });
        const page = await listTaskCenter({ filter: 'attention', scopeProjectId: 'one' }, f.runtime);
        const item = page.items.find(task => task.key === 'frame:legacy-null-error')!;
        assert.equal(Object.hasOwn(item.source, 'error'), false);
        assert.equal(Object.hasOwn(item.source, 'totalSegments'), false);
        assert.doesNotThrow(() => parseProductionResult('tasks.list', page));
        const stored = f.store.get<Record<string, unknown>>('frame-prompt-task', 'legacy-null-error')!;
        assert.equal(stored.error, null);
        assert.equal(stored.totalSegments, null);
    }
    finally {
        await f.close();
    }
});
test('视频筛选分开待核对、失败、暂停、待采用与已采用，并忽略其他项目的同名镜头任务', () => {
    const p = project('one');
    p.assets[0].adoptedRevisionId = 'revision';
    const shot = p.shots[0];
    const group = (tasks: ProductionTask[]) => videoShotGroup(p, shot, tasks);
    assert.equal(group([]), 'pending');
    assert.equal(group([media('u', 1, { status: 'cancelled', submissionState: 'submitted' })]), 'attention');
    assert.equal(group([media('f', 1, { status: 'failed' })]), 'attention');
    assert.equal(group([media('p', 1, { status: 'pending', queuePaused: true })]), 'attention');
    assert.equal(group([media('r', 1, { status: 'pending', submissionState: 'submitted' })]), 'active');
    const candidate = media('candidate', 2, { filePath: 'candidate.mp4' });
    assert.equal(group([candidate]), 'review');
    assert.equal(shotVideoCandidate(p, shot, [candidate])?.id, candidate.id);
    shot.adoptedTaskId = candidate.id;
    shot.videoPath = candidate.filePath;
    assert.equal(group([candidate]), 'ready');
    assert.equal(group([candidate, media('other', 4, { projectId: 'two', status: 'unknown' })]), 'ready');
    assert.equal(shotVideoCandidate(p, shot, [candidate, media('older', 1, { filePath: 'old.mp4' })]), undefined);
    for (const action of ['tasks.list', 'projects.options'])
        assert.match(productionErrorMessage(new Error(`不支持的制作操作：${action}`)), /完全退出并重新打开/);
});
test('研究任务索引只返回最新复核依据与来源状态，不读取研究输入、日志和旧报告正文', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-research-index-'));
    const core = await createCore({ dataDir: directory, resourcesDir: directory, runtime: { codex: '', python: '', ffmpeg: '', ffprobe: '', ytdlp: '' }, secrets: { get: async () => undefined, set: async () => 'session' }, prepareSources: async () => [], emit() { }, trash: async () => { } });
    const store = new Store(directory);
    try {
        const job = { id: 'research', title: 'Research', status: 'completed', updatedAt: time(1), skillId: 'skill', request: { goal: 'PRIVATE_RESEARCH_INPUT' }, logs: [{ text: 'PRIVATE_RESEARCH_LOG' }], sources: [{ name: 'Source', status: 'ready', detail: 'Imported', original: 'PRIVATE_SOURCE_PATH' }], reports: [{ round: 1, skillVersion: '1.0', structure: 'failed', behavior: 'failed', cases: [], summary: 'PRIVATE_OLD_REPORT', createdAt: time(0) }, { round: 2, skillVersion: '2.0', structure: 'passed', behavior: 'passed', cases: [{ name: 'Case', passed: true, detail: 'PRIVATE_CASE_DETAIL' }], summary: 'PRIVATE_NEW_REPORT', createdAt: time(1) }] } as unknown as TrainingJob;
        store.put('job', job.id, job);
        store.put('skill', 'skill', { id: 'skill', sourceJobId: job.id, version: '2.0', quality: { structure: 'passed', behavior: 'passed', human: 'pending' } });
        const index = await core.call('jobs.taskIndex') as {
            jobs: TrainingJob[];
            skills: SkillRecord[];
        };
        assert.equal(index.jobs.length, 1);
        assert.equal(index.jobs[0].reports.length, 1);
        assert.equal(index.jobs[0].reports[0].round, 2);
        assert.equal(index.jobs[0].reports[0].cases[0].passed, true);
        assert.doesNotMatch(JSON.stringify(index), /PRIVATE_/);
        const [card] = collectCenterTasks(null, index.jobs, [], index.skills);
        assert.equal(card.group, 'attention');
        assert.equal(card.status, '自动检查通过 · 待复核');
        assert.equal(store.get<TrainingJob>('job', job.id)?.logs[0].text, 'PRIVATE_RESEARCH_LOG');
    }
    finally {
        store.close();
        core.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test('白模任务索引分页只投影进度和错误，按分集筛选并保留待采用与中断状态', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject('one');
        p.frame = { version: 1, programs: [{ id: 'program', revision: 1, inputSignature: 'source', scriptText: 'PRIVATE_STORY', createdAt: time(0), notes: '', segments: [{ id: 'segment', order: 0, title: '盒内推蛋糕', duration: 6, prompt: 'PRIVATE_PROMPT', referenceAssetIds: [], sourceShotIds: [] }] }] };
        f.store.put('project', p.id, p);
        for (const [index, status] of ['planning', 'rendering', 'review', 'completed', 'failed', 'cancelled', 'interrupted'].entries())
            f.store.put('frame-previs-task', status, { id: status, projectId: 'one', programId: 'program', segmentId: 'segment', revision: index + 1, status, createdAt: time(index), updatedAt: time(index), phase: '正在渲染第12帧', error: status === 'failed' ? '渲染失败' : '', adoptedProgramId: status === 'completed' ? 'adopted' : undefined, rules: 'PRIVATE_RULES', request: { text: 'PRIVATE_REQUEST' }, prompt: 'PRIVATE_PROMPT', images: ['PRIVATE_IMAGE'], plan: { data: 'PRIVATE_PLAN' } });
        f.store.put('frame-previs-task', 'other', { id: 'other', projectId: 'two', programId: 'another', segmentId: 'segment', revision: 1, status: 'rendering', phase: '其他集', updatedAt: time(8) });
        const all = await listTaskCenter({ filter: 'all', scopeProjectId: 'one' }, f.runtime);
        assert.equal(all.items.length, 7);
        assert.deepEqual(all.counts, { all: 7, active: 2, attention: 4, done: 1 });
        assert.deepEqual(all.clearableKeys, ['previs:completed']);
        assert(all.items.every(task => task.kind === 'previs' && task.title.startsWith('盒内推蛋糕')));
        assert.doesNotMatch(JSON.stringify(all), /PRIVATE_/);
        assert.equal((await listTaskCenter({ filter: 'attention', scopeProjectId: 'one' }, f.runtime)).items.length, 4);
        const archived = f.runtime.getProject('two');
        archived.archivedAt = time(9);
        f.store.put('project', 'two', archived);
        assert.equal((await listTaskCenter({ filter: 'all' }, f.runtime)).items.length, 7);
    }
    finally {
        await f.close();
    }
});
test('白模记录只有已采用可清理，恢复不重放任务，状态变化会重新显示', async () => {
    const f = await fixture();
    try {
        const task = { id: 'white', projectId: 'one', programId: 'program', segmentId: 'segment', revision: 1, status: 'review', createdAt: time(0), updatedAt: time(0) };
        for (const status of ['planning', 'rendering', 'review', 'failed', 'cancelled', 'interrupted', 'completed']) {
            f.store.put('frame-previs-task', 'white', { ...task, status });
            await assert.rejects(handleTaskHistory('taskHistory.archive', { keys: ['previs:white'] }, f.runtime), /仅可清理/);
        }
        f.store.put('frame-previs-task', 'white', { ...task, status: 'completed', adoptedProgramId: 'adopted' });
        assert.deepEqual((await handleTaskHistory('taskHistory.archive', { keys: ['previs:white'] }, f.runtime)).hiddenKeys, ['previs:white']);
        assert.equal((await listTaskCenter({ filter: 'all' }, f.runtime)).items.length, 0);
        assert.equal((await listTaskCenter({ cleared: true }, f.runtime)).items.length, 1);
        await handleTaskHistory('taskHistory.restore', { keys: ['previs:white'] }, f.runtime);
        assert.equal((await listTaskCenter({ filter: 'all' }, f.runtime)).items.length, 1);
        await handleTaskHistory('taskHistory.archive', { keys: ['previs:white'] }, f.runtime);
        f.store.put('frame-previs-task', 'white', { ...task, status: 'interrupted', updatedAt: time(1) });
        assert.deepEqual((await handleTaskHistory('taskHistory.list', {}, f.runtime)).hiddenKeys, []);
    }
    finally {
        await f.close();
    }
});
