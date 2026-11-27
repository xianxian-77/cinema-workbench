import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameAssets } from '../../src/renderer/production/frame/FrameAssets';
import { Context } from '../../src/renderer/production/shared';
import type { ProductionProject } from '../../src/shared/production-types';
import type { FrameAssetLibraryReadInput, FrameAssetLibraryView, FrameAssetRequirement } from '../../src/shared/frame-asset-library';
import '../../src/renderer/styles.css';
import '../../src/renderer/production/frame/frame.css';
const at = '2026-11-17T00:00:00Z';
const image = (assetId: string, number: number) => ({ id: `${assetId}-v${number}`, number, imagePath: `/${assetId}-v${number}.png`, prompt: 'Saved image', changeRequest: '', createdAt: at });
const requirement = (id: string, status: FrameAssetRequirement['status']): FrameAssetRequirement => ({ id, kind: 'character', name: 'Different wording ' + id, traits: { 'surface-composition': ['crystal'] }, evidence: { projectId: 'library', storyId: 'story', sourceIds: ['shot'], quote: 'The visitor waits beside the window.', rationale: 'The description refers to the same visitor.' }, status, candidateSubjectIds: ['hero'] });
const seed: ProductionProject = { id: 'library', title: 'Project asset library', brief: '', script: 'The visitor waits beside the window.', styleGoal: '', createdAt: at, updatedAt: at, scriptRevisions: [], references: [], shots: [], timeline: [], musicVolume: 1, frame: { version: 1, programs: [], assetReferences: {} }, assetLibrary: { schemaVersion: 1, requirements: [requirement('need', 'needs-review')], matches: [], operations: [] }, assets: [
        { id: 'hero', name: '窗边访客', kind: 'character', description: 'Human-approved face', prompt: 'Preserve the face', aliases: ['红斗篷的人'], revisions: [image('hero', 1), image('hero', 2)], adoptedRevisionId: 'hero-v2', library: { role: 'subject', traits: {}, settingConfirmedAt: at } },
        { id: 'state', name: '透明材质设计', kind: 'character', description: 'Alternate optical treatment', prompt: 'Keep the identity and use translucent material', parentAssetId: 'hero', revisions: [image('state', 1)], adoptedRevisionId: 'state-v1', library: { role: 'variant', subjectId: 'hero', traits: { 'surface-composition': ['glass'] }, basis: [{ assetId: 'hero', revisionId: 'hero-v1', imagePath: '/hero-v1.png', imageHash: 'frozen' }] } },
        ...Array.from({ length: 42 }, (_, index) => ({ id: 'subject-' + index, name: '项目主体 ' + String(index + 1).padStart(2, '0'), kind: 'character' as const, description: 'Separate approved identity', prompt: 'Independent subject', aliases: [], revisions: [image('subject-' + index, 1)], adoptedRevisionId: 'subject-' + index + '-v1', library: { role: 'subject' as const, traits: {} } })),
    ] };
