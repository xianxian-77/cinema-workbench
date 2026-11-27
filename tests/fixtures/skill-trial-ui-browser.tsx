import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '../../src/renderer/production/shared';
import { ReferencePanel } from '../../src/renderer/production/panels/ReferencePanel';
import { SkillsView } from '../../src/renderer/pages/SkillsPage';
import type { Bootstrap, SkillRecord } from '../../src/shared/types';
import type { ProductionProject, ProductionProjectSummary } from '../../src/shared/production-types';
import type { SkillDestination } from '../../src/shared/research-next-step';
import type { TrainingImageTask } from '../../src/shared/training-image-types';
import type { RunAction } from '../../src/renderer/app/shared';
const at = '2026-11-02T00:00:00Z';
const quality = { structure: 'passed', behavior: 'passed', human: 'approved', coverage: 'partial' } as const;
const skills: SkillRecord[] = ['A', 'B'].map(id => ({ id, title: `电影 Skill ${id}`, slug: id, version: '2.0.0', template: 'film', description: '', root: `/skills/${id}`, createdAt: at, updatedAt: at, quality }));
const projects: ProductionProject[] = ['episode-1', 'episode-2'].map((id, index) => ({ id, parentProjectId: index ? 'episode-1' : undefined, episodeNumber: index + 1, episodeTitle: `第${index + 1}集`, title: '微观电影', brief: '项目事实', script: '完整剧本'.repeat(4000) + `结尾-${id}`, scriptRevisions: [], styleGoal: '实际媒介', aspectRatio: '16:9', assets: [{ id: 'character', kind: 'character', name: '已采用小虫', description: '身份', prompt: '草稿', adoptedRevisionId: 'r1', revisions: [{ id: 'r1', number: 1, imagePath: 'assets/character.png', prompt: '已采用身份图', changeRequest: '', createdAt: at }] }], shots: [], references: [], timeline: [], musicVolume: 0, createdAt: at, updatedAt: at, skillId: 'A', skillVersion: '1.0.0', skillHash: 'frozen-project-rule-hash' }));
const summaries: ProductionProjectSummary[] = projects.map(project => ({ ...project, episodeNumber: project.episodeNumber!, episodeTitle: project.episodeTitle!, aspectRatio: '16:9', automationPolicy: { mode: 'manual', maxSubmissions: 500, maxRetries: 0 }, brief: '轻量摘要', shotCount: 0, assetCount: 0, readyAssetCount: 0, coverPaths: [], nextStage: 0, blockerCount: 0, formatLocked: false }));
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/aL5sAAAAASUVORK5CYII=';
const settings = { image: { baseUrl: '', model: '', hasKey: true, size: 'auto', quality: 'auto' }, video: { cliPath: '', model: '', ratio: '16:9', resolution: '480p' }, wechat: { baseUrl: '', enabled: false, connected: false }, movieSearchUrl: '' };
const data = { skills, jobs: [], releases: [], settings: { author: 'fixture', workspacePath: '/tmp/fixture', provider: { baseUrl: 'https://example.invalid/v1', model: 'fixture', hasKey: true } } } as unknown as Bootstrap;
const calls: Array<{
    action: string;
    payload: Record<string, unknown>;
}> = [];
const pending: Array<{
    input: Record<string, any>;
    resolve: (result: any) => void;
}> = [];
const promptPending: Array<(result: {
    prompt: string;
}) => void> = [];
const tasks: TrainingImageTask[] = [{ id: 'old-A', status: 'completed', scope: 'A', source: { skillId: 'A', skillName: '历史摄影规则', skillVersion: '0.8.0', skillHash: 'historical-hash', requestKey: 'old-A', projectId: 'episode-1', projectTitle: '旧项目', episodeTitle: '旧集' }, actualPrompt: '历史实际提示词 ONLY OLD', referencePaths: [], referenceHashes: [], inputHash: '', executionSettings: settings.image, outputDir: '/trial/old-A', filePath: '/trial/old-A.png', createdAt: at, updatedAt: at }, { id: 'unknown-A', status: 'unknown', scope: 'A', source: { skillId: 'A', skillName: '本次摄影规则', skillVersion: '1.7.0', requestKey: 'unknown-A', projectId: 'episode-2', projectTitle: '微观电影', episodeTitle: '第2集' }, actualPrompt: '待核对实际提示词', referencePaths: ['/ref.png'], referenceHashes: [], inputHash: '', executionSettings: settings.image, outputDir: '/trial/unknown-A', error: '网络中断，结果不明', createdAt: at, updatedAt: at }];
let holdPrompt = false;
declare global {
    interface Window {
        __trialUi: {
            calls: typeof calls;
            finish: (index: number, evidenceCheck?: {
                errors: string[];
                review?: {
                    inspectedFrameIds: string[];
                    limitations: string;
                };
            }) => void;
            holdPrompt: () => void;
            showReference: () => void;
            finishPrompt: () => void;
            addLocalTask: () => void;
            open: (skillId: string, projectId?: string) => void;
        };
    }
}
window.__trialUi = { calls, addLocalTask() { tasks.unshift({ ...structuredClone(tasks[0]), id: 'local-A', status: 'preparing', queuePaused: false, filePath: undefined, resolution: undefined, source: { ...tasks[0].source, requestKey: 'local-A', skillName: '待提交摄影规则' } }); }, open() { }, showReference() { }, holdPrompt() { holdPrompt = true; }, finishPrompt() { promptPending.shift()?.({ prompt: '过期AI提示词' }); holdPrompt = false; }, finish(index, evidenceCheck) {
        const request = pending[index], input = request.input, id = `result-${index}`;
        tasks.unshift({ id, status: 'completed', scope: input.id, source: { skillId: input.id, skillName: `实际 Skill ${input.id}`, skillVersion: '2.0.0', requestKey: input.requestKey, projectId: input.projectId, projectTitle: '微观电影', episodeTitle: input.projectId }, actualPrompt: `实际提交 ${input.prompt}`, referencePaths: input.references, referenceHashes: [], inputHash: '', executionSettings: settings.image, outputDir: `/trial/${id}`, filePath: `/trial/${id}.png`, createdAt: at, updatedAt: at });
        request.resolve({ text: `RESULT FOR ${input.id}`, prompt: input.prompt, images: [], files: [], root: `/trial/${id}`, taskId: id, requestKey: input.requestKey, evidenceCheck });
    } };
