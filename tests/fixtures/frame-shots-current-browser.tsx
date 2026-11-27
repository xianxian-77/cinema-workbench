import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameShots } from '../../src/renderer/production/frame/FrameScript';
import { Context, type Action, type ProductionFocus } from '../../src/renderer/production/shared';
import type { FrameBreakdownCandidate } from '../../src/shared/frame-types';
import type { ProductionProject } from '../../src/shared/production-types';
const settings = { count: 1 as const, targetDurationSec: 12, density: 'balanced' as const, pacing: { stage_weights: [20, 20, 20, 20, 20] } };
const source = '女孩推开厨房门，拿起红杯。男孩随后进入厨房。';
const entity = (id: string, name: string) => ({ id, name, description: name, source_ids: ['S001'] });
const candidate = (id: string, prefix: string): FrameBreakdownCandidate => ({ id, title: prefix + '方案', createdAt: 'now', scriptSignature: 'script-current', sourceText: source, sourceUnits: [{ id: 'S001', text: source }], settings, output: { schema_version: '1.0', title: prefix + '方案', logline: '进门', estimated_duration_sec: 12, characters: [entity('C1', prefix + '女孩'), entity('C2', prefix + '男孩')], locations: [entity('L1', prefix + '厨房'), entity('L2', prefix + '走廊')], props: [entity('P1', prefix + '红杯'), entity('P2', prefix + '背包')], scenes: [{ id: 'SC1', heading: prefix + '场次 · 夜', source_ids: ['S001'], location_id: 'L1', character_ids: ['C1', 'C2'], prop_ids: ['P1', 'P2'], action: '进门', dialogue: [], sound: [] }], shots: [{ id: 'SH1', scene_id: 'SC1', source_ids: ['S001'], visual: prefix + '第一镜动作', stage: 4, duration_sec: 4, character_ids: ['C1'], prop_ids: ['P1'], location_id: 'L2', dialogue: [], sound: [], continuity: '' }, { id: 'SH2', scene_id: 'SC1', source_ids: ['S001'], visual: prefix + '空引用动作', duration_sec: 4, character_ids: [], prop_ids: [], location_id: null, dialogue: [], sound: [], continuity: '' }, { id: 'SH3', scene_id: 'SC1', source_ids: ['S001'], visual: prefix + '红杯', duration_sec: 4, dialogue: [], sound: [], continuity: '' }], notes: [] } });
let latest: ProductionProject = { id: 'shots-current', title: '当前镜头测试', brief: '', styleGoal: '', script: source, scriptRevisions: [], references: [], assets: [{ id: 'C1', kind: 'character', name: '项目采用女孩', description: '', prompt: '', revisions: [] }, { id: 'L1', kind: 'scene', name: '项目采用厨房', description: '', prompt: '', revisions: [] }], shots: [{ id: 'actual-shot', order: 1, title: '第1场 · 厨房 · 时间未指定 · 1', scene: '第1场 · 厨房 · 时间未指定', action: '手工修改后的当前动作', prompt: '手工修改后的当前动作', scriptSegment: source, duration: 7, narrativeStage: 2, assetIds: ['C1', 'L1'], stale: false }], timeline: [], musicVolume: 1, createdAt: 'now', updatedAt: 'now', frame: { version: 1, programs: [], breakdownCandidates: [candidate('selected', '原始'), candidate('preview', '备选'), candidate('third', '另一候选')], selectedBreakdownId: 'selected' } };
let update: (project: ProductionProject) => void;
const calls: string[] = [];
declare global {
    interface Window {
        __shotsCurrentTest: {
            calls: string[];
            edit: () => void;
            reconfirmStyle: () => void;
            dropCandidates: () => void;
            project: () => ProductionProject;
            openBreakdown: (id: string) => void;
        };
    }
}
window.__shotsCurrentTest = { calls, project: () => structuredClone(latest), openBreakdown() { }, edit() { latest = { ...latest, shots: latest.shots.map(shot => ({ ...shot, action: '再次修改后的当前动作', duration: 9 })), updatedAt: 'edited' }; update(latest); }, reconfirmStyle() { latest = { ...latest, frame: { ...latest.frame! }, updatedAt: 'style-changed' }; update(latest); }, dropCandidates() { latest = { ...latest, frame: { ...latest.frame!, breakdownCandidates: [] }, updatedAt: 'no-candidates' }; update(latest); } };
function Fixture() {
    const [project, setProject] = useState(latest);
    update = setProject;
    const [focus, setFocus] = useState<ProductionFocus>();
    window.__shotsCurrentTest.openBreakdown = id => setFocus({ kind: 'breakdown', id });
    const act = (async (action: string, payload: Record<string, unknown> = {}) => {
        calls.push(action);
        if (action !== 'frame.script.breakdown.select')
            throw Error('Unexpected action ' + action);
        const choice = latest.frame!.breakdownCandidates!.find(item => item.id === payload?.candidateId)!;
        latest = { ...latest, shots: choice.output.shots.map((shot, index) => ({ id: 'adopted-' + shot.id, order: index + 1, title: shot.visual, action: shot.visual, prompt: shot.visual, scriptSegment: source, duration: shot.duration_sec, assetIds: [], stale: false })), frame: { ...latest.frame!, selectedBreakdownId: choice.id }, updatedAt: 'adopted' };
        setProject(latest);
        return structuredClone(latest) as never;
    }) as Action;
    const context: React.ContextType<typeof Context> = { project, focus, act, busy: '', tasks: [], batches: [], settings: { image: { baseUrl: '', model: 'test', hasKey: false, quality: 'auto', size: 'auto' }, video: { cliPath: '', model: 'test', resolution: '480p', ratio: '16:9' }, wechat: { enabled: false, baseUrl: '', connected: false }, movieSearchUrl: '' }, dirty: () => { }, hasUnsaved: () => false, goToStage: () => { }, scriptVersion: null, loadScriptVersion: () => { } };
    return <Context.Provider value={context}><FrameShots onNext={async () => { calls.push('next'); }}/></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture /></React.StrictMode>);
