import { collectCenterTasks, filterCenterTasks, partitionCenterTasks, paginateCenterTasks, canClearCenterTask, type TaskFilter } from '../../src/shared/task-center-state';
import type { CreateProjectFrameConfig } from '../../src/renderer/create-project/types';
// Explicit, isolated UI fixture. No file reads, media generation, or production IPC.
import React from 'react';
import { frameSourceUnits } from '../../src/shared/frame-source';
import type { FrameBreakdownOutput } from '../../src/shared/frame-types';
import exampleStory from '../../resources/frame/content/script-breakdown/examples/variants-request.json';
import exampleCuts from '../../resources/frame/content/script-breakdown/examples/variants-output.json';
import { createRoot } from 'react-dom/client';
import { App } from '../../src/renderer/pages/AppPage';
import type { Bootstrap, DependencyStatus, NasConnectionStatus, SkillRecord, StudioEvent } from '../../src/shared/types';
import type { ProductionProject, ProductionProjectSummary, ProductionSettings, ProductionTask } from '../../src/shared/production-types';
import '../../src/renderer/styles.css';
const now = new Date();
const at = (hours: number, minutes = 24, offset = 0) => { const date = new Date(now); date.setDate(date.getDate() + offset); date.setHours(hours, minutes, 0, 0); return date.toISOString(); };
const settings: ProductionSettings = { image: { baseUrl: '', model: '', hasKey: false, quality: 'auto', size: 'auto' }, video: { cliPath: '', model: '', resolution: '480p', ratio: '16:9' }, wechat: { enabled: false, baseUrl: '', connected: false }, movieSearchUrl: '' };
const empty = new URLSearchParams(location.search).has('empty');
const titles = ['雨夜来信', '夏日便利店', '城市边缘', '纸月亮', '慢慢来', '最后一班开往海边的列车与未寄出的第七封信'];
const projects: ProductionProjectSummary[] = empty ? [] : titles.map((title, index) => ({ id: `preview-${index}`, title, episodeNumber: index === 1 ? 2 : 1, episodeTitle: '', brief: '', aspectRatio: '16:9', automationPolicy: { mode: 'manual', maxSubmissions: 20, maxRetries: 0 }, createdAt: at(8), updatedAt: at(17 - index), assetCount: index === 0 ? 12 : 5, readyAssetCount: index === 0 ? 8 : 3, shotCount: 12, coverPaths: [], nextStage: index % 5, blockerCount: index === 0 ? 2 : 0, formatLocked: false }));
// A generic cover must not qualify as a storyboard thumbnail.
if (projects[5])
    projects[5].coverPaths = ['preview:city'];
const fullProjects: ProductionProject[] = projects.map(project => ({ ...project, styleGoal: '', script: '', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: .2,
    frame: { version: 1, programs: [] } }));
const archived = new Set<string>();
if (fullProjects.length) {
    const sample = { ...fullProjects[2], id: 'preview-archived', title: '旧站台', archivedAt: at(7) };
    archived.add(sample.id);
    fullProjects.push(sample);
}
const questPreview = new URLSearchParams(location.search).has('quest');
const scriptPreview = new URLSearchParams(location.search).has('script');
const demoStory = `第一场  内景 · 旧楼走廊 · 夜

雨水沿着伞骨滴在地砖上。林音停在门前，手中的信封被雨洇开一角。走廊尽头的灯忽明忽暗，楼下传来铁门合拢的声音。

她把伞靠在墙边，伸手敲门。两声之后，屋里响起椅脚擦过地面的动静，却没有人应声。她低头看了看信封上的名字，把信轻轻推入门缝。

第二场  内景 · 房间 · 连续

信封停在一双旧拖鞋前。屋内的人没有弯腰，先关掉了正在播放的收音机。静下来后，隔着门，两个人都听见了对方的呼吸。

林音：“我明天就走了。”

门锁转动了一半，又停住。她没有再敲，把湿透的手掌贴在门上，等了一会儿，拿起伞走向楼梯。

第三场  内景 · 楼梯转角 · 夜

一束暖光落在她刚才站过的地方。林音停了半步，没有回头。门后传来一声轻轻的敲击。她攥紧伞柄，走廊的灯这次没有熄灭。`;
if (scriptPreview && fullProjects[0]) {
    const project = fullProjects[0];
    project.brief = demoStory;
    project.script = demoStory;
    project.frame!.scriptSettings = { count: 3, targetDurationSec: 120, density: 'balanced', pacing: { stage_weights: [15, 20, 25, 25, 15] } };
    if (questPreview) {
        project.frame!.clearedStages = ['script', 'shots'];
        project.script = demoStory;
    }
}
const previewQuery = new URLSearchParams(location.search), assetsDemo = previewQuery.has('assets'), shotsDemo = previewQuery.has('shots') || assetsDemo;
const fixedTaskWindow = previewQuery.has('fixedTaskWindow'), testTaskCommands: string[] = [];
if (shotsDemo && fullProjects[0]) {
    const p = fullProjects[0], f = p.frame!;
    p.title = exampleStory.title;
    p.script = exampleStory.source_text;
    f.clearedStages = ['script'];
    f.scriptSettings = { count: 1, targetDurationSec: 30, density: 'balanced', pacing: { stage_weights: [15, 20, 25, 25, 15] } };
}
if ((assetsDemo || previewQuery.has('choices')) && fullProjects[0]) {
    const p = fullProjects[0], f = p.frame!;
    const sourceUnits = frameSourceUnits(p.script);
    f.breakdownCandidates = exampleCuts.variants.map((v, i) => ({ id: 'option-' + i, title: v.title, sourceText: p.script, sourceUnits, scriptSignature: 'preview-script', createdAt: at(10), output: v as FrameBreakdownOutput, settings: f.scriptSettings! }));
    const first = f.breakdownCandidates[0];
    f.selectedBreakdownId = first.id;
    p.shots = first.output.shots.map((s, i) => ({ id: s.id, title: s.visual, action: s.visual, order: i + 1, scene: first.output.scenes.find(g => g.id === s.scene_id)?.heading || '', scriptSegment: '', duration: s.duration_sec, prompt: s.visual, assetIds: [], stale: false }));
    if (assetsDemo) {
        f.clearedStages = ['script', 'shots'];
    }
}
// This isolated fixture acknowledges chat requests without invoking any model or changing a project.
const resultChatFixture = new Map<string, import('../../src/shared/assistant-conversations').AssistantChatPage>();
const fixtureUpdates = new Set<(event: StudioEvent) => void>();
const hiddenTaskKeys = new Set<string>();
let demoSequence = 10;
let failNext = new URLSearchParams(location.search).has('fail');
for (const [index, name] of ['city', 'moon', 'coast'].entries())
    if (projects[index + 2])
        projects[index + 2].storyboardPaths = [`preview:${name}`];
