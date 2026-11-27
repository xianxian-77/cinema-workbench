/**
 * 画幅锁定判定测试。
 *
 * `src/main/production/aspect-lock.ts` 是「已有任务或素材须创建画幅版本」的唯一判定入口，
 * 同时被 `workbench-state.ts`（项目列表摘要）与 `handlers/project.ts`（真正改画幅）使用。
 * 这里锁定它的完整真值表，防止两处口径再次漂移。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aspectLockedMessage, hasAspectLockMaterial, projectAspectMaterial, projectFormatLocked, type AspectLockMaterial, } from '../src/main/production/aspect-lock';
import type { ProductionProject, ReferenceFrame } from '../src/shared/production-types';
const empty: AspectLockMaterial = { assetRevisions: 0, referenceFrames: 0 };
/**
 * 基准项目：字段齐全且类型为 `ProductionProject`。
 *
 * 之前这里把整个字面量断言成 `as unknown as ProductionProject`，是因为
 * `...patch`（`Partial<ProductionProject>`）会让展开结果里的必填字段变成可选，
 * TypeScript 因此拒绝赋给 `ProductionProject`。
 * 改成「先声明一个已完整标注的 base，再展开 patch」，就不再需要任何类型绕过，
 * 字段一旦缺失就会真实地报错。
 */
