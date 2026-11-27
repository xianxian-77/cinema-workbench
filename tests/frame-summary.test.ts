import { frameProgramInputSignature } from '../src/main/production/frame/state';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { workbenchState } from '../src/main/production/workbench-state';
import { frameWorkbenchSummaries } from '../src/main/production/frame/summary';
import { summarizeFrameProjection } from '../src/main/production/frame/summary';
import { frameRequiredAssets } from '../src/shared/frame-asset-state';
import { frameStageSignatures, frameSegmentSignature } from '../src/main/production/frame/state';
import type { ProductionProject, ProductionTask } from '../src/shared/production-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
const stamp = '2026-10-31T00:00:00.000Z';
function projectFixture(root: string, id = 'project'): ProductionProject {
    return {
        id, title: '摘要测试', brief: '', styleGoal: '', aspectRatio: '16:9',
        script: '人物在窗前打开一本书。', scriptRevisions: [], references: [], timeline: [],
        assets: [{ id: 'hero', name: '人物', kind: 'character', purpose: 'identity', description: '人物身份', prompt: '人物参考图', adoptedRevisionId: 'r1', revisions: [{ id: 'r1', number: 1, imagePath: path.join(root, 'project', 'hero.png'), prompt: '', changeRequest: '', createdAt: stamp }] }],
        shots: [{ id: 'shot', order: 1, title: '窗前', scriptSegment: '人物在窗前打开一本书。', prompt: '画面', duration: 10, assetIds: ['hero'], stale: false }],
        musicVolume: .2, createdAt: stamp, updatedAt: stamp,
        frame: { version: 1, programs: [] },
    };
}
function prepareProgram(project: ProductionProject): void {
    project.frame!.selectedProgramId = 'program';
    project.frame!.programs = [{ id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: stamp, segments: [1, 2].map(order => ({ id: `segment-${order}`, title: `第${order}段`, order, duration: 5, prompt: `@人物 第${order}段完整提示词`, sourceShotIds: ['shot'], referenceAssetIds: ['hero'] })) }];
}
function videoTasks(project: ProductionProject): ProductionTask[] {
    const program = project.frame!.programs[0];
    return program.segments.map(segment => {
        const id = `task-${segment.id}`;
        const signature = frameSegmentSignature(project, program, segment);
        segment.adoptedTaskId = id;
        return { id, projectId: project.id, kind: 'video', targetType: 'segment', targetId: segment.id, status: 'completed', prompt: 'PRIVATE_TASK_PROMPT', inputRevisionIds: [], filePath: `/fixture/${id}.mp4`, frame: { programId: program.id, segmentId: segment.id, inputSignature: signature }, createdAt: stamp, updatedAt: stamp };
    });
}
async function fixture() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frame-summary-'));
    const store = new Store(root);
    const project = projectFixture(root);
    const runtime = { root, store, settings: {}, getProject: () => { throw new Error('列表不得读取完整项目'); } } as unknown as ProductionRuntime;
    const save = () => store.put('project', project.id, project);
    const summary = async () => { save(); return (await workbenchState({}, runtime)).projects.find(item => item.id === project.id)!; };
    return { root, store, project, runtime, save, summary, close: async () => { store.close(); await fs.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } };
}
test('required assets keep manual and parent dependencies while obsolete extractions do not block summary navigation', async () => {
    const f = await fixture();
    try {
        const history = { id: 'old-bowl', kind: 'prop' as const, name: '旧碗', sourceKey: 'breakdown:old:craft:P001', description: '旧稿', prompt: '旧稿', revisions: [] };
        f.project.assets.push(history);
        f.project.shots[0].locationReferenceNotes = '多个空间候选，需按逐镜原文核对';
        f.project.shots[0].propReferenceNotes = '上一镜怀表仅作连续性候选';
        assert.deepEqual(frameRequiredAssets(f.project).map(asset => asset.id), ['hero']);
        prepareProgram(f.project);
        assert.equal((await f.summary()).nextStage, 3, 'SQL summary must receive sourceKey to identify unused extracted assets');
        const ids = frameWorkbenchSummaries(f.store, f.root).get(f.project.id)!.optionalAssetIds;
        assert.ok(ids.includes(history.id));
        f.project.assets[0].sourceKey = 'frame:character:C001';
        f.project.assets.push({ id: 'look', kind: 'character', name: '换装', purpose: 'look', parentAssetId: 'hero', description: '剧情服装', prompt: '剧情服装', revisions: [] });
        f.project.shots[0].assetIds = ['look'];
        assert.deepEqual(frameRequiredAssets(f.project).map(asset => asset.id), ['hero', 'look'], 'a costume keeps its identity dependency');
        f.project.shots[0].assetIds = ['hero'];
        f.project.assets = f.project.assets.filter(asset => asset.id !== 'look');
        f.project.frame!.assetReferences = { hero: { assetIds: ['old-bowl'], notes: '' } };
        assert.deepEqual(frameRequiredAssets(f.project).map(asset => asset.id), ['hero', 'old-bowl'], 'explicit image references remain required');
        delete f.project.frame!.assetReferences;
        f.project.assets.push({ ...history, id: 'manual', sourceKey: undefined, name: '手工资产' });
        assert.deepEqual(frameRequiredAssets(f.project).map(asset => asset.id), ['hero', 'manual']);
        f.project.shots = [];
        assert.deepEqual(frameRequiredAssets(f.project).map(asset => asset.id), ['hero', 'old-bowl', 'manual'], 'projects without shots retain the existing required-assets behavior');
    }
    finally {
        await f.close();
    }
});
test('FRAME 工作区按内容推荐下一站，确认记录不改变导航', async () => {
    const f = await fixture();
    try {
        prepareProgram(f.project);
        assert.equal((await f.summary()).nextStage, 3);
        for (const task of videoTasks(f.project))
            f.store.put('task', task.id, task);
        assert.equal((await f.summary()).nextStage, 4, 'adopted videos complete the content path without a stage confirmation');
        f.store.put('task', 'old-video-failed', { id: 'old-video-failed', projectId: f.project.id, kind: 'video', targetId: 'old-segment', status: 'failed', createdAt: stamp });
        f.store.put('task', 'removed-image-failed', { id: 'removed-image-failed', projectId: f.project.id, kind: 'image', targetId: 'removed-asset', status: 'failed', createdAt: stamp });
        const result = await f.summary();
        assert.equal(result.nextStage, 4);
        assert.equal(result.blockerCount, 0);
        assert.equal(result.assetCount, 1);
        assert.equal(result.readyAssetCount, 1);
        assert.equal(result.shotCount, 1, '分镜数保持叙事镜头数，不能用生成片段替代');
        assert.equal((await f.summary()).nextStage, 4);
    }
    finally {
        await f.close();
    }
});
test('FRAME workbench retains a history image pinned by the selected plan',async ()=>{
    const f=await fixture();
    try{
        prepareProgram(f.project);
        const asset=f.project.assets[0],old=asset.revisions[0];
        asset.revisions.push({...old,id:'r2',imagePath:path.join(f.root,'project','hero-new.png')});
        asset.adoptedRevisionId='r2';
        for(const segment of f.project.frame!.programs[0].segments)segment.referenceBindings=[{assetId:asset.id,revisionId:old.id,imagePath:old.imagePath,imageHash:'a'.repeat(64),name:asset.name,description:asset.description,prompt:asset.prompt,selectionMode:'fixed'}];
        for(const task of videoTasks(f.project))f.store.put('task',task.id,task);
        f.save();
        f.store.execute('UPDATE project_index SET frame_workbench_json=? WHERE id=?',[JSON.stringify({readyVideoCount:0}),f.project.id]);
        const summary=frameWorkbenchSummaries(f.store,f.root).get(f.project.id)!;
        assert.equal(summary.readyVideoCount,2);
        assert.equal(summary.blockerCount,0);
    }finally{await f.close();}
});
test('氛围图按分集统计，另一集变化不影响本集签名或内容入口', async () => {
    const f = await fixture();
    try {
        const atmosphere = { id: 'mood-a', kind: 'scene' as const, purpose: 'atmosphere' as const, sourceEpisodeId: f.project.id, name: '窗边氛围', description: '清晨微光', prompt: '六格氛围联系表', frameLayout: 'single' as const, revisions: [] };
        f.project.assets.push(atmosphere);
        f.project.frame!.assetReferences = { 'mood-a': { assetIds: ['hero'], notes: '本集用途' } };
        prepareProgram(f.project);
        const before = frameStageSignatures(f.project).assets;
        f.project.assets.push({ ...atmosphere, id: 'mood-b', sourceEpisodeId: 'episode-b', name: '别集氛围' });
        f.project.frame!.assetReferences['mood-b'] = { assetIds: ['hero'], notes: '别集用途' };
        assert.equal(frameStageSignatures(f.project).assets, before);
        const summary = await f.summary();
        assert.equal(summary.nextStage, 3);
        assert.equal(summary.assetCount, 2);
        const projection = frameWorkbenchSummaries(f.store, f.root).get(f.project.id)!;
        assert.ok(projection.optionalAssetIds.includes('mood-a'));
        assert.ok(!projection.optionalAssetIds.includes('mood-b'));
        f.project.assets.find(asset => asset.id === 'mood-b')!.prompt = '另一集修改光线';
        assert.equal(frameStageSignatures(f.project).assets, before);
        f.project.assets.find(asset => asset.id === 'mood-a')!.prompt = '本集修改光线';
        assert.notEqual(frameStageSignatures(f.project).assets, before);
        assert.equal((await f.summary()).nextStage, 3);
    }
    finally {
        await f.close();
    }
});
test('FRAME 摘要只按当前内容推荐下一步，不读取确认签名', async () => {
    const f = await fixture();
    try {
        prepareProgram(f.project);
        for (const task of videoTasks(f.project))
            f.store.put('task', task.id, task);
        const initial = structuredClone(f.project);
        const edits = [
            [(p: ProductionProject) => { p.script += ' 新原文'; }, 4],
            [(p: ProductionProject) => { p.shots[0].dialogue = '新增台词'; }, 3],
            [(p: ProductionProject) => { p.shots[0].timeOfDay = '夜晚'; }, 3],
            [(() => { }), 4],
            [(p: ProductionProject) => { p.assets[0].prompt += ' 新提示'; }, 3],
            [(p: ProductionProject) => { p.assets[0].adoptedRevisionId = 'missing'; }, 1],
            [(p: ProductionProject) => { p.frame!.assetReferences = { hero: { assetIds: [], notes: '新说明' } }; }, 3],
            [(p: ProductionProject) => { p.frame!.programs[0].segments[0].prompt += ' 新内容'; }, 3],
        ] as const;
        for (const [index, [edit, expected]] of edits.entries()) {
            Object.assign(f.project, structuredClone(initial));
            edit(f.project);
            assert.equal((await f.summary()).nextStage, expected, `case ${index}`);
        }
    }
    finally {
        await f.close();
    }
});
test('FRAME 视频摘要只计当前方案连续有效、已完成且有本地路径的视频', async () => {
    const f = await fixture();
    try {
        prepareProgram(f.project);
        const tasks = videoTasks(f.project);
        f.save();
        const summary = () => frameWorkbenchSummaries(f.store, f.root).get(f.project.id)!;
        const restore = () => { for (const task of tasks)
            f.store.put('task', task.id, task); };
        restore();
        assert.equal(summary().readyVideoCount, 2);
        for (const [patch, expected] of [
            [{ status: 'unknown' }, 0],
            [{ filePath: '' }, 0],
            [{ projectId: 'foreign' }, 0],
            [{ targetType: 'shot' }, 0],
            [{ targetId: 'other' }, 0],
            [{ frame: { inputSignature: 'stale' } }, 1],
        ] as const) {
            restore();
            f.store.put('task', tasks[0].id, { ...tasks[0], ...patch });
            assert.equal(summary().readyVideoCount, expected);
            assert.equal(summary().nextStage, 3);
        }
        restore();
        f.store.delete('task', tasks[1].id);
        assert.equal(summary().readyVideoCount, 1);
        assert.equal(summary().nextStage, 3);
        restore();
        f.project.frame!.programs[0].segments[0].adoptedTaskId = 'replacement';
        f.save();
        f.store.put('task', 'replacement', { ...tasks[0], id: 'replacement' });
        assert.equal(summary().readyVideoCount, 1, '前段换版本后，后段续接签名应失效');
    }
    finally {
        await f.close();
    }
});
test('FRAME 分集摘要使用共享资产和样式，资产变化只影响实际内容输入', async () => {
    const f = await fixture();
    try {
        const child = { ...structuredClone(f.project), id: 'episode', parentProjectId: f.project.id, episodeNumber: 2 };
        prepareProgram(child);
        for (const task of videoTasks(child))
            f.store.put('task', task.id, task);
        f.save();
        const { assets, styleGoal, aspectRatio, ...storedChild } = child;
        void assets;
        void styleGoal;
        void aspectRatio;
        f.store.put('project', child.id, storedChild);
        assert.equal(frameWorkbenchSummaries(f.store, f.root).get(child.id)?.nextStage, 4);
        f.project.assets[0].revisions.push({ ...f.project.assets[0].revisions[0], id: 'r2', imagePath: path.join(f.root, 'project', 'new.png') });
        f.project.assets[0].adoptedRevisionId = 'r2';
        f.save();
        assert.equal(frameWorkbenchSummaries(f.store, f.root).get(child.id)?.nextStage, 3);
        f.project.styleGoal = '不同风格';
        f.save();
        assert.equal(frameWorkbenchSummaries(f.store, f.root).get(child.id)?.nextStage, 3);
    }
    finally {
        await f.close();
    }
});
test('FRAME 列表不加载完整项目、旧版本或非选中方案，连接只保留一个摘要函数', async () => {
    const f = await fixture();
    try {
        prepareProgram(f.project);
        for (const task of videoTasks(f.project))
            f.store.put('task', task.id, task);
        f.project.scriptRevisions = [{ id: 'old-script', text: 'PRIVATE_HISTORY', createdAt: stamp, source: 'manual' } as ProductionProject['scriptRevisions'][number]];
        f.project.assets[0].revisions.push({ ...f.project.assets[0].revisions[0], id: 'old-image', prompt: 'PRIVATE_HISTORY', imagePath: 'PRIVATE_HISTORY' });
        f.project.frame!.programs.push({ ...structuredClone(f.project.frame!.programs[0]), id: 'not-selected', scriptText: 'PRIVATE_HISTORY', segments: [{ ...f.project.frame!.programs[0].segments[0], prompt: 'PRIVATE_HISTORY' }] });
        f.project.automationPolicy = { mode: 'draft-auto', maxSubmissions: 1, maxRetries: 0 };
        f.project.draftCheckpoints = { script: { signature: 'PRIVATE_HISTORY', policyHash: 'old', checkedAt: stamp, assessment: 'accepted' } };
        const original = f.store.registerFunction.bind(f.store);
        let projections = 0;
        f.store.registerFunction = (name, callback) => original(name, (...args) => {
            projections++;
            assert.ok(!args.some(value => String(value).includes('PRIVATE_HISTORY')));
            assert.ok(!args.some(value => String(value).includes('PRIVATE_TASK_PROMPT')));
            return callback(...args);
        });
        f.store.get = () => { throw new Error('不得读取完整记录'); };
        f.store.list = () => { throw new Error('不得读取完整列表'); };
        const first = await f.summary();
        const again = await f.summary();
        assert.deepEqual(first, again);
        assert.equal(first.nextStage, 4);
        assert.equal(projections, 2);
        f.store.registerFunction('single_registration', () => 1);
        f.store.registerFunction('single_registration', () => 2);
        assert.equal(f.store.query<{
            value: number;
        }>('SELECT single_registration() AS value')[0].value, 1);
    }
    finally {
        await f.close();
    }
});
test('摘要函数属于 Store 连接，关闭后新连接可独立注册', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frame-summary-store-'));
    const first = new Store(root);
    first.registerFunction('connection_value', () => 1);
    first.close();
    const second = new Store(root);
    try {
        second.registerFunction('connection_value', () => 2);
        assert.equal(second.query<{
            value: number;
        }>('SELECT connection_value() AS value')[0].value, 2);
    }
    finally {
        second.close();
        await fs.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
});
test('FRAME task projection uses the project expression index for each selected episode', async () => {
    const f = await fixture();
    try {
        const original = f.store.query.bind(f.store);
        let projectionSql = '';
        f.store.query = <T,>(sql: string, params: Array<string | number | null> = []): T[] => {
            if (sql.includes('WITH selected AS'))
                projectionSql = sql;
            return original<T>(sql, params);
        };
        f.save();
        f.store.execute('UPDATE project_index SET frame_workbench_json=NULL');
        frameWorkbenchSummaries(f.store, f.root);
        const plan = original<{
            detail: string;
        }>(`EXPLAIN QUERY PLAN ${projectionSql}`, [JSON.stringify([f.project.id]), f.root]);
        assert.ok(plan.some(row => /SEARCH task USING INDEX records_project .*kind=\? AND <expr>=\?/.test(row.detail)), JSON.stringify(plan));
    }
    finally {
        await f.close();
    }
});
test('cached FRAME cards avoid rescanning project JSON until project or task data changes', async () => {
    const f = await fixture();
    try {
        f.save();
        const initial = frameWorkbenchSummaries(f.store, f.root).get(f.project.id)!;
        const original = f.store.query.bind(f.store);
        let rescans = 0;
        f.store.query = <T,>(sql: string, params: Array<string | number | null> = []): T[] => {
            if (sql.includes('WITH selected AS'))
                throw new Error('cached card unexpectedly rescanned projects');
            return original<T>(sql, params);
        };
        assert.deepEqual(frameWorkbenchSummaries(f.store, f.root).get(f.project.id), initial);
        f.store.query = <T,>(sql: string, params: Array<string | number | null> = []): T[] => {
            if (sql.includes('WITH selected AS'))
                rescans++;
            return original<T>(sql, params);
        };
        f.project.script = '人物离开窗前。';
        f.save();
        frameWorkbenchSummaries(f.store, f.root);
        f.store.query = original;
        assert.ok(rescans > 0, 'project change must invalidate the cached card');
    }
    finally {
        await f.close();
    }
});
for (const projectId of ['123', '00123', 'episode-alpha'])
    test(`FRAME indexed task projection preserves string project ID ${projectId}`, async () => {
        const f = await fixture();
        try {
            f.project.id = projectId;
            prepareProgram(f.project);
            for (const task of videoTasks(f.project)) {
                f.store.put('task', task.id, task);
                f.store.put('task', `unrelated-${task.id}`, { ...task, id: `unrelated-${task.id}`, projectId: `${projectId}-other` });
            }
            f.save();
            const summary = frameWorkbenchSummaries(f.store, f.root).get(projectId)!;
            assert.equal(summary.readyVideoCount, 2);
            assert.deepEqual(summary.adoptedVideoIds, ['segment-1', 'segment-2']);
        }
        finally {
            await f.close();
        }
    });
