import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '../../src/renderer/production/shared';
import { FrameWorkflow } from '../../src/renderer/production/frame/FrameWorkflow';
import type { FrameState, FrameVideoProgram } from '../../src/shared/frame-types';
import type { FrameStoryVersion, FrameStoryWorkspace } from '../../src/shared/frame-story';
import type { FrameStoryUpdateTask, FrameStoryUpdateSummary } from '../../src/shared/frame-story-update';
import type { ProductionProject } from '../../src/shared/production-types';
import '../../src/renderer/styles.css';
import '../../src/renderer/production.css';
type TaskStatus = FrameStoryUpdateTask['status'];
type Invocation = {
    action: string;
    payload: Record<string, unknown>;
    transport: 'read' | 'mutation';
};
declare global {
    interface Window {
        __storyMode?: string;
        __storyUi: {
            calls: Invocation[];
            dirty: boolean;
            persist(status: TaskStatus): void;
            remount(): void;
            switchProject(id: string): void;
            deferRead(): void;
            releaseRead(): void;
            deferList(): void;
            releaseList(): void;
            task(): FrameStoryUpdateTask;
        };
    }
}
const at = '2026-11-17T00:00:00Z';
const story = (projectId: string): FrameStoryVersion => ({ version: 1, id: 'story-current', projectId, createdAt: at, scriptText: '新版正文', scriptSignature: 'current-script', sourceUnits: [{ id: 'unit-current', text: '新版正文' }], shots: [{ id: 'shot-current', order: 0, title: '修改后的镜头', scriptSegment: '新版正文', duration: 6, prompt: '', assetIds: [], stale: false }], creative: { styleGoal: '' }, fingerprint: 'current-fingerprint', mappings: [], mappingRevision: 0 });
const oldStory: FrameStoryVersion = { ...story('project'), id: 'story-before', scriptText: '原版正文', fingerprint: 'old-fingerprint', shots: [{ ...story('project').shots[0], id: 'shot-before', title: '修改前的镜头', scriptSegment: '原版正文' }] };
const program: FrameVideoProgram = { id: 'program', revision: 1, createdAt: at, inputSignature: 'assets', scriptText: '原版正文', notes: '', route: 'direct', storySnapshot: oldStory, manualRequirements: [{ id: 'manual-keep', text: '保留人工已核对的创作要求', locked: true }], segments: [{ id: 'segment', title: '当前片段', order: 0, duration: 6, prompt: '已保存的提示词', sourceShotIds: ['shot-before'], referenceAssetIds: [], continuityMode: 'independent', route: 'direct' }] };
const state: FrameState = { frame: { version: 1, programs: [program], selectedProgramId: program.id, productionRoute: 'direct' }, program, readySegmentIds: [], signatures: { assets: 'assets' }, previsTasks: [] };
const manuscriptOnly = window.__storyMode === 'manuscript';
const sourceMode = window.__storyMode === 'style' || window.__storyMode === 'shots' || manuscriptOnly;
const project = (id: string): ProductionProject => ({ id, title: id === 'project' ? '测试项目' : '另一项目', script: sourceMode && !manuscriptOnly ? '原版正文' : '新版正文', brief: '', styleGoal: window.__storyMode === 'style' ? '新的风格目标' : '', scriptRevisions: [], references: [], shots: sourceMode ? oldStory.shots.map(shot => window.__storyMode === 'shots' ? { ...shot, action: '修改了镜头动作' } : shot) : story(id).shots, timeline: [], musicVolume: 1, createdAt: at, updatedAt: at, assets: [], frame: state.frame });
const task = (id: string, projectId: string, status: TaskStatus): FrameStoryUpdateTask => ({ id, projectId, requestId: 'request-' + id, requestSignature: 'signature', revision: 2, status, phase: 'matching', source: story(projectId), basedOnProgram: program, expectedProgramId: program.id, manualRequirements: program.manualRequirements!, budget: { maxModelCalls: 7, modelCalls: 3, maxMediaSubmissions: 0, mediaSubmissions: 0 }, requirements: [], matches: [], candidateAssetIds: [], candidateReferences: [], decisions: [], appliedDecisionIds: [], media: [], preservationConflicts: [], historical: false, createdAt: at, updatedAt: at });
const records = new Map<string, FrameStoryUpdateTask>();
if (window.__storyMode !== 'empty' && !sourceMode)
    for (let index = 0; index < (window.__storyMode === 'pages' ? 21 : 1); index++) {
        const value = task('saved-' + index, 'project', window.__storyMode === 'unknown' ? 'waiting' : 'paused');
        if (index === 20)
            value.source = oldStory;
        records.set(value.id, value);
    }
