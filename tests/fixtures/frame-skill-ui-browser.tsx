import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FrameProgram, FrameVideos } from '../../src/renderer/production/frame/FrameProgram';
import { FrameAssets } from '../../src/renderer/production/frame/FrameAssets';
import { VideoRevisionResult } from '../../src/renderer/production/frame/VideoPromptRevision';
import { useCurrentVideo } from '../../src/renderer/assistant/video-playback';
import { readAssetPreviewSelection } from '../../src/renderer/production/frame/asset-preview-selection';
import { PageVisibility } from '../../src/renderer/app/PageVisibility';
import { TaskRow } from '../../src/renderer/production/panels/TaskPanel';
import { Context } from '../../src/renderer/production/shared';
import type { ProductionProject, ProductionTask } from '../../src/shared/production-types';
import type { FrameState, FrameVideoProgram } from '../../src/shared/frame-types';
import '../../src/renderer/styles.css';
import '../../src/renderer/production/frame/frame.css';
import '../../src/renderer/production/frame/screenplay-workspace.css';
type View = 'program' | 'video' | 'asset' | 'task';
declare global {
    interface Window {
        __assetPreviewFixture: {
            read: (projectId: string) => Record<string, string>;
            clearAdoption: () => void;
            download?: string;
        };
    }
}
declare global {
    interface Window {
        __videoRevisionFixture: {
            start: (imageOnly?: boolean) => void;
            complete: () => void;
            current: string;
            visible: (value: boolean) => void;
            showReply: (value?: boolean) => void;
        };
    }
}
declare global {
    interface Window {
        __skillUi: {
            view: (view: View) => void;
            calls: Array<{
                action: string;
                payload: Record<string, unknown>;
            }>;
            dirty: () => boolean;
            program: () => FrameVideoProgram;
            programs: () => FrameVideoProgram[];
            publish: (patch?: Partial<FrameVideoProgram>) => void;
            focus: (programId?: string) => void;
            unavailableReferences: () => void;
            duplicateSources: () => void;
            videoTask: (patch: Partial<ProductionTask>) => void;
            adoptableVideos: (ids: string[]) => void;
            workspaceBlock?: string;
            replaceScript: () => void;
            planning: (running: boolean) => void;
            failNext: () => void;
        };
    }
}
const at = '2026-10-31T00:00:00Z';
const programs: FrameVideoProgram[] = ['A', 'B'].map((letter, index) => ({ id: `program-${letter}`, revision: 2 - index, inputSignature: 'same-input', scriptText: '剧本', notes: `要求 ${letter}`, createdAt: at, segments: [{ id: 'same-segment', title: '片段一', order: 0, duration: 10, prompt: `方案提示词 ${letter}`, referenceAssetIds: [letter.toLowerCase()], sourceShotIds: [] }, { id: 'second-segment', title: '片段二', order: 1, duration: 10, prompt: `第二段 ${letter}`, referenceAssetIds: [letter.toLowerCase()], sourceShotIds: [] }] }));
programs[0].planningReferenceAssetIds = ['a', 'b'];
programs[0].segments[0].adoptedTaskId = 'video-new';
const project: ProductionProject = { id: 'project', title: '当前项目', script: '剧本', styleGoal: '', brief: '', scriptRevisions: [], references: [], shots: [{ id: 'shot', order: 1, title: '当前分镜', scriptSegment: '剧本', prompt: '当前分镜', duration: 20, assetIds: ['a', 'b'], stale: false }], timeline: [], musicVolume: 0, createdAt: at, updatedAt: at, skillVersion: 'CURRENT-MUST-NOT-LEAK',
    assets: ['a', 'b'].map(id => ({ id, name: `资产 ${id}`, kind: 'character', description: '角色', prompt: '待编辑的基础提示词', frameLayout: 'single', adoptedRevisionId: `revision-${id}-new`, revisions: [{ id: `revision-${id}-old`, number: 1, imagePath: `/${id}-old.png`, prompt: '历史图片请求 OLD', changeRequest: '', createdAt: at }, { id: `revision-${id}-new`, number: 2, imagePath: `/${id}-new.png`, prompt: '实际图片请求 NEW', changeRequest: '', createdAt: at }] })),
    frame: { version: 1, programs, selectedProgramId: 'program-A' } };
