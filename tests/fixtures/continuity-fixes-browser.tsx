// Isolated fixture: every IPC is mocked, no model or media service is invoked.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CodexDock } from '../../src/renderer/assistant/ResultChat';
import { citationRequest, projectOutputs } from '../../src/renderer/assistant/result-target';
import { FrameWorkflow } from '../../src/renderer/production/frame/FrameWorkflow';
import { FrameVideos } from '../../src/renderer/production/frame/FrameProgram';
import { Context } from '../../src/renderer/production/shared';
import type { ProductionProject, ProductionTask } from '../../src/shared/production-types';
import type { FrameState } from '../../src/shared/frame-types';
import type { AssistantChatMessage } from '../../src/shared/assistant-conversations';
import '../../src/renderer/production.css';
import '../../src/renderer/production/frame/frame.css';
import '../../src/renderer/production/frame/screenplay-workspace.css';
import '../../src/renderer/styles.css';
const at = '2026-11-07T00:00:00Z';
const mode = new URLSearchParams(location.search).get('mode');
const completedRetake = mode === 'codex-retake-preview';
const videoChat = completedRetake || mode === 'codex-video' || mode === 'codex-video-legacy';
const project: ProductionProject = { id: 'continuity', title: '恢复测试', brief: '', styleGoal: '', script: '屋外下雨。', assets: [], shots: [], references: [], scriptRevisions: [], timeline: [], musicVolume: .2, createdAt: at, updatedAt: at, frame: { version: 1, programs: [] } };
const videoProgram: NonNullable<FrameState['program']> = { id: 'program', route: 'direct', revision: 1, createdAt: at, scriptText: '屋外下雨。', inputSignature: 'sig', notes: '', segments: [{ id: 'segment', title: '雨停之后', order: 1, duration: 10, prompt: '她收伞。', sourceShotIds: [], referenceAssetIds: [] }] };
const videoTasks: ProductionTask[] = videoChat ? [1, 2].map(number => ({
    id: 'video-' + number, projectId: project.id, targetId: 'segment', targetType: 'segment', kind: 'video', status: 'completed',
    frame: { segmentId: 'segment', programId: 'program', inputSignature: 'sig' }, prompt: '她收伞。', filePath: '/mock-' + number + '.mp4', inputRevisionIds: [], createdAt: at.replace('07T', '0' + number + 'T'), updatedAt: at
} as ProductionTask)) : [];
if (videoChat) {
    project.script = '屋外下雨。';
    project.frame!.programs = [videoProgram];
}
if (new URLSearchParams(location.search).get('mode') === 'assets') {
    const revision = { id: 'hero-current', number: 2, imagePath: '/mock.png', prompt: '', changeRequest: '', createdAt: at };
    project.assets = [{ id: 'hero', name: '林音', kind: 'character', purpose: 'identity', description: '', prompt: '', revisions: [revision], adoptedRevisionId: revision.id }, { id: 'coat', name: '雨衣', kind: 'character', purpose: 'look', parentAssetId: 'hero', description: '', prompt: '', revisions: [{ ...revision, id: 'coat-old', sourceRevisionIds: ['hero-old'] }], adoptedRevisionId: 'coat-old' }];
    project.shots = [{ id: 'shot', order: 1, title: '门前', scriptSegment: '推开门', prompt: '开门', duration: 8, assetIds: ['coat'], stale: false }];
}
const calls: Array<{
    action: string;
    payload: any;
}> = [], events = new Set<(event: any) => void>();
const history: AssistantChatMessage[] = Array.from({ length: videoChat ? 0 : 125 }, (_, i) => ({ id: 'm' + (i + 1), sequence: i + 1, role: i % 2 ? 'assistant' : 'user', text: `消息 ${i + 1}：` + '这是一条用于验证滚动位置和历史加载的完整对话。'.repeat(3), createdAt: at }));
if (completedRetake) {
    const source = videoTasks[0];
    for (const [number, requestId] of [[3, 'retake'], [4, 'later-retake']] as const) {
        videoTasks.push({ ...source, id: 'video-' + number, filePath: '/mock-' + number + '.webm', createdAt: at.replace('07T', '0' + number + 'T'),
            frame: { ...source.frame!, revision: { requestId, sourceTaskId: source.id, imageHashes: [] } } });
    }
    history.push({ id: 'retake-result', role: 'assistant', text: '镜头多停留一拍。', createdAt: at, result: { filesCount: 0,
            videoRevision: { projectId: project.id, segmentId: 'segment', taskId: source.id, requestId: 'retake', prompt: '她先停一拍，再收伞。', summary: '镜头多停留一拍。' } } });
}
if (mode === 'codex-video-legacy') {
    const priorScript = projectOutputs(project, videoTasks).find(row => row.key === 'script:current')!;
    history.push({ id: 'prior-user', role: 'user', text: citationRequest('1', [priorScript]), createdAt: at });
    localStorage.setItem('codex-dock:chat:continuity:citations', '["script:current"]');
}
declare global {
    interface Window {
        __continuity: {
            calls: typeof calls;
            failOlder: boolean;
            publish: () => void;
            task: (patch: Partial<ProductionTask>) => void;
        };
    }
}
window.__continuity = { calls, failOlder: false, publish() { history.push({ ...history[124], id: 'm' + (history.length + 1), sequence: history.length + 1, text: '新的消息' }); events.forEach(fn => fn({ type: 'production' })); }, task() { } };
const call = async (action: string, payload: any = {}) => {
    if (action === 'production.call')
        return call(payload.action, payload.payload);
    calls.push({ action, payload });
    if (action === 'workbench.state')
        return { selectedProject: project, tasks: [] };
    if (action === 'workbench.shell')
        return { projects: [], archivedProjects: [], selectedProjectId: project.id, pendingProjectCleanup: 0, settings: { image: { baseUrl: '', model: '', hasKey: false, quality: 'auto', size: 'auto' }, video: { cliPath: '', model: '', resolution: '720p', ratio: '16:9' }, wechat: { enabled: false, connected: false, baseUrl: '' }, movieSearchUrl: '' } };
    if (action === 'workbench.project')
        return { selectedProject: project, tasks: videoTasks, batches: [] };
    if (action === 'workbench.projectActivity')
        return { tasks: [], batches: [] };
    if (action === 'frame.state')
        return { frame: project.frame, previsTasks: [], confirmed: { script: true, shots: true, assets: false, prompts: false, video: false, edit: false }, ready: { script: true, shots: true, assets: false, prompts: false, video: false, edit: false }, signatures: { script: 's', shots: 'sh', assets: 'as' }, readySegmentIds: [] };
    if (action === 'production.asset' && completedRetake)
        return '/fixture-media' + payload.path;
    if (action === 'production.asset')
        return 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#ded2f5"/></svg>');
    if (videoChat && action === 'conversations.create')
        return {id:'chat', projectId:project.id, title:'复看测试', messageCount:0, messageRevision:0, preview:'', createdAt:at, updatedAt:at};
    if (action === 'conversations.get') {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (payload.before && window.__continuity.failOlder)
            throw Error('历史读取失败，请重试');
        const end = payload.before ? history.findIndex(msg => msg.id === payload.before) : history.length, start = Math.max(0, end - 60);
        return { conversation: { id: 'chat', projectId: project.id, title: '对话', messageCount: history.length, messageRevision: history.length, createdAt: at, updatedAt: at, preview: '' }, messages: history.slice(start, end), before: start > 0 ? history[start].id : undefined };
    }
    if (videoChat && action === 'conversations.message') {
        const requestId='chat-'+payload.requestId;
        history.push({ id: 'user-' + history.length, sequence:history.length+1, role: 'user', text: payload.text, reference: payload.reference, requestId, createdAt: at });
        if (payload.reference?.revisionId === 'video-1')
            history.push({ id: 'answer-' + history.length, sequence:history.length+1, role: 'assistant', requestId, text: '镜头多停留一拍。', createdAt: at, result: {
                    filesCount: 0, videoRevision: { projectId: project.id, segmentId: 'segment', taskId: 'video-1', requestId: 'retake', prompt: '她先停一拍，再收伞。', summary: '镜头多停留一拍。' }
                } });
        if (history.length === 1)
            history.push({ id: 'older-provider', sequence:2, role: 'assistant', text: '请先在设置中配置模型地址、模型名称和密钥', createdAt: at }, { id: 'provider', sequence:3, role: 'assistant', requestId, text: '项目：测试 / 第1集\n本轮执行已保存，暂时无法继续：请先在设置中配置模型地址、模型名称和密钥。想接着做直接说一声，会从现有状态接着处理。', createdAt: at });
        events.forEach(fn => fn({ type: 'production' }));
        return { accepted: true, conversationId: payload.id };
    }
    if (action.startsWith('tasks.'))
        return { ok: true };
    throw Error('Unexpected isolated IPC ' + action);
};
window.studio = { call, onEvent: (fn: (event: any) => void) => { events.add(fn); return () => events.delete(fn); } } as never;
function Harness() {
    const mode = new URLSearchParams(location.search).get('mode');
    const [profile, setProfile] = useState({ baseUrl: 'https://fixture.invalid/v1', model: 'shared-text', hasKey: false });
    const [task, setTask] = useState<ProductionTask>({ id: 'video-task', projectId: project.id, targetId: 'segment', targetType: 'segment', kind: 'video', status: 'pending', queuePaused: true, remoteId: 'remote-original', submissionState: 'submitted', prompt: '视频', inputRevisionIds: [], createdAt: at, updatedAt: at });
    window.__continuity.task = patch => setTask(current => ({ ...current, ...patch }));
    const state = { frame: project.frame, program: videoChat ? videoProgram : { id: 'program', segments: [{ id: 'segment', title: '雨停之后', order: 1, duration: 10, prompt: '完整的视频提示词', referenceAssetIds: [] }] }, confirmed: { script: true, shots: true, assets: true, prompts: true }, ready: { prompts: true }, signatures: {}, readySegmentIds: [] } as unknown as FrameState;
    const context = { project, tasks: videoChat ? videoTasks : [task], batches: [], busy: '', act: call, dirty() { }, hasUnsaved: () => false, goToStage() { }, settings: {}, scriptVersion: null, loadScriptVersion() { } } as unknown as React.ContextType<typeof Context>;
    localStorage.setItem('codex-dock:chat:' + project.id, 'chat');
    return <Context.Provider value={context}><div className="app-shell"><div className="workspace"><main><div className="page"><section className="production-root"><div className="frame-workflow frame-horizontal"><main className="frame-main"><h1>{mode === 'video' || videoChat ? '视频生成' : '对话恢复'}</h1>{mode === 'assets' ? <FrameWorkflow initialStage="assets"/> : mode === 'video' || videoChat ? <FrameVideos state={state} run={call}/> : null}{(mode === 'chat' || videoChat) && <CodexDock currentProject={project.id} onOpenProject={(projectId, stage, focus) => calls.push({ action: 'openProject', payload: { projectId, stage, focus } })} modelConnection={{ profile, save: async (input) => {
                    calls.push({ action: 'settings.saveTextModel', payload: { baseUrl: input.baseUrl, model: input.model, includesKey: !!input.apiKey } });
                    setProfile({ baseUrl: input.baseUrl, model: input.model, hasKey: !!input.apiKey || profile.hasKey });
                } }}/>}</main></div></section></div></main></div></div></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
