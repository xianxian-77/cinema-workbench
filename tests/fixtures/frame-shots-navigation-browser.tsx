import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useButtonFeedback } from '../../src/renderer/app/useButtonFeedback';
import { FrameWorkflow } from '../../src/renderer/production/frame/FrameWorkflow';
import { Context, type Action, type ProductionFocus } from '../../src/renderer/production/shared';
import type { FrameBreakdownCandidate, FrameState } from '../../src/shared/frame-types';
import type { ProductionProject } from '../../src/shared/production-types';
const at = '2026-11-02T00:00:00Z';
const settings = { count: 1 as const, targetDurationSec: 90, density: 'brisk' as const, pacing: { stage_weights: [15, 20, 25, 25, 15] } };
const original = '旧稿中的虫子从纸盒逃走。';
const newText = Array.from({ length: 90 }, (_, i) => `新稿正文 ${i + 1}：冰霜覆盖糕体，虫子靠一次笨拙的舞步唤醒同伴。`).join('\n\n');
const makePlan = (current: boolean): FrameBreakdownCandidate => ({ id: current ? 'new-plan' : 'old-plan', title: current ? '解冻舞镜头' : '旧稿拆解', createdAt: at, scriptSignature: current ? 'new-signature' : 'old-signature', sourceText: current ? newText : original, settings, output: { schema_version: '1.0', title: current ? '解冻舞镜头' : '旧稿拆解', logline: current ? '虫子一起解冻' : '旧稿中的逃脱', estimated_duration_sec: 90, characters: [], locations: [], props: [], scenes: [{ id: 'SC001', heading: '厨房', action: current ? '冻住后跳舞' : '旧稿动作', source_ids: ['S001'], location_id: null, character_ids: [], prop_ids: [], dialogue: [], sound: [] }], shots: [{ id: 'SH001', scene_id: 'SC001', source_ids: ['S001'], visual: current ? '本次解冻镜头画面' : '仅属旧稿的镜头画面', duration_sec: 90, dialogue: [], sound: [], continuity: '' }], notes: [] } });
let latest: ProductionProject = { id: 'nav-regression', title: '暴躁厨房', brief: '虫子为蛋糕争抢后遇冷', styleGoal: '', script: original, scriptRevisions: [], references: [], assets: [], shots: [{ id: 'shot-1', order: 1, title: '旧稿已采用镜头', scriptSegment: original, duration: 90, prompt: '原采用画面', assetIds: [], stale: false }], timeline: [], musicVolume: 0.2, createdAt: at, updatedAt: at, frame: { version: 1, programs: [], scriptSettings: settings, breakdownCandidates: [makePlan(false)], selectedBreakdownId: 'old-plan' } };
const calls: string[] = [];
let updateProject: (project: ProductionProject) => void;
window.studio = { call: async (method: string, request: {
        action: string;
    }) => {
        if (method !== 'production.call' || request.action !== 'frame.state')
            throw Error('Unexpected IPC');
        const signature = latest.script === original ? 'old-signature' : 'new-signature';
        const state: FrameState = { frame: latest.frame!, signatures: { script: signature }, ready: { script: true, shots: false, assets: false, prompts: false, video: false, edit: false }, readySegmentIds: [] };
        return structuredClone(state);
    } } as typeof window.studio;
declare global {
    interface Window {
        __storyNavTest: {
            calls: string[];
            project: () => ProductionProject;
            openBreakdown: (id: string) => void;
            showAlternatives: () => void;
            replaceScript: () => void;
        };
    }
}
window.__storyNavTest = { calls, project: () => structuredClone(latest), openBreakdown() { }, showAlternatives() {
        const first = makePlan(true), second = structuredClone(first);
        second.id = 'alternative';
        second.output.shots[0].visual = '第二案的动作';
        latest = { ...latest, script: newText, updatedAt: new Date().toISOString(), frame: { ...latest.frame!, breakdownCandidates: [first, second], selectedBreakdownId: first.id } };
        updateProject(latest);
    }, replaceScript() { latest = { ...latest, script: '全新第三稿正文', updatedAt: new Date().toISOString() }; updateProject(latest); } };
function Fixture() {
    useButtonFeedback();
    const [project, setProject] = useState(latest);
    updateProject = setProject;
    const [focus, setFocus] = useState<ProductionFocus>();
    window.__storyNavTest.openBreakdown = id => setFocus({ kind: 'breakdown', id });
    const act = (async (action: string, payload: Record<string, unknown> = {}) => {
        calls.push(action);
        if (action === 'frame.script.save') {
            latest = { ...latest, script: String(payload?.text || ''), updatedAt: new Date().toISOString(), scriptRevisions: [] };
        }
        else if (action === 'frame.script.breakdown') {
            latest = { ...latest, updatedAt: new Date().toISOString(), frame: { ...latest.frame!, breakdownCandidates: [...latest.frame!.breakdownCandidates!, makePlan(true)] } };
        }
        else if (action === 'frame.script.breakdown.select') {
            const candidate = latest.frame!.breakdownCandidates!.find(c => c.id === payload?.candidateId)!;
            latest = { ...latest, updatedAt: new Date().toISOString(), frame: { ...latest.frame!, selectedBreakdownId: candidate.id } };
        }
        else
            throw Error(`Unexpected action ${action}`);
        setProject(latest);
        return structuredClone(latest) as never;
    }) as Action;
    const context: React.ContextType<typeof Context> = { project, focus, act, busy: '', tasks: [], batches: [], settings: { image: { baseUrl: '', model: 'test', hasKey: false, quality: 'auto', size: 'auto' }, video: { cliPath: '', model: 'test', resolution: '480p', ratio: '16:9' }, wechat: { enabled: false, baseUrl: '', connected: false }, movieSearchUrl: '' }, dirty: () => { }, hasUnsaved: () => false, goToStage: () => { }, scriptVersion: null, loadScriptVersion: () => { } };
    return <Context.Provider value={context}><div className="test-scroll"><FrameWorkflow initialStage="script"/></div></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture /></React.StrictMode>);
