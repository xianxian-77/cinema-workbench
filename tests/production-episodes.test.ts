import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeTestVideo, mediaTestFfmpeg, mediaTestFfprobe } from './helpers/video-media';
import { filmHtml } from 'openfilm/film-doc';
import { Store } from '../src/main/core/store';
import { Library } from '../src/main/core/library';
import type { Settings } from '../src/shared/types';
import { createProductionService } from '../src/main/production/service';
import { createEpisodeRepository } from '../src/main/production/episodes';
import { frameFromDefaults, normalizeFrameCreation } from '../src/main/production/frame/creation';
import type { ProductionAdapters, ProductionProject, ProductionProjectDetail, ProductionState, ProductionTask, ProductionWorkbenchShell, ProductionWorkbenchState, VideoResult } from '../src/shared/production-types';
import { draftSignature, policyHash } from '../src/main/production/automation';
import { nextStage, projectBlockers } from '../src/renderer/production/project-status';
import { parseProductionResult } from '../src/shared/production-command-validation';
const stamp = '2026-10-30T00:00:00.000Z';
const baseProject = (id: string): ProductionProject => ({ id, title: 'Series', brief: '', styleGoal: '', script: 'Original script', scriptRevisions: [], references: [], assets: [{ id: 'hero', name: 'Hero', kind: 'character', description: '', prompt: '', revisions: [{ id: 'original', number: 1, imagePath: 'original.png', prompt: '', changeRequest: '', createdAt: stamp }], adoptedRevisionId: 'original' }], shots: [{ id: 'shot', order: 1, title: 'Shot', scriptSegment: '', prompt: '', duration: 4, assetIds: ['hero'], stale: false, videoPath: 'original.mp4' }], timeline: [], musicVolume: 0.2, createdAt: stamp, updatedAt: stamp });
async function fixture(adapters?: ProductionAdapters) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-episodes-'));
    const secret = { get: async () => undefined, set: async () => undefined };
    let settings: Settings = { author: '', workspacePath: directory, provider: { baseUrl: '', model: '', hasKey: false }, nasPath: '', nasId: '', movieSearchUrl: '', keyStorage: 'none' };
    const connectNas = async () => {
        const nas = path.join(directory, 'fake-nas');
        await fs.mkdir(nas);
        const library = new Library({ settings: () => settings, saveSettings: next => { settings = next; }, secret: async () => undefined });
        assert.equal((await library.test(nas)).passed, true);
    };
    const service = await createProductionService({ dataDir: directory, adapters, ffmpeg: mediaTestFfmpeg, ffprobe: mediaTestFfprobe, imageSecrets: secret, wechatSecrets: secret, core: { call: async (action) => { if (action === 'jobs.taskIndex')
                return { jobs: [], skills: [] }; if (action === 'bootstrap')
                return { settings, jobs: [], skills: [], releases: [], dependencies: [], version: 'test' }; throw new Error(action); }, runProduction: async () => ({ text: '{}' }) }, emit() { }, createWechat: () => ({ login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }), checkLogin: async () => ({ connected: false, detail: '' }), start() { }, stop() { }, status: () => ({ connected: false, detail: '' }) }) });
    const call = <T,>(action: string, payload: Record<string, unknown> = {}) => service.dispatch({ action, payload }) as Promise<T>;
    const project = await call<ProductionProject>('projects.create', { title: 'Series' });
    const store = new Store(path.join(directory, 'production'));
    return { directory, service, call, project, store, connectNas, close: async () => { service.close(); store.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
test('工作区仅返回轻量摘要与当前集详情，完整旧state和组内任务作用域保持', async () => {
    const f = await fixture();
    try {
        const second = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        const root = baseProject(f.project.id);
        root.brief = 'Long creation goal. '.repeat(40);
        root.skillId = 'film-skill';
        root.skillVersion = '1.2.0';
        root.trainingJobId = 'training-source';
        root.assets[0].prompt = 'PRIVATE ASSET PROMPT';
        root.assets[0].revisions[0].prompt = 'PRIVATE REVISION PROMPT';
        f.store.put('project', root.id, root);
        f.store.put('project', second.id, { ...baseProject(second.id), parentProjectId: root.id, episodeNumber: 2, script: 'PRIVATE EPISODE SCRIPT' });
        const foreign = await f.call<ProductionProject>('projects.create', { title: 'Other series' });
        for (const [id, projectId, kind] of [['root-video', root.id, 'video'], ['child-video', second.id, 'video'], ['root-image', root.id, 'image'], ['child-image', second.id, 'image'], ['foreign-image', foreign.id, 'image']] as const)
            f.store.put('task', id, { id, projectId, kind, targetId: kind === 'image' ? 'hero' : 'shot', status: 'completed', prompt: 'PRIVATE TASK PROMPT', inputRevisionIds: [], createdAt: stamp, updatedAt: stamp });
        const initial = await f.call<ProductionWorkbenchState>('workbench.state');
        assert.equal(initial.selectedProject, null);
        assert.equal(initial.selectedProjectId, null);
        assert.deepEqual(initial.tasks, []);
        assert.deepEqual(initial.batches, []);
        assert.equal(initial.projects.length, 3);
        for (const id of [root.id, second.id]) {
            const summary = initial.projects.find(item => item.id === id)!;
            assert.equal(summary.skillId, 'film-skill');
            assert.equal(summary.skillVersion, '1.2.0');
            assert.equal(summary.trainingJobId, 'training-source');
        }
        assert.ok(initial.projects.every(project => !('assets' in project) && !('shots' in project) && !('script' in project)));
        assert.ok(!JSON.stringify(initial).includes('PRIVATE'));
        assert.equal(initial.projects.find(project => project.id === root.id)?.brief.length, 160);
        assert.ok(initial.projects.find(project => project.id === root.id)?.formatLocked);
        const shell = await f.call<ProductionWorkbenchShell>('workbench.shell', { selectedProjectId: second.id });
        assert.equal(Object.hasOwn(shell, 'selectedProject'), false);
        assert.equal(Object.hasOwn(shell, 'tasks'), false);
        assert.equal(Object.hasOwn(shell, 'batches'), false);
        assert.equal(Object.hasOwn(shell, 'selectionError'), false);
        assert.equal(shell.selectedProjectId, second.id);
        assert.ok(!JSON.stringify(shell).includes('PRIVATE'));
        const detail = await f.call<ProductionProjectDetail>('workbench.project', { projectId: second.id });
        assert.equal(detail.selectedProject?.id, second.id);
        assert.equal(detail.selectedProject?.script, 'PRIVATE EPISODE SCRIPT');
        assert.deepEqual(new Set(detail.tasks.map(task => task.id)), new Set(['child-video', 'root-image', 'child-image']));
        const activity = await f.call<{
            tasks: ProductionTask[];
            batches: unknown[];
        }>('workbench.projectActivity', { projectId: second.id });
        assert.equal(Object.hasOwn(activity, 'selectedProject'), false);
        assert.deepEqual(new Set(activity.tasks.map(task => task.id)), new Set(['child-video', 'root-image', 'child-image']));
        const current = await f.call<ProductionWorkbenchState>('workbench.state', { selectedProjectId: second.id });
        assert.equal(current.selectedProjectId, second.id);
        assert.equal(current.selectedProject?.id, second.id);
        assert.equal(current.selectedProject?.script, 'PRIVATE EPISODE SCRIPT');
        assert.equal(current.selectedProject?.assets[0].revisions[0].prompt, 'PRIVATE REVISION PROMPT');
        assert.deepEqual(new Set(current.tasks.map(task => task.id)), new Set(['child-video', 'root-image', 'child-image']));
        const legacy = await f.call<ProductionState>('state');
        assert.equal(legacy.projects.find(project => project.id === root.id)?.brief, root.brief);
        assert.equal(legacy.projects.find(project => project.id === second.id)?.shots.length, 1);
        for (const summary of current.projects) {
            const project = legacy.projects.find(project => project.id === summary.id)!;
            assert.equal(summary.nextStage, nextStage(project));
            assert.equal(summary.blockerCount, projectBlockers(project, legacy.tasks).length);
        }
        const missing = await f.call<ProductionWorkbenchState>('workbench.state', { selectedProjectId: 'missing' });
        assert.equal(missing.selectedProjectId, 'missing');
        assert.equal(missing.selectedProject, null);
        assert.match(missing.selectionError!, /不存在/);
        const missingDetail = await f.call<ProductionProjectDetail>('workbench.project', { projectId: 'missing' });
        assert.equal(missingDetail.selectedProject, null);
        assert.match(missingDetail.selectionError!, /不存在/);
        await f.call('projects.archive', { id: foreign.id });
        const archived = await f.call<ProductionWorkbenchState>('workbench.state', { selectedProjectId: foreign.id });
        assert.equal(archived.selectedProject, null);
        assert.match(archived.selectionError!, /回收站/);
        assert.ok(archived.archivedProjects.some(project => project.id === foreign.id));
        const archivedDetail = await f.call<ProductionProjectDetail>('workbench.project', { projectId: foreign.id });
        assert.equal(archivedDetail.selectedProject, null);
        assert.match(archivedDetail.selectionError!, /回收站/);
    }
    finally {
        await f.close();
    }
});
test('单集活动可读取超过 SQLite 参数上限的任务历史', async () => {
    const f=await fixture();
    try {
        const count=32_766;
        f.store.execute(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<?)
            INSERT INTO records(kind,id,payload) SELECT 'task','historical-'||n,
            json_object('id','historical-'||n,'projectId',?,'kind','video','targetId','segment','status','completed',
                'prompt','','inputRevisionIds',json('[]'),'createdAt',?,'updatedAt',?) FROM seq`,[count,f.project.id,stamp,stamp]);
        const activity=await f.call<{tasks:ProductionTask[]}>('workbench.projectActivity',{projectId:f.project.id});
        assert.equal(activity.tasks.length,count);
        assert.equal(activity.tasks[0].id,`historical-${count}`);
        assert.equal(activity.tasks.at(-1)?.id,'historical-1');
    } finally {
        await f.close();
    }
});
test('工作区摘要保留自动草稿真实检查点判定，失效签名不会显示已完成', async () => {
    const f = await fixture();
    try {
        const project = baseProject(f.project.id);
        project.aspectRatio = '16:9';
        project.skillHash = 'skill';
        project.automationPolicy = { mode: 'draft-auto', maxSubmissions: 20, maxRetries: 1 };
        project.assets[0].draftRevisionId = project.assets[0].adoptedRevisionId;
        delete project.assets[0].adoptedRevisionId;
        project.shots[0].draftTaskId = 'draft';
        delete project.shots[0].videoPath;
        project.shots[0].sourceFrameIds = [];
        project.draftCheckpoints = Object.fromEntries((['script', 'assets', 'shots', 'video'] as const).map(stage => [stage, { signature: draftSignature(project, stage), policyHash: policyHash(project.automationPolicy!), checkedAt: stamp, assessment: 'accepted' }]));
        f.store.put('project', project.id, project);
        const current = await f.call<ProductionWorkbenchState>('workbench.state', { selectedProjectId: project.id });
        assert.equal(current.projects[0].nextStage, 4);
        assert.equal(current.projects[0].readyAssetCount, 1);
        assert.deepEqual(current.selectedProject?.draftReadyStages, ['script', 'assets', 'shots', 'video']);
        project.assets[0].prompt = 'Changed input invalidates checkpoints';
        f.store.put('project', project.id, project);
        const stale = await f.call<ProductionWorkbenchState>('workbench.state', { selectedProjectId: project.id });
        assert.equal(stale.projects[0].nextStage, 3);
        assert.deepEqual(stale.selectedProject?.draftReadyStages, ['script']);
    }
    finally {
        await f.close();
    }
});
test('历史资产的空或非法画面布局在项目读取时归一化，不阻断项目详情返回契约', async () => {
    const f = await fixture();
    try {
        const project = baseProject(f.project.id);
        project.assets[0].frameLayout = null as never;
        project.assets.push({ id: 'scene', kind: 'scene', name: '空间', description: '', prompt: '', revisions: [], frameLayout: null as never }, { id: 'prop', kind: 'prop', name: '道具', description: '', prompt: '', revisions: [], frameLayout: 'legacy-grid' as never }, { id: 'mood', kind: 'scene', purpose: 'atmosphere', sourceEpisodeId: project.id, name: '氛围', description: '', prompt: '', revisions: [], frameLayout: null as never });
        f.store.put('project', project.id, project);
        const detail = await f.call<{
            selectedProject: ProductionProject;
        }>('workbench.project', { projectId: project.id });
        assert.doesNotThrow(() => parseProductionResult('workbench.project', detail));
        assert.equal(Object.hasOwn(detail.selectedProject.assets[0], 'frameLayout'), false);
        assert.equal(detail.selectedProject.assets[1].frameLayout, 'single');
        assert.equal(detail.selectedProject.assets[2].frameLayout, 'workboard');
        assert.equal(detail.selectedProject.assets[3].frameLayout, 'single');
    }
    finally {
        await f.close();
    }
});
test('工作区任务一次归集仍按创建时间、同时间最新写入及分集作用域判定失败', async () => {
    const f = await fixture();
    try {
        const project = baseProject(f.project.id);
        delete project.shots[0].videoPath;
        f.store.put('project', project.id, project);
        const second = await f.call<ProductionProject>('episodes.create', { projectId: project.id });
        const read = async () => (await f.call<ProductionWorkbenchState>('workbench.state')).projects;
        const baseline = (await read()).find(row => row.id === project.id)!.blockerCount;
        const task = (id: string, projectId: string, status: string, createdAt: string) => ({ id, projectId, kind: 'video', targetId: 'shot', status, createdAt, updatedAt: createdAt });
        f.store.put('task', 'newer-failed', task('newer-failed', project.id, 'failed', '2026-11-01T03:00:00.000Z'));
        f.store.put('task', 'older-completed', task('older-completed', project.id, 'completed', '2026-11-01T02:00:00.000Z'));
        assert.equal((await read()).find(row => row.id === project.id)!.blockerCount, baseline + 1);
        f.store.put('task', 'tie-completed', task('tie-completed', project.id, 'completed', '2026-11-01T03:00:00.000Z'));
        f.store.put('task', 'other-episode', task('other-episode', second.id, 'failed', '2026-11-01T04:00:00.000Z'));
        const summaries = await read();
        assert.equal(summaries.find(row => row.id === project.id)!.blockerCount, baseline);
        assert.equal(summaries.find(row => row.id === project.id)!.formatLocked, true);
    }
    finally {
        await f.close();
    }
});
test('工作区总览与跨集引用不读取完整项目，引用只投影所属项目精确资产', async () => {
    const f = await fixture();
    try {
        const second = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        f.store.put('project', f.project.id, baseProject(f.project.id));
        f.store.put('project', second.id, { ...baseProject(second.id), parentProjectId: f.project.id, episodeNumber: 2 });
        const foreign = await f.call<ProductionProject>('projects.create', { title: 'Foreign' });
        f.store.put('project', foreign.id, baseProject(foreign.id));
        const originalGet = Store.prototype.get;
        const originalList = Store.prototype.list;
        let projectReads = 0;
        Store.prototype.get = function <T>(kind: string, id: string) { if (kind === 'project')
            projectReads++; return originalGet.call(this, kind, id) as T | undefined; };
        Store.prototype.list = function <T>(kind: string) { if (kind === 'project')
            projectReads++; return originalList.call(this, kind) as T[]; };
        try {
            await f.call('workbench.state');
            const usages = await f.call<Array<{
                projectId: string;
                episodeNumber: number;
            }>>('episodes.assetUsage', { projectId: second.id, assetId: 'hero' });
            assert.equal(projectReads, 0);
            assert.deepEqual(usages.map(usage => [usage.projectId, usage.episodeNumber]), [[f.project.id, 1], [second.id, 2]]);
            await assert.rejects(f.call('episodes.assetUsage', { projectId: second.id, assetId: 'foreign-only' }), /找不到资产/);
        }
        finally {
            Store.prototype.get = originalGet;
            Store.prototype.list = originalList;
        }
    }
    finally {
        await f.close();
    }
});
test('旧项目原ID与第一集数据保留，新集独立剧本和目录且并发创建编号不重复', async () => {
    const f = await fixture();
    try {
        const legacy = baseProject(f.project.id);
        delete legacy.episodeNumber;
        delete legacy.episodeTitle;
        f.store.put('project', legacy.id, legacy);
        const [second, third] = await Promise.all([f.call<ProductionProject>('episodes.create', { projectId: legacy.id, title: 'Night' }), f.call<ProductionProject>('episodes.create', { projectId: legacy.id })]);
        assert.equal(second.parentProjectId, legacy.id);
        assert.equal(third.parentProjectId, legacy.id);
        assert.equal(new Set([second.episodeNumber, third.episodeNumber]).size, 2);
        const state = await f.call<ProductionState>('state');
        const first = state.projects.find(item => item.id === legacy.id)!;
        assert.equal(first.episodeNumber, 1);
        assert.equal(first.episodeTitle, '第1集');
        assert.equal(first.script, 'Original script');
        assert.equal(second.script, '');
        assert.deepEqual(second.shots, []);
        assert.notEqual(f.service.projectRoot(second.id), f.service.projectRoot(third.id));
        await f.call('scripts.save', { projectId: second.id, text: 'Second script' });
        await f.call('projects.update', { id: second.id, patch: { brief: 'Second idea' } });
        await f.call('episodes.update', { id: third.id, title: '' });
        const fresh = await f.call<ProductionState>('state');
        assert.equal(fresh.projects.find(item => item.id === second.id)?.script, 'Second script');
        assert.equal(fresh.projects.find(item => item.id === second.id)?.brief, 'Second idea');
        assert.equal(fresh.projects.find(item => item.id === legacy.id)?.script, 'Original script');
        assert.equal(fresh.projects.find(item => item.id === third.id)?.script, '');
        const episodes = await f.call<{
            projectId: string;
            episodes: Array<{
                id: string;
                number: number;
            }>;
        }>('episodes.list', { projectId: second.id });
        assert.equal(episodes.projectId, legacy.id);
        assert.deepEqual(episodes.episodes.map(item => item.number), [1, 2, 3]);
    }
    finally {
        await f.close();
    }
});
test('新增分集等待目录期间修改画幅、默认设置和策略，提交时继承最新项目数据', async () => {
    const f = await fixture();
    const originalMkdir = fs.mkdir;
    let release!: () => void;
    let creation: Promise<ProductionProject> | undefined;
    try {
        const initialDefaults = normalizeFrameCreation();
        f.store.put('project', f.project.id, { ...f.project, frame: frameFromDefaults(initialDefaults) });
        let reached!: () => void;
        const waiting = new Promise<void>(resolve => { reached = resolve; });
        const gate = new Promise<void>(resolve => { release = resolve; });
        const projectRoot = path.join(f.directory, 'production', 'projects');
        fs.mkdir = (async (...args: Parameters<typeof fs.mkdir>) => {
            if (path.dirname(String(args[0])) === projectRoot && path.basename(String(args[0])) !== f.project.id) {
                reached();
                await gate;
            }
            return originalMkdir(...args);
        }) as typeof fs.mkdir;
        creation = f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        await waiting;
        const updated = await f.call<ProductionProject>('projects.update', { id: f.project.id, patch: {
                title: '新项目名称', aspectRatio: '9:16', createFormatVersion: true,
                automationPolicy: { mode: 'manual', maxSubmissions: 800, maxRetries: 2 },
            } });
        const latestDefaults = normalizeFrameCreation({
            settings: { ...initialDefaults.settings, count: 2, targetDurationSec: 180 }, notes: '新的分集模板',
        });
        updated.frame = frameFromDefaults(latestDefaults);
        f.store.put('project', updated.id, updated);
        await f.call('episodes.update', { id: updated.id, number: 4 });
        release();
        const episode = await creation;
        const stored = f.store.get<ProductionProject>('project', episode.id)!;
        assert.deepEqual({
            title: stored.title, exportPreset: stored.exportPreset,
            automationPolicy: stored.automationPolicy, creationDefaults: stored.frame!.creationDefaults,
            scriptSettings: stored.frame!.scriptSettings, scriptNotes: stored.frame!.scriptNotes,
        }, {
            title: updated.title, exportPreset: updated.exportPreset,
            automationPolicy: updated.automationPolicy, creationDefaults: latestDefaults,
            scriptSettings: latestDefaults.settings, scriptNotes: latestDefaults.notes,
        });
        assert.equal(episode.episodeNumber, 5);
        assert.equal(episode.aspectRatio, '9:16');
        assert.equal(episode.formatVersionId, updated.formatVersionId);
        assert.deepEqual(episode.canvasSize, { width: 1080, height: 1920 });
        assert.equal(episode.exportPreset, 'portrait');
        assert.deepEqual(episode.shots, []);
    }
    finally {
        fs.mkdir = originalMkdir;
        release?.();
        await creation?.catch(() => undefined);
        await f.close();
    }
});
test('新增分集等待目录期间项目归档，事务拒绝写入新分集', async () => {
    const f = await fixture();
    const originalMkdir = fs.mkdir;
    let release!: () => void;
    let creation: Promise<ProductionProject> | undefined;
    try {
        let reached!: () => void;
        const waiting = new Promise<void>(resolve => { reached = resolve; });
        const gate = new Promise<void>(resolve => { release = resolve; });
        const projectRoot = path.join(f.directory, 'production', 'projects');
        fs.mkdir = (async (...args: Parameters<typeof fs.mkdir>) => {
            if (path.dirname(String(args[0])) === projectRoot && path.basename(String(args[0])) !== f.project.id) {
                reached();
                await gate;
            }
            return originalMkdir(...args);
        }) as typeof fs.mkdir;
        creation = f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        await waiting;
        await f.call('projects.archive', { id: f.project.id });
        const rejected = assert.rejects(creation, /项目已移入回收站，未创建分集/);
        release();
        await rejected;
        assert.equal(f.store.list('project').length, 1);
        assert.ok(f.store.get<ProductionProject>('project', f.project.id)!.archivedAt);
    }
    finally {
        fs.mkdir = originalMkdir;
        release?.();
        await creation?.catch(() => undefined);
        await f.close();
    }
});
test('旧项目画幅和提示词正规化不视为共享编辑，修改集名保留各集确认', async () => {
    const f = await fixture();
    try {
        const legacy = baseProject(f.project.id);
        delete legacy.aspectRatio;
        legacy.assets[0].prompt = '少女站立。约束：不能出现文字';
        f.store.put('project', legacy.id, legacy);
        const second = await f.call<ProductionProject>('episodes.create', { projectId: legacy.id });
        await f.call('episodes.update', { id: second.id, title: 'Renamed' });
        const state = await f.call<ProductionState>('state');
        const root = state.projects.find(project => project.id === legacy.id)!;
        assert.equal(root.shots[0].stale, false);
        assert.equal(root.shots[0].videoPath, legacy.shots[0].videoPath);
        assert.equal(root.aspectRatio, '16:9');
    }
    finally {
        await f.close();
    }
});
test('唯一分集从1改为3只更新编号和默认集名，ID、内容、素材与任务保持', async () => {
    const f = await fixture();
    try {
        const original = { ...baseProject(f.project.id), episodeNumber: 1, episodeTitle: '第1集' };
        f.store.put('project', original.id, original);
        const task: ProductionTask = { id: 'kept-video', projectId: original.id, targetId: 'shot', kind: 'video', status: 'completed', prompt: 'Original prompt', inputRevisionIds: ['original'], filePath: 'original.mp4', createdAt: stamp, updatedAt: stamp };
        f.store.put('task', task.id, task);
        const directory = f.service.projectRoot(original.id);
        const changed = await f.call<ProductionProject>('episodes.update', { id: original.id, number: 3 });
        assert.equal(changed.id, original.id);
        assert.equal(changed.episodeNumber, 3);
        assert.equal(changed.episodeTitle, '第3集');
        const stored = f.store.get<ProductionProject>('project', original.id)!;
        assert.deepEqual({ ...stored, episodeNumber: original.episodeNumber, episodeTitle: original.episodeTitle, updatedAt: original.updatedAt }, original);
        assert.deepEqual(f.store.get('task', task.id), task);
        assert.equal(f.service.projectRoot(original.id), directory);
        const listed = await f.call<{
            episodes: Array<{
                id: string;
                number: number;
            }>;
        }>('episodes.list', { projectId: original.id });
        assert.deepEqual(listed.episodes.map(item => [item.id, item.number]), [[original.id, 3]]);
        const created = await f.call<ProductionProject>('episodes.create', { projectId: original.id });
        assert.equal(created.episodeNumber, 4);
    }
    finally {
        await f.close();
    }
});
test('分集改号保留自定义剧情集名，旧编号集名可同步，纯改名不改编号', async () => {
    const f = await fixture();
    try {
        await f.call('episodes.update', { id: f.project.id, title: '厨房初见' });
        const changed = await f.call<ProductionProject>('episodes.update', { id: f.project.id, number: 3 });
        assert.equal(changed.episodeTitle, '厨房初见');
        assert.equal(changed.episodeNumber, 3);
        const renamed = await f.call<ProductionProject>('episodes.update', { id: f.project.id, title: '重逢' });
        assert.equal(renamed.episodeNumber, 3);
        assert.equal(renamed.episodeTitle, '重逢');
        await f.call('episodes.update', { id: f.project.id, title: '第8集' });
        const kept = await f.call<ProductionProject>('episodes.update', { id: f.project.id, number: 4 });
        assert.equal(kept.episodeTitle, '第8集');
        assert.equal(kept.episodeNumber, 4);
        const normalized = await f.call<ProductionProject>('episodes.update', { id: f.project.id, number: 8 });
        assert.equal(normalized.episodeTitle, '第8集');
        assert.equal(normalized.episodeNumber, 8);
        const reset = await f.call<ProductionProject>('episodes.update', { id: f.project.id, title: '' });
        assert.equal(reset.episodeNumber, 8);
        assert.equal(reset.episodeTitle, '第8集');
    }
    finally {
        await f.close();
    }
});
test('重号、非法编号和非法集名整体拒绝，不会部分修改元数据或其他集', async () => {
    const f = await fixture();
    try {
        const second = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        const original = f.store.get<ProductionProject>('project', f.project.id)!;
        const sibling = f.store.get<ProductionProject>('project', second.id)!;
        await assert.rejects(f.call('episodes.update', { id: f.project.id, number: 2, title: '不能写入' }), /已存在/);
        for (const number of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '3', null]) {
            await assert.rejects(f.call('episodes.update', { id: f.project.id, number, title: '不能写入' }), /正安全整数|制作参数无效：payload 取值或结构无效/);
            assert.deepEqual(f.store.get('project', f.project.id), original);
        }
        await assert.rejects(f.call('episodes.update', { id: f.project.id, number: 3, title: 'x'.repeat(121) }), /分集名称/);
        assert.deepEqual(f.store.get('project', f.project.id), original);
        assert.deepEqual(f.store.get('project', second.id), sibling);
    }
    finally {
        await f.close();
    }
});
test('同系列并发改号或新增分集保持唯一，其他系列允许相同编号', async () => {
    const f = await fixture();
    try {
        const second = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        const results = await Promise.allSettled([f.call('episodes.update', { id: f.project.id, number: 4 }), f.call('episodes.update', { id: second.id, number: 4 })]);
        assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
        assert.equal(results.filter(item => item.status === 'rejected').length, 1);
        const [created] = await Promise.all([f.call<ProductionProject>('episodes.create', { projectId: f.project.id }), f.call('episodes.update', { id: second.id, number: 5 })]);
        assert.equal(created.episodeNumber, 6);
        const listed = await f.call<{
            episodes: Array<{
                number: number;
            }>;
        }>('episodes.list', { projectId: f.project.id });
        assert.deepEqual(listed.episodes.map(item => item.number), [4, 5, 6]);
        const foreign = await f.call<ProductionProject>('projects.create', { title: 'Other series' });
        assert.equal((await f.call<ProductionProject>('episodes.update', { id: foreign.id, number: 4 })).episodeNumber, 4);
    }
    finally {
        await f.close();
    }
});
test('晚到的制作快照保存保留当前新编号和集名，编号达到上限拒绝自动新增', async () => {
    const f = await fixture();
    try {
        const repository = createEpisodeRepository({ store: f.store, root: path.join(f.directory, 'production/projects'), normalize: value => value, timestamp: () => stamp, emit() { } });
        const late = repository.get(f.project.id);
        await f.call('episodes.update', { id: f.project.id, number: 3, title: '新剧情集名' });
        late.script = 'Late finished script';
        repository.save(late);
        const current = repository.get(f.project.id);
        assert.equal(current.episodeNumber, 3);
        assert.equal(current.episodeTitle, '新剧情集名');
        assert.equal(current.script, 'Late finished script');
        await f.call('episodes.update', { id: f.project.id, number: Number.MAX_SAFE_INTEGER });
        const before = await fs.readdir(path.join(f.directory, 'production/projects'));
        await assert.rejects(f.call('episodes.create', { projectId: f.project.id }), /安全整数上限/);
        assert.deepEqual(await fs.readdir(path.join(f.directory, 'production/projects')), before);
        assert.equal(f.store.list('project').length, 1);
    }
    finally {
        await f.close();
    }
});
test('共享资产不同字段合并与同时追加版本不丢失，采用变更仅使引用该资产的各集失效', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-episode-shared-'));
    const store = new Store(directory);
    try {
        const root = baseProject('root');
        store.put('project', root.id, root);
        const child = { ...baseProject('child'), parentProjectId: root.id, episodeNumber: 2, episodeTitle: 'Second' };
        store.put('project', child.id, child);
        const unused = { ...baseProject('unused'), parentProjectId: root.id, episodeNumber: 3, shots: [{ ...root.shots[0], assetIds: ['different'] }] };
        store.put('project', unused.id, unused);
        let count = 1;
        const repository = createEpisodeRepository({ store, root: directory, normalize: project => project, timestamp: () => `2026-10-30T00:00:${String(count++).padStart(2, '0')}.000Z`, emit() { } });
        const first = repository.get(root.id);
        const second = repository.get(child.id);
        first.assets[0].revisions.push({ id: 'new-one', number: 2, imagePath: '/new-one.png', prompt: '', changeRequest: '', createdAt: stamp });
        second.assets[0].revisions.push({ id: 'new-two', number: 2, imagePath: '/new-two.png', prompt: '', changeRequest: '', createdAt: stamp });
        repository.save(first);
        repository.save(second);
        const revisions = repository.get(root.id).assets[0].revisions;
        assert.deepEqual(revisions.map(item => item.id), ['original', 'new-one', 'new-two']);
        assert.deepEqual(revisions.map(item => item.number), [1, 2, 3]);
        assert.equal(store.get<ProductionProject>('project', child.id)?.assets, undefined);
        const conflictA = repository.get(root.id);
        const conflictB = repository.get(child.id);
        conflictA.assets[0].description = 'Changed A';
        conflictB.assets[0].description = 'Changed B';
        repository.save(conflictA);
        assert.throws(() => repository.save(conflictB), /其他分集更新/);
        const adopted = repository.get(child.id);
        adopted.assets[0].adoptedRevisionId = 'new-two';
        repository.save(adopted);
        for (const id of [root.id, child.id]) {
            assert.equal(repository.get(id).shots[0].stale, true);
            assert.equal(repository.get(id).shots[0].videoPath, 'original.mp4');
        }
        assert.equal(repository.get(unused.id).shots[0].stale, false);
        const late = repository.get(child.id);
        late.shots[0].title = 'Late result';
        repository.save(late);
        assert.equal(repository.get(root.id).shots[0].title, 'Shot');
        assert.equal(repository.get(child.id).shots[0].title, 'Late result');
    }
    finally {
        store.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test('many shared assets preserve order, concurrent versions and conflict protection when merging indexed revisions', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-episode-many-assets-'));
    const store = new Store(directory);
    try {
        const root = baseProject('root');
        root.assets = Array.from({ length: 100 }, (_, assetIndex) => ({ ...root.assets[0], id: `asset-${assetIndex}`, name: `Asset ${assetIndex}`, revisions: Array.from({ length: 24 }, (_, revisionIndex) => ({ id: `revision-${revisionIndex}`, number: revisionIndex + 1, imagePath: `/assets/${assetIndex}/${revisionIndex}.png`, prompt: '', changeRequest: '', createdAt: stamp })), adoptedRevisionId: 'revision-0' }));
        store.put('project', root.id, root);
        store.put('project', 'child', { ...baseProject('child'), parentProjectId: root.id });
        const repository = createEpisodeRepository({ store, root: directory, normalize: project => project, timestamp: () => stamp, emit() { } });
        const first = repository.get(root.id), second = repository.get('child');
        for (const asset of first.assets) {
            asset.description = 'First episode metadata';
            asset.revisions.push({ id: 'first-added', number: 25, imagePath: '/first.png', prompt: '', changeRequest: '', createdAt: stamp });
        }
        for (const asset of second.assets) {
            asset.prompt = 'Second episode prompt';
            asset.revisions.push({ id: 'second-added', number: 25, imagePath: '/second.png', prompt: '', changeRequest: '', createdAt: stamp });
        }
        repository.save(first);
        repository.save(second);
        const merged = repository.get(root.id);
        assert.deepEqual(merged.assets.map(asset => asset.id), root.assets.map(asset => asset.id));
        for (const asset of merged.assets) {
            assert.equal(asset.description, 'First episode metadata');
            assert.equal(asset.prompt, 'Second episode prompt');
            assert.deepEqual(asset.revisions.map(revision => revision.id), [...root.assets[0].revisions.map(revision => revision.id), 'first-added', 'second-added']);
            assert.deepEqual(asset.revisions.map(revision => revision.number), Array.from({ length: 26 }, (_, index) => index + 1));
        }
        const removing = repository.get(root.id), editing = repository.get('child');
        removing.assets[99].revisions = removing.assets[99].revisions.filter(revision => revision.id !== 'second-added');
        editing.assets[99].revisions.at(-1)!.prompt = 'Concurrent edit';
        repository.save(editing);
        assert.throws(() => repository.save(removing), /资产版本已更新，不能移除/);
        assert.equal(repository.get(root.id).assets[99].revisions.at(-1)!.prompt, 'Concurrent edit');
    }
    finally {
        store.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test('revision numbering reflects earlier edits and appends before deletions while asset and revision order remain stable', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-episode-numbering-'));
    const store = new Store(directory);
    try {
        const root = baseProject('root');
        root.assets[0].revisions = [1, 7, 9].map(number => ({ id: `revision-${number}`, number, imagePath: `/revision-${number}.png`, prompt: '', changeRequest: '', createdAt: stamp }));
        root.assets[0].adoptedRevisionId = 'revision-1';
        root.assets.push({ ...root.assets[0], id: 'removed' }, { ...root.assets[0], id: 'last' });
        store.put('project', root.id, root);
        const repository = createEpisodeRepository({ store, root: directory, normalize: project => project, timestamp: () => stamp, emit() { } });
        const edited = repository.get(root.id), asset = edited.assets[0];
        asset.revisions[2].number = 3;
        asset.revisions.push({ ...asset.revisions[0], id: 'new-first', number: 999 });
        asset.revisions[1].number = 2;
        asset.revisions = [asset.revisions[0], asset.revisions[2], asset.revisions[1], asset.revisions[3], { ...asset.revisions[0], id: 'new-second', number: 999 }];
        asset.revisions = asset.revisions.filter(revision => revision.id !== 'revision-1');
        edited.assets = [asset, edited.assets[2], { ...edited.assets[2], id: 'appended' }];
        repository.save(edited);
        const current = repository.get(root.id);
        assert.deepEqual(current.assets.map(value => value.id), ['hero', 'last', 'appended']);
        assert.deepEqual(current.assets[0].revisions.map(revision => revision.id), ['revision-7', 'revision-9', 'new-first', 'new-second']);
        assert.deepEqual(current.assets[0].revisions.map(revision => revision.number), [2, 3, 4, 5]);
        const renumbered = repository.get(root.id), revisions = renumbered.assets[0].revisions;
        renumbered.assets[0].revisions = [{ ...revisions[0], id: 'new-third' }, ...revisions, { ...revisions[0], id: 'new-fourth' }];
        renumbered.assets[0].revisions.find(revision => revision.id === 'new-first')!.number = 99;
        repository.save(renumbered);
        assert.deepEqual(repository.get(root.id).assets[0].revisions.map(revision => revision.number), [2, 3, 99, 5, 6, 100]);
    }
    finally {
        store.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test('分集只读取登记共享素材，不能读取兄弟未登记文件或其他项目；镜头引用返回准确执行ID', async () => {
    const f = await fixture();
    try {
        const second = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        const third = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        const other = await f.call<ProductionProject>('projects.create', { title: 'Other' });
        const sharedFile = path.join(f.service.projectRoot(f.project.id), 'original.png');
        await fs.writeFile(sharedFile, 'shared');
        const privateFile = path.join(f.service.projectRoot(third.id), 'private.mp4');
        await fs.writeFile(privateFile, 'private');
        const external = path.join(f.service.projectRoot(other.id), 'secret.png');
        await fs.writeFile(external, 'external');
        const sharedAlias = path.join(f.service.projectRoot(second.id), 'shared-alias.png');
        await fs.symlink(sharedFile, sharedAlias);
        const owner = baseProject(f.project.id);
        f.store.put('project', f.project.id, owner);
        const raw = f.store.get<ProductionProject>('project', second.id)!;
        raw.shots = [{ ...baseProject('x').shots[0], id: 'second-shot' }];
        f.store.put('project', second.id, raw);
        assert.equal((await f.service.resolveAsset(second.id, sharedFile)).filename, await fs.realpath(sharedFile));
        assert.equal((await f.service.resolveAsset(second.id, sharedAlias)).filename, await fs.realpath(sharedFile));
        await assert.rejects(f.service.resolveAsset(second.id, privateFile), /不属于当前/);
        await assert.rejects(f.service.resolveAsset(second.id, external), /不属于当前/);
        const externalAlias = path.join(f.service.projectRoot(f.project.id), 'external-alias.png');
        await fs.symlink(external, externalAlias);
        owner.assets[0].revisions.push({ ...owner.assets[0].revisions[0], id: 'external-alias', imagePath: externalAlias });
        f.store.put('project', f.project.id, owner);
        await assert.rejects(f.service.resolveAsset(second.id, externalAlias), /不在所属项目目录/);
        const usage = await f.call<Array<{
            projectId: string;
            shotId: string;
        }>>('episodes.assetUsage', { projectId: second.id, assetId: 'hero' });
        assert.deepEqual(usage.map(item => [item.projectId, item.shotId]), [[f.project.id, 'shot'], [second.id, 'second-shot']]);
        await assert.rejects(f.call('episodes.assetUsage', { projectId: second.id, assetId: 'foreign' }), /素材|资产/);
    }
    finally {
        await f.close();
    }
});
test('任务中心根项目汇总全组，指定分集只显示本集和共享图片任务', async () => {
    const f = await fixture();
    try {
        const second = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        const third = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        const other = await f.call<ProductionProject>('projects.create', { title: 'Other' });
        const task = (id: string, projectId: string, kind: ProductionTask['kind'], targetId: string): ProductionTask => ({
            id, projectId, kind, targetId, status: 'running', prompt: '', inputRevisionIds: [], createdAt: stamp, updatedAt: stamp,
        });
        f.store.put('task', 'root-video', task('root-video', f.project.id, 'video', 'shot'));
        f.store.put('task', 'second-video', task('second-video', second.id, 'video', 'second-shot'));
        f.store.put('task', 'third-video', task('third-video', third.id, 'video', 'third-shot'));
        f.store.put('task', 'root-image', task('root-image', f.project.id, 'image', 'hero'));
        f.store.put('task', 'other-video', task('other-video', other.id, 'video', 'shot'));
        const group = await f.call<{
            items: Array<{
                source: {
                    id: string;
                };
            }>;
            total: number;
        }>('tasks.list', { scopeProjectId: f.project.id, filter: 'all' });
        assert.equal(group.total, 4);
        assert.deepEqual(new Set(group.items.map(item => item.source.id)), new Set(['root-video', 'second-video', 'third-video', 'root-image']));
        const episode = await f.call<{
            items: Array<{
                source: {
                    id: string;
                };
            }>;
            total: number;
        }>('tasks.list', { scopeProjectId: second.id, episodeId: second.id, filter: 'all' });
        assert.equal(episode.total, 2);
        assert.deepEqual(new Set(episode.items.map(item => item.source.id)), new Set(['second-video', 'root-image']));
        await assert.rejects(f.call('tasks.list', { scopeProjectId: second.id, episodeId: other.id, filter: 'all' }), /分集不属于当前项目/);
        for (const id of ['root-video', 'second-video', 'third-video', 'root-image']) {
            const ended = f.store.get<ProductionTask>('task', id)!;
            f.store.put('task', id, { ...ended, status: 'completed' });
        }
        const childDone = await f.call<{
            counts: {
                all: number;
                done: number;
            };
            clearableKeys: string[];
        }>('tasks.list', { scopeProjectId: second.id, filter: 'all' });
        assert.deepEqual(childDone.counts, { all: 2, active: 0, attention: 0, done: 2 });
        assert.deepEqual(new Set(childDone.clearableKeys), new Set(['media:second-video', 'media:root-image']));
        await f.call('taskHistory.archive', { keys: childDone.clearableKeys });
        const childAfter = await f.call<{
            total: number;
            clearedKeys: string[];
        }>('tasks.list', { scopeProjectId: second.id, filter: 'all' });
        assert.equal(childAfter.total, 0);
        assert.deepEqual(new Set(childAfter.clearedKeys), new Set(childDone.clearableKeys));
        const groupAfter = await f.call<{
            items: Array<{
                source: {
                    id: string;
                };
            }>;
        }>('tasks.list', { scopeProjectId: f.project.id, filter: 'all' });
        assert.deepEqual(new Set(groupAfter.items.map(item => item.source.id)), new Set(['root-video', 'third-video']));
        assert.equal((await f.call<{
            total: number;
        }>('tasks.list', { scopeProjectId: other.id, filter: 'all' })).total, 1);
    }
    finally {
        await f.close();
    }
});
test('异步视频查询晚到只写入原执行集，期间编辑其他集不会串结果', async () => {
    let complete!: (result: VideoResult) => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const adapters: ProductionAdapters = {
        imageGenerate: async () => { throw new Error('unexpected image submission'); },
        videoSubmit: async () => { throw new Error('unexpected video submission'); },
        videoQuery: async () => { entered(); return new Promise<VideoResult>(resolve => { complete = resolve; }); },
        videoProbe: async () => ({ ready: true, detail: '' }),
        videoLogin: async () => ({ detail: '' }),
        videoLoginCheck: async () => ({ connected: false, detail: '' }),
    };
    const f = await fixture(adapters);
    try {
        const second = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        f.store.put('project', f.project.id, baseProject(f.project.id));
        f.store.put('project', second.id, { ...baseProject(second.id), parentProjectId: f.project.id, episodeNumber: 2 });
        const output = path.join(f.service.projectRoot(second.id), 'late-result.mp4');
        await writeTestVideo(output);
        const task: ProductionTask = { id: 'late-video', projectId: second.id, targetId: 'shot', kind: 'video', status: 'pending', remoteId: 'original-remote', submissionState: 'submitted', prompt: '', inputRevisionIds: [], createdAt: stamp, updatedAt: stamp };
        f.store.put('task', task.id, task);
        const query = f.call<ProductionTask>('tasks.query', { id: task.id });
        await started;
        await f.call('scripts.save', { projectId: f.project.id, text: 'Root edited while episode 2 waits' });
        complete({ status: 'completed', remoteId: 'original-remote', filePath: output });
        assert.equal((await query).projectId, second.id);
        const state = await f.call<ProductionState>('state');
        const root = state.projects.find(project => project.id === f.project.id)!;
        const episode = state.projects.find(project => project.id === second.id)!;
        assert.equal(root.script, 'Root edited while episode 2 waits');
        assert.notEqual(root.shots[0].adoptedTaskId, task.id);
        assert.equal(episode.shots[0].adoptedTaskId, task.id);
        assert.equal(episode.shots[0].videoPath, output);
    }
    finally {
        await f.close();
    }
});
test('分集恢复与共享采用或本集编辑冲突时拒绝覆盖，保留新状态及实际剪辑文件', async () => {
    for (const conflict of ['assets', 'script'] as const) {
        const f = await fixture();
        try {
            const second = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
            const root = baseProject(f.project.id);
            root.aspectRatio = '16:9';
            root.assets[0].revisions.push({ id: 'next', number: 2, imagePath: 'next.png', prompt: '', changeRequest: '', createdAt: stamp });
            f.store.put('project', root.id, root);
            const child = { ...baseProject(second.id), parentProjectId: root.id, episodeNumber: 2 };
            child.openFilm = { projectPath: 'edit/openfilm', filmPath: 'edit/openfilm/film.html', hash: 'original', aspectRatio: '16:9', updatedAt: stamp };
            f.store.put('project', child.id, child);
            const folder = path.join(f.service.projectRoot(child.id), 'edit/openfilm');
            await fs.mkdir(folder, { recursive: true });
            const map = JSON.stringify({ schema: 1, projectId: child.id, aspectRatio: '16:9', clips: [], dependencyHash: '' });
            await fs.writeFile(path.join(folder, 'project-map.json'), map);
            await fs.writeFile(path.join(folder, 'film.html'), filmHtml({ stage: { w: 1920, h: 1080 }, tracks: [] }));
            const snapshot = await f.call<{
                id: string;
            }>('projects.snapshot.create', { projectId: child.id });
            const editedFilm = filmHtml({ stage: { w: 320, h: 180 }, tracks: [] });
            await fs.writeFile(path.join(folder, 'film.html'), editedFilm);
            const restore = f.call('projects.snapshot.restore', { projectId: child.id, snapshotId: snapshot.id });
            const mutation = conflict === 'assets'
                ? f.call('assets.adopt', { projectId: root.id, assetId: 'hero', revisionId: 'next' })
                : f.call('scripts.save', { projectId: child.id, text: 'Concurrent current script' });
            const [restored, changed] = await Promise.allSettled([restore, mutation]);
            assert.equal(changed.status, 'fulfilled');
            assert.equal(restored.status, 'rejected');
            if (restored.status === 'rejected')
                assert.match(String(restored.reason), /恢复期间.*变化/);
            const current = (await f.call<ProductionState>('state')).projects.find(project => project.id === child.id)!;
            if (conflict === 'assets') {
                assert.equal(current.assets[0].adoptedRevisionId, 'next');
                assert.equal(current.shots[0].stale, true);
            }
            else
                assert.equal(current.script, 'Concurrent current script');
            assert.equal(await fs.readFile(path.join(folder, 'film.html'), 'utf8'), editedFilm);
            assert.equal(await fs.readFile(path.join(folder, 'project-map.json'), 'utf8'), map);
            assert.equal(current.versionSnapshots?.length, 1);
        }
        finally {
            await f.close();
        }
    }
});
test('无并发的分集恢复还原本集正文并保留其他集内容及共享版本', async () => {
    const f = await fixture();
    try {
        const second = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        f.store.put('project', f.project.id, baseProject(f.project.id));
        f.store.put('project', second.id, { ...baseProject(second.id), parentProjectId: f.project.id, episodeNumber: 2 });
        const snapshot = await f.call<{
            id: string;
        }>('projects.snapshot.create', { projectId: second.id });
        await f.call('scripts.save', { projectId: second.id, text: 'New script' });
        const restored = await f.call<ProductionProject>('projects.snapshot.restore', { projectId: second.id, snapshotId: snapshot.id });
        assert.equal(restored.script, 'Original script');
        assert.equal(restored.assets[0].adoptedRevisionId, 'original');
        assert.equal(restored.versionSnapshots?.length, 2);
        const root = (await f.call<ProductionState>('state')).projects.find(project => project.id === f.project.id)!;
        assert.equal(root.script, 'Original script');
        assert.equal(root.shots[0].stale, false);
    }
    finally {
        await f.close();
    }
});
test('归档与清理守卫所有分集，连接隔离资料库后可整组备份且清理不影响其他项目', async () => {
    const f = await fixture();
    try {
        const second = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id });
        const other = await f.call<ProductionProject>('projects.create', { title: 'Other' });
        const task: ProductionTask = { id: 'pending', projectId: second.id, targetId: 'shot', kind: 'video', status: 'unknown', prompt: '', inputRevisionIds: [], createdAt: stamp, updatedAt: stamp };
        f.store.put('task', task.id, task);
        await assert.rejects(f.call('projects.archive', { id: f.project.id }), /进行中或结果不明/);
        f.store.delete('task', task.id);
        f.store.put('assistant-chat-submission', 'pending-chat', { id: 'pending-chat', projectId: second.id, state: 'pending' });
        await assert.rejects(f.call('projects.archive', { id: f.project.id }), /待回报/);
        f.store.delete('assistant-chat-submission', 'pending-chat');
        await f.connectNas();
        const backup = await f.call<import('../src/shared/storage-types').ProjectBackupInfo>('storage.backup', { projectId: second.id });
        assert.equal(backup.episodeCount, 2);
        assert.equal(backup.projectId, f.project.id);
        const manifest = JSON.parse(await fs.readFile(path.join(backup.path, 'manifest.json'), 'utf8'));
        assert.equal(manifest.schema, 2);
        assert.deepEqual(manifest.projectIds, [f.project.id, second.id]);
        await f.call('projects.archive', { id: second.id });
        assert.equal((await f.call<ProductionState>('state')).archivedProjects?.length, 2);
        await f.call('projects.restore', { id: second.id });
        assert.equal((await f.call<ProductionState>('state')).projects.length, 3);
        await f.call('projects.archive', { id: f.project.id });
        for (const project of [f.project, second, other]) {
            f.store.put('assistant-draft-video-check', `${project.id}:shot`, { projectId: project.id, taskId: 'reviewed-video', signature: 'checked' });
            f.store.put('frame-legacy-state', `${project.id}:migration`, { projectId: project.id, original: project });
        }
        await f.call('projects.purge', { id: f.project.id, confirmation: 'Series' });
        assert.equal(f.store.get('project', f.project.id), undefined);
        assert.equal(f.store.get('project', second.id), undefined);
        assert.ok(f.store.get('project', other.id));
        assert.equal(f.store.get('assistant-draft-video-check', `${f.project.id}:shot`), undefined);
        assert.equal(f.store.get('assistant-draft-video-check', `${second.id}:shot`), undefined);
        assert.ok(f.store.get('assistant-draft-video-check', `${other.id}:shot`));
        assert.equal(f.store.get('frame-legacy-state', `${f.project.id}:migration`), undefined);
        assert.equal(f.store.get('frame-legacy-state', `${second.id}:migration`), undefined);
        assert.ok(f.store.get('frame-legacy-state', `${other.id}:migration`));
        await assert.rejects(fs.stat(path.join(f.directory, 'production/projects', second.id)), /ENOENT/);
        assert.ok(await fs.stat(f.service.projectRoot(other.id)));
    }
    finally {
        await f.close();
    }
});
