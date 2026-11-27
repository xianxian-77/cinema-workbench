import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameShots } from '../../src/renderer/production/frame/FrameScript';
import { Context, type ProductionFocus } from '../../src/renderer/production/shared';
import { frameSourceUnits } from '../../src/shared/frame-source';
import type { FrameBreakdownCandidate, FrameBreakdownOutput } from '../../src/shared/frame-types';
import type { ProductionProject } from '../../src/shared/production-types';
const source = '这是片名\n第1场 · 厨房 · 夜\n角色推开旧门。\n角色放下信封。';
const settings = { count: 1, targetDurationSec: 10, density: 'balanced' as const, pacing: { stage_weights: [100] } };
function candidate(id: string, text: string, title: string): FrameBreakdownCandidate {
    const output: FrameBreakdownOutput = { schema_version: '1.0', title, logline: '', estimated_duration_sec: 10, notes: [], characters: [{ id: 'character', name: `${title}角色`, description: '', source_ids: ['S003'] }], locations: [], props: [], scenes: [{ id: 'scene', heading: `第1场 · ${title}空间 · 夜`, source_ids: ['S003', 'S004'], location_id: null, character_ids: ['character'], prop_ids: [], action: '', dialogue: [], sound: [] }], shots: [
            { id: 'source-one', scene_id: 'scene', source_ids: ['S003'], duration_sec: 5, visual: `${title}动作一`, dialogue: [], sound: ['来源声音'], continuity: '', stage: 1, shot_size: '来源近景', character_ids: ['character'], prop_ids: [], location_id: null },
            { id: 'source-two', scene_id: 'scene', source_ids: ['S004'], duration_sec: 5, visual: `${title}动作二`, dialogue: [], sound: [], continuity: '', stage: 1, character_ids: [], prop_ids: [], location_id: null }
        ] };
    return { id, title, createdAt: 'now', scriptSignature: id === 'history' ? 'old' : 'signature', sourceText: text, sourceUnits: frameSourceUnits(text), settings, output };
}
const adopted = candidate('adopted', source, '采用'), alternative = candidate('alternative', source, '候选'), history = candidate('history', '旧标题\n第1场 · 旧屋 · 夜\n历史正文。\n历史第二段。', '历史');
const initial: ProductionProject = { id: 'project', title: '这是片名', script: source, styleGoal: '', brief: '', createdAt: 'now', updatedAt: 'now', scriptRevisions: [], references: [], timeline: [], musicVolume: 0, assets: [{ id: 'asset', name: '当前角色', kind: 'character', description: '', prompt: '', revisions: [] }], shots: [
        { id: 'one', sourceBreakdownShotId: 'source-one', title: '当前镜头一', action: '手工动作一', prompt: '手工动作一', scriptSegment: '角色推开旧门。', order: 0, duration: 3, assetIds: ['asset'], scene: '第1场 · 当前空间 · 夜', stale: false },
        { id: 'two', title: '当前镜头二', action: '采用动作二', prompt: '采用动作二', scriptSegment: '角色放下信封。', order: 1, duration: 7, assetIds: [], scene: '第1场 · 当前空间 · 夜', stale: false },
        { id: 'title', title: '旧标题引用', action: '标题不算正文', prompt: '标题不算正文', scriptSegment: '这是片名', order: 2, duration: 1, assetIds: [], scene: '第1场 · 当前空间 · 夜', stale: false }
    ], frame: { version: 1, programs: [], scriptSettings: settings, selectedBreakdownId: 'adopted', breakdownCandidates: [adopted, alternative, history] } };
declare global {
    interface Window {
        __frameSourceContextCalls: number;
        __frameShotsCache: {
            update: (kind: 'asset' | 'title' | 'source' | 'shot' | 'ambiguous' | 'candidate') => void;
            rerender: () => void;
            openBreakdown: (id: string) => void;
        };
    }
}
window.__frameSourceContextCalls = 0;
function Fixture() {
    const [project, setProject] = useState(initial), [, setRevision] = useState(0);
    const [focus, setFocus] = useState<ProductionFocus>();
    window.__frameShotsCache = { openBreakdown: id => setFocus({ kind: 'breakdown', id }), rerender: () => setRevision(value => value + 1), update: kind => setProject(current => {
            if (kind === 'asset')
                return { ...current, assets: current.assets.map(asset => ({ ...asset, name: '更新角色' })) };
            if (kind === 'title')
                return { ...current, title: '换了片名' };
            if (kind === 'shot')
                return { ...current, shots: current.shots.map((shot, index) => index === 0 ? { ...shot, action: '最新手工动作', duration: 2 } : shot) };
            if (kind === 'candidate')
                return { ...current, frame: { ...current.frame!, breakdownCandidates: current.frame!.breakdownCandidates!.map(item => item.id === 'alternative' ? { ...item, output: { ...item.output, shots: item.output.shots.map((shot, index) => index === 0 ? { ...shot, visual: '更新候选动作' } : shot) } } : item) } };
            if (kind === 'ambiguous')
                return { ...current, frame: { ...current.frame!, breakdownCandidates: current.frame!.breakdownCandidates!.map(item => item.id === 'adopted' ? { ...item, output: { ...item.output, shots: [...item.output.shots, { ...item.output.shots[1], id: 'duplicate', shot_size: '不应错误回填' }] } } : item) } };
            const script = current.script.replace('角色推开旧门。', '角色推开新门。');
            return { ...current, script, shots: current.shots.map((shot, index) => index === 0 ? { ...shot, scriptSegment: '角色推开新门。' } : shot), frame: { ...current.frame!, breakdownCandidates: current.frame!.breakdownCandidates!.map(item => item.id === 'adopted' ? { ...item, sourceText: script, sourceUnits: frameSourceUnits(script) } : item) } };
        }) };
    const context = { project, focus, tasks: [], batches: [], busy: '', act: async () => undefined, dirty() { }, hasUnsaved: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { }, settings: {} } as unknown as React.ContextType<typeof Context>;
    return <Context.Provider value={context}><FrameShots breakdownAvailable onNext={async () => { }}/></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