if (window.__storyMode === 'unknown') {
    const saved = records.get('saved-0')!;
    saved.requirements = [{ id: 'requirement', kind: 'character', name: '需要的主体', traits: {}, evidence: { projectId: 'project', storyId: saved.source.id, sourceIds: ['shot-current'], quote: '新版正文', rationale: '按当前来源核对' }, candidateSubjectIds: [], status: 'needs-review' }];
    saved.matches = [{ id: 'match', requirementId: 'requirement', subjectId: 'subject', rationale: '已选对应主体', source: 'human', createdAt: at }];
    saved.media = [{ requirementId: 'requirement', assetId: 'subject', requestId: 'original-request', status: 'unknown', reason: '原请求待核对' }];
}
const calls: Invocation[] = [];
let refresh = () => { }, changeProject = (_id: string) => { }, readRelease: (() => void) | undefined, listRelease: (() => void) | undefined, deferRead = false, deferList = false;
const summary = (value: FrameStoryUpdateTask): FrameStoryUpdateSummary => ({ id: value.id, revision: value.revision, status: value.status, phase: value.phase, storyId: value.source.id, basedOnProgramId: value.expectedProgramId, budget: value.budget, historical: value.historical, createdAt: value.createdAt, updatedAt: value.updatedAt });
const dispatch = async (action: string, payload: Record<string, unknown>, transport: Invocation['transport']) => {
    calls.push({ action, payload, transport });
    const projectId = String(payload.projectId || 'project');
    if (action === 'frame.state')
        return structuredClone(state);
    if (action === 'frame.story.read' && sourceMode)
        return { currentScriptSignature: manuscriptOnly ? 'edited-manuscript' : oldStory.scriptSignature, stories: [oldStory], selectedStoryId: oldStory.id, currentStatus: manuscriptOnly ? 'complete' : 'awaiting-breakdown', comparisons: [] };
    if (action === 'frame.story.read')
        return { currentScriptSignature: 'current-script', stories: [oldStory, story(projectId)], selectedStoryId: 'story-current', currentStatus: 'complete', comparisons: [{ storyId: 'story-current', previousStoryId: 'story-before', changes: [{ scope: 'story', previousIds: ['story-before'], nextIds: ['story-current'], relation: 'modified', fields: [{ path: ['scriptText'], beforeJson: '"原版正文"', afterJson: '"新版正文"' }] }, { scope: 'shot', previousIds: ['shot-before'], nextIds: ['shot-current'], relation: 'modified', fields: [{ path: ['scriptSegment'], beforeJson: '"原版正文"', afterJson: '"新版正文"' }] }] }] } satisfies FrameStoryWorkspace;
    if (action === 'frame.storyUpdate.list') {
        const offset = Number(payload.offset || 0), items = [...records.values()].filter(row => row.projectId === projectId).sort((first, second) => second.updatedAt.localeCompare(first.updatedAt)), value = { items: items.slice(offset, offset + 20).map(summary), total: items.length, offset, limit: 20 };
        if (deferList) {
            deferList = false;
            await new Promise<void>(resolve => listRelease = resolve);
        }
        return value;
    }
    if (action === 'frame.storyUpdate.read') {
        const value = structuredClone(records.get(String(payload.taskId))!);
        if (deferRead) {
            deferRead = false;
            await new Promise<void>(resolve => readRelease = resolve);
        }
        return value;
    }
    if (action === 'frame.program.workspace')
        return { programId: program.id, revision: program.revision, segments: [{ segmentId: 'segment', signature: 'segment-signature', ready: false, blockers: [] }] };
    if (action === 'frame.library.read')
        return { ownerProjectId: projectId, expectedRevision: 'library-revision', entries: [], requirements: [], matches: [], operations: [], total: 0, requirementTotal: 0, operationTotal: 0, offset: 0 };
    if (action === 'frame.storyUpdate.start') {
        const value = task('new-update', projectId, 'running');
        value.updatedAt = '2026-11-17T01:00:00Z';
        value.budget = { ...(payload.budget as {
                maxModelCalls: number;
                maxMediaSubmissions: number;
            }), modelCalls: 0, mediaSubmissions: 0 };
        records.set(value.id, value);
        return structuredClone(value);
    }
    if (action === 'frame.storyUpdate.pause' || action === 'frame.storyUpdate.resume') {
        const value = records.get(String(payload.taskId))!;
        value.status = action.endsWith('pause') ? 'paused' : 'running';
        value.revision++;
        return structuredClone(value);
    }
    if (action === 'frame.storyUpdate.attachMedia')
        return structuredClone(records.get(String(payload.taskId))!);
    throw Error('Unexpected fixture command: ' + action);
};
window.studio = { call: async (channel: string, input: unknown) => channel === 'production.call' ? dispatch((input as {
        action: string;
    }).action, (input as {
        payload: Record<string, unknown>;
    }).payload, 'read') : 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/aL5sAAAAASUVORK5CYII=' } as never;
window.__storyUi = { calls, dirty: false, persist(status) { const value = [...records.values()].find(row => row.id === 'new-update') || records.get('saved-0')!; value.status = status; value.revision++; if (status === 'completed') {
        value.phase = 'completed';
        value.candidateProgramId = 'candidate';
        value.plan = { overview: '候选依据新正文重新规划', segments: [{ id: 'candidate-segment', title: '新版片段', duration: 6, prompt: '候选新提示词', sourceShotIds: ['shot-current'], requirementIds: [], continuityMode: 'independent', startState: '', endState: '' }], preservationConflicts: [] };
    } refresh(); }, remount() { }, switchProject(id) { changeProject(id); }, deferRead() { deferRead = true; }, releaseRead() { readRelease?.(); }, deferList() { deferList = true; }, releaseList() { listRelease?.(); }, task() { return structuredClone([...records.values()].at(-1)!); } };
function Harness() {
    const [projectId, setProjectId] = useState('project'), [epoch, setEpoch] = useState(0), [mountId, setMountId] = useState(0);
    refresh = () => setEpoch(value => value + 1);
    changeProject = setProjectId;
    window.__storyUi.remount = () => setMountId(value => value + 1);
    const value: React.ContextType<typeof Context> = { project: { ...project(projectId), updatedAt: at + epoch }, tasks: [], batches: [], settings: { image: { baseUrl: '', model: '', hasKey: false, size: 'auto', quality: 'auto' }, video: { cliPath: '', model: '', ratio: '16:9', resolution: '720p' }, wechat: { baseUrl: '', enabled: false, connected: false }, movieSearchUrl: '' }, busy: '', act: (async (action: string, payload: Record<string, unknown> = {}) => dispatch(action, payload, 'mutation')) as never, dirty() { }, hasUnsaved: () => window.__storyUi.dirty, hasUnsavedScope: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { } };
    return <Context.Provider value={value}><FrameWorkflow key={mountId} initialStage="prompts"/></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
