import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameWorkflow } from '../../src/renderer/production/frame/FrameWorkflow';
import { Context, type Action } from '../../src/renderer/production/shared';
import type { FrameState } from '../../src/shared/frame-types';
import type { ProductionProject, ProductionTask } from '../../src/shared/production-types';
const at = '2026-11-09T00:00:00Z';
const calls: Array<{
    action: string;
    payload?: Record<string, unknown>;
}> = [];
let project: ProductionProject = { id: 'auto-status', title: '自动制作状态测试', brief: '一段原创故事', styleGoal: '', script: '人物在窗边停下。', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: .2, createdAt: at, updatedAt: at, frame: { version: 1, programs: [] } };
let state: FrameState;
let tasks: ProductionTask[] = [];
let update: () => void;
let unsaved = false;
let revision = 0;
function scenario(kind: string) {
    project = { ...project, updatedAt: String(++revision), frame: { ...project.frame!, automation: { id: 'run', status: 'paused', stage: 'assets', detail: '已暂停；已提交任务保留，远端生成不因此取消。', startedAt: at, updatedAt: at, maxSubmissions: 5, maxRetries: 1, submissionBaseline: 20, maxModelCalls: 10, modelCallBaseline: 30, inputSignature: 'input', attempts: {}, taskIds: [] } } };
    state = { frame: project.frame!, signatures: { script: 'script' }, readySegmentIds: [], automationUsage: { submissions: 2, modelCalls: 4, projectSubmissions: 22, projectSubmissionLimit: 500 } };
    tasks = [];
    unsaved = false;
    if (kind === 'failure')
        state.frame.automation!.detail = '自动检查待处理：主角参考图与本镜不一致，请先核对。';
    if (kind === 'budget') {
        state.frame.automation!.detail = '本轮文字调用预算已用完';
        state.automationUsage!.modelCalls = 10;
    }
    if (['submission-budget', 'project-submission-budget', 'all-budgets'].includes(kind)) {
        state.frame.automation!.stage = 'prompts';
        state.frame.automation!.detail = '已有制作方案待核对';
        if (kind !== 'project-submission-budget')
            state.automationUsage!.submissions = 5;
        if (kind !== 'submission-budget')
            state.automationUsage!.projectSubmissions = 500;
        if (kind === 'all-budgets')
            state.automationUsage!.modelCalls = 10;
    }
    if (kind === 'retry') {
        state.frame.automation!.retryExhausted = true;
        state.frame.automation!.detail = '当前不合格候选已达到本轮内容修复上限';
        state.frame.automation!.attempts = { 'repair:image:person': 1 };
    }
    if (['unknown', 'cancelled-remote', 'failed-unknown', 'resolved', 'foreign-unknown'].includes(kind)) {
        state.frame.automation!.stage = 'video';
        state.frame.automation!.detail = '原生成请求结果不明，请先查询或人工核对';
        tasks = [{ id: 'original', projectId: project.id, targetId: 'segment', kind: 'video', status: 'unknown', submissionState: 'unknown', prompt: '', inputRevisionIds: [], createdAt: at, updatedAt: at }];
        if (kind === 'cancelled-remote') {
            tasks[0].status = 'cancelled';
            delete tasks[0].submissionState;
            tasks[0].remoteId = 'original-remote';
        }
        if (kind === 'failed-unknown')
            tasks[0].status = 'failed';
        if (kind === 'resolved')
            tasks[0].remoteResolution = 'completed';
        if (kind === 'foreign-unknown')
            tasks[0].projectId = 'another-project';
    }
    if (kind === 'white') {
        state.frame.automation!.stage = 'previs';
        state.frame.automation!.detail = '白模已完成自动检查，请人工预览并采用准确版本后继续自动制作。';
        state.previsTasks = [{ id: 'white', projectId: project.id, programId: 'program', segmentId: 'segment', revision: 1, status: 'review', phase: 'review', createdAt: at, updatedAt: at, sourceSignature: 'source', notes: '', current: true }];
    }
    if (kind === 'restart')
        state.frame.automation!.detail = '上次运行已中断；继续前核对原任务，不自动重新提交。';
    if (kind === 'no-usage')
        delete state.automationUsage;
    if (kind === 'running')
        state.frame.automation!.status = 'running';
    if (kind === 'unsaved')
        unsaved = true;
    update?.();
}
scenario('manual');
window.studio = { call: async () => structuredClone(state), onEvent: () => () => { }, pathForFile: () => '' } as typeof window.studio;
declare global {
    interface Window {
        __automationStatus: {
            scenario: (kind: string) => void;
            calls: typeof calls;
        };
    }
}
window.__automationStatus = { scenario, calls };
function Harness() {
    const [, setVersion] = useState(0);
    update = () => setVersion(value => value + 1);
    const act = (async (action: string, payload: Record<string, unknown> = {}) => { calls.push({ action, payload }); return structuredClone(project) as never; }) as Action;
    const context: React.ContextType<typeof Context> = { project, tasks, batches: [], busy: '', act, settings: { image: { baseUrl: '', model: 'fixture', hasKey: false, quality: 'auto', size: 'auto' }, video: { cliPath: '', model: 'fixture', resolution: '480p', ratio: '16:9' }, wechat: { enabled: false, baseUrl: '', connected: false }, movieSearchUrl: '' }, dirty: () => { }, hasUnsaved: () => unsaved, goToStage: () => { }, scriptVersion: null, loadScriptVersion: () => { } };
    return <Context.Provider value={context}><FrameWorkflow initialStage="script"/></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