const baseProject: ProductionProject = {
    id: 'p1',
    title: '画幅锁定',
    brief: '',
    styleGoal: '',
    script: '',
    scriptRevisions: [],
    references: [],
    referenceFrames: [],
    analysisCards: [],
    assets: [],
    shots: [],
    timeline: [],
    musicVolume: 0.2,
    createdAt: '2026-10-30T00:00:00Z',
    updatedAt: '2026-10-30T00:00:00Z',
};
function project(patch: Partial<ProductionProject> = {}): ProductionProject {
    return { ...baseProject, ...patch };
}
function frame(patch: Partial<ReferenceFrame> = {}): ReferenceFrame {
    return {
        id: 'frame-1',
        referenceId: 'reference-1',
        timecode: 1,
        imagePath: 'frames/frame-1.png',
        status: 'ready',
        certainty: 'verified',
        ...patch,
    } as ReferenceFrame;
}
test('没有任何素材、任务或视频时不锁定画幅', () => {
    assert.equal(projectFormatLocked({ material: empty, hasTasks: false, hasVideos: false }), false);
    assert.equal(hasAspectLockMaterial(empty), false);
});
test('资产存在图片版本时锁定画幅', () => {
    const withRevision = project({
        assets: [{ id: 'asset', name: '女主', kind: 'character', prompt: '', description: '', revisions: [{ id: 'r1', number: 1, imagePath: 'a.png', prompt: '', changeRequest: '', createdAt: '2026-10-30T00:00:00Z' }] }] as ProductionProject['assets'],
    });
    const material = projectAspectMaterial(withRevision);
    assert.equal(material.assetRevisions, 1);
    assert.equal(material.referenceFrames, 0);
    assert.equal(hasAspectLockMaterial(material), true);
    assert.equal(projectFormatLocked({ material, hasTasks: false, hasVideos: false }), true);
});
test('资产存在但还没有任何图片版本时不锁定画幅', () => {
    const withoutRevision = project({
        assets: [{ id: 'asset', name: '女主', kind: 'character', prompt: '', description: '', revisions: [] }] as ProductionProject['assets'],
    });
    const material = projectAspectMaterial(withoutRevision);
    assert.equal(material.assetRevisions, 0);
    assert.equal(projectFormatLocked({ material, hasTasks: false, hasVideos: false }), false);
});
test('参考帧已就绪且有实际图片时锁定画幅', () => {
    const ready = project({ referenceFrames: [frame()] });
    const material = projectAspectMaterial(ready);
    assert.equal(material.referenceFrames, 1);
    assert.equal(projectFormatLocked({ material, hasTasks: false, hasVideos: false }), true);
});
test('参考帧未就绪时不锁定画幅', () => {
    const pending = project({ referenceFrames: [frame({ status: 'pending' })] });
    const material = projectAspectMaterial(pending);
    assert.equal(material.referenceFrames, 0);
    assert.equal(projectFormatLocked({ material, hasTasks: false, hasVideos: false }), false);
});
test('参考帧已就绪但没有实际图片时不锁定画幅', () => {
    const withoutImage = project({ referenceFrames: [frame({ imagePath: undefined })] });
    const material = projectAspectMaterial(withoutImage);
    assert.equal(material.referenceFrames, 0);
    assert.equal(projectFormatLocked({ material, hasTasks: false, hasVideos: false }), false);
});
test('只有音乐时不锁定画幅', () => {
    // 音乐路径本身不含画幅信息，导出预设才随画幅确定；
    // 因此仅凭配乐素材不构成画幅锁定条件。
    const withMusic = project({ musicPath: 'music/theme.wav' } as Partial<ProductionProject>);
    assert.ok(withMusic.musicPath);
    const material = projectAspectMaterial(withMusic);
    assert.equal(material.assetRevisions, 0);
    assert.equal(material.referenceFrames, 0);
    assert.equal(projectFormatLocked({ material, hasTasks: false, hasVideos: false }), false);
});
test('只有参考影片时不锁定画幅', () => {
    const withReference = project({
        references: [{ id: 'reference-1', kind: 'url', value: 'https://example.test/film', name: '对标影片', confirmed: false, startSeconds: 0 }],
    });
    assert.ok(withReference.references.length);
    // 参考影片本身不含画面素材，因此仅凭参考影片不触发锁定。
    const material = projectAspectMaterial(withReference);
    assert.equal(hasAspectLockMaterial(material), false);
    assert.equal(projectFormatLocked({ material, hasTasks: false, hasVideos: false }), false);
});
test('只有采样批次时不锁定画幅', () => {
    const withBatch = project({
        samplingBatches: [{ id: 'batch-1', referenceId: 'reference-1', jobId: 'job-1', sourceId: 'source-1', status: 'ready', detail: '', frameIds: [], createdAt: '2026-10-30T00:00:00Z' }],
    });
    assert.ok(withBatch.samplingBatches?.length);
    // 采样批次只是采样计划，没有真实画面，不触发锁定。
    const material = projectAspectMaterial(withBatch);
    assert.equal(hasAspectLockMaterial(material), false);
    assert.equal(projectFormatLocked({ material, hasTasks: false, hasVideos: false }), false);
});
test('有镜头视频时锁定画幅', () => {
    assert.equal(projectFormatLocked({ material: empty, hasTasks: false, hasVideos: true }), true);
});
test('有生成任务时锁定画幅', () => {
    assert.equal(projectFormatLocked({ material: empty, hasTasks: true, hasVideos: false }), true);
});
test('图片类任务存在时锁定画幅', () => {
    // 图片任务属于「已有生成任务」，无论是否已经产出图片都固定画幅。
    assert.equal(projectFormatLocked({ material: empty, hasTasks: true, hasVideos: false }), true);
});
test('素材口径把资产图片版本与已就绪参考帧分别统计', () => {
    const mixed = project({
        assets: [
            { id: 'a', name: 'A', kind: 'character', prompt: '', description: '', revisions: [{ id: 'r1', number: 1, imagePath: 'a.png', prompt: '', changeRequest: '', createdAt: 'now' }] } as ProductionProject['assets'][number],
            { id: 'b', name: 'B', kind: 'scene', prompt: '', description: '', revisions: [{ id: 'r2', number: 1, imagePath: 'b.png', prompt: '', changeRequest: '', createdAt: 'now' }, { id: 'r3', number: 2, imagePath: 'b2.png', prompt: '', changeRequest: '', createdAt: 'now' }] } as ProductionProject['assets'][number],
        ],
        referenceFrames: [frame(), frame({ id: 'frame-2', status: 'pending' })],
    });
    const material = projectAspectMaterial(mixed);
    assert.equal(material.assetRevisions, 3);
    assert.equal(material.referenceFrames, 1);
});
test('缺失素材字段时按空口径处理而不是抛错', () => {
    // 真实场景：项目载荷来自 JSON 存储，素材字段可能整体缺失或为 null。
    // 用 JSON.parse 还原这种「运行时才出现的脏数据」，而不是在类型层面硬造一个
    // 字段缺失的对象——这样断言针对的正是主进程读到的真实输入形状。
    const bare = JSON.parse('{"assets": null, "referenceFrames": null}') as Pick<ProductionProject, 'assets' | 'referenceFrames'>;
    const material = projectAspectMaterial(bare);
    assert.deepEqual(material, empty);
    assert.equal(projectFormatLocked({ material, hasTasks: false, hasVideos: false }), false);
});
test('已有素材的画幅修改指向新版本入口并明确保留历史', () => {
    assert.match(aspectLockedMessage, /已有生成任务或素材/);
    assert.match(aspectLockedMessage, /画幅版本.*创建新版本/);
    assert.match(aspectLockedMessage, /历史会保留/);
});
