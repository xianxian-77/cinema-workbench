import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameInputReferences } from '../../src/renderer/production/frame/FrameInputReferences';
import { FrameAssets } from '../../src/renderer/production/frame/FrameAssets';
import { FrameScript } from '../../src/renderer/production/frame/FrameScript';
import { SlateToolDialog } from '../../src/renderer/create-project/SlateToolDialog';
import { GenerationWait } from '../../src/renderer/production/GenerationWait';
import '../../src/renderer/styles.css';
import '../../src/renderer/production/frame/screenplay-workspace.css';
import { Context } from '../../src/renderer/production/shared';
import { productionActionScope } from '../../src/renderer/production/action-scope';
import type { ProductionProject, ProductionTask } from '../../src/shared/production-types';
const at = '2026-11-07T12:00:00Z', calls: Array<{
    action: string;
    payload: any;
}> = [];
declare global {
    interface Window {
        __referenceUi: {
            calls: typeof calls;
            project: () => ProductionProject;
        };
    }
}
const initial: ProductionProject = { id: 'p', title: '测试', script: '故事', styleGoal: '', brief: '', createdAt: at, updatedAt: at, scriptRevisions: [], references: [], shots: [], timeline: [], musicVolume: 0, frame: { version: 1, programs: [], creativeReferences: [] }, assets: ['甲', '乙'].map((name, i) => ({ id: 'asset' + i, name, kind: 'character', prompt: '人物', description: '人物', frameLayout: 'single', adoptedRevisionId: 'asset' + i + 'v2', revisions: [1, 2].map(number => ({ id: 'asset' + i + 'v' + number, number, prompt: '人物', changeRequest: '', imagePath: `/${i}-${number}.png`, createdAt: at })) })) };
const screenplayProject: ProductionProject = structuredClone(initial);
screenplayProject.script = '女孩站在窗边等待。';
screenplayProject.frame!.creativeReferences = [{ id: 'ref-window', name: '窗边参考', type: 'scene', note: '采用侧窗光与狭窄通道', imagePath: '/picked/window.png', scope: 'project' }];
const opaqueReferenceProject: ProductionProject = structuredClone(initial);
opaqueReferenceProject.frame!.creativeReferences = [{ id: 'opaque-reference', name: 'e40b9e6a4f0fb2a02c11979b2e023b14', type: 'character', note: '参考角色', imagePath: '/picked/opaque.png', scope: 'project' }];
const preview = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="#51cdbc"/></svg>');
function Harness() {
    const mode = new URLSearchParams(location.search).get('mode');
    const [project, setProject] = useState(mode === 'reference-dialog' ? structuredClone(opaqueReferenceProject) : structuredClone(initial)), [tasks, setTasks] = useState<ProductionTask[]>([]), [scopes, setScopes] = useState<string[]>([]), [saved, setSaved] = useState(false);
    const activeProject = mode === 'screenplay' ? screenplayProject : project;
    window.__referenceUi = { calls, project: () => project };
    const call = async (action: string, payload: any = {}) => {
        calls.push({ action, payload });
        const next = structuredClone(project);
        if (action === 'production.asset')
            return preview;
        if (action === 'dialog.files')
            return ['/picked/reference.png'];
        if (action === 'frame.references.upload' || action === 'frame.asset.reference.upload') {
            const id = 'ref' + (next.frame!.creativeReferences!.length + 1);
            next.frame!.creativeReferences!.push({ id, name: payload.path.split('/').pop(), type: 'form', note: '参考', imagePath: payload.path });
            if (action === 'frame.asset.reference.upload') {
                next.frame!.assetReferences ||= {};
                const previous = next.frame!.assetReferences[payload.assetId] || { assetIds: [], notes: '' };
                next.frame!.assetReferences[payload.assetId] = { ...previous, creativeReferenceIds: [...(previous.creativeReferenceIds || []), id] };
            }
            setProject(next);
            return action === 'frame.references.upload' ? next : { project: next, referenceId: id };
        }
        if (action === 'frame.asset.updateReferences') {
            next.frame!.assetReferences ||= {};
            next.frame!.assetReferences[payload.assetId] = { assetIds: payload.referenceAssetIds, creativeReferenceIds: payload.creativeReferenceIds, notes: payload.notes };
            setProject(next);
            return next;
        }
        if (action === 'frame.references.update') {
            const reference = next.frame!.creativeReferences!.find(item => item.id === payload.id)!;
            Object.assign(reference, { name: payload.name, note: payload.note, type: payload.type, designMode: payload.designMode });
            setProject(next);
            return next;
        }
        if (action === 'assets.upload') {
            const a = next.assets.find(item => item.id === payload.assetId)!;
            const number = a.revisions.length + 1;
            a.revisions.push({ id: a.id + 'v' + number, number, prompt: '', changeRequest: '', imagePath: payload.path, createdAt: at });
            setProject(next);
            return next;
        }
        if (action === 'assets.update')
            return next;
        if (action === 'assets.generate' || action === 'frame.asset.generate') {
            const scope = productionActionScope(action, payload);
            setScopes(current => [...current, scope]);
            const task: ProductionTask = { id: 'task-' + payload.assetId, projectId: project.id, kind: 'image', targetId: payload.assetId, status: 'pending', submissionState: 'submitted', remoteId: 'remote-' + payload.assetId, prompt: '人物', inputRevisionIds: [], createdAt: at, updatedAt: at };
            setTasks(current => [...current, task]);
            setScopes(current => current.filter(key => key !== scope));
            return task;
        }
        throw Error('Unexpected mocked action ' + action);
    };
    window.studio = { call, pathForFile: (file: File) => '/drops/' + file.name, onEvent: () => () => { } } as never;
    const value = { project: activeProject, tasks, batches: [], busy: '', act: call, isActing: (action: string, payload: any) => scopes.includes(productionActionScope(action, payload)), dirty() { }, hasUnsaved: () => false, hasUnsavedScope: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { }, settings: { image: {}, video: {} } } as unknown as React.ContextType<typeof Context>;
    if (mode === 'screenplay')
        return <Context.Provider value={value}><FrameScript /></Context.Provider>;
    if (mode === 'reference-dialog')
        return <Context.Provider value={value}><FrameInputReferences inDialog/></Context.Provider>;
    if (mode === 'creation')
        return saved ? <p>已保存</p> : <SlateToolDialog tool="references" motion="pointer" options={{ notes: '', styleGoal: '', skillId: '', references: [], settings: { targetDurationSec: 120, count: 1, density: 'balanced', pacing: { stage_weights: [15, 20, 25, 25, 15] } } }} skills={[]} onClose={() => { }} onSave={value => { calls.push({ action: 'create.references', payload: value.references }); setSaved(true); }}/>;
    return <Context.Provider value={value}>{mode === 'script' ? <FrameInputReferences /> : <><FrameAssets ready/>{!!tasks.length && <GenerationWait title="正在生成图片" initiallyMinimized/>}</>}</Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
