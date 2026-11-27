import './creative-workspace-browser';
import type { FramePromptTask, FrameState, FrameVideoProgram } from '../../src/shared/frame-types';
import type { ProductionProject, ProductionTask, ProductionWorkbenchState } from '../../src/shared/production-types';
// Runs the real App -> ProductionView -> FrameWorkflow using only an isolated IPC mock.
declare global {
    interface Window {
        __programWait: {
            calls: Array<{
                action: string;
                payload: Record<string, unknown>;
            }>;
            releaseSubmission: () => void;
            finish: (status: 'completed' | 'failed' | 'interrupted') => void;
            image: (running: boolean) => void;
            frameReads: () => number;
            activityReads: () => number;
        };
    }
}
const original = window.studio.call.bind(window.studio);
const originalSubscribe = window.studio.onEvent.bind(window.studio);
const listeners = new Set<() => void>();
const calls: Window['__programWait']['calls'] = [];
const now = '2026-11-09T08:00:00.000Z';
let project: ProductionProject | undefined;
let promptTask: FramePromptTask | undefined;
let program: FrameVideoProgram | undefined;
let submit: ((task: FramePromptTask) => void) | undefined;
let imageRunning = false, frameReads = 0, activityReads = 0;
const imageTask: ProductionTask = { id: 'background-image', projectId: 'preview-0', kind: 'image', targetId: 'fixture-street', status: 'running', prompt: '', inputRevisionIds: [], createdAt: now, updatedAt: now };
function notify() { listeners.forEach(listener => listener()); }
window.__programWait = { calls, releaseSubmission() { submit?.(structuredClone(promptTask!)); submit = undefined; }, finish(status) {
        if (!promptTask)
            return;
        promptTask = { ...promptTask, status, updatedAt: new Date().toISOString() };
        if (status === 'completed') {
            program = { id: 'finished-program', revision: 1, inputSignature: 'preview-assets', scriptText: project!.script, notes: '', createdAt: now, segments: [{ id: 'segment-1', title: '走廊来信', order: 0, duration: 10, prompt: '保留信封与门口的光线。', sourceShotIds: [], referenceAssetIds: ['fixture-street'] }] };
            project!.frame!.programs = [program];
            project!.frame!.selectedProgramId = program.id;
        }
        // Deliberately no production event: the lightweight global activity owner must keep polling off-page.
    }, image(running) { imageRunning = running; notify(); }, frameReads: () => frameReads, activityReads: () => activityReads };
window.studio.onEvent = (fn => { const callback = () => fn({ type: 'production' }); listeners.add(callback); const unsubscribe = originalSubscribe(fn); return () => { listeners.delete(callback); unsubscribe(); }; }) as typeof window.studio.onEvent;
window.studio.call = (async (method, request) => {
    if (method !== 'production.call')
        return original(method, request);
    const { action, payload = {} } = request as {
        action: string;
        payload?: Record<string, unknown>;
    };
    calls.push({ action, payload });
    if (action === 'frame.program.generate') {
        promptTask = { id: 'long-program-task', projectId: String(payload.projectId), status: 'running', phase: 'planning', segmentIndex: 0, inputSignature: 'preview-assets', notes: String(payload.notes || ''), createdAt: now, updatedAt: now, completedSegments: 0, totalSegments: 2 };
        if (new URLSearchParams(location.search).has('instantProgram'))
            return structuredClone(promptTask);
        return new Promise<FramePromptTask>(resolve => { submit = resolve; });
    }
    if (action === 'workbench.frameActivity') {
        activityReads++;
        return promptTask?.status === 'running' ? [{ id: `frame-prompt:${promptTask.id}`, title: '正在生成制作方案', projectId: promptTask.projectId, project: project?.title || '', action: 'frame.program.generate' }] : [];
    }
    if (action === 'workbench.activity')
        return imageRunning ? [{ ...imageTask, projectTitle: project?.title || '雨夜来信', targetName: '街角站台' }] : [];
    const result = await original(method, request);
    if (action === 'workbench.state' || action === 'workbench.shell' || action === 'workbench.project' || action === 'workbench.projectActivity') {
        const state = result as ProductionWorkbenchState;
        if (state.selectedProject) {
            project = state.selectedProject;
            const titles = (action === 'workbench.project' ? await original(method, { action: 'workbench.shell', payload: { selectedProjectId: project.id } }) : state) as ProductionWorkbenchState;
            project.title = titles.projects.find(row => row.id === project!.id)?.title || project.title;
            project.frame!.clearedStages = ['script', 'shots', 'assets'];
            const asset = project.assets[0];
            if (asset) {
                asset.adoptedRevisionId = asset.revisions.at(-1)?.id;
                project.shots = [{ id: 'fixture-shot', order: 1, title: '街角站台', scriptSegment: project.script, prompt: '街角站台', duration: 10, assetIds: [asset.id], stale: false }];
            }
        }
        if (action === 'workbench.project') {
            const detail = result as {
                selectedProject: ProductionProject | null;
                selectionError?: string;
                batches: unknown[];
            };
            return { ...detail, tasks: imageRunning ? [imageTask] : [] };
        }
        if (action === 'workbench.projectActivity')
            return { tasks: imageRunning ? [imageTask] : [], batches: [] };
        return { ...state, tasks: imageRunning ? [imageTask] : [], workspaceTasks: imageRunning ? [imageTask] : [] };
    }
    if (action === 'frame.state') {
        if (action === 'frame.state')
            frameReads++;
        return { ...result as FrameState, ready: { script: true, shots: true, assets: true, prompts: false, video: false, edit: false, ...(result as FrameState).ready }, program: program && payload.projectId === promptTask?.projectId ? program : undefined, promptTask: promptTask && payload.projectId === promptTask.projectId ? structuredClone(promptTask) : undefined, signatures: { script: 'preview-script', shots: 'preview-shots', assets: 'preview-assets', ...(program ? { prompts: 'preview-prompts' } : {}) } };
    }
    return result;
}) as typeof window.studio.call;