const taskStates = ['failed', 'unknown', 'queued', 'running', 'completed', 'completed', 'completed'] as const;
const tasks: ProductionTask[] = empty ? [] : taskStates.map((status, i) => ({ id: `task-${i}`, projectId: projects[i % 3].id, kind: i % 2 ? 'video' : 'image', targetId: `target-${i}`, status, prompt: '', inputRevisionIds: [], createdAt: at(7), updatedAt: status === 'running' ? now.toISOString() : at(10 + i % 4),
    progress: status === 'running' ? 46 : undefined, events: status === 'queued' ? [] : [{ id: `start-${i}`, type: 'running', status: 'running', message: '', createdAt: at(8 + i % 3, i * 7) }, ...(status === 'running' ? [] : [{ id: `end-${i}`, type: status, status, message: '', createdAt: at(10 + i % 4) }])] }));
if (!empty)
    for (const offset of [-1, -2, -4, -7, -9, -12])
        tasks.push({ ...tasks[4], id: `history-${offset}`, createdAt: at(8, 0, offset), updatedAt: at(9 + Math.abs(offset) % 3, 15, offset), events: [{ id: 'start', type: 'running', status: 'running', message: '', createdAt: at(8, 0, offset) }, { id: 'end', type: 'completed', status: 'completed', message: '', createdAt: at(9 + Math.abs(offset) % 3, 15, offset) }] });
if (previewQuery.has('codex') && tasks.length) {
    const current = fullProjects[0];
    current.assets.push({ id: 'fixture-street', kind: 'character', name: '街角站台', description: '', prompt: '', revisions: [
            { id: 'street-old', number: 1, imagePath: 'preview:city', createdAt: at(8), prompt: '', changeRequest: '' },
            { id: 'street-next', number: 2, imagePath: 'preview:coast', createdAt: at(9), prompt: '', changeRequest: '' }
        ] });
    if (current.frame)
        current.frame.creativeReferences = [{ id: 'fixture-moon', type: 'form', name: '灯光参考', note: '室内光源', imagePath: 'preview:moon' }];
    const original = tasks[4], project = fullProjects.find(p => p.id === original.projectId)!;
    original.filePath = 'preview:city';
    project.assets.push({ id: original.targetId, kind: 'character', name: '街角站台', description: '雨夜站台', prompt: '', revisions: [
            { id: 'source-city', number: 1, imagePath: 'preview:city', createdAt: at(8), prompt: '', changeRequest: '' },
            { id: 'new-coast', number: 2, imagePath: 'preview:coast', createdAt: at(9), prompt: '', changeRequest: '' }
        ] });
}
const previewSkills: SkillRecord[] = [{
        id: 'preview-rain-style', title: '雨夜摄影', slug: 'rain-light', template: 'film', description: '雨夜灯光与构图', root: '', version: '1.0.0',
        createdAt: at(8), updatedAt: at(8), quality: { human: 'approved', structure: 'passed', behavior: 'passed', coverage: 'partial' }
    }];
