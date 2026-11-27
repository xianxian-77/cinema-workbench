import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameWorkflow } from '../../src/renderer/production/frame/FrameWorkflow';
import { Context } from '../../src/renderer/production/shared';
import type { ProductionProject } from '../../src/shared/production-types';
import type { FrameState } from '../../src/shared/frame-types';
const at = '2026-11-07', calls: string[] = [], payloads: Record<string, unknown>[] = [];
const initial = { id: 'handoff', title: '下一步测试', script: '故事', styleGoal: '', brief: '', createdAt: at, updatedAt: at, scriptRevisions: [], references: [], shots: [{ id: 'shot', order: 1, title: '站台', assetIds: ['room'] }], timeline: [], musicVolume: 0, frame: { version: 1, programs: [] }, assets: [{ id: 'missing', name: '待生成角色', kind: 'character', prompt: '', description: '', revisions: [] }, { id: 'room', name: '站台', kind: 'character', prompt: '站台', description: '', revisions: [{ id: 'r', number: 1, imagePath: '/room.png', prompt: '', changeRequest: '', createdAt: at }, { id: 'new', number: 2, imagePath: '/new-room.png', prompt: '', changeRequest: '', createdAt: at }] }, { id: 'mood', kind: 'scene', purpose: 'atmosphere', sourceEpisodeId: 'handoff', name: '可选氛围', description: '', prompt: '', revisions: [] }] } as unknown as ProductionProject;
let current: FrameState = { frame: initial.frame!, signatures: { script: 's', shots: 's', assets: 'a' }, readySegmentIds: [] };
let delay = false, release: (() => void) | undefined;
declare global {
    interface Window {
        __handoff: {
            calls: string[];
            payloads: Record<string, unknown>[];
            download?: string;
            startStaleRead: () => void;
            release: () => void;
        };
    }
}
function Fixture() {
    const [project, setProject] = useState(initial);
    window.__handoff = { ...window.__handoff, calls, payloads, startStaleRead: () => { delay = true; setProject({ ...project, updatedAt: 'new' }); }, release: () => release?.() };
    window.studio = { call: async (method: string, input: any) => {
            if (method === 'production.asset')
                return '';
            if (method === 'dialog.files')
                return ['/imported-room.png'];
            if (method === 'production.download') {
                window.__handoff.download = input.path;
                return null;
            }
            if (method === 'production.call' && input.action === 'frame.state') {
                const snapshot = structuredClone(current);
                if (delay)
                    return new Promise(resolve => { release = () => { delay = false; resolve(snapshot); }; });
                return snapshot;
            }
            throw Error('Unexpected ' + method);
        } } as never;
    const act = async <T,>(action: string, payload: Record<string, unknown>) => {
        calls.push(action);
        payloads.push(payload);
        if (action === 'assets.upload') {
            const updated = { ...project, assets: project.assets.map(asset => asset.id === payload.assetId ? { ...asset, revisions: [...asset.revisions,
                        { id: 'imported', number: 3, imagePath: String(payload.path), prompt: '', changeRequest: '', createdAt: at }] } : asset) };
            setProject(updated);
            return structuredClone(updated) as T;
        }
        throw Error('Unexpected ' + action);
    };
    const value = { project, act, tasks: [], batches: [], busy: '', isActing: () => false, dirty() { }, hasUnsaved: () => false, hasUnsavedScope: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { }, settings: { image: {}, video: {} } } as unknown as React.ContextType<typeof Context>;
    return <Context.Provider value={value}><FrameWorkflow initialStage="assets"/></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
