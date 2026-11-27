import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { createProductionService } from '../src/main/production/service';
import { readProductionBrain, saveProductionBrain } from '../src/main/production/production-brain';
import { createProductionBrainPort } from '../src/main/production/brain-repository';
import { groupProjectIds } from '../src/main/production/episodes';
import type { ProductionProject } from '../src/shared/production-types';
const project = (id: string, overrides: Partial<ProductionProject> = {}): ProductionProject => ({
    id, title: id, brief: '让角色在蛋糕旁完成一段安静的争食', styleGoal: '', script: '', scriptRevisions: [], references: [],
    assets: [], shots: [], timeline: [], musicVolume: 0.2, createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:00.000Z',
    ...overrides,
});
async function fixture() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-production-brain-'));
    const store = new Store(path.join(directory, 'store'));
    const primary = project('project-1');
    store.put('project', primary.id, primary);
    const projects = new Map<string, ProductionProject>([[primary.id, primary]]);
    let tick = 0;
    const runtime = createProductionBrainPort({
        store,
        timestamp: () => `2026-11-06T00:00:0${++tick}.000Z`,
        getProject: (id: unknown) => {
            const found = projects.get(String(id));
            if (!found)
                throw new Error('找不到项目');
            return found;
        },
        groupProjectIds: id => groupProjectIds(store, id),
    });
    const add = (value: ProductionProject) => { projects.set(value.id, value); store.put('project', value.id, value); return value; };
    return { directory, store, projects, add, runtime, cleanup: async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
test('制作大脑保存 Codex 的目标、取舍、依据与下一步，并按 revision 持久化', async () => {
    const f = await fixture();
    try {
        f.add(project('project-1', {
            references: [{ id: 'upload-red-worm', name: '原图', kind: 'file', value: 'identity.png', confirmed: true, startSeconds: 0 }],
            assets: ['asset-red-worm', 'asset-cake-box', 'asset-fridge'].map(id => ({ id, name: id, kind: 'character', description: '', prompt: '', revisions: [] })),
            shots: [{ id: 'shot-002', order: 2, title: '第二镜', scriptSegment: '', duration: 5, prompt: '', assetIds: [], stale: false }],
        }));
        const saved = saveProductionBrain(f.runtime, {
            projectId: 'project-1', expectedRevision: 0, goal: '保持红虫身份一致并完成蛋糕争夺片',
            activeIntent: '只修红虫角色卡，沿用用户上传图',
            decisions: [{ id: 'decision-red-worm', summary: '角色卡以用户原图的身份特征为准', evidenceIds: ['upload-red-worm'] }],
            relevantArtifactIds: ['asset-red-worm', 'shot-002'], excludedArtifactIds: ['asset-cake-box', 'asset-fridge'],
            nextActions: [{ id: 'next-red-worm', label: '根据原图重做完整角色设定卡', artifactKind: 'asset', artifactId: 'asset-red-worm', status: 'in_progress' }],
            unresolved: ['展翅状态是否单列，由 Codex 根据角色结构继续判断'],
        });
        assert.equal(saved.revision, 1);
        assert.equal(saved.updatedAt, '2026-11-06T00:00:01.000Z');
        assert.deepEqual(saved.excludedArtifactIds, ['asset-cake-box', 'asset-fridge']);
        assert.deepEqual(readProductionBrain(f.runtime, 'project-1'), saved);
        const second = saveProductionBrain(f.runtime, { ...saved, expectedRevision: saved.revision, activeIntent: '核对新角色卡后进入镜头' });
        assert.equal(second.revision, 2);
        assert.equal(second.decisions[0].createdAt, saved.decisions[0].createdAt);
    }
    finally {
        await f.cleanup();
    }
});
test('制作大脑拒绝旧 revision 覆盖、矛盾对象和多个进行中动作', async () => {
    const f = await fixture();
    try {
        const input = { projectId: 'project-1', expectedRevision: 0, goal: '目标', activeIntent: '本轮意图' };
        saveProductionBrain(f.runtime, input);
        assert.throws(() => saveProductionBrain(f.runtime, { ...input, activeIntent: '覆盖旧版本' }), /已被更新/);
        assert.throws(() => saveProductionBrain(f.runtime, { ...input, expectedRevision: 1, relevantArtifactIds: ['same'], excludedArtifactIds: ['same'] }), /不能同时列为相关和排除/);
        assert.throws(() => saveProductionBrain(f.runtime, {
            ...input, expectedRevision: 1,
            nextActions: [
                { id: 'one', label: '一', artifactKind: 'asset', status: 'in_progress' },
                { id: 'two', label: '二', artifactKind: 'video', status: 'in_progress' },
            ],
        }), /最多一项正在进行/);
        assert.throws(() => saveProductionBrain(f.runtime, {
            ...input, expectedRevision: 1,
            decisions: [{ id: 'same', summary: '一' }, { id: 'same', summary: '二' }],
        }), /ID 不能重复/);
        assert.throws(() => saveProductionBrain(f.runtime, { ...input, expectedRevision: 1, unresolved: '不是列表' }), /未决问题格式无效/);
    }
    finally {
        await f.cleanup();
    }
});
test('制作大脑按项目或分集隔离，并拒绝读写回收站项目', async () => {
    const f = await fixture();
    try {
        f.add(project('episode-2', { parentProjectId: 'project-1', episodeNumber: 2 }));
        f.add(project('other-root'));
        const root = saveProductionBrain(f.runtime, { projectId: 'project-1', expectedRevision: 0, goal: '总目标', activeIntent: '第一集' });
        const episode = saveProductionBrain(f.runtime, { projectId: 'project-1', episodeId: 'episode-2', expectedRevision: 0, goal: '第二集目标', activeIntent: '第二集' });
        assert.equal(root.revision, 1);
        assert.equal(episode.revision, 1);
        assert.equal(readProductionBrain(f.runtime, 'project-1').activeIntent, '第一集');
        assert.equal(readProductionBrain(f.runtime, 'project-1', 'episode-2').activeIntent, '第二集');
        assert.throws(() => readProductionBrain(f.runtime, 'project-1', 'other-root'), /不属于当前项目/);
        f.add(project('archived', { archivedAt: '2026-11-06T00:00:00.000Z' }));
        assert.throws(() => readProductionBrain(f.runtime, 'archived'), /回收站/);
        assert.throws(() => saveProductionBrain(f.runtime, { projectId: 'archived', expectedRevision: 0, goal: '不能写', activeIntent: '不能写' }), /回收站/);
    }
    finally {
        await f.cleanup();
    }
});
test('生产服务实际分派制作大脑读写动作', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-production-brain-service-'));
    const secret = { get: async () => undefined, set: async () => undefined };
    let service: Awaited<ReturnType<typeof createProductionService>> | undefined;
    try {
        service = await createProductionService({
            dataDir: directory, resourcesDir: path.resolve('resources'), ffmpeg: '/unused', ffprobe: '/unused', imageSecrets: secret, wechatSecrets: secret, emit() { },
            core: { call: async (action: unknown) => { if (action === 'jobs.taskIndex')
                    return { jobs: [], skills: [] }; return {}; }, runProduction: async () => ({ text: '{}' }) },
            createWechat: () => ({ login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }), checkLogin: async () => ({ connected: false, detail: '' }), start() { }, stop() { }, status: () => ({ connected: false, detail: '' }) }),
        });
        const created = await service.dispatch({ action: 'projects.create', payload: { title: '制作大脑测试' } }) as ProductionProject;
        const saved = await service.dispatch({ action: 'production.brain.save', payload: { projectId: created.id, expectedRevision: 0, goal: '完成短片', activeIntent: '先修角色资产', relevantArtifactIds: [created.id] } }) as {
            revision: number;
            activeIntent: string;
        };
        assert.equal(saved.revision, 1);
        assert.equal(saved.activeIntent, '先修角色资产');
        const read = await service.dispatch({ action: 'production.brain.read', payload: { projectId: created.id } }) as {
            revision: number;
            relevantArtifactIds: string[];
        };
        assert.equal(read.revision, 1);
        assert.deepEqual(read.relevantArtifactIds, [created.id]);
    }
    finally {
        service?.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test('brain refuses foreign or invented artifact IDs, wrong kinds and incomplete task completion', async () => {
    const f = await fixture();
    try {
        f.add(project('other-root', { assets: [{ id: 'foreign', name: 'foreign', kind: 'prop', description: '', prompt: '', revisions: [] }] }));
        const input = { projectId: 'project-1', expectedRevision: 0, goal: '目标', activeIntent: '本轮意图' };
        for (const id of ['missing', 'foreign']) {
            assert.throws(() => saveProductionBrain(f.runtime, { ...input, relevantArtifactIds: [id] }), /不存在或不属于/);
            assert.throws(() => saveProductionBrain(f.runtime, { ...input, decisions: [{ id: 'decision', summary: '判断', evidenceIds: [id] }] }), /依据不存在或不属于/);
        }
        f.store.put('task', 'pending-video', { id: 'pending-video', projectId: 'project-1', kind: 'video', status: 'pending' });
        assert.throws(() => saveProductionBrain(f.runtime, { ...input, nextActions: [{ id: 'action', label: '完成视频', artifactKind: 'video', artifactId: 'pending-video', status: 'completed' }] }), /尚未完成/);
        assert.throws(() => saveProductionBrain(f.runtime, { ...input, nextActions: [{ id: 'action', label: '完成资产', artifactKind: 'asset', artifactId: 'pending-video', status: 'pending' }] }), /类型不符/);
        assert.throws(() => saveProductionBrain(f.runtime, { ...input, nextActions: [{ id: 'action', label: '完成视频', artifactKind: 'video', status: 'completed' }] }), /必须引用实际产物/);
    }
    finally {
        await f.cleanup();
    }
});
test('brain reconciliation exposes deleted evidence without rewriting decisions or persisted revision', async () => {
    const f = await fixture();
    try {
        f.store.put('task', 'video', { id: 'video', projectId: 'project-1', kind: 'video', status: 'completed', filePath: 'video.mp4' });
        const saved = saveProductionBrain(f.runtime, { projectId: 'project-1', expectedRevision: 0, goal: '目标', activeIntent: '意图', relevantArtifactIds: ['video'], decisions: [{ id: 'decision', summary: '保留已有决定', evidenceIds: ['video'] }], nextActions: [{ id: 'action', label: '完成视频', artifactKind: 'video', artifactId: 'video', status: 'completed' }] });
        f.store.delete('task', 'video');
        const read = readProductionBrain(f.runtime, 'project-1');
        assert.deepEqual(read.decisions, saved.decisions);
        assert.equal(read.revision, saved.revision);
        assert.deepEqual(read.reconciliation, { missingArtifactIds: ['video'], missingEvidenceIds: ['video'], invalidActionIds: ['action'] });
        assert.equal(f.store.get('production-brain', 'project-1:root') && (f.store.get('production-brain', 'project-1:root') as {
            reconciliation?: unknown;
        }).reconciliation, undefined);
        assert.throws(() => saveProductionBrain(f.runtime, { ...read, expectedRevision: read.revision }), /产物不存在/);
    }
    finally {
        await f.cleanup();
    }
});
test('brain accepts scoped operation receipts and snapshot evidence but does not treat them as generated videos', async () => {
    const f = await fixture();
    try {
        f.store.put('assistant-session', 'session', { projectId: 'project-1', requestState: { receipts: [{ id: 'receipt', sources: [{ id: 'source-frame' }] }] } });
        const saved = saveProductionBrain(f.runtime, { projectId: 'project-1', expectedRevision: 0, goal: '目标', activeIntent: '意图', decisions: [{ id: 'decision', summary: '已检查真实来源', evidenceIds: ['receipt', 'source-frame'] }] });
        assert.equal(saved.decisions.length, 1);
        assert.throws(() => saveProductionBrain(f.runtime, { ...saved, expectedRevision: 1, nextActions: [{ id: 'action', label: '完成视频', artifactKind: 'video', artifactId: 'receipt', status: 'completed' }] }), /类型不符/);
    }
    finally {
        await f.cleanup();
    }
});
test('brain capability adapter keeps writes transactional and exposes no arbitrary database or runtime access', async () => {
    const f = await fixture();
    const original = f.store.put.bind(f.store);
    try {
        for (const key of ['store', 'query', 'execute', 'delete', 'options', 'queue', 'getWechat'])
            assert.equal(key in f.runtime, false, key);
        f.store.put = (kind, id, value) => {
            original(kind, id, value);
            if (kind === 'production-brain')
                throw new Error('fixture commit interrupted');
        };
        const input = { projectId: 'project-1', expectedRevision: 0, goal: '保留目标', activeIntent: '先核对原资产' };
        assert.throws(() => saveProductionBrain(f.runtime, input), /commit interrupted/);
        assert.equal(f.store.get('production-brain', 'project-1:root'), undefined, 'failed save rolls back the actual SQLite write');
        assert.equal(readProductionBrain(f.runtime, 'project-1').revision, 0);
        f.store.put = original;
        assert.equal(saveProductionBrain(f.runtime, input).revision, 1, 'the same revision can be retried after rollback');
        assert.equal(f.store.get<ProductionProject>('project', 'project-1')!.brief, '让角色在蛋糕旁完成一段安静的争食');
    }
    finally {
        f.store.put = original;
        await f.cleanup();
    }
});
