import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameProgram, FrameVideos } from '../../src/renderer/production/frame/FrameProgram';
import { Context, type ProductionFocus } from '../../src/renderer/production/shared';
import { CenterTaskRow } from '../../src/renderer/pages/UnifiedTaskCenter';
import { framePrevisCenterTasks } from '../../src/shared/task-center-state';
import type { FramePrevisTask, FrameProductionRoute } from '../../src/shared/frame-previs';
import type { FrameState, FrameVideoProgram } from '../../src/shared/frame-types';
import type { ProductionAsset, ProductionProject, ProductionTask } from '../../src/shared/production-types';
declare global {
    interface Window {
        __previsUi: {
            calls: Array<{
                action: string;
                payload: Record<string, unknown>;
            }>;
            patch: (value: Partial<FramePrevisTask> & {
                current?: boolean;
            }) => void;
            frame: (patch: Partial<FrameState>) => void;
            view: (name: 'program' | 'video' | 'center') => void;
            focus: (value: ProductionFocus) => void;
            tasks: (value: ProductionTask[]) => void;
            dirty: () => boolean;
            state: () => FrameState;
            setAssets: (assets: ProductionProject['assets'], newDesign?: boolean) => void;
        };
    }
}
const at = '2026-11-04T00:00:00Z';
const direct: FrameVideoProgram = { id: 'direct', revision: 1, inputSignature: 'assets', scriptText: '虫子在盒内推蛋糕', notes: '', createdAt: at, segments: [{ id: 's1', title: '推蛋糕', order: 0, duration: 6, prompt: '0–6秒，虫子推蛋糕，蛋糕留在盒内。', sourceShotIds: [], referenceAssetIds: ['cake'] }] };
const previs: FrameVideoProgram = { ...direct, id: 'previs', revision: 2, route: 'previs', segments: [{ ...direct.segments[0], route: 'previs', prompt: '', executionPlan: { action: '虫子在盒内推蛋糕' } }] };
previs.segments.push({ ...previs.segments[0], id: 's2', title: '蛋糕停止', order: 1 });
const project: ProductionProject = { id: 'episode', title: '测试', script: direct.scriptText, brief: '', styleGoal: '', scriptRevisions: [], references: [], shots: [{id:'shot',title:'推蛋糕',order:0,scriptSegment:direct.scriptText,prompt:'',duration:6,assetIds:['cake'],stale:false}], timeline: [], musicVolume: 0, createdAt: at, updatedAt: at, assets: [{ id: 'cake', name: '推蛋糕的虫子', kind: 'character', description: '角色外形', prompt: '角色参考', adoptedRevisionId: 'cake1', revisions: [{ id: 'cake1', number: 1, imagePath: '/cake.png', prompt: '', changeRequest: '', createdAt: at }] }] };
const task: FramePrevisTask = { id: 'white1', projectId: project.id, programId: previs.id, segmentId: 's1', revision: 1, status: 'planning', phase: '编制动作与空间', createdAt: at, updatedAt: at, sourceSignature: 'sig', notes: '' };
const calls: Window['__previsUi']['calls'] = [], dirty = new Set<string>();
window.__previsUi = { setAssets() { }, calls, patch() { }, frame() { }, view() { }, focus() { }, tasks() { }, dirty: () => dirty.size > 0, state: () => ({} as FrameState) };
window.studio = { call: async (channel: string, input?: {
        action: string;
    }) => { if (channel === 'production.call' && input?.action === 'frame.program.workspace') {
        const state = window.__previsUi.state(), program = state.program!;
        return { programId: program.id, revision: program.revision, segments: program.segments.map(segment => { const missing = (segment.route || program.route) === 'previs' && !segment.previs; return { segmentId: segment.id, signature: 'fixture:' + program.id + ':' + segment.id, ready: !missing, blockers: missing ? [{ code: 'previs-review', message: '请先采用本段白模与匹配提示词' }] : [] }; }) };
    } return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/aL5sAAAAASUVORK5CYII='; } } as never;
function Harness() {
    const [assets, setAssets] = useState(project.assets);
    const [focus, setFocus] = useState<ProductionFocus>();
    const [view, setView] = useState<'program' | 'video' | 'center'>('program');
    const [tasks, setTasks] = useState<ProductionTask[]>([]);
    const [state, setState] = useState<FrameState>({ frame: { version: 1, programs: [direct, previs], productionRoute: 'direct' }, program: direct, readySegmentIds: [], signatures: { assets: 'assets' }, previsTasks: [] });
    window.__previsUi.focus = setFocus;
    window.__previsUi.view = setView;
    window.__previsUi.state = () => structuredClone(state);
    window.__previsUi.tasks = setTasks;
    window.__previsUi.frame = patch => setState(current => ({ ...current, ...patch }));
    window.__previsUi.setAssets = next => { setAssets(next); };
    window.__previsUi.patch = patch => setState(s => ({ ...s, previsTasks: [{ ...(s.previsTasks?.[0] || task), ...patch }] }));
    const run = async (action: string, payload: Record<string, unknown> = {}) => {
        calls.push({ action, payload });
        if (action === 'frame.atmosphere.crop') {
            const panels=payload.panels as NonNullable<ProductionAsset['atmospherePanel']>[];
            const crops=panels.map((panel,index):ProductionAsset=>({id:`crop-${index}`,kind:'scene',purpose:'atmosphere',sourceEpisodeId:project.id,atmospherePanel:panel,name:`裁图 ${index+1}`,description:'',prompt:'',adoptedRevisionId:`crop-revision-${index}`,revisions:[{id:`crop-revision-${index}`,number:1,imagePath:`/crop-${index}.png`,prompt:'',changeRequest:'',createdAt:at}]}));
            setAssets(previous=>[...previous,...crops.filter(crop=>!previous.some(item=>item.id===crop.id))]);
            return crops;
        }
        if (action === 'frame.segment.save') {
            const program = structuredClone(state.program!);
            const segment = program.segments.find(item=>item.id===payload.segmentId)!;
            Object.assign(segment,payload.patch);
            if(payload.referenceRevisionIds&&typeof payload.referenceRevisionIds==='object'){
                const revisions=payload.referenceRevisionIds as Record<string,string>;
                const previous=segment.referenceBindings||[];
                segment.referenceBindings=segment.referenceAssetIds.flatMap(assetId=>{
                    const asset=assets.find(item=>item.id===assetId),revision=asset?.revisions.find(item=>item.id===revisions[assetId]);
                    if(revision&&asset)return [{assetId,revisionId:revision.id,imagePath:revision.imagePath,imageHash:'fixture',name:asset.name,description:asset.description,prompt:asset.prompt,selectionMode:'fixed' as const}];
                    return previous.filter(item=>item.assetId===assetId);
                });
            }
            if(Array.isArray(payload.atmospherePanels)){
                const selected=payload.atmospherePanels as NonNullable<ProductionAsset['atmospherePanel']>[];
                segment.referenceAssetIds=[...segment.referenceAssetIds.filter(id=>!id.startsWith('crop-')),...selected.map(panel=>assets.find(item=>JSON.stringify(item.atmospherePanel)===JSON.stringify(panel))?.id).filter((id):id is string=>!!id)];
            }
            program.revision++;
            const next = {...state, program};
            setState(next);
            return next;
        }
        setState(before => {
            const s = structuredClone(before);
            if (action === 'frame.route.set') {
                if (payload.segmentId) {
                    s.program!.segments[0].route = payload.route as FrameProductionRoute;
                }
                else {
                    s.frame.productionRoute = payload.route as FrameProductionRoute;
                    s.program = s.frame.programs.find(p => (p.route || 'direct') === payload.route);
                }
            }
            if (action === 'frame.previs.generate')
                s.previsTasks = [{ ...task, notes: String(payload.notes || '') }];
            if (action === 'frame.previs.cancel')
                s.previsTasks![0].status = 'cancelled';
            if (action === 'frame.previs.resume')
                s.previsTasks![0].status = 'rendering';
            if (action === 'frame.previs.adopt') {
                s.program!.id = 'adopted-previs';
                s.program!.revision++;
                s.previsTasks![0].adoptedProgramId = s.program!.id;
                s.program!.segments[0].prompt = s.previsTasks![0].prompt!;
                s.program!.segments[0].previs = { taskId: task.id, revision: 1, videoPath: '/white.mp4', videoHash: 'hash', blendPath: '/white.blend', fps: 24, duration: 6, frameStart: 1, frameEnd: 144, sourceSignature: 'sig', promptHash: 'prompt', originalPrompt: '', purpose: 'motion-camera' };
            }
            return s;
        });
        return true;
    };
    const context: React.ContextType<typeof Context> = { project: { ...project, assets, frame: state.frame }, focus, tasks, batches: [], settings: { image: { baseUrl: '', model: 'fixture', hasKey: false, size: 'auto', quality: 'auto' }, video: { cliPath: '', model: 'fixture', ratio: '16:9', resolution: '720p' }, wechat: { baseUrl: '', enabled: false, connected: false }, movieSearchUrl: '' }, busy: '', act: async () => undefined, dirty: (key, value) => { if (value)
            dirty.add(key);
        else
            dirty.delete(key); }, hasUnsaved: () => dirty.size > 0, hasUnsavedScope: scope => [...dirty].some(key => key.startsWith(scope)), goToStage() { }, scriptVersion: null, loadScriptVersion() { } };
    return <Context.Provider value={context}>{view === 'program' ? <FrameProgram state={state} run={run} onOpenStage={stage => calls.push({ action: 'frame.stage', payload: { stage } })}/> : view === 'video' ? <FrameVideos state={state} run={run} onOpenStage={stage => calls.push({ action: 'frame.stage', payload: { stage } })}/> : state.previsTasks?.[0] ? <CenterTaskRow task={framePrevisCenterTasks([state.previsTasks[0]], [project])[0]} projectOptions={[project]} busy={false} act={run} onOpenJob={() => { }} onOpenProject={(id, stage, next) => { calls.push({ action: 'navigate', payload: { id, stage, focus: next } }); setFocus(next); setView('program'); }}/> : null}</Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
