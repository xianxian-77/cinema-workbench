import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameAssets } from '../../src/renderer/production/frame/FrameAssets';
import { Context } from '../../src/renderer/production/shared';
import { productionActionScope } from '../../src/renderer/production/action-scope';
import { useGenerationFlight, startGenerationFlight } from '../../src/renderer/app/generation-flight';
import { useButtonFeedback } from '../../src/renderer/app/useButtonFeedback';
import type { ProductionProject, ProductionTask } from '../../src/shared/production-types';
import '../../src/renderer/styles.css';
import '../../src/renderer/production/frame/frame.css';
import '../../src/renderer/production/frame/atmosphere.css';
const at = '2026-11-09T10:00:00Z';
const calls: Array<{
    action: string;
    payload: any;
}> = [];
const initial: ProductionProject = {
    id: 'asset-flow', title: '资产流程测试', script: '测试故事', styleGoal: '', brief: '', createdAt: at, updatedAt: at,
    scriptRevisions: [], references: [], shots: [], timeline: [], musicVolume: 0,
    frame: { version: 1, programs: [], creativeReferences: [{ id: 'uploaded-reference', name: '黄昏参考', type: 'form', note: '保留光线', imagePath: '/reference.png', scope: 'project' }], assetReferences: { hero: { assetIds: [], creativeReferenceIds: ['uploaded-reference'], notes: '' } } },
    assets: [{ id: 'hero', name: '红色蠕虫', kind: 'character', prompt: '原始完整角色提示词。'.repeat(30), description: '主角', adoptedRevisionId: 'hero-v2', revisions: [1, 2].map(number => ({ id: 'hero-v' + number, number, prompt: '角色提示词版本 ' + number, changeRequest: '', imagePath: '/hero-v' + number + '.png', createdAt: at })) }],
};
const preview = (source: string) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="${source.includes('v1') ? '#f2afcc' : source.includes('reference') ? '#ffdb68' : '#50c7b7'}"/><circle cx="320" cy="190" r="90" fill="#fff6e6" stroke="#34262b" stroke-width="5"/><rect x="275" y="165" width="90" height="45" rx="10" fill="#34262b"/><circle cx="300" cy="185" r="7" fill="#50c7b7"/><circle cx="340" cy="185" r="7" fill="#50c7b7"/></svg>`);
declare global {
    interface Window {
        __assetEditorEmpty?: boolean;
        __assetEditorGallery?: boolean;
        __assetCategorySamples?: boolean;
        __assetEditorCharacterReferences?: boolean;
        __assetEditorOwnedReference?: boolean;
        __assetEditorNewProjectReference?: boolean;
        __assetEditorFlow: {
            calls: typeof calls;
            project: () => ProductionProject;
            finishPlan: (error?: string) => void;
            finishImage: () => void;
            failNextSave: () => void;
            failNextGeneration: () => void;
        };
    }
}
function Harness() {
    useGenerationFlight();
    useButtonFeedback();
    const [project, setProject] = useState(() => { const data = structuredClone(initial); if (window.__assetEditorEmpty) {
        data.assets[0].revisions = [];
        delete data.assets[0].adoptedRevisionId;
    } if (window.__assetEditorGallery) {
        data.assets.push({ ...structuredClone(data.assets[0]), id: 'second', name: '灰壳米虫', revisions: [], adoptedRevisionId: undefined });
        data.frame!.assetReferences!.second = { assetIds: [], notes: '', creativeReferenceIds: [] };
    } if (window.__assetEditorCharacterReferences) {
        data.assets.push({ ...structuredClone(data.assets[0]), id: 'gray-character', name: '灰壳米虫' });
        data.frame!.creativeReferences!.push({ id: 'gray-character-reference', name: '灰壳米虫新版.png', type: 'character', note: '灰色米虫身份', imagePath: '/gray-reference.png', scope: 'project' });
    } if (window.__assetEditorNewProjectReference) {
        data.frame!.assetReferences!.hero.creativeReferenceIds = [];
        data.frame!.assetReferences!.hero.excludedProjectCreativeReferenceIds = ['uploaded-reference'];
        data.frame!.creativeReferences!.push({ id: 'new-reference', name: '红色蠕虫新版参考', type: 'character', note: '身份', imagePath: '/reference.png', scope: 'project' });
    } if (window.__assetEditorOwnedReference) {
        data.frame!.creativeReferences!.push({ id: 'hero-owned', name: '红虫专用参考', type: 'character', note: '外壳细节', imagePath: '/owned-reference.png', scope: 'asset', ownerAssetId: 'hero' });
    } if (window.__assetCategorySamples) {
        for (const [id, kind, name, purpose] of [['station', 'scene', '旧车站', ''], ['letter', 'prop', '未寄出的信', ''], ['evening', 'scene', '车站暮色', 'atmosphere']] as const)
            data.assets.push({ ...structuredClone(data.assets[0]), id, name, kind, ...(purpose ? { purpose, sourceEpisodeId: data.id } : {}), adoptedRevisionId: id + '-v1', revisions: [{ ...data.assets[0].revisions[0], id: id + '-v1', number: 1 }] });
    } return data; }), [tasks, setTasks] = useState<ProductionTask[]>([]), [scopes, setScopes] = useState<string[]>([]), [error, setError] = useState('');
    const latest = useRef(project);
    latest.current = project;
    const pending = useRef<((error?: string) => void) | undefined>(undefined);
    const failSave = useRef(false);
    const failGeneration = useRef(false);
    const publish = (next: ProductionProject) => { latest.current = next; setProject(next); return next; };
    const act = async (action: string, payload: any = {}) => {
        calls.push({ action, payload: structuredClone(payload) });
        if (action === 'production.asset')
            return preview(payload.path || '');
        if (action === 'production.download')
            return `/Users/test/Downloads/${payload.name}.png`;
        if (action === 'dialog.files')
            return ['/imported-finished.png'];
        const next = structuredClone(latest.current), asset = next.assets.find(item => item.id === payload.assetId);
        if (action === 'assets.update') {
            if (failSave.current) {
                failSave.current = false;
                return undefined;
            }
            Object.assign(asset!, payload.patch);
            return publish(next);
        }
        if (action === 'frame.asset.updateReferences') {
            if (failSave.current) {
                failSave.current = false;
                return undefined;
            }
            next.frame!.assetReferences![payload.assetId] = { assetIds: payload.referenceAssetIds, creativeReferenceIds: payload.creativeReferenceIds, notes: payload.notes };
            return publish(next);
        }
        if (action === 'frame.asset.reference.upload') {
            const referenceId = 'asset-upload-' + next.frame!.creativeReferences!.length;
            next.frame!.creativeReferences!.push({ id: referenceId, name: '红色蠕虫参考图', type: 'character', note: '观察角色外形', imagePath: payload.path, scope: 'asset', ownerAssetId: payload.assetId });
            next.frame!.assetReferences![payload.assetId].creativeReferenceIds = [...new Set([...(next.frame!.assetReferences![payload.assetId].creativeReferenceIds || []), referenceId])];
            return { project: publish(next), referenceId };
        }
        if (action === 'frame.asset.remove') {
            next.assets = next.assets.filter(item => item.id !== payload.assetId);
            next.shots = next.shots.map(shot => ({ ...shot, assetIds: shot.assetIds.filter(id => id !== payload.assetId) }));
            if (next.frame!.assetReferences)
                delete next.frame!.assetReferences[payload.assetId];
            return publish(next);
        }
        if (action === 'assets.upload') {
            const number = asset!.revisions.length + 1;
            asset!.revisions.push({ id: 'hero-v' + number, number, prompt: '', changeRequest: '', imagePath: payload.path, createdAt: at });
            return publish(next);
        }
        if (action === 'assets.adopt') {
            asset!.adoptedRevisionId = payload.revisionId;
            return publish(next);
        }
        if (action === 'frame.asset.plan') {
            const scope = productionActionScope(action, payload);
            setScopes(value => [...value, scope]);
            setError('');
            return new Promise<ProductionProject | undefined>(resolve => {
                pending.current = (failure?: string) => {
                    pending.current = undefined;
                    setScopes(value => value.filter(item => item !== scope));
                    if (failure) {
                        setError(failure);
                        resolve(undefined);
                        return;
                    }
                    const planned = structuredClone(latest.current);
                    planned.assets.find(item => item.id === payload.assetId)!.prompt = '依据所选基图编写的新提示词，保留红色蠕虫外形，改成黄昏光线。';
                    resolve(publish(planned));
                };
            });
        }
        if (action === 'assets.generate' || action === 'frame.asset.generate') {
            const flight = startGenerationFlight(action);
            void flight(true);
            if (failGeneration.current) {
                failGeneration.current = false;
                return undefined;
            }
            const task: ProductionTask = { id: 'image-task-' + payload.assetId, projectId: next.id, kind: 'image', targetId: payload.assetId, status: 'pending', submissionState: 'submitted', remoteId: 'fake-remote', prompt: asset!.prompt, inputRevisionIds: [], createdAt: at, updatedAt: at };
            setTasks(value => [...value, task]);
            return task;
        }
        throw Error('Unexpected mocked action ' + action);
    };
    window.__assetEditorFlow = { calls, project: () => latest.current, finishPlan: failure => { if (!pending.current)
            throw Error('No pending prompt request'); pending.current(failure); }, finishImage: () => { const next = structuredClone(latest.current), asset = next.assets[0]; for (const number of [3, 4])
            asset.revisions.push({ id: 'hero-v' + number, number, prompt: '生成结果 ' + number, changeRequest: '', imagePath: '/hero-v' + number + '.png', createdAt: at }); publish(next); setTasks(value => value.map(task => ({ ...task, status: 'completed', filePath: '/hero-v3.png' }))); }, failNextSave: () => { failSave.current = true; }, failNextGeneration: () => { failGeneration.current = true; } };
    window.studio = { call: act, pathForFile: (file: File) => '/drops/' + file.name, onEvent: () => () => { } } as never;
    const value = { project, tasks, batches: [], busy: '', act, isActing: (action: string, payload: any) => scopes.includes(productionActionScope(action, payload)), actionError: () => error, dirty() { }, hasUnsaved: () => false, hasUnsavedScope: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { }, settings: { image: {}, video: {} } } as unknown as React.ContextType<typeof Context>;
    return <Context.Provider value={value}><main className="page"><FrameAssets ready/></main></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