const applied = (name: string, version: string) => ({ status: 'applied' as const, projectId: 'project', binding: 'saved', skillName: name, skillVersion: version, basePrompt: 'original', appliedAt: at });
const task = (id: string, kind: 'image' | 'video', targetId: string, prompt: string, filePath: string, extra: Partial<ProductionTask> = {}): ProductionTask => ({ id, projectId: 'project', kind, targetId, status: 'completed', submissionState: 'submitted', prompt, filePath, inputRevisionIds: [], createdAt: at, updatedAt: at, ...extra });
const tasks = [task('video-old', 'video', 'same-segment', '实际视频请求 OLD', '/old.mp4', {targetType:'segment',frame:{programId:'program-B',segmentId:'same-segment',inputSignature:'old-input'}}), task('video-new', 'video', 'same-segment', '实际视频请求 NEW', '/new.mp4', { skillApplication: applied('历史电影风格', '0.1.3') }), task('image-old', 'image', 'a', '历史图片请求 OLD', '/a-old.png'), task('image-new', 'image', 'a', '实际图片请求 NEW', '/a-new.png', { skillApplication: applied('图片电影风格', '0.2.1') })];
const dirty = new Set<string>();
const calls: Window['__skillUi']['calls'] = [];
window.__skillUi = { view() { }, calls, dirty: () => dirty.size > 0, program: () => programs[0], programs: () => programs, publish() { }, focus() { }, unavailableReferences() { }, duplicateSources() { }, videoTask() { }, adoptableVideos() { }, replaceScript() { }, planning() { }, failNext() { } };
window.studio = { call: async (method: string, payload: {
        path?: string;
        action?: string;
    }) => {
        if (method === 'production.call' && payload.action === 'frame.program.workspace') {
            const program = window.__skillUi.program();
            const block=window.__skillUi.workspaceBlock;
            return { programId: program.id, revision: program.revision, segments: program.segments.map(segment => ({ segmentId: segment.id, signature: 'fixture:' + program.id + ':' + segment.id, ready: !block, blockers: block?[{code:'reference-missing',message:block}]:[] })) };
        }
        if (method === 'production.download') {
            window.__assetPreviewFixture.download = payload.path;
            return null;
        }
        return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/aL5sAAAAASUVORK5CYII=';
    } } as never;
