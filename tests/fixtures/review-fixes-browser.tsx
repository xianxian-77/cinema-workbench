// Isolated regression fixture; every IPC call is mocked. Never invokes live services.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameAssets } from '../../src/renderer/production/frame/FrameAssets';
import { EditingPanel } from '../../src/renderer/production/TimelineWorkbench';
import { CreateView } from '../../src/renderer/pages/CreatePage';
import { CodexDock } from '../../src/renderer/assistant/ResultChat';
import { Context, type ProductionFocus } from '../../src/renderer/production/shared';
import { useButtonFeedback } from '../../src/renderer/app/useButtonFeedback';
import type { ProductionAsset, ProductionProject } from '../../src/shared/production-types';
import type { Bootstrap } from '../../src/shared/types';
import type { OpenFilmProjectInfo } from '../../src/shared/openfilm-types';
import '../../src/renderer/production.css';
import '../../src/renderer/production/frame/frame.css';
import '../../src/renderer/production/frame/screenplay-workspace.css';
import '../../src/renderer/styles.css';
const calls: Array<{
    action: string;
    payload: any;
}> = [];
const dirty = new Set<string>();
declare global {
    interface Window {
        __reviewFixes: {
            calls: typeof calls;
            fail: boolean;
            editPatch: (patch: Partial<OpenFilmProjectInfo>) => void;
            deferBrief: boolean;
            completeBrief: () => void;
            focus: (focus: ProductionFocus) => void;
            dirty: () => boolean;
        };
    }
}
window.__reviewFixes = { calls, fail: false, editPatch(patch) { Object.assign(edit, patch); }, deferBrief: false, completeBrief() { }, focus() { }, dirty: () => dirty.size > 0 };
const at = '2026-11-07T12:00:00Z';
const asset = (id: string, name: string, parentAssetId?: string, purpose?: ProductionAsset['purpose']): ProductionAsset => ({ id, name, parentAssetId, purpose, kind: 'character', description: name, prompt: '测试画面 ' + name, revisions: [1, 2].map(number => ({ id: id + '-v' + number, number, imagePath: '/mock-' + number + '.png', prompt: '', changeRequest: '', createdAt: at })), adoptedRevisionId: id + '-v2' });
const project: ProductionProject = { id: 'review', title: '测试项目', brief: '', styleGoal: '', script: '测试剧本', scriptRevisions: [], references: [], shots: [], timeline: [], musicVolume: 0, createdAt: at, updatedAt: at, assets: [asset('hero', '林音'), asset('coat', '雨衣', 'hero', 'look'), asset('uniform', '工作服', 'hero', 'look'), asset('smile', '微笑', 'hero', 'expression'), asset('frown', '皱眉', 'hero', 'expression'), asset('walk', '行走', 'hero', 'action'), asset('run', '奔跑', 'hero', 'action')] };
const data = { settings: { workspacePath: '/isolated-review', author: '测试', nasPath: '', nasId: '', movieSearchUrl: '', keyStorage: 'none', provider: { baseUrl: 'https://example.invalid/v1', model: 'mock', hasKey: true } }, skills: [], jobs: [], releases: [], dependencies: [], version: 'test' } as Bootstrap;
const edit: OpenFilmProjectInfo = { projectId: project.id, exists: true, videoGatePassed: true, aspectRatio: '16:9', duration: 5, clips: [{ id: 'clip', title: '镜头', at: 0, inSeconds: 0, outSeconds: 5, speed: 1, durationSeconds: 5, volume: 1, fadeInSeconds: 0, fadeOutSeconds: 0, locked: false, stale: false, status: 'ready', src: '/mock.mp4' }], issues: [], briefSourceSignature: 'sig', editBrief: { version: 2, text: '已保存的剪辑要求', sourceSignature: 'sig', generatedAt: at, editedAt: at, stale: false } };
const call = async (action: string, payload: any = {}) => {
    calls.push({ action, payload });
    if (action === 'production.call')
        return call(payload.action, payload.payload);
    if (action === 'dialog.files')
        return ['/isolated-reference.png'];
    if (action === 'jobs.create') {
        if (window.__reviewFixes.fail)
            throw Error('模拟提交失败');
        return { id: 'research', status: 'queued' };
    }
    if (action === 'edits.read')
        return structuredClone(edit);
    if (action === 'edits.brief') {
        if (window.__reviewFixes.deferBrief)
            await new Promise<void>(resolve => { window.__reviewFixes.completeBrief = resolve; });
        edit.editBrief = { ...edit.editBrief!, text: '新生成的剪辑要求', stale: false };
        return structuredClone(edit);
    }
    if (action === 'edits.brief.save') {
        if (window.__reviewFixes.fail)
            throw Error('模拟保存失败');
        edit.editBrief!.text = payload.text;
        return structuredClone(edit);
    }
    if (action === 'workbench.state')
        return { selectedProject: project, tasks: [] };
    if (action === 'workbench.shell')
        return { projects: [], archivedProjects: [], selectedProjectId: project.id, pendingProjectCleanup: 0, settings: {} };
    if (action === 'workbench.project')
        return { selectedProject: project, tasks: [], batches: [] };
    if (action === 'workbench.projectActivity')
        return { tasks: [], batches: [] };
    if (action === 'frame.state')
        return { previsTasks: [] };
    if (action === 'conversations.get')
        return { conversation: { id: 'chat', projectId: project.id, title: '对话', createdAt: at, updatedAt: at, preview: '已追加图片版本，请查看。', messageCount: 1, messageRevision: 1 }, messages: [{ id: 'message', role: 'assistant', text: '已追加图片版本，请查看。', createdAt: at, result: { assetId: 'hero', revisionId: 'hero-v1', filesCount: 1, media: [{ kind: 'image', path: '/mock-1.png', label: '林音 v1', assetId: 'hero', revisionId: 'hero-v1' }] } }] };
    if (action === 'production.asset')
        return 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="420" height="280"><rect width="420" height="280" fill="#ded2f5"/><circle cx="210" cy="105" r="38" fill="#51cdbc" stroke="#35282c" stroke-width="2"/><path d="M110 250v-45a100 70 0 0 1 200 0v45" fill="#ffdb68" stroke="#35282c" stroke-width="2"/></svg>');
    throw Error('Unexpected mocked IPC ' + action);
};
window.studio = { call, onEvent: () => () => { }, pathForFile: () => '/isolated-reference.png' } as never;
function Harness() {
    useButtonFeedback();
    const mode = new URLSearchParams(location.search).get('mode') || 'assets';
    const [focus, setFocus] = useState<ProductionFocus>(), [left, setLeft] = useState(false), [notice, setNotice] = useState('');
    window.__reviewFixes.focus = setFocus;
    const context = { project, tasks: [], batches: [], busy: '', focus, act: async (action: string, payload: any) => { try {
            return await call(action, payload);
        }
        catch {
            return undefined;
        } }, dirty: (key: string, value: boolean) => { if (value)
            dirty.add(key);
        else
            dirty.delete(key); }, hasUnsaved: () => !!dirty.size, hasUnsavedScope: (prefix: string) => [...dirty].some(key => key.startsWith(prefix)), goToStage() { }, scriptVersion: null, loadScriptVersion() { }, settings: { image: { baseUrl: '', model: '', hasKey: false, size: 'auto', quality: 'auto' }, video: { cliPath: '', model: '', ratio: '16:9', resolution: '720p' }, wechat: { enabled: false, connected: false, baseUrl: '' }, movieSearchUrl: '' } } as React.ContextType<typeof Context>;
    const navigate = (id: string, stage?: number, target?: ProductionFocus) => { calls.push({ action: 'navigate', payload: { id, stage, focus: target } }); setFocus(target); };
    if (mode === 'research')
        return <div className="page"><CreateView data={data} busy="" refresh={async () => { }} navigate={() => { }} run={async (_name, fn) => { try {
            return await fn();
        }
        catch {
            return undefined;
        } }} onCreated={() => setNotice('已创建研究')} pickedMovie={null} onMovieConsumed={() => { }}/><p>{notice}</p></div>;
    if (mode === 'edit')
        return <Context.Provider value={context}><button onClick={() => { if (!dirty.size || confirm('剪辑有未保存修改，继续离开？'))
            setLeft(true); }}>离开剪辑</button>{left ? <p>已离开</p> : <EditingPanel />}</Context.Provider>;
    if (mode === 'codex')
        localStorage.setItem('codex-dock:chat:' + project.id, 'chat');
    return <Context.Provider value={context}><div className="app-shell"><header className="workspace-header">测试项目</header><div className="workspace"><main><div className="page"><section className="production-root"><h1>资产</h1><div className="frame-workflow frame-horizontal"><main className="frame-main" data-stage="assets"><FrameAssets ready/></main></div></section></div></main></div></div>{mode === 'codex' && <CodexDock currentProject={project.id} onOpenProject={navigate}/>}</Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
