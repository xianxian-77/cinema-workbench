import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameShots } from '../../src/renderer/production/frame/FrameScript';
import { Context, type Action, type ProductionFocus } from '../../src/renderer/production/shared';
import type { FrameBreakdownCandidate } from '../../src/shared/frame-types';
import type { ProductionProject } from '../../src/shared/production-types';
import '../../src/renderer/styles.css';
import '../../src/renderer/production.css';
import '../../src/renderer/production/frame/frame.css';
import '../../src/renderer/production/frame/screenplay-workspace.css';
import '../../src/renderer/production/frame/shots-desk.css';
import '../../src/renderer/production/frame/shot-action-revision.css';
const at = '2026-11-10T06:00:00Z';
const source = Array.from({ length: 32 }, (_, index) => `原稿依据 ${index + 1}：红虫扶稳杯沿，蛾子从窗边飞近，米虫停在糖罐旁。三个角色的位置与动作先后仍由原稿确定。`).join('\n\n');
const settings = { count: 1 as const, targetDurationSec: 12, density: 'balanced' as const, pacing: { stage_weights: [20, 20, 20, 20, 20] } };
const candidate = (id: string, prefix: string, historical = false): FrameBreakdownCandidate => ({
    id, title: prefix + '方案', createdAt: at, scriptSignature: historical ? 'old-signature' : 'current-signature', sourceText: historical ? '旧稿厨房里的另一段故事。' : source, settings,
    sourceUnits: [{ id: 'S001', text: historical ? '旧稿厨房里的另一段故事。' : source }],
    output: { schema_version: '1.0', title: prefix + '方案', logline: '红虫经过厨房', estimated_duration_sec: 12, characters: [], locations: [], props: [],
        scenes: [{ id: 'SC001', heading: '厨房 · 夜', source_ids: ['S001'], location_id: null, character_ids: [], prop_ids: [], action: '红虫经过厨房', dialogue: [], sound: [] }],
        shots: Array.from({ length: 3 }, (_, i) => ({ id: 'SH00' + (i + 1), scene_id: 'SC001', stage: i + 1, source_ids: ['S001'], visual: prefix + '镜头 ' + (i + 1) + '：红虫沿杯沿行走。', duration_sec: 4, character_ids: [], prop_ids: [], location_id: null, dialogue: [], sound: [], continuity: '' })), notes: [] }
});
let latest: ProductionProject = {
    id: 'shot-action-project', title: '厨房里的慢动作', brief: '', styleGoal: '', script: source, scriptRevisions: [], references: [], assets: [],
    shots: Array.from({ length: 3 }, (_, index) => ({ id: 'shot-' + (index + 1), order: index + 1, title: '本镜 ' + (index + 1), scene: '厨房 · 夜', action: `原动作 ${index + 1}：` + '红虫扶稳杯沿，慢慢转身，看向窗边的蛾子。'.repeat(18), prompt: '旧提示词 ' + (index + 1), scriptSegment: source, duration: 4, narrativeStage: index + 1, cameraMovement: '固定镜头', assetIds: [], stale: false })),
    timeline: [], musicVolume: 0.2, createdAt: at, updatedAt: at,
    frame: { version: 1, programs: [], breakdownCandidates: [candidate('adopted', '已采用'), candidate('alternative', '备选'), candidate('historical', '历史', true)], selectedBreakdownId: 'adopted' }
};
type Call = {
    action: string;
    payload: Record<string, unknown>;
};
type Outcome = {
    actionText?: string;
    failure?: 'empty' | 'throw';
};
type Pending = {
    shotId: string;
    resolve: (project: ProductionProject | undefined) => void;
    reject: (error: Error) => void;
};
let pending: Pending | undefined, updateProject: (project: ProductionProject) => void, updateBusy: (busy: string) => void;
const calls: Call[] = [];
declare global {
    interface Window {
        __shotActionTest: {
            calls: Call[];
            project: () => ProductionProject;
            openBreakdown: (id: string) => void;
            pending: () => boolean;
            settle: (outcome?: Outcome) => void;
        };
    }
}
window.__shotActionTest = { calls, project: () => structuredClone(latest), openBreakdown() { }, pending: () => !!pending, settle(outcome = {}) {
        if (!pending)
            throw Error('No pending mock shot request');
        const request = pending;
        pending = undefined;
        updateBusy('');
        if (outcome.failure === 'throw') {
            request.reject(new Error('模拟服务暂时不可用'));
            return;
        }
        if (outcome.failure === 'empty') {
            request.resolve(undefined);
            return;
        }
        // Model only the action-scoped backend response. Tests assert the request scope as well.
        latest = { ...latest, updatedAt: at + '-edited', shots: latest.shots.map(shot => shot.id === request.shotId ? { ...shot, action: outcome.actionText || '修改后的画面动作', prompt: outcome.actionText || '修改后的画面动作' } : shot) };
        updateProject(latest);
        request.resolve(structuredClone(latest));
    } };
window.studio = { call: async () => { throw Error('Unexpected real IPC from offline shot fixture'); }, onEvent: () => () => { }, pathForFile: () => '' };
function Fixture() {
    const [project, setProject] = useState(latest), [busy, setBusy] = useState('');
    updateProject = setProject;
    updateBusy = setBusy;
    const [focus, setFocus] = useState<ProductionFocus>();
    window.__shotActionTest.openBreakdown = id => setFocus({ kind: 'breakdown', id });
    const invokeShotRefine = async (action: 'shots.refine', payload: {
        projectId: string;
        shotId: string;
        instruction?: string;
        scope?: 'action';
    }) => {
        calls.push({ action, payload: structuredClone(payload) });
        if (action !== 'shots.refine')
            throw Error('Unexpected action ' + action);
        if (pending)
            throw Error('Duplicate shot mutation submitted');
        if (payload.projectId !== latest.id || !latest.shots.some(shot => shot.id === payload.shotId))
            throw Error('Incorrect project or adopted shot');
        setBusy('shots.refine');
        return await new Promise<ProductionProject | undefined>((resolve, reject) => { pending = { shotId: String(payload.shotId), resolve, reject }; }) as never;
    };
    const act = invokeShotRefine as unknown as Action;
    const context: React.ContextType<typeof Context> = { project, focus, act, busy, tasks: [], batches: [], settings: { image: { baseUrl: '', model: 'test', hasKey: false, quality: 'auto', size: 'auto' }, video: { cliPath: '', model: 'test', resolution: '480p', ratio: '16:9' }, wechat: { enabled: false, baseUrl: '', connected: false }, movieSearchUrl: '' }, dirty: () => { }, hasUnsaved: () => false, goToStage: () => { }, scriptVersion: null, loadScriptVersion: () => { } };
    return <Context.Provider value={context}><main className="shot-action-test-page"><FrameShots onNext={async () => { throw Error('Unexpected next-stage action'); }}/></main></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture /></React.StrictMode>);