function Harness() {
    const [taskList, setTaskList] = useState(tasks);
    const [adoptableVideos, setAdoptableVideos] = useState<string[] | undefined>();
    window.__skillUi.adoptableVideos = setAdoptableVideos;
    const [planning, setPlanning] = useState(false), failNext = useRef(false);
    window.__skillUi.planning = setPlanning;
    window.__skillUi.failNext = () => { failNext.current = true; };
    const [view, setView] = useState<View>('program'), [all, setAll] = useState(programs), [id, setId] = useState('program-A');
    window.__assetPreviewFixture = { ...window.__assetPreviewFixture, read: readAssetPreviewSelection, clearAdoption: () => { project.assets[0].adoptedRevisionId = undefined; setAll(previous => [...previous]); } };
    const [focusId, setFocusId] = useState<string>();
    window.__skillUi.focus = setFocusId;
    window.__skillUi.publish = (patch = {}) => setAll(previous => previous.map(item => item.id === 'program-B' ? { ...programs[1], revision: 3, ...patch } : item));
    window.__skillUi.view = setView;
    window.__skillUi.replaceScript = () => { project.script = '新剧本以进入微波炉结束'; setAll(previous => [...previous]); };
    window.__skillUi.videoTask = patch => { setTaskList([task('video-pending', 'video', 'same-segment', '本次7秒提示词', '', { status: 'running', submissionState: 'not-submitted', sourceDuration: 7, ...patch })]); setView('video'); };
    const [visible, setVisible] = useState(true), [imageOnly, setImageOnly] = useState(false), [showReply, setShowReply] = useState(false);
    window.__videoRevisionFixture = {
        current: window.__videoRevisionFixture?.current || '', visible: setVisible, showReply: (value = true) => setShowReply(value),
        start(onlyImage = false) {
            setImageOnly(onlyImage);
            const original = window.studio.call;
            window.studio.call = async (method: string, args: any) => {
                if (args?.action !== 'frame.video.regenerateRevision')
                    return original(method as never, args);
                const payload = args.payload;
                calls.push({ action: args.action, payload });
                const video = task('video-revision', 'video', 'same-segment', String(payload.prompt), '', {
                    targetType: 'segment', status: 'pending', createdAt: '2026-11-14T13:00:00Z',
                    inputRevisionIds: ['revision-a-new'], frame: { programId: 'program-A', segmentId: 'same-segment', inputSignature: 'fixture-revision',
                        revision: { sourceTaskId: payload.taskId, requestId: payload.requestId, imageHashes: ['hash'], referenceReplacement: payload.referenceReplacement } }
                });
                setTaskList(previous => [video, ...previous]);
                if (failNext.current) {
                    failNext.current = false;
                    throw new Error('任务已入队但响应中断');
                }
                return video;
            };
            setTaskList(tasks.map(item => item.kind === 'video' ? { ...item, targetType: 'segment', inputRevisionIds: item.id === 'video-old' ? ['revision-b-old', 'deleted-revision'] : ['revision-a-new'],
                frame: { segmentId: item.targetId, programId: item.id === 'video-old' ? 'archived-program' : 'program-A', inputSignature: 'fixture-input' } } : item));
            setView('video');
        },
        complete() {
            setTaskList(previous => previous.map(item => item.id === 'video-revision' ? { ...item, status: 'completed', filePath: '/revised.mp4' } : item));
        }
    };
    const program = all.find(item => item.id === id)!;
    window.__skillUi.program = () => structuredClone(program);
    window.__skillUi.programs = () => structuredClone(all);
    window.__skillUi.unavailableReferences = () => {
        project.assets[0].adoptedRevisionId = undefined;
        project.assets[1].purpose = 'atmosphere';
        project.assets[1].sourceEpisodeId = 'another-episode';
        for (const id of ['derived-selected', 'derived-unselected'])
            project.assets.push({ id, name: id, kind: 'character', description: '过期派生图', prompt: '参考', parentAssetId: 'a', purpose: 'look', adoptedRevisionId: id + '-revision', revisions: [{ id: id + '-revision', number: 1, imagePath: '/' + id + '.png', prompt: '参考', changeRequest: '', createdAt: at, sourceRevisionIds: ['old-parent'] }] });
        setAll(previous => previous.map(item => item.id === id ? { ...item, inputSignature: 'current-assets', planningSettings: { notes: item.notes, referenceAssetIds: ['a', 'b', 'derived-selected', 'missing'] } } : item));
    };
    window.__skillUi.duplicateSources = () => {
        project.assets[0].sourceKey = 'frame:character:C004';
        project.assets.push({ ...structuredClone(project.assets[0]), id: 'a-copy', name: '角色复制', adoptedRevisionId: 'revision-a-copy', revisions: [{ ...project.assets[0].revisions[0], id: 'revision-a-copy' }] });
        setAll(previous => previous.map(item => item.id === id ? { ...item, planningSettings: { notes: item.notes, referenceAssetIds: ['a', 'a-copy', 'b'] } } : item));
    };
    project.frame!.selectedProgramId = view === 'video' ? 'program-A' : undefined;
    const state: FrameState = { program, adoptableVideoTaskIds: adoptableVideos, promptTask: planning ? { id: 'planning', projectId: 'project', status: 'running', phase: 'segment', segmentIndex: 1, inputSignature: 'same-input', notes: '', createdAt: at, updatedAt: at, completedSegments: 1, totalSegments: 2 } : undefined, readySegmentIds: [], frame: { ...project.frame!, programs: all }, signatures: { assets: 'current-assets' } };
    const run = async (action: string, payload: Record<string, unknown> = {}) => {
        calls.push({ action, payload });
        if (failNext.current) {
            failNext.current = false;
            return undefined;
        }
        if (action === 'frame.program.select')
            setId(String(payload.programId));
        else if (action === 'frame.segment.save') {
            const next = structuredClone(program);
            next.id = 'saved';
            next.revision = Math.max(...all.map(item => item.revision)) + 1;
            const segment = next.segments.find(item => item.id === payload.segmentId)!;
            Object.assign(segment, payload.patch);
            delete segment.adoptedTaskId;
            setAll(previous => [...previous, next]);
            setId('saved');
        }
        else if (action === 'frame.program.save') {
            const next = structuredClone(program);
            next.planningSettings = { notes: String(payload.notes), referenceAssetIds: [...(payload.planningReferenceAssetIds as string[])] };
            if (payload.prompt !== undefined) {
                next.id = 'saved';
                next.revision = Math.max(...all.map(item => item.revision)) + 1;
                const segment = next.segments.find(segment => segment.id === payload.segmentId)!;
                segment.prompt = String(payload.prompt);
                delete segment.adoptedTaskId;
                setAll(previous => [...previous, next]);
                setId('saved');
            }
            else
                setAll(previous => previous.map(item => item.id === next.id ? next : item));
        }
        return true;
    };
    const context: React.ContextType<typeof Context> = { project, focus: focusId ? { kind: 'frame-prompt', id: 'same-segment', programId: focusId } : undefined, tasks: taskList, batches: [], busy: '', act: async () => undefined, dirty: (key, value) => { if (value)
            dirty.add(key);
        else
            dirty.delete(key); }, hasUnsaved: () => dirty.size > 0, hasUnsavedScope: scope => [...dirty].some(key => key.startsWith(scope)), goToStage() { }, scriptVersion: null, loadScriptVersion() { }, settings: { image: { baseUrl: '', model: '', hasKey: false, size: 'auto', quality: 'auto' }, video: { cliPath: '', model: '', ratio: '16:9', resolution: '480p' }, wechat: { baseUrl: '', enabled: false, connected: false }, movieSearchUrl: '' } };
    return <Context.Provider value={context}>{view === 'program' ? <FrameProgram state={state} run={run}/> : view === 'video' ? <PageVisibility.Provider value={visible}>
      <FrameVideos state={state} run={run}/><PlaybackProbe />
      {showReply && <VideoRevisionResult project={project} tasks={taskList} revision={{ projectId: 'project', segmentId: 'same-segment', taskId: 'video-new', requestId: 'saved-reply-1', summary: '回复', prompt: imageOnly ? '实际视频请求 NEW' : '触须晚半拍。', ...(imageOnly ? { referenceIssue: '原参考图里已有触须。' } : {}) }}/>}
    </PageVisibility.Provider> : view === 'asset' ? <FrameAssets ready/> : <TaskRow task={tasks[1]}/>}</Context.Provider>;
}
function PlaybackProbe() {
    const current = useCurrentVideo('project');
    window.__videoRevisionFixture.current = current?.taskId || '';
    return null;
}
createRoot(document.getElementById('root')!).render(<Harness />);