window.studio = { onEvent: () => () => { }, pathForFile: () => '', call: async (action: string, input: any = {}) => {
        const name = action === 'production.call' ? input.action : action, payload = action === 'production.call' ? input.payload || {} : input;
        calls.push({ action: name, payload });
        if (name === 'skills.get')
            return { skill: skills.find(skill => skill.id === payload.id), files: [{ path: 'SKILL.md', bytes: 10 }] };
        if (name === 'skills.read')
            return '规则文本';
        if (name === 'workbench.state' || name === 'workbench.shell') {
            const state = { projects: summaries, archivedProjects: [], selectedProjectId: payload.selectedProjectId || null, selectedProject: projects.find(project => project.id === payload.selectedProjectId) || null, pendingProjectCleanup: 0, tasks: [], batches: [], settings };
            if (name === 'workbench.state')
                return state;
            const { selectedProject: _selectedProject, tasks: _tasks, batches: _batches, ...shell } = state;
            return shell;
        }
        if (name === 'workbench.project') {
            const selected = projects.find(project => project.id === payload.projectId) || null;
            return selected ? { selectedProject: selected, tasks: [], batches: [] } : { selectedProject: null, selectionError: '此项目或分集已不存在', tasks: [], batches: [] };
        }
        if (name === 'workbench.projectActivity')
            return { tasks: [], batches: [] };
        if (name === 'skills.tryPrompt')
            return holdPrompt ? new Promise(resolve => promptPending.push(resolve as never)) : { prompt: '默认AI提示词' };
        if (name === 'skills.try')
            return new Promise(resolve => pending.push({ input: payload, resolve }));
        if (name === 'dialog.files')
            return ['/reference-new.png'];
        if (name === 'training.images.list')
            return structuredClone(tasks.filter(task => task.source.skillId === payload.skillId));
        if (name === 'training.images.asset')
            return image;
        if (name === 'training.images.cancel') {
            const task = tasks.find(task => task.id === payload.taskId)!;
            task.status = 'cancelled';
            task.resolution = 'not-submitted';
            task.queuePaused = false;
            return structuredClone(task);
        }
        if (name === 'training.images.query')
            return tasks.find(task => task.id === payload.taskId);
        if (name === 'training.images.reconcile') {
            const task = tasks.find(task => task.id === payload.taskId)!;
            task.status = payload.resolution === 'completed' ? 'completed' : 'failed';
            if (payload.filePath)
                task.filePath = payload.filePath;
            task.resolution = payload.resolution;
            return structuredClone(task);
        }
        if (name === 'training.images.retry') {
            const original = tasks.find(task => task.id === payload.taskId)!;
            const next = { ...structuredClone(original), id: 'retried-A', status: 'preparing' as const };
            tasks.unshift(next);
            return next;
        }
        throw new Error(`Unexpected ${name}`);
    } } as never;
function Harness() {
    const [referenceOpen, setReferenceOpen] = useState(false);
    const [open, setOpen] = useState<SkillDestination>({ skillId: 'A', tab: 'try', projectId: 'episode-1', at: 1 }), [busy, setBusy] = useState('');
    window.__trialUi.open = (skillId, projectId) => setOpen({ skillId, projectId, tab: 'try', at: Date.now() });
    window.__trialUi.showReference = () => setReferenceOpen(true);
    const run: RunAction = async (label, action) => { setBusy(label); try {
        return await action();
    }
    finally {
        setBusy('');
    } };
    if (referenceOpen)
        return <Context.Provider value={{ project: projects[1], tasks: [], batches: [], busy: '', act: async () => undefined, dirty() { }, settings } as never}><ReferencePanel data={data} onTrySkill={(skillId, projectId) => { setOpen({ skillId, projectId, tab: 'try', at: Date.now() }); setReferenceOpen(false); }}/></Context.Provider>;
    return <SkillsView data={data} busy={busy} run={run} navigate={() => { }} refresh={async () => { }} notify={() => { }} openSkill={open}/>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