test('SQL summary preserves canonical framework, current script, reference revision, continuity and automatic readiness inputs', async () => {
    const f = await fixture();
    try {
        f.project.projectFramework = { methodVersion: 1, version: 3, compiledAt: stamp, facts: [{ topic: '人物数量', value: '一个女孩', source: 'user' }], openQuestions: [], scaleAnchors: [{ name: '女孩', quantity: 1, heightCm: 160, source: 'derived' }] };
        const asset = f.project.assets[0];
        asset.referenceRevisionId = 'reference-image';
        asset.revisions.push({ ...asset.revisions[0], id: 'reference-image', imagePath: path.join(f.root, 'project', 'reference.png') });
        prepareProgram(f.project);
        f.project.frame!.programs[0].segments[0].startState = '女孩握着书';
        f.project.frame!.programs[0].segments[0].endState = '女孩打开书';
        f.project.frame!.programs[0].segments[1].continuityMode = 'independent';
        const tasks = videoTasks(f.project);
        for (const task of tasks)
            f.store.put('task', task.id, task);
        f.save();
        const expected = summarizeFrameProjection(structuredClone(f.project), tasks, f.root, f.project.id);
        const projected = frameWorkbenchSummaries(f.store, f.root).get(f.project.id)!;
        assert.deepEqual(projected, expected);
        assert.equal(projected.nextStage, 4);
        f.project.projectFramework.facts[0].value = '两个女孩';
        f.save();
        assert.equal(frameWorkbenchSummaries(f.store, f.root).get(f.project.id)!.nextStage, 4);
    }
    finally {
        await f.close();
    }
});
test('SQL summary invalidates adopted videos when a source shot prompt changes', async () => {
    const f = await fixture();
    try {
        prepareProgram(f.project);
        const tasks = videoTasks(f.project);
        for (const task of tasks)
            f.store.put('task', task.id, task);
        f.save();
        assert.equal(frameWorkbenchSummaries(f.store, f.root).get(f.project.id)!.nextStage, 4);
        f.project.shots[0].prompt = '人物将书放回窗台，镜头缓慢后退。';
        f.save();
        const expected = summarizeFrameProjection(structuredClone(f.project), tasks, f.root, f.project.id);
        assert.deepEqual(frameWorkbenchSummaries(f.store, f.root).get(f.project.id), expected);
        assert.equal(expected.readyVideoCount, 0);
        assert.equal(expected.nextStage, 3);
    }
    finally {
        await f.close();
    }
});
test('SQL summary retains actual production fields and adopted media range/hash readiness', async () => {
    const f = await fixture();
    try {
        Object.assign(f.project.shots[0], { sound: ['清晰脚步声'], shotSize: '全景', cameraAngle: '低机位', narrativeStage: 2, sourceBreakdownShotId: 'source-shot' });
        prepareProgram(f.project);
        const program = f.project.frame!.programs[0], tasks = videoTasks(f.project);
        for (const [index, task] of tasks.entries()) {
            const playback = { inSeconds: 0, outSeconds: 5 };
            task.mediaValidation = { version: 1, hash: task.id, videoDuration: 5, audioDuration: 5, width: 160, height: 90, hasAudio: true, decoded: true, playback };
            program.segments[index].adoptedPlayback = { ...playback, mediaHash: task.id };
        }
        for (const [index, task] of tasks.entries()) {
            task.frame!.inputSignature = frameSegmentSignature(f.project, program, program.segments[index]);
            f.store.put('task', task.id, task);
        }
        f.save();
        const expected = summarizeFrameProjection(structuredClone(f.project), tasks, f.root, f.project.id);
        assert.deepEqual(frameWorkbenchSummaries(f.store, f.root).get(f.project.id), expected);
        assert.equal(expected.nextStage, 4);
        tasks[0].mediaValidation!.hash = 'changed';
        f.store.put('task', tasks[0].id, tasks[0]);
        assert.equal(frameWorkbenchSummaries(f.store, f.root).get(f.project.id)!.readyVideoCount, 0);
    }
    finally {
        await f.close();
    }
});