const previewSkillFiles: Record<string, string> = { 'SKILL.md': '# 雨夜摄影\n\n此文件仅用于界面预览。\n\n## 光线\n\n以街道环境光作为基础，保留人物面部的细节。\n\n## 构图\n\n通过前景、人物和远处街灯建立空间层次。', 'references/lighting.md': '# 灯光参考\n\n此文件仅用于界面预览。\n\n对照夜景素材，记录主光方向与环境光比例。' };
const snapshots = new Map<string, {
    id: string;
    label: string;
    reason: string;
    project: ProductionProject;
    createdAt: string;
}[]>();
const data = { skills: previewSkills, jobs: [], settings: { author: '', workspacePath: '', provider: { baseUrl: '', model: '', hasKey: false }, nasPath: '', nasId: '', movieSearchUrl: '', keyStorage: 'none' }, releases: [], dependencies: [], version: 'preview' } as unknown as Bootstrap;
const previewNetwork = previewQuery.has('team') && !previewQuery.has('emptyLibrary') && !previewQuery.has('offline');
if (previewQuery.has('team') && !previewQuery.has('emptyLibrary')) {
    data.settings.nasId = 'sample-team';
    data.releases = [{ ...previewSkills[0], skillId: previewSkills[0].id, releaseId: 'team-film', author: '影像组', version: '1.1.0', description: '夜景层次与街道反光', filesCount: 8, sha256: '08e6'.repeat(16) }, { ...previewSkills[0], skillId: 'method', title: '场面调度', slug: 'blocking', template: 'general', version: '1.0.0', releaseId: 'team-method', author: '导演组', filesCount: 5, sha256: 'b731'.repeat(16) }];
}
const startupSetup = previewQuery.has('startupSetup');
let nasConnection: NasConnectionStatus = startupSetup
    ? { state: 'multiple', detail: '发现多个已初始化的团队库，请选择共享目录。', servers: ['影像库', '剪辑库'] }
    : { state: previewNetwork ? 'connected' : 'offline', detail: previewNetwork ? '影像组已连接。' : '在可用的共享目录中未找到团队库。' };
let dependencies: DependencyStatus[] = [
    { name: 'Python', ready: !startupSetup, path: startupSetup ? '' : '/preview/python', detail: startupSetup ? '正在准备 Python。' : '界面预览：工具状态示例。', ...(startupSetup ? { state: 'installing' } : {}) },
    { name: 'FFmpeg', ready: false, path: '', detail: '界面预览：未安装示例。' },
];
function completeNasDiscovery() {
    data.settings = { ...data.settings, nasPath: '/Volumes/影像组', nasId: 'sample-team' };
    nasConnection = { state: 'connected', detail: '已找到并连接团队库。' };
    fixtureUpdates.forEach(fn => fn({ type: 'library' }));
}
if (startupSetup)
    window.addEventListener('preview-runtime-ready', () => {
        dependencies = dependencies.map(tool => tool.name === 'Python' ? { name: 'Python', ready: true, path: '/preview/python', detail: 'Python 已就绪。' } : tool);
        fixtureUpdates.forEach(fn => fn({ type: 'runtime' }));
    });
