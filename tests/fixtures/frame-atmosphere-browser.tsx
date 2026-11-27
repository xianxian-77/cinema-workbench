import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameAssets } from '../../src/renderer/production/frame/FrameAssets';
import { Context, type Action } from '../../src/renderer/production/shared';
import type { ProductionAsset, ProductionProject, ProductionTask } from '../../src/shared/production-types';
type Mode = 'normal' | 'one-result' | 'prepare-failed' | 'second-submit-failed' | 'first-submit-failed' | 'hold-submit';
declare global {
    interface Window {
        __frameAtmosphereTest: {
            calls: Array<{
                action: string;
                payload: Record<string, unknown>;
            }>;
            mode: Mode;
            blockExisting: () => void;
            release?: () => void;
            episode: (id: string) => void;
            active: (id: string) => void;
        };
    }
}
const at = '2026-10-31T00:00:00Z';
const asset = (id: string, name: string, patch: Partial<ProductionAsset> = {}): ProductionAsset => ({ id, name, kind: 'character', description: name, prompt: name, revisions: [], ...patch });
const image = (id: string) => ({ id, number: 1, imagePath: `/${id}.png`, prompt: '图片', changeRequest: '', createdAt: at });
const original: ProductionProject = { id: 'episode-one', title: '本集', brief: '', styleGoal: '', script: '本集剧本', scriptRevisions: [], references: [],
    assets: [asset('hero', '主角', { kind: 'character', adoptedRevisionId: 'hero-revision', revisions: [image('hero-revision')] }), asset('kitchen', '厨房', { adoptedRevisionId: 'scene-revision', revisions: [image('scene-revision')] }), asset('hallway', '过道'), asset('mood-one', '氛围 · 晨光', { purpose: 'atmosphere', sourceEpisodeId: 'episode-one', frameLayout: 'single' }), asset('mood-two', '氛围 · 夜色', { purpose: 'atmosphere', sourceEpisodeId: 'episode-one', frameLayout: 'single', adoptedRevisionId: 'own-mood-revision', revisions: [image('own-mood-revision')] }), asset('other-mood', '另一集氛围', { purpose: 'atmosphere', sourceEpisodeId: 'episode-two', frameLayout: 'single', adoptedRevisionId: 'other-revision', revisions: [image('other-revision')] })],
    frame: { version: 1, programs: [], creativeReferences: [{ id: 'script-upload', name: '剧本参考', type: 'form', note: '仅用于剧本', imagePath: '/script-upload.png', scope: 'project' }], assetReferences: { 'mood-one': { assetIds: ['hero', 'kitchen'], notes: '保持角色与厨房' } } },
    shots: [], timeline: [], musicVolume: 0, createdAt: at, updatedAt: at };
let nextImage=1;
const calls: Window['__frameAtmosphereTest']['calls'] = [];
window.__frameAtmosphereTest = { calls, mode: 'normal', blockExisting() {}, episode() { }, active() { } };
window.studio = { call: async () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/aL5sAAAAASUVORK5CYII=' } as never;
function Harness() {
    const [project, setProject] = useState(original);
    const [activeAsset, setActiveAsset] = useState('');
    const [tasks,setTasks] = useState<ProductionTask[]>([]);
    window.__frameAtmosphereTest.blockExisting=()=>setTasks((['unknown','pending'] as const).map((status,index)=>({
        id:'blocked-'+index,kind:'image',projectId:'episode-one',targetId:index?'mood-two':'mood-one',status,createdAt:at,updatedAt:at,prompt:'旧图任务',inputRevisionIds:[],
    })));
    window.__frameAtmosphereTest.episode = id => setProject(current => ({ ...current, id }));
    window.__frameAtmosphereTest.active = setActiveAsset;
    const act = (async (action: string, payload: Record<string, unknown> = {}) => {
        calls.push({ action, payload: payload || {} });
        if (action === 'frame.atmosphere.prepare') {
            if (window.__frameAtmosphereTest.mode === 'prepare-failed')
                throw new Error('模拟设计失败');
            const count = window.__frameAtmosphereTest.mode === 'one-result' ? 1 : Number(payload?.count);
            const added=Array.from({length:count},()=>{
                const id='added-'+nextImage++;
                return asset(id,'氛围 '+id,{purpose:'atmosphere',sourceEpisodeId:String(payload.projectId),frameLayout:'single',prompt:'新的分镜联系表'});
            });
            const updated={...project,assets:[...project.assets,...added]};
            setProject(current=>current.id===payload.projectId?updated:current);
            return {project:updated,assetIds:added.map(image=>image.id)} as never;
        }
        if (action === 'frame.asset.generate') {
            const submissions=calls.filter(call=>call.action==='frame.asset.generate');
            if(window.__frameAtmosphereTest.mode==='hold-submit'&&submissions.length===1){
                await new Promise<void>(resolve=>{window.__frameAtmosphereTest.release=resolve;});
            }
            if(window.__frameAtmosphereTest.mode==='first-submit-failed'&&submissions.length===1)throw Error('首张提交失败');
            if(window.__frameAtmosphereTest.mode==='second-submit-failed'&&submissions.length===2)return undefined;
            return {id:'image-task-'+payload.assetId,status:'queued'} as never;
        }
        if (action === 'frame.asset.plan')
            return project as never;
        if (action === 'frame.asset.updateReferences') {
            const assetId = String(payload.assetId), previous = project.frame?.assetReferences?.[assetId];
            const updated = { ...project, frame: { ...project.frame!, assetReferences: { ...project.frame?.assetReferences, [assetId]: { ...previous, assetIds: payload.referenceAssetIds as string[], creativeReferenceIds: payload.creativeReferenceIds as string[], notes: String(payload.notes || '') } } } };
            setProject(updated);
            return updated as never;
        }
        if (action === 'assets.generate')
            return { id: 'editor-image-task', status: 'queued' } as never;
        throw new Error(`Unexpected action: ${action}`);
    }) as Action;
    const context: React.ContextType<typeof Context> = { project, tasks, batches: [], act, isActing: (_action, payload) => payload?.assetId === activeAsset, busy: '', dirty() { }, hasUnsaved: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { },
        settings: { image: { provider: 'teamorouter', baseUrl: 'https://api.teamorouter.com/v1', model: 'gpt-image-2.5-sunburst', hasKey: true, size: 'project-2k', quality: 'high' }, video: { cliPath: '', model: '', ratio: '16:9', resolution: '480p' }, wechat: { enabled: false, connected: false, baseUrl: '' }, movieSearchUrl: '' } };
    return <Context.Provider value={context}><FrameAssets ready/></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
