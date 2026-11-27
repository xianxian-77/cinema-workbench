import React, { useState } from 'react';
import '../../src/renderer/styles.css';
import { createRoot } from 'react-dom/client';
import { ProductionView } from '../../src/renderer/ProductionView';
import type { ProductionProject, ProductionProjectSummary, ProductionSettings, ProductionWorkbenchState, ProductionTask } from '../../src/shared/production-types';
import type { Bootstrap } from '../../src/shared/types';
import type { FrameContentSettings } from '../../src/shared/frame-types';
import { blocksGeneration, taskIsProcessing, taskNeedsAttention } from '../../src/shared/task-state';
type RecordedCall = {
    action: string;
    payload: Record<string, unknown>;
};
declare global {
    interface Window {
        __frameGenerationMode: 'existing' | 'create' | 'images' | 'concurrent';
        __frameGenerationPaged?: boolean;
        __frameGenerationTest: {
            calls: RecordedCall[];
            project: () => ProductionProject | null;
            submitImage: (assetId: string) => void;
            finishImage: (assetId: string, status: 'completed' | 'failed') => void;
            finishImageSilently: (assetId: string, status: 'completed' | 'failed') => void;
            finishPlan: (error?: string) => void;
        };
    }
}
const at = '2026-10-31T00:00:00Z';
const initialSettings: FrameContentSettings = { count: 2, targetDurationSec: 90, density: 'brisk', pacing: { stage_weights: [6, 15, 25, 39, 15] } };
const serviceSettings: ProductionSettings = {
    image: { baseUrl: '', model: 'fixture', hasKey: false, quality: 'auto', size: 'auto' },
    video: { cliPath: '', model: 'fixture', resolution: '480p', ratio: '16:9' },
    wechat: { enabled: false, baseUrl: '', connected: false }, movieSearchUrl: '',
};
function emptyProject(): ProductionProject {
    return { id: 'failure-regression', title: '生成失败回归', brief: '厨师在忙乱的厨房中找到自己的节奏。', styleGoal: '', aspectRatio: '16:9',
        script: '', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: 0.2,
        createdAt: at, updatedAt: at, frame: { version: 1, programs: [], scriptSettings: initialSettings, scriptNotes: '保留结尾停顿' } };
}
let project = window.__frameGenerationMode !== 'create' ? emptyProject() : null;
if (['images', 'concurrent'].includes(window.__frameGenerationMode) && project) {
    project.script = '已采用的完整故事。';
    project.assets = ['甲', '乙'].map(name => ({ id: name, name, kind: 'character', description: '人物', prompt: '人物', adoptedRevisionId: name + 'v1', revisions: [{ id: name + 'v1', number: 1, imagePath: '/fixture.png', prompt: '人物', changeRequest: '', createdAt: at }] }));
}
const otherProject: ProductionProject = { ...emptyProject(), id: 'other-project', title: '第二项目', script: '第二个故事', assets: [{ id: '丙', kind: 'character', name: '丙', description: '人物', prompt: '人物', adoptedRevisionId: '丙v1', revisions: [{ id: '丙v1', number: 1, imagePath: '/fixture.png', prompt: '人物', changeRequest: '', createdAt: at }] }] };
const allProjects = () => [...(project ? [project] : []), ...(window.__frameGenerationMode === 'concurrent' ? [otherProject] : [])];
const calls: RecordedCall[] = [];
let finishPlan: ((error?: string) => void) | undefined;
const tasks: ProductionTask[] = [], imageRequests = new Map<string, (task: ProductionTask) => void>();
const events = new Set<(event: any) => void>();
const notify = () => events.forEach(callback => callback({ type: 'production' }));
function summary(value: ProductionProject): ProductionProjectSummary {
    return { id: value.id, episodeNumber: 1, episodeTitle: '', title: value.title, brief: value.brief, aspectRatio: value.aspectRatio || '16:9',
        automationPolicy: { mode: 'manual', maxSubmissions: 20, maxRetries: 0 }, createdAt: at, updatedAt: at,
        shotCount: 0, assetCount: value.assets.length, readyAssetCount: value.assets.length, coverPaths: [], nextStage: ['images', 'concurrent'].includes(window.__frameGenerationMode) ? 2 : 0, blockerCount: 0, formatLocked: false };
}
async function operation(action: string, payload: Record<string, unknown>) {
    calls.push({ action, payload });
    if (action === 'workbench.activity')
        return structuredClone(tasks.filter(task => ['pending', 'running'].includes(task.status)).map(task => ({ ...task, projectTitle: allProjects().find(item => item.id === task.projectId)?.title || '', targetName: allProjects().flatMap(item => item.assets).find(asset => asset.id === task.targetId)?.name || '' })));
    if (action === 'workbench.shell' || action === 'workbench.state') {
        const selected = allProjects().find(p => p.id === payload.selectedProjectId) || null;
        const state: ProductionWorkbenchState = { projects: allProjects().map(summary), archivedProjects: [], selectedProjectId: selected?.id || null,
            selectedProject: selected, pendingProjectCleanup: 0, tasks: tasks.filter(t => t.projectId === selected?.id), workspaceTasks: window.__frameGenerationPaged ? tasks.filter(blocksGeneration) : tasks,
            ...(window.__frameGenerationPaged ? { workspaceTaskCounts: { attention: tasks.filter(taskNeedsAttention).length, processing: tasks.filter(taskIsProcessing).length, completed: tasks.filter(task => task.status === 'completed' && !taskNeedsAttention(task)).length } } : {}), batches: [], settings: serviceSettings };
        if (action === 'workbench.state')
            return structuredClone(state);
        const { selectedProject: _selectedProject, tasks: _tasks, batches: _batches, ...shell } = state;
        return structuredClone(shell);
    }
    if (action === 'workbench.project') {
        const selected = allProjects().find(p => p.id === payload.projectId);
        if (!selected)
            return { selectedProject: null, selectionError: '此项目或分集已不存在', tasks: [], batches: [] };
        return structuredClone({ selectedProject: selected, tasks: tasks.filter(t => t.projectId === selected.id), batches: [] });
    }
    if (action === 'workbench.projectActivity')
        return structuredClone({ tasks: tasks.filter(t => t.projectId === payload.projectId), batches: [] });
    if (action === 'workbench.tasks') {
        const filtered = tasks.filter(task => payload.filter === 'attention' ? taskNeedsAttention(task) : payload.filter === 'processing' ? taskIsProcessing(task) : task.status === 'completed' && !taskNeedsAttention(task));
        const offset = Number(payload.offset || 0), limit = Number(payload.limit || 20);
        return structuredClone({ items: filtered.slice(offset, offset + limit), offset, total: filtered.length, hasMore: offset + limit < filtered.length });
    }
    if (action === 'workbench.usage') {
        const boundaries = payload.boundaries as number[];
        return { days: boundaries.slice(0, -1).map((start, index) => ({ start, end: boundaries[index + 1], milliseconds: 0, missing: 0 })), ranges: [], total: 0, offset: Number(payload.offset || 0), hasMore: false };
    }
    if (action === 'frame.state')
        return { frame: project!.frame, readySegmentIds: [], signatures: {}, confirmed: { script: ['images', 'concurrent'].includes(window.__frameGenerationMode), shots: ['images', 'concurrent'].includes(window.__frameGenerationMode), assets: false, prompts: false, video: false, edit: false } };
    if (action === 'frame.asset.updateReferences') {
        const target = allProjects().find(item => item.id === payload.projectId);
        if (!target?.frame || !target.assets.some(asset => asset.id === payload.assetId))
            throw Error('Unknown fixture asset reference target');
        const assetId = String(payload.assetId), previous = target.frame.assetReferences?.[assetId];
        target.frame.assetReferences = { ...target.frame.assetReferences, [assetId]: { ...previous, assetIds: payload.referenceAssetIds as string[], notes: String(payload.notes || ''), ...(payload.creativeReferenceIds !== undefined ? { creativeReferenceIds: payload.creativeReferenceIds as string[] } : {}) } };
        return structuredClone(target);
    }
    if (action === 'assets.generate')
        return new Promise<ProductionTask>(resolve => imageRequests.set(String(payload.assetId), resolve));
    if (action === 'frame.asset.plan')
        return new Promise((resolve, reject) => { finishPlan = error => { if (error) {
            reject(new Error(error));
            return;
        } const target = allProjects().find(p => p.id === payload.projectId)!; target.assets.find(a => a.id === payload.assetId)!.prompt = '新的角色提示词'; resolve(structuredClone(target)); }; });
    if (action === 'projects.create') {
        if (project)
            throw new Error('Test must not create the same project twice');
        const config = payload.frameConfig as {
            settings: FrameContentSettings;
            notes: string;
        };
        project = { ...emptyProject(), title: String(payload.title), brief: String(payload.brief), initialSetup: payload.initialSetup as "generate" | "import", frame: { ...emptyProject().frame!, scriptSettings: config.settings, scriptNotes: config.notes } };
        return { ...structuredClone(project), creation: { scriptPrepared: false } };
    }
    if (action === 'projects.update' && project) {
        const patch = payload.patch as any;
        if (patch.setupFormat) {
            const { width, height, policy } = patch.setupFormat;
            project.canvasSize = { width, height };
            project.frameProductionPolicy = policy;
        }
        if (patch.finishSetup)
            delete project.initialSetup;
        return structuredClone(project);
    }
    if (action === 'assistant.status' || action === 'conversations.list')
        return [];
    throw new Error(`Unexpected mock action: ${action}`);
}
window.studio = {
    call: async (method: string, request: {
        action: string;
        payload?: Record<string, unknown>;
    }) => {
        if (method === 'production.asset')
            return 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="150"><rect width="200" height="150" fill="#51cdbc"/></svg>');
        if (method !== 'production.call')
            throw new Error(`Unexpected mock method: ${method}`);
        return operation(request.action, request.payload || {});
    },
    onEvent: callback => { events.add(callback); return () => { events.delete(callback); }; },
    pathForFile: () => { throw new Error('Unexpected fixture file access'); },
} as typeof window.studio;
window.__frameGenerationTest = {
    calls, project: () => project,
    submitImage(assetId) {
        const resolve = imageRequests.get(assetId);
        if (!resolve)
            throw Error('No pending image request');
        const task: ProductionTask = { id: 'image-' + assetId, projectId: allProjects().find(p => p.assets.some(a => a.id === assetId))!.id, kind: 'image', targetId: assetId, status: 'pending', submissionState: 'submitted', remoteId: 'remote-' + assetId, prompt: '人物', inputRevisionIds: [], createdAt: at, updatedAt: at };
        tasks.push(task);
        imageRequests.delete(assetId);
        resolve(structuredClone(task));
        notify();
    },
    finishImage(assetId, status) { const task = tasks.find(t => t.targetId === assetId)!; task.status = status; notify(); },
    finishImageSilently(assetId, status) { const task = tasks.find(t => t.targetId === assetId)!; task.status = status; },
    finishPlan(error) { if (!finishPlan)
        throw Error('No pending plan'); const finish = finishPlan; finishPlan = undefined; finish(error); },
};
const bootstrap = { skills: [], jobs: [], settings: {}, releases: [], dependencies: [], version: 'test' } as unknown as Bootstrap;
const noop = () => { };
function Harness() { const [active, setActive] = useState(true), [openRequest, setOpenRequest] = useState<{
    projectId: string;
    at: number;
} | null>(null); return <><button onClick={() => setActive(value => !value)}>切换测试模块</button>{window.__frameGenerationPaged && <button onClick={() => setOpenRequest({ projectId: '', at: Date.now() })}>返回创作台</button>}<section hidden={!active}><ProductionView active={active} data={bootstrap} pickedMovie={null} onMovieConsumed={noop} onDirtyChange={noop} onOpenTasks={noop} openRequest={openRequest} onOpenConsumed={() => setOpenRequest(null)}/></section></>; }
createRoot(document.getElementById('root')!).render(<React.StrictMode><Harness /></React.StrictMode>);
