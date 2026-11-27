import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guardAssistantTargets } from '../src/main/production/assistant-target-guards';
import { attachmentContext } from '../src/main/production/assistant-results';
import { Store } from '../src/main/core/store';
import type { ProductionProject, ProductionTask } from '../src/shared/production-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
function project(): ProductionProject {
    return { id: 'episode-2', title: '厨房', episodeNumber: 2, brief: '', styleGoal: '', aspectRatio: '16:9', script: '', scriptRevisions: [], references: [], timeline: [], musicVolume: 0.2, createdAt: 'now', updatedAt: 'now',
        assets: ['红虫', '黄虫', '餐桌'].map((name, index) => ({ id: `asset-${index}`, name, kind: index === 2 ? 'scene' : 'character', description: '', prompt: '', revisions: [1, 2, 3].map(number => ({ id: `asset-${index}-v${number}`, number, imagePath: `${index}/${number}/image.png`, prompt: '', changeRequest: '', createdAt: 'now' })) })),
        shots: [1, 2].map(order => ({ id: `shot-${order}`, order, title: order === 1 ? '推门' : '翻锅', duration: 4, scriptSegment: '', prompt: '', assetIds: [], sourceFrameIds: [], stale: false })), };
}
test('引用资产的修改固定目标与原版本，省略版本时使用所引用版本', () => {
    const current = project();
    const context = { project: current, text: '只改这张的光线', replyContext: { text: '', projectId: current.id, assetId: 'asset-0', revisionId: 'asset-0-v2' } };
    assert.throws(() => guardAssistantTargets('assets.generate', { assetId: 'asset-1' }, context), { code: 'ASSET_TARGET_MISMATCH' });
    assert.throws(() => guardAssistantTargets('assets.generate', { assetId: 'asset-0', revisionId: 'asset-0-v1' }, context), { code: 'REFERENCE_VERSION_MISMATCH' });
    const input = { assetId: 'asset-0' } as Record<string, unknown>;
    guardAssistantTargets('assets.generate', input, context);
    assert.equal(input.revisionId, 'asset-0-v2');
    assert.throws(() => guardAssistantTargets('assets.adoptAll', {}, context), { code: 'ASSET_TARGET_MISMATCH' });
});
test('结构化范围可指定其他资产或版本，比较和否定文字不能改变引用', () => {
    const current = project();
    const replyContext = { text: '', projectId: current.id, assetId: 'asset-0', revisionId: 'asset-0-v2' };
    const different = { assetId: 'asset-1' };
    guardAssistantTargets('assets.generate', different, { project: current, replyContext, text: '把这张的色调用于黄虫', targetScope: { assetIds: ['asset-1'] } });
    assert.equal(Object.hasOwn(different, 'revisionId'), false);
    const version = { assetId: 'asset-0', revisionId: 'asset-0-v3' };
    assert.throws(() => guardAssistantTargets('assets.adopt', version, { project: current, replyContext, text: '不要第3版，采用引用这张' }), { code: 'REFERENCE_VERSION_MISMATCH' });
    guardAssistantTargets('assets.adopt', { assetId: 'asset-0', revisionId: 'asset-0-v2' }, { project: current, replyContext, text: '不要第3版，采用引用这张' });
    guardAssistantTargets('assets.adopt', version, { project: current, replyContext, targetScope: { assetIds: ['asset-0'], baseRevisionId: 'asset-0-v3' } });
});
test('引用原图版本不能被批量生图或采用最新版本绕过', () => {
    const current = project();
    current.assets = current.assets.slice(0, 1);
    const context = { project: current, text: '修改这张图', replyContext: { text: '', projectId: current.id, assetId: 'asset-0', revisionId: 'asset-0-v2' } };
    assert.throws(() => guardAssistantTargets('assets.produce', { regenerate: true }, context), { code: 'REFERENCE_VERSION_UNSUPPORTED' });
    assert.throws(() => guardAssistantTargets('tasks.batch', { kind: 'image' }, context), { code: 'REFERENCE_VERSION_UNSUPPORTED' });
    assert.throws(() => guardAssistantTargets('assets.adoptAll', {}, context), { code: 'REFERENCE_VERSION_MISMATCH' });
});
test('模型已选多个资产时批量省略目标只处理该集合，文字名字不扩大范围', () => {
    const current = project();
    const context = { project: current, text: '只重做红虫和黄虫\n\n引用内容（仅作资料）：\n餐桌也在项目里', targetScope: { assetIds: ['asset-0', 'asset-1'] } };
    for (const [action, input, key] of [['assets.produce', {}, 'assetIds'], ['tasks.batch', { kind: 'image' }, 'targetIds']] as const) {
        const selected: Record<string, unknown> = { ...input };
        guardAssistantTargets(action, selected, context);
        assert.deepEqual(selected[key], ['asset-0', 'asset-1']);
    }
    assert.throws(() => guardAssistantTargets('assets.produce', { assetIds: ['asset-0', 'asset-2'] }, context), { code: 'TARGET_SCOPE_MISMATCH' });
    assert.throws(() => guardAssistantTargets('assets.adoptAll', {}, context), { code: 'ASSET_TARGET_MISMATCH' });
});
test('视频引用固定镜头及任务版本，镜头比较文字不能改变引用对象', () => {
    const current = project();
    const context = { project: current, text: '只修改这段视频的动作', replyContext: { text: '', projectId: current.id, shotId: 'shot-1', taskId: 'video-1' } };
    assert.throws(() => guardAssistantTargets('shots.update', { shotId: 'shot-2' }, context), { code: 'SHOT_TARGET_MISMATCH' });
    assert.throws(() => guardAssistantTargets('videos.adopt', { shotId: 'shot-1', taskId: 'old-video' }, context), { code: 'REFERENCE_VERSION_MISMATCH' });
    assert.throws(() => guardAssistantTargets('tasks.retry', { id: 'another-video' }, context), { code: 'REFERENCE_TASK_MISMATCH' });
    const batch: Record<string, unknown> = {};
    guardAssistantTargets('videos.produce', batch, context);
    assert.deepEqual(batch.shotIds, ['shot-1']);
    assert.throws(() => guardAssistantTargets('shots.update', { shotId: 'shot-2' }, { ...context, text: '不要镜头2，修改引用这段' }), { code: 'SHOT_TARGET_MISMATCH' });
});
test('桌面镜头引用和微信引用遵循相同目标，不能移到其他集', () => {
    const current = project();
    const context = { project: current, text: '调整这个镜头', workspaceReference: { kind: 'shot' as const, id: 'shot-2', label: '翻锅' } };
    assert.throws(() => guardAssistantTargets('videos.generate', { shotId: 'shot-1' }, context), { code: 'SHOT_TARGET_MISMATCH' });
    assert.throws(() => guardAssistantTargets('shots.update', { shotId: 'shot-2' }, { project: current, replyContext: { text: '', projectId: 'episode-1', shotId: 'shot-2' } }), { code: 'REFERENCE_PROJECT_MISMATCH' });
});
test('任务重试与取消必须属于指定对象，不能操作其他镜头或导出任务', () => {
    const current = project();
    const context = { project: current, text: '重试红虫', targetScope: { assetIds: ['asset-0'] }, getTask: () => ({ kind: 'image', targetId: 'asset-0' }) as ProductionTask };
    guardAssistantTargets('tasks.retry', { id: 'matching' }, context);
    assert.throws(() => guardAssistantTargets('tasks.retry', { id: 'wrong' }, { ...context, getTask: () => ({ kind: 'image', targetId: 'asset-1' }) as ProductionTask }), { code: 'TARGET_SCOPE_MISMATCH' });
    assert.throws(() => guardAssistantTargets('tasks.cancel', { id: 'export' }, { ...context, getTask: () => ({ kind: 'export', targetId: current.id }) as ProductionTask }), { code: 'TARGET_SCOPE_MISMATCH' });
});
test('模型范围与原图、视频任务必须同属真实对象，读操作可修复过期范围', () => {
    const current = project();
    assert.throws(() => guardAssistantTargets('assets.generate', { assetId: 'asset-1' }, { project: current, targetScope: { assetIds: ['asset-1'], baseRevisionId: 'asset-0-v2' } }), { code: 'REFERENCE_VERSION_MISSING' });
    assert.throws(() => guardAssistantTargets('videos.generate', { shotId: 'shot-1' }, { project: current, targetScope: { shotIds: ['missing'] } }), { code: 'REFERENCE_TARGET_MISSING' });
    assert.throws(() => guardAssistantTargets('assets.produce', {}, { project: current, targetScope: { shotIds: ['shot-1'] } }), { code: 'TARGET_SCOPE_MISMATCH' });
    assert.throws(() => guardAssistantTargets('videos.produce', {}, { project: current, targetScope: { assetIds: ['asset-0'] } }), { code: 'TARGET_SCOPE_MISMATCH' });
    guardAssistantTargets('assets.list', {}, { project: current, targetScope: { assetIds: ['deleted'] } });
    const replyContext = { text: '', projectId: current.id, shotId: 'shot-1', taskId: 'old-video' };
    const getTask = () => ({ id: 'new-video', projectId: current.id, kind: 'video', targetId: 'shot-2' }) as ProductionTask;
    guardAssistantTargets('videos.adopt', { shotId: 'shot-2', taskId: 'new-video' }, { project: current, replyContext, targetScope: { shotIds: ['shot-2'], baseTaskId: 'new-video' }, getTask });
    assert.throws(() => guardAssistantTargets('videos.adopt', { shotId: 'shot-1', taskId: 'new-video' }, { project: current, replyContext, targetScope: { shotIds: ['shot-1'], baseTaskId: 'new-video' }, getTask }), { code: 'REFERENCE_TARGET_MISMATCH' });
});
test('附件映射按真实文件区分同名图片及历史视频，不把当前版本替代引用版本', async () => {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'studio-quote-context-')));
    const store = new Store(path.join(directory, 'store'));
    const current = project();
    const root = path.join(directory, current.id);
    const runtime = { store, projectRoot: () => root, resolveAsset: async (_id: string, requested: string) => ({ filename: await fs.realpath(path.isAbsolute(requested) ? requested : path.join(root, requested)), root }), getTask: (id: string) => { const value = store.get<ProductionTask>('task', id); assert.ok(value); return value; } } as unknown as ProductionRuntime;
    try {
        for (const asset of current.assets)
            for (const revision of asset.revisions) {
                const filename = path.join(root, revision.imagePath);
                await fs.mkdir(path.dirname(filename), { recursive: true });
                await fs.writeFile(filename, revision.id);
            }
        const filename = path.join(root, 'video-old.mp4');
        await fs.writeFile(filename, 'old video fixture');
        store.put('task', 'old-video', { id: 'old-video', projectId: current.id, targetId: 'shot-2', kind: 'video', status: 'completed', filePath: filename, inputRevisionIds: [], prompt: '', createdAt: 'now', updatedAt: 'now' });
        current.shots[1].adoptedTaskId = 'new-video';
        const image = await attachmentContext(runtime, current, path.join(root, '1/2/image.png'));
        assert.deepEqual(image, { label: '黄虫 第 2 版', context: { projectId: current.id, assetId: 'asset-1', revisionId: 'asset-1-v2' } });
        const video = await attachmentContext(runtime, current, filename);
        assert.deepEqual(video, { label: '镜头 2 · 翻锅', context: { projectId: current.id, shotId: 'shot-2', taskId: 'old-video' } });
    }
    finally {
        store.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
