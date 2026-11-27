import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameAssets } from '../../src/renderer/production/frame/FrameAssets';
import { Context, type Action } from '../../src/renderer/production/shared';
import type { ProductionProject, ProductionTask } from '../../src/shared/production-types';
declare global {
    interface Window {
        __frameAssetRetryTest: {
            calls: Array<{
                action: string;
                payload: Record<string, unknown>;
            }>;
            resolveUnknown: () => void;
        };
    }
}
const at = '2026-10-31T00:00:00Z';
const project: ProductionProject = { id: 'project', title: '失败恢复', brief: '', styleGoal: '', script: '已确认剧本', scriptRevisions: [], references: [],
    assets: [{ id: 'hero', name: '红色蠕虫', kind: 'character', description: '', prompt: '角色', adoptedRevisionId: 'hero-v1', revisions: [{ id: 'hero-v1', number: 1, imagePath: 'hero.png', prompt: '角色', changeRequest: '', createdAt: at }] }, { id: 'expression', name: '红色蠕虫 · 表情', kind: 'character', parentAssetId: 'hero', purpose: 'expression', description: '', prompt: '角色表情', revisions: [] }, { id: 'action', name: '红色蠕虫 · 动作', kind: 'character', parentAssetId: 'hero', purpose: 'action', description: '', prompt: '角色动作', revisions: [] }, { id: 'scene-old', name: '微波炉腔', kind: 'scene', sourceKey: 'frame:scene:L003', description: '', prompt: '旧场景', revisions: [] }, { id: 'scene-current', name: '微波炉腔内', kind: 'scene', sourceKey: 'frame:scene:L003', description: '', prompt: '当前场景', revisions: [] }, { id: 'scene-legacy-grid', name: '旧九格场景', kind: 'scene', description: '', prompt: '制作一张16:9的3×3空场景参考板，九格展示同一空间。', adoptedRevisionId: 'grid-v1', revisions: [{ id: 'grid-v1', number: 1, imagePath: 'grid.png', prompt: '旧九格', changeRequest: '', createdAt: at }] }, { id: 'cake-old', name: '蛋糕', kind: 'prop', sourceKey: 'frame:prop:P002', description: '', prompt: '旧道具', revisions: [] }, { id: 'cake-current', name: '蛋糕', kind: 'prop', sourceKey: 'frame:prop:P002', description: '', prompt: '当前道具', revisions: [] }],
    shots: [{ id: 'shot', order: 0, title: '厨房', scriptSegment: '厨房', duration: 5, prompt: '虫子看向蛋糕', assetIds: ['scene-current', 'cake-current'], stale: false }], timeline: [], musicVolume: 0, createdAt: at, updatedAt: at };
const task = (patch: Partial<ProductionTask>): ProductionTask => ({ id: 'old', projectId: project.id, kind: 'image', targetId: 'hero', status: 'failed', prompt: '原输入', inputRevisionIds: [], createdAt: at, updatedAt: at, ...patch });
const calls: Window['__frameAssetRetryTest']['calls'] = [];
let resolveUnknown: () => void = () => { };
window.__frameAssetRetryTest = { calls, resolveUnknown: () => resolveUnknown() };
function Harness() {
    const [tasks, setTasks] = useState<ProductionTask[]>([
        task({ id: 'failed-one', remoteResolution: 'failed' }), task({ id: 'failed-two', remoteResolution: 'failed' }),
        task({ id: 'unknown', status: 'unknown', submissionState: 'unknown', error: '图片请求已发出但结果无法确认：fetch failed', createdAt: '2026-10-31T01:00:00Z' }),
    ]);
    resolveUnknown = () => setTasks(current => current.map(value => value.id === 'unknown' ? { ...value, status: 'failed', remoteResolution: 'failed', submissionState: 'submitted', error: '已核对原服务任务失败' } : value));
    const act = (async (action: string, payload: Record<string, unknown> = {}) => {
        calls.push({ action, payload: payload || {} });
        if (action === 'tasks.confirm') {
            if (payload?.id !== 'unknown' || payload?.resolution !== 'failed')
                throw new Error('Unexpected recovery');
            const resolved = task({ id: 'unknown', status: 'failed', remoteResolution: 'failed', submissionState: 'submitted', error: '已核对原服务任务失败', createdAt: '2026-10-31T01:00:00Z' });
            setTasks(current => current.map(value => value.id === resolved.id ? resolved : value));
            return resolved as never;
        }
        if (action === 'tasks.batch') {
            const taskIds = (payload.targetIds as string[]) || [];
            return { id: 'batch', projectId: project.id, kind: 'image', taskIds, status: 'queued', concurrency: Number(payload.concurrency) || 2, createdAt: at, updatedAt: at } as never;
        }
        if (action === 'frame.asset.updateReferences') {
            project.frame ||= { version: 1, programs: [] };
            const assetId = String(payload.assetId), previous = project.frame.assetReferences?.[assetId];
            project.frame.assetReferences = { ...project.frame.assetReferences, [assetId]: { ...previous, assetIds: payload.referenceAssetIds as string[], creativeReferenceIds: payload.creativeReferenceIds as string[], notes: String(payload.notes || '') } };
            return structuredClone(project) as never;
        }
        if ((action === 'assets.generate' || action === 'frame.asset.generate') && typeof payload?.assetId === 'string') {
            const running = task({ id: `${payload.assetId}-new`, targetId: payload.assetId, status: 'running', submissionState: 'submitting', createdAt: '2026-10-31T02:01:00Z' });
            setTasks(current => [...current, running]);
            return running as never;
        }
        throw new Error(`Unexpected mock action: ${action}`);
    }) as Action;
    const context: React.ContextType<typeof Context> = { project, tasks, batches: [], act, busy: '', dirty() { }, hasUnsaved: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { },
        settings: { image: { provider: 'teamorouter', baseUrl: 'https://api.teamorouter.com/v1', model: 'gpt-image-2.5-sunburst', hasKey: true, size: 'project-2k', quality: 'high' }, video: { cliPath: '', model: '', ratio: '16:9', resolution: '480p' }, wechat: { enabled: false, connected: false, baseUrl: '' }, movieSearchUrl: '' } };
    return <Context.Provider value={context}><FrameAssets ready/></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