const droppedPreviewImages = new Map<string, string>();
window.studio = {
    call: async (method: string, request?: {
        action: string;
        payload?: Record<string, unknown>;
    }) => {
        if (method === 'bootstrap')
            return startupSetup ? structuredClone(data) : data;
        if (method === 'settings.saveTextModel') {
            const { baseUrl, model, apiKey } = request as unknown as {
                baseUrl: string;
                model: string;
                apiKey?: string;
            };
            data.settings = { ...data.settings, provider: { ...data.settings.provider, baseUrl, model, hasKey: !!apiKey || data.settings.provider.hasKey } };
            return structuredClone(data.settings);
        }
        if (method === 'settings.save') {
            const input = request as unknown as {
                author: string;
                workspacePath: string;
                nasPath?: string;
                movieSearchUrl: string;
                provider: Bootstrap['settings']['provider'] & {
                    apiKey?: string;
                };
            };
            data.settings = { ...data.settings, author: input.author, workspacePath: input.workspacePath, nasPath: input.nasPath ?? data.settings.nasPath, movieSearchUrl: input.movieSearchUrl, provider: { baseUrl: input.provider.baseUrl, model: input.provider.model, frameRequestLimits: input.provider.frameRequestLimits, hasKey: !!input.provider.apiKey || data.settings.provider.hasKey } };
            return structuredClone(data.settings);
        }
        if (method === 'provider.test')
            return { kind: (request as unknown as {
                    kind: string;
                }).kind, passed: true, detail: '界面预览：模拟连接通过，未调用外部服务。' };
        if (method === 'library.locations')
            return [];
        if (method === 'library.connection')
            return nasConnection;
        if (method === 'library.reconnect') {
            if (startupSetup) {
                nasConnection = { state: 'searching', detail: '正在读取共享目录。' };
                fixtureUpdates.forEach(fn => fn({ type: 'library' }));
                await new Promise<void>(resolve => window.addEventListener('preview-nas-found', () => resolve(), { once: true }));
                completeNasDiscovery();
            }
            return nasConnection;
        }
        if (method === 'dialog.directory')
            return (request as unknown as {
                purpose?: string;
            })?.purpose === 'nas' ? '/preview/团队资料' : '/preview/本机工作区';
        if (method === 'system.dependencies')
            return dependencies;
        if (method === 'system.repairDependencies') {
            if (startupSetup)
                dependencies = dependencies.map(tool => tool.name === 'FFmpeg' ? { name: 'FFmpeg', ready: true, path: '/preview/ffmpeg', detail: 'FFmpeg 已就绪。' } : tool);
            return dependencies;
        }
        if (method === 'library.overview')
            return { connected: previewNetwork, initialized: previewNetwork, root: previewNetwork ? '/Volumes/影像组' : '', detail: previewNetwork ? '已连接' : 'NAS 未连接', folders: previewNetwork ? ['projects', 'assets', 'skills'].map(kind => ({ kind, path: '/Volumes/影像组/' + kind, exists: true })) : [] };
        if (method === 'library.refresh')
            return data.releases;
        if (method === 'library.download') {
            const rel = data.releases.find(r => r.releaseId === (request as unknown as {
                releaseId: string;
            }).releaseId);
            if (!previewNetwork || !rel)
                throw Error('示例未连接');
            previewSkills.push({ id: 'download-' + rel.releaseId, title: rel.title, slug: rel.slug, version: rel.version, description: rel.description, root: '', createdAt: rel.createdAt, updatedAt: at(11), quality: rel.quality, template: rel.template });
            return previewSkills.at(-1);
        }
        if (method === 'skills.get') {
            const skill = previewSkills.find(s => s.id === (request as unknown as {
                id: string;
            }).id);
            return { skill, files: Object.entries(previewSkillFiles).map(([path, content]) => ({ path, bytes: content.length })) };
        }
        if (method === 'skills.read')
            return previewSkillFiles[(request as unknown as {
                path: string;
            }).path] || '';
        if (method === 'skills.asset')
            return '';
        if (method === 'skills.write') {
            const input = request as unknown as {
                id: string;
                path: string;
                content: string;
            };
            previewSkillFiles[input.path] = input.content;
            const skill = previewSkills.find(s => s.id === input.id)!;
            skill.version = '1.0.1';
            skill.quality.human = 'pending';
            return skill;
        }
        if (method === 'production.asset') {
            const source = String((request as unknown as {
                path: string;
            }).path);
            if (droppedPreviewImages.has(source))
                return droppedPreviewImages.get(source);
            const name = source.replace('preview:', '');
            if (!['city', 'moon', 'coast'].includes(name))
                throw new Error('Unknown preview asset');
            return new URL(`./creative-workspace-assets/${name}.png`, import.meta.url).href;
        }
        if (method === 'dialog.referenceImages')
            return [{ path: '/preview/纸月亮.png', thumbnail: '/tests/fixtures/creative-workspace-assets/moon.png' }];
        if (method === 'dialog.files' && (request as unknown as {
            kind: string;
        })?.kind === 'images')
            return ['preview:moon'];
        if (method === 'dialog.files')
            return scriptPreview ? ['/preview/故事二.txt'] : [];
        if (method === 'production.call') {
            const action = request?.action;
            const payload = request?.payload || {};
            if (fixedTaskWindow) {
                testTaskCommands.push(String(action));
                document.documentElement.dataset.taskCommands = JSON.stringify(testTaskCommands);
            }
            if (action === 'settings.get')
                return structuredClone(settings);
            if (action === 'workbench.activity')
                return structuredClone(tasks.filter(task => ['pending', 'running'].includes(task.status)).map(task => ({ ...task, projectTitle: fullProjects.find(project => project.id === task.projectId)?.title || '' })));
            if (action === 'settings.save') {
                const image = payload.image as ProductionSettings['image'] & {
                    apiKey?: string;
                } | undefined;
                if (image) {
                    const { apiKey, ...next } = image;
                    settings.image = { ...next, baseUrl: String(next.baseUrl ?? '').trim(), hasKey: !!apiKey || settings.image.hasKey };
                }
                if (payload.video)
                    settings.video = payload.video as ProductionSettings['video'];
                if (payload.videoCodex) {
                    const {apiKey, ...next} = payload.videoCodex as NonNullable<ProductionSettings['videoCodex']> & {apiKey?: string};
                    const saved = settings.videoCodex;
                    settings.videoCodex = {...next, baseUrl: next.baseUrl.trim(), model: next.model.trim(), hasKey: next.keySource==='dedicated'
                        ? !!apiKey || !!(saved?.keySource==='dedicated' && saved.baseUrl===next.baseUrl && saved.hasKey)
                        : !!(settings.image.provider==='teamorouter' && settings.image.hasKey)};
                    document.documentElement.dataset.videoCodexSaveSections = Object.keys(payload).join(',');
                }
                return structuredClone(settings);
            }
            if (action === 'projects.archive' || action === 'projects.restore' || action === 'projects.purge') {
                const id = String(payload.id), p = fullProjects.find(item => item.id === id);
                if (!p)
                    return;
                if (action === 'projects.archive') {
                    p.archivedAt = at(7);
                    archived.add(id);
                }
                if (action === 'projects.restore') {
                    delete p.archivedAt;
                    archived.delete(id);
                    if (!projects.some(row => row.id === id))
                        projects.push({ ...projects[0], id, title: p.title, updatedAt: new Date().toISOString() });
                }
                if (action === 'projects.purge') {
                    archived.delete(id);
                    fullProjects.splice(fullProjects.indexOf(p), 1);
                    const i = projects.findIndex(row => row.id === id);
                    if (i >= 0)
                        projects.splice(i, 1);
                    return { deleted: true, cleanupPending: false };
                }
                return p;
            }
            if (action === 'conversations.create') {
                const id = 'preview-chat-' + demoSequence++, created = new Date().toISOString();
                const conversation = { id, projectId: String(payload.projectId), title: '新对话', createdAt: created, updatedAt: created, messageCount: 0, preview: '' };
                resultChatFixture.set(id, { conversation, messages: [] });
                return conversation;
            }
            if (action === 'conversations.attach')
                return (payload.paths as string[]).map(path => ({ id: 'fixture-attachment-' + demoSequence++, name: path.split('/').at(-1), kind: /\.(txt|md|pdf|docx)$/i.test(path) ? 'document' : 'image', bytes: 100 }));
            if (action === 'conversations.page')
                return { conversations: [...resultChatFixture.values()].map(c => c.conversation).filter(c => (!payload.projectId || c.projectId === payload.projectId) && Boolean(c.archivedAt) === Boolean(payload.archived) && (!payload.query || [c.title, c.preview].join(' ').includes(String(payload.query)))) };
            if (action === 'conversations.rename' || action === 'conversations.archive') {
                const page = resultChatFixture.get(String(payload.id));
                if (!page)
                    throw Error('预览对话不存在');
                if (action === 'conversations.rename')
                    page.conversation.title = String(payload.title);
                else
                    page.conversation.archivedAt = payload.archived ? new Date().toISOString() : undefined;
                fixtureUpdates.forEach(fn => fn({ type: 'production' }));
                return page.conversation;
            }
            if (action === 'conversations.get' || action === 'conversations.message') {
                const page = resultChatFixture.get(String(payload.id));
                if (!page)
                    throw new Error('预览对话不存在，请重新打开。');
                if (action === 'conversations.get')
                    return structuredClone(payload.metadataOnly ? page.conversation : page);
                const requestId = String(payload.requestId);
                if (!page.messages.some(message => message.requestId === requestId)) {
                    const at = new Date().toISOString();
                    page.messages.push({ id: 'user-' + requestId, role: 'user', sequence: page.messages.length + 1, text: String(payload.text), createdAt: at, requestId, reference: payload.reference as import('../../src/shared/assistant-conversations').AssistantChatReference | undefined }, { id: 'reply-' + requestId, role: 'assistant', sequence: page.messages.length + 2, text: '预览已收到修改要求。此处使用模拟数据，不会生成或采用新版本。', createdAt: at, requestId });
                    Object.assign(page.conversation, { messageCount: page.messages.length, updatedAt: at, preview: String(payload.text).split('\n')[0], title: String(payload.text).split('\n')[0].slice(0, 32) });
                    fixtureUpdates.forEach(fn => fn({ type: 'production' }));
                }
                return { accepted: true, conversationId: page.conversation.id };
            }
            if (action === 'projects.options')
                return fullProjects.filter(x => !x.archivedAt);
            if (action === 'tasks.list') {
                const gallery = fullProjects.map(project => ({ ...project, assets: [...project.assets, ...tasks.filter(t => t.projectId === project.id && t.kind === 'image').map(t => ({ id: t.targetId, name: t.status === 'queued' ? '旧街路灯' : '黄昏站台', revisions: [] }))], shots: [...project.shots, ...tasks.filter(t => t.projectId === project.id && t.kind === 'video').map(t => ({ id: t.targetId, title: t.status === 'running' ? '雨中回望' : '斜阳下的便利店', order: 2 }))] }));
                const pool = collectCenterTasks({ projects: gallery, tasks }, [], []), scope = String(payload.scopeProjectId || '');
                const { current, cleared } = partitionCenterTasks(pool, [...hiddenTaskKeys]);
                const all = filterCenterTasks(current, 'all', scope), hidden = filterCenterTasks(cleared, 'all', scope), filter = (payload.filter || 'active') as TaskFilter;
                const items = payload.cleared ? hidden : filterCenterTasks(all, filter, '');
                return { ...paginateCenterTasks(items, Number(payload.page) || 1), total: items.length, projects: gallery, counts: Object.fromEntries(['active', 'attention', 'done', 'all'].map(k => [k, filterCenterTasks(all, k as TaskFilter, '').length])), clearableKeys: all.filter(canClearCenterTask).map(t => t.key), clearedKeys: hidden.map(t => t.key) };
            }
            if (action === 'taskHistory.archive' || action === 'taskHistory.restore') {
                const keys = payload.keys as string[];
                keys.forEach(key => { if (action === 'taskHistory.archive')
                    hiddenTaskKeys.add(key);
                else
                    hiddenTaskKeys.delete(key); });
                return { changed: keys, hiddenKeys: [...hiddenTaskKeys] };
            }
            if (action === 'tasks.pause' || action === 'tasks.resume') {
                const t = tasks.find(t => t.id === payload.id);
                if (t)
                    t.queuePaused = action === 'tasks.pause';
                return t;
            }
            if (action === 'storage.catalog')
                return [];
            if (action === 'projects.create') {
                const sample = fullProjects[0];
                const id = 'preview-new-' + fullProjects.length, updatedAt = new Date().toISOString();
                const config = payload.frameConfig as CreateProjectFrameConfig | undefined;
                const style = previewSkills.find(skill => skill.id === payload.skillId);
                const refs = (config?.references || []).map(({ name, type, note }, i) => ({ id: 'picked-' + i, name, type, note, imagePath: 'preview:moon' }));
                const p: ProductionProject = { ...sample, id, title: String(payload.title), brief: String(payload.brief), styleGoal: String(payload.styleGoal || ''), script: '', initialSetup: payload.initialSetup as 'generate' | 'import', initialScriptName: payload.initialScriptName as string | undefined, skillId: style?.id, skillName: style?.title, skillVersion: style?.version,
                    skillSnapshotPath: style ? 'preview:style' : undefined, canvasSize: undefined, assets: [], shots: [], updatedAt, frame: { version: 1, programs: [], scriptSettings: config?.settings, scriptNotes: config?.notes, creativeReferences: refs } };
                fullProjects.push(p);
                projects.unshift({ ...projects[0], id, title: p.title, brief: p.brief, updatedAt, coverPaths: [], storyboardPaths: [], assetCount: 0, readyAssetCount: 0, nextStage: 0 });
                return { ...p, creation: { scriptPrepared: false } };
            }
            if (action === 'projects.update') {
                const p = fullProjects.find(p => p.id === payload.id);
                if (!p)
                    return;
                const patch = payload.patch as any;
                if (patch.setupFormat) {
                    const { width, height, policy } = patch.setupFormat;
                    p.canvasSize = { width, height };
                    p.aspectRatio = width > height ? '16:9' : '9:16';
                    p.frameProductionPolicy = policy;
                }
                if (patch.finishSetup) {
                    delete p.initialSetup;
                    delete p.initialScriptName;
                }
                return p;
            }
            if (action === 'scripts.read')
                return { name: '故事二.txt', text: demoStory.repeat(24) + '全文结尾标记' };
            const selected = fullProjects.find(project => project.id === payload.projectId);
            if (selected && action === 'references.add') {
                selected.references.push({ id: 'film-ref-' + demoSequence++, name: String(payload.name), kind: payload.kind as 'url' | 'file' | 'text',
                    value: String(payload.value), confirmed: false, startSeconds: Number(payload.startSeconds || 0), endSeconds: payload.endSeconds as number | undefined });
                return selected;
            }
            if (selected && ['references.confirm', 'references.update', 'references.remove'].includes(String(action))) {
                const ref = selected.references.find(item => item.id === payload.referenceId);
                if (!ref)
                    throw new Error('参考资料不存在');
                if (action === 'references.remove')
                    selected.references = selected.references.filter(item => item !== ref);
                else if (action === 'references.confirm')
                    ref.confirmed = true;
                else
                    Object.assign(ref, { name: payload.name, value: payload.value, startSeconds: payload.startSeconds, endSeconds: payload.endSeconds ?? undefined });
                return selected;
            }
            if (selected?.frame && action === 'frame.automation.start') {
                selected.frame.automation = { id: 'preview-run', status: 'running', stage: 'script', detail: '模拟自动制作', startedAt: at(10), updatedAt: at(10),
                    maxSubmissions: Number(payload.maxSubmissions), maxRetries: Number(payload.maxRetries), submissionBaseline: 0, maxModelCalls: 100,
                    modelCallBaseline: 0, inputSignature: 'preview', attempts: {}, taskIds: [] };
                return selected;
            }
            if (selected?.frame?.automation && (action === 'frame.automation.pause' || action === 'frame.automation.resume')) {
                selected.frame.automation.status = action === 'frame.automation.pause' ? 'paused' : 'running';
                return selected;
            }
            if (selected && action === 'projects.snapshots') {
                return (snapshots.get(selected.id) || []).map(point => ({ ...point,
                    summary: { assets: point.project.assets.length, shots: point.project.shots.length, clips: point.project.timeline.length },
                    timelineSignature: point.id,
                    diff: { changed: [], impact: [], isCurrent: JSON.stringify(point.project) === JSON.stringify(selected) } }));
            }
            if (selected && action === 'projects.snapshot.create') {
                const points = snapshots.get(selected.id) || [];
                const entry = { id: 'point-' + demoSequence++, label: String(payload.label), reason: String(payload.reason),
                    createdAt: new Date().toISOString(), project: structuredClone(selected) };
                points.push(entry);
                snapshots.set(selected.id, points);
                return entry;
            }
            if (selected && action === 'projects.snapshot.restore') {
                const point = snapshots.get(selected.id)?.find(row => row.id === payload.snapshotId);
                if (!point)
                    throw new Error('恢复点不存在');
                Object.assign(selected, structuredClone(point.project));
                return selected;
            }
            if (selected && action === 'skills.bind') {
                const skill = previewSkills.find(row => row.id === payload.skillId);
                if (!skill)
                    throw new Error('找不到所选 Skill');
                Object.assign(selected, { skillId: skill.id, skillName: skill.title, skillVersion: skill.version, skillSnapshotPath: 'preview:style' });
                const summary = projects.find(row => row.id === selected.id);
                if (summary)
                    Object.assign(summary, { skillId: skill.id, skillVersion: skill.version });
                return selected;
            }
            if (action?.startsWith('frame.references.') && selected) {
                const refs = selected.frame!.creativeReferences ||= [];
                const id = String(payload.id || '');
                if (action === 'frame.references.upload') {
                    const source = String(payload.path || '');
                    refs.push({ id: 'photo-' + (refs.length + 1) + '-' + Date.now(), type: 'form', name: droppedPreviewImages.has(source) ? source.split('/').at(-1)! : '纸月亮', note: '', imagePath: droppedPreviewImages.has(source) ? source : 'preview:moon' });
                }
                if (action === 'frame.references.remove')
                    selected.frame!.creativeReferences = refs.filter(item => item.id !== id);
                if (action === 'frame.references.update') {
                    const ref = refs.find(item => item.id === id);
                    if (ref)
                        Object.assign(ref, { name: payload.name, note: payload.note, type: payload.type });
                }
                return selected;
            }
            if (action === 'frame.asset.reference.upload' && selected) {
                const asset = selected.assets.find(a => a.id === payload.assetId);
                if (!asset)
                    throw Error('找不到预览资产');
                const source = String(payload.path || ''), id = 'asset-photo-' + demoSequence++;
                (selected.frame!.creativeReferences ||= []).push({ id, type: 'form', name: droppedPreviewImages.has(source) ? source.split('/').at(-1)! : '纸月亮', note: '', imagePath: droppedPreviewImages.has(source) ? source : 'preview:moon' });
                selected.frame!.assetReferences ||= {};
                const refs = selected.frame!.assetReferences[asset.id] ||= { assetIds: [], notes: '' };
                (refs.creativeReferenceIds ||= []).push(id);
                return { project: selected, referenceId: id };
            }
            if (action === 'assets.upload' && selected) {
                const asset = selected.assets.find(a => a.id === payload.assetId);
                if (!asset)
                    throw Error('找不到预览资产');
                const id = 'imported-' + demoSequence++, source = String(payload.path || '');
                asset.revisions.push({ id, number: asset.revisions.length + 1, imagePath: droppedPreviewImages.has(source) ? source : 'preview:moon', prompt: asset.prompt, changeRequest: '', createdAt: new Date().toISOString() });
                asset.adoptedRevisionId = id;
                return selected;
            }
            if (['assets.update', 'assets.adopt', 'frame.asset.updateReferences', 'frame.asset.plan'].includes(String(action)) && selected) {
                const asset = selected.assets.find(a => a.id === payload.assetId);
                if (!asset)
                    throw Error('找不到预览资产');
                if (action === 'assets.update')
                    Object.assign(asset, payload.patch);
                if (action === 'assets.adopt') {
                    if (!asset.revisions.some(r => r.id === payload.revisionId))
                        throw Error('版本不存在');
                    asset.adoptedRevisionId = String(payload.revisionId);
                }
                if (action === 'frame.asset.updateReferences') {
                    selected.frame!.assetReferences ||= {};
                    selected.frame!.assetReferences[asset.id] = { assetIds: payload.referenceAssetIds as string[], creativeReferenceIds: payload.creativeReferenceIds as string[] || [], notes: String(payload.notes || '') };
                }
                if (action === 'frame.asset.plan')
                    asset.prompt = String(payload.notes || asset.prompt || '保持人物与构图，柔和的晨光。');
                selected.updatedAt = new Date().toISOString();
                return selected;
            }
            if (action === 'frame.atmosphere.prepare' && selected) {
                const ids = Array.from({ length: Number(payload.count) || 1 }, (_, i) => 'sample-mood-' + i);
                ids.forEach((id, i) => { if (!selected.assets.some(a => a.id === id))
                    selected.assets.push({ id, kind: 'scene', name: i ? '站台暮色' : '候车室晨光', purpose: 'atmosphere', sourceEpisodeId: selected.id, frameLayout: 'single', description: '氛围取景示例', prompt: String(payload.notes || ''), revisions: [] }); });
                selected.updatedAt = new Date().toISOString();
                return { project: selected, assetIds: ids };
            }
            if ((action === 'frame.asset.generate' || action === 'assets.generate') && selected) {
                const asset = selected.assets.find(a => a.id === payload.assetId);
                if (asset) {
                    const n = asset.revisions.length + 1;
                    asset.revisions.push({ id: asset.id + '-v' + n, number: n, imagePath: asset.id.endsWith('0') ? 'preview:moon' : 'preview:city', prompt: asset.prompt, changeRequest: '', createdAt: new Date().toISOString() });
                }
                return { id: 'generated-' + demoSequence++, projectId: selected.id, kind: 'image', targetId: String(payload.assetId), status: 'completed', prompt: asset?.prompt || '', inputRevisionIds: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
            }
            if (action === 'frame.script.breakdown' && selected && selected.frame) {
                await new Promise(resolve => setTimeout(resolve, 850));
                const sourceUnits = frameSourceUnits(selected.script), fromExample = selected.script === exampleStory.source_text;
                const output: FrameBreakdownOutput = structuredClone(exampleCuts.variants[0]) as FrameBreakdownOutput;
                if (!fromExample) {
                    output.title = selected.title;
                    output.scenes = [];
                    output.shots = [];
                    output.locations = [];
                    output.characters = [];
                    output.props = [];
                    for (const u of sourceUnits) {
                        if (!output.scenes.length || /^第.{1,3}场/.test(u.text)) {
                            output.scenes.push({ id: u.id, heading: u.text, action: '', source_ids: [u.id], location_id: null, character_ids: [], prop_ids: [], dialogue: [], sound: [] });
                            if (/^第.{1,3}场/.test(u.text))
                                continue;
                        }
                        output.shots.push({ id: 'SH' + u.id, scene_id: output.scenes.at(-1)!.id, source_ids: [u.id], visual: u.text, duration_sec: 5, dialogue: [], sound: [], continuity: '' });
                    }
                }
                const id = 'cuts-' + demoSequence++;
                (selected.frame.breakdownCandidates ||= []).push({ id, title: output.title, sourceText: selected.script, sourceUnits, scriptSignature: 'preview-script', settings: { count: 1, targetDurationSec: Number(payload.targetDurationSec) || 30, density: 'balanced', pacing: { stage_weights: [15, 20, 25, 25, 15] } }, createdAt: at(11), output });
                selected.updatedAt = new Date().toISOString();
                return selected;
            }
            if (action === 'frame.script.breakdown.select' && selected && selected.frame) {
                const f = selected.frame, c = f.breakdownCandidates?.find(c => c.id === payload.candidateId);
                if (!c || c.sourceText !== selected.script)
                    throw Error('当前原稿已变');
                f.selectedBreakdownId = c.id;
                selected.shots = c.output.shots.map((s, i) => ({ id: s.id, title: s.visual, action: s.visual, order: i + 1, scene: c.output.scenes.find(g => g.id === s.scene_id)?.heading || '', scriptSegment: c.sourceUnits?.filter(u => s.source_ids.includes(u.id)).map(u => u.text).join('\n') || '', duration: s.duration_sec, prompt: s.visual, assetIds: [], stale: false }));
                selected.assets = [...c.output.characters.map(e => ({ ...e, kind: 'character' as const })), ...c.output.locations.map(e => ({ ...e, kind: 'scene' as const })), ...c.output.props.map(e => ({ ...e, kind: 'prop' as const }))].map(e => ({ id: e.id, kind: e.kind, name: e.name, description: e.description, prompt: e.description, revisions: [] }));
                selected.updatedAt = new Date().toISOString();
                return selected;
            }
            if (action === 'frame.script.settings' && selected) {
                selected.brief = String(payload.idea ?? selected.brief);
                selected.frame!.scriptNotes = String(payload.notes || '');
                selected.frame!.scriptSettings = payload.settings as any;
                return selected;
            }
            if (action === 'frame.script.draft' && selected) {
                await new Promise(resolve => setTimeout(resolve, 500));
                if (failNext) {
                    failNext = false;
                    throw new Error('模拟连接失败，修改要求已保留，请重试。');
                }
                selected.script = String(payload.text || demoStory);
                selected.updatedAt = new Date().toISOString();
                return selected;
            }
            if (action === 'workbench.shell' || action === 'workbench.state') {
                const selected = fullProjects.find(project => project.id === payload.selectedProjectId) || null;
                const state = { projects: projects.filter(item => !archived.has(item.id)), archivedProjects: fullProjects.filter(item => archived.has(item.id)).map(p => ({ ...projects[0], id: p.id, title: p.title, archivedAt: p.archivedAt })), selectedProjectId: selected?.id || null, selectedProject: selected, tasks, workspaceTasks: tasks, batches: [], pendingProjectCleanup: 0, settings };
                if (action === 'workbench.state')
                    return state;
                const { selectedProject: _selectedProject, tasks: _tasks, batches: _batches, ...shell } = state;
                return shell;
            }
            if (action === 'workbench.project') {
                const selected = fullProjects.find(project => project.id === payload.projectId);
                if (!selected)
                    return { selectedProject: null, selectionError: '此项目或分集已不存在', tasks: [], batches: [] };
                if (archived.has(selected.id))
                    return { selectedProject: null, selectionError: '此项目已在回收站，请恢复后继续制作', tasks: [], batches: [] };
                return { selectedProject: selected, tasks: tasks.filter(task => task.projectId === selected.id), batches: [] };
            }
            if (action === 'workbench.projectActivity')
                return { tasks: tasks.filter(task => task.projectId === payload.projectId), batches: [] };
            if (action === 'frame.story.read' && selected?.frame)
                return { currentScriptSignature: 'preview-script', stories: selected.frame.storyVersions || [], selectedStoryId: selected.frame.selectedStoryId, currentStatus: 'complete', comparisons: [] };
            if (action === 'frame.storyUpdate.list')
                return { items: [], total: 0, offset: Number(payload.offset || 0), limit: 20 };
            if (action === 'frame.state' && selected?.frame) {
                return { frame: selected.frame, readySegmentIds: [], signatures: { script: selected.script ? 'preview-script' : undefined, shots: selected.shots.length ? 'preview-shots' : undefined, assets: selected.shots.length && selected.assets.length ? 'preview-assets' : undefined, ...(questPreview ? { shots: 'preview-shots', assets: 'preview-assets', prompts: 'preview-prompts', video: 'preview-video', edit: 'preview-edit' } : {}) } };
            }
            if (action === 'assistant.status' || action === 'conversations.list' || action === 'projects.options')
                return [];
            if (action === 'taskHistory.list')
                return { hiddenKeys: [] };
            if (action === 'state')
                return { projects: fullProjects, tasks, settings, batches: [] };
        }
        throw new Error('这是界面预览，未连接本地制作服务。');
    }, onEvent: fn => { fixtureUpdates.add(fn); return () => { fixtureUpdates.delete(fn); }; }, pathForFile: (file: File) => { const key = 'preview-drop/' + demoSequence++ + '/' + file.name; droppedPreviewImages.set(key, URL.createObjectURL(file)); return key; },
} as typeof window.studio;
createRoot(document.getElementById('root')!).render(<React.StrictMode><App workspaceReturn={fixedTaskWindow ? { label: '返回项目菜单', close() { }, home() { }, taskView: 'tasks' } : undefined} initialPage={previewQuery.has('tasks') ? 'jobs' : previewQuery.has('styles') ? 'skills' : previewQuery.has('team') ? 'library' : 'projects'} initialOpen={shotsDemo || previewQuery.has('resultScript') ? { projectId: 'preview-0', stage: assetsDemo ? 1 : shotsDemo ? 2 : 0, at: 1 } : undefined} initialProjectView={new URLSearchParams(location.search).has('create') ? 'create' : 'home'}/></React.StrictMode>);