const preview = (filename: string) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="${filename.includes('state') ? '#b8d8df' : '#eadbd2'}"/><circle cx="160" cy="115" r="62" fill="#8f6253"/><text x="160" y="215" text-anchor="middle" font-size="15">${filename}</text></svg>`);
type Call = {
    action: string;
    payload: Record<string, any>;
    read: boolean;
};
declare global {
    interface Window {
        __assetLibraryLargeRequirements?: boolean;
        __assetLibrary: {
            calls: Call[];
            project: () => ProductionProject;
            delayDetail: (id: string) => void;
            releaseDetail: (id: string) => void;
            externalChange: () => void;
        };
    }
}
function Harness() {
    const [project, setProject] = useState(() => { const value = structuredClone(seed); if (window.__assetLibraryLargeRequirements)
        value.assetLibrary!.requirements = [...Array.from({ length: 40 }, (_, index) => requirement('resolved-' + index, 'resolved')), requirement('late', 'needs-review')]; return value; });
    const latest = useRef(project), revision = useRef(1), calls = useRef<Call[]>([]), delayed = useRef(new Set<string>()), pending = useRef(new Map<string, () => void>());
    latest.current = project;
    const view = (input: FrameAssetLibraryReadInput = {} as FrameAssetLibraryReadInput): FrameAssetLibraryView => {
        const current = latest.current, offset = input.offset || 0, limit = input.limit || 40;
        const entries = current.assets.filter(asset => (!input.kind || asset.kind === input.kind) && (!input.subjectsOnly || asset.library?.role === 'subject' && !asset.library?.mergedIntoId) && (!input.subjectId || asset.id === input.subjectId || asset.library?.subjectId === input.subjectId)).map(asset => ({ id: asset.id, kind: asset.kind, name: asset.name, aliases: asset.aliases || [], description: asset.description, library: asset.library!, adoptedRevisionId: asset.adoptedRevisionId, revisionCount: asset.revisions.length }));
        const requirements = current.assetLibrary!.requirements.filter(item => !input.storyId || item.evidence.storyId === input.storyId);
        const selected = requirements.slice(offset, offset + limit);
        return { ownerProjectId: current.id, expectedRevision: 'revision-' + revision.current, entries: entries.slice(offset, offset + limit), total: entries.length, offset, requirements: selected, requirementTotal: requirements.length, matches: current.assetLibrary!.matches.filter(match => selected.some(item => item.id === match.requirementId)), operations: [], operationTotal: 0 };
    };
    const publish = (next: ProductionProject) => { revision.current++; next.updatedAt = at + ':' + revision.current; latest.current = next; setProject(next); };
    const read = async (action: string, payload: Record<string, any>) => {
        calls.current.push({ action, payload: structuredClone(payload), read: true });
        if (action === 'frame.library.read')
            return view(payload as FrameAssetLibraryReadInput);
        if (action === 'frame.library.detail') {
            const snapshot = structuredClone(latest.current.assets.find(asset => asset.id === payload.assetId)!);
            const result = { expectedRevision: 'revision-' + revision.current, asset: snapshot, canonicalSubjectId: snapshot.library?.subjectId || snapshot.id, needsReview: false };
            if (delayed.current.has(payload.assetId))
                await new Promise<void>(resolve => pending.current.set(payload.assetId, resolve));
            return result;
        }
        throw Error('Unexpected read ' + action);
    };
    const act = async (action: string, payload: Record<string, any> = {}) => {
        if (action === 'frame.library.read' || action === 'frame.library.detail')
            throw Error('Read commands must never use the mutation action');
        calls.current.push({ action, payload: structuredClone(payload), read: false });
        if (payload.expectedRevision && payload.expectedRevision !== 'revision-' + revision.current)
            throw Error('资产库已变化，请刷新后重新提交，原草稿已保留');
        const next = structuredClone(latest.current), asset = next.assets.find(item => item.id === payload.assetId);
        let createdAssetId: string | undefined;
        if (action === 'frame.library.saveSubject') {
            if (asset)
                Object.assign(asset, { name: payload.name, description: payload.description, prompt: payload.prompt, aliases: payload.aliases, library: { ...asset.library, settingConfirmedAt: payload.confirmed ? at : undefined } });
            else {
                createdAssetId = 'created-' + revision.current;
                next.assets.push({ id: createdAssetId, kind: payload.kind, name: payload.name, description: payload.description, prompt: payload.prompt, aliases: payload.aliases, revisions: [], library: { role: 'subject', traits: {} } });
            }
        }
        else if (action === 'frame.library.merge')
            next.assets.find(item => item.id === payload.sourceIds[0])!.library!.mergedIntoId = payload.targetId;
        else if (action === 'frame.library.split')
            next.assets.push({ ...structuredClone(next.assets.find(item => item.id === payload.sourceId)!), id: 'split-' + revision.current, name: payload.name, library: { role: 'subject', traits: {} } });
        else if (action === 'frame.library.match') {
            const requirement = next.assetLibrary!.requirements.find(item => item.id === payload.requirementId)!;
            requirement.status = payload.revisionId ? 'resolved' : 'missing-media';
            next.assetLibrary!.matches.push({ id: 'match', requirementId: payload.requirementId, subjectId: payload.subjectId, revisionId: payload.revisionId, rationale: payload.rationale, source: 'human', confirmedAt: at, createdAt: at });
        }
        else if (action === 'assets.upload') {
            asset!.revisions.push(image(asset!.id, asset!.revisions.length + 1));
            asset!.adoptedRevisionId = asset!.revisions.at(-1)!.id;
        }
        else if (action === 'assets.update')
            Object.assign(asset!, payload.patch);
        else if (action === 'frame.asset.updateReferences')
            next.frame!.assetReferences![payload.assetId] = { assetIds: payload.referenceAssetIds, notes: payload.notes };
        else if (action === 'assets.adopt')
            asset!.adoptedRevisionId = payload.revisionId;
        else
            throw Error('Unexpected write ' + action);
        publish(next);
        return action === 'assets.upload' || action === 'assets.update' || action === 'assets.adopt' || action === 'frame.asset.updateReferences' ? next : { ...view(), ...(createdAssetId ? { createdAssetId } : {}) };
    };
    window.__assetLibrary = { calls: calls.current, project: () => latest.current, delayDetail: id => delayed.current.add(id), releaseDetail: id => { delayed.current.delete(id); pending.current.get(id)?.(); pending.current.delete(id); }, externalChange: () => { const next = structuredClone(latest.current); next.assets[0].description = 'Concurrent human revision'; publish(next); } };
    window.studio = { call: async (action: string, payload: Record<string, any>) => action === 'production.call' ? read(payload.action, payload.payload) : action === 'production.asset' ? preview(payload.path) : action === 'dialog.files' ? ['/uploaded.png'] : undefined, onEvent: () => () => { } } as never;
    const value = { project, tasks: [], batches: [], busy: '', act, dirty() { }, hasUnsaved: () => false, hasUnsavedScope: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { }, settings: { image: {}, video: {} } } as unknown as React.ContextType<typeof Context>;
    return <Context.Provider value={value}><main className="page" style={{ height: '100vh', overflow: 'auto' }}><FrameAssets ready/></main></Context.Provider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
