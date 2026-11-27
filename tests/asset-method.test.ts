import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assetMethodInstructions, assetPromptFromPlan, mergePlannedAssets, stripPromptNegative } from '../src/main/production/asset-method';
import type { ProductionProject } from '../src/shared/production-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
import { snapshotHash } from '../src/main/production/evidence';
import { createProductionService } from '../src/main/production/service';
import { Store } from '../src/main/core/store';
function project(id = 'project-1'): ProductionProject {
    return { id, title: '动画试验', aspectRatio: '9:16', brief: '', styleGoal: '二维动画', script: '少女面露警觉。', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: 0.2, createdAt: '', updatedAt: '' };
}
const plan = { facts: '剧本：少女警觉', design: '短发为候选设定', structure: '圆脸短发少女', layout: '正面头肩特写', materials: '平涂织物与棕色短发', lighting: '上方柔和日光', fixed: '身份、年龄与脸型', changes: '眉略收紧、目光集中、嘴唇闭合', referenceRoles: '图1仅固定人物身份', avoid: '原片角色、外部作品标志、真人皮肤', acceptance: '与母图比较眼距下颌、神态不过量' };
function row(key = 'girl', purpose = 'identity', parentKey = '') { return { key, name: key, kind: 'character', purpose, parentKey, description: '少女视觉设定', prompt: '简写', sourceFrameIds: [], promptPlan: plan }; }
test('legacy negative blocks are removed instead of being sent back as generation guidance', () => {
    const prompt = '正向身份描述：红橙色蠕虫，保留原有眼口。\n\n禁止项：等分四宫格、塑料材质、小黑点双眼。\n\n当前资产物理尺度锁定（单位 cm）\n- 红色蠕虫 × 1：长度 3 cm';
    const promptWithoutNegative = stripPromptNegative(prompt);
    assert.equal(promptWithoutNegative, '正向身份描述：红橙色蠕虫，保留原有眼口。\n\n当前资产物理尺度锁定（单位 cm）\n- 红色蠕虫 × 1：长度 3 cm');
    assert.doesNotMatch(promptWithoutNegative, /禁止项|四宫格|塑料材质|小黑点/);
});
test('bundled asset method freezes full instructions and references per project without importing a style Skill', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-method-'));
    const source = path.join(process.cwd(), 'resources/skills/film-asset-bible');
    const original = await snapshotHash(source);
    try {
        const first = project('first');
        const second = project('second');
        await fs.mkdir(path.join(directory, first.id));
        await fs.mkdir(path.join(directory, second.id));
        const runtime = { root: directory, options: { resourcesDir: path.join(process.cwd(), 'resources') }, projectRoot: (id: string) => path.join(directory, id) } as ProductionRuntime;
        const text = await assetMethodInstructions(runtime, first);
        for (const filename of ['characters.md', 'color-performance.md', 'source.md', 'asset-ready-story.md']) {
            const reference = await fs.readFile(path.join(source, 'references', filename), 'utf8');
            assert.ok(text.includes(reference.trim()), `完整参考文件未载入：${filename}`);
        }
        assert.equal(first.skillId, undefined);
        await assetMethodInstructions(runtime, second);
        assert.equal(first.assetMethodSnapshot?.hash, original);
        assert.equal(second.assetMethodSnapshot?.hash, original);
        await fs.appendFile(path.join(directory, first.id, first.assetMethodSnapshot!.path, 'references/characters.md'), '\nmodified');
        await assert.rejects(assetMethodInstructions(runtime, first), /快照已变化/);
        await assetMethodInstructions(runtime, second);
        assert.equal(await snapshotHash(source), original);
    }
    finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});
test('asset planner keeps one character card and rejects removed child modes', () => {
    const state = project();
    let sequence = 0;
    const merged = mergePlannedAssets(state, [row()], () => `asset-${++sequence}`, () => [], '2K');
    assert.equal(state.assets.length, 1);
    assert.equal(merged.keys.get('girl'), state.assets[0].id);
    for (const content of Object.values(plan))
        assert.ok(state.assets[0].prompt.includes(content));
    assert.match(state.assets[0].prompt, /9:16，2K/);
    assert.throws(() => mergePlannedAssets(project(), [row('表情', 'expression', 'girl')], () => 'new', () => [], '2K'), /资产用途无效/);
    assert.throws(() => mergePlannedAssets(project(), [row('动作', 'action', 'girl')], () => 'new', () => [], '2K'), /资产用途无效/);
    assert.throws(() => mergePlannedAssets(project(), [row(), row()], () => `new-${++sequence}`, () => [], '2K'), /重复/);
});
test('reanalysis updates draft card while preserving adopted image versions', () => {
    const state = project();
    let sequence = 0;
    mergePlannedAssets(state, [row()], () => `asset-${++sequence}`, () => [], '2K');
    const mother = state.assets[0];
    const firstId = mother.id;
    const changed = row();
    changed.promptPlan = { ...plan, materials: '蓝色外套为新候选设计' };
    const result = mergePlannedAssets(state, [changed], () => `asset-${++sequence}`, () => [], '2K');
    assert.equal(mother.id, firstId);
    assert.match(mother.prompt, /蓝色外套/);
    assert.ok(result.changedIds.has(mother.id));
    mother.revisions = [{ id: 'adopted', number: 1, imagePath: '/existing.png', prompt: mother.prompt, changeRequest: '', createdAt: '' }];
    mother.adoptedRevisionId = 'adopted';
    const previousPrompt = mother.prompt;
    mergePlannedAssets(state, [{ ...row(), promptPlan: { ...plan, materials: '不应覆盖已采用' } }], () => `asset-${++sequence}`, () => [], '2K');
    assert.equal(mother.prompt, previousPrompt);
    assert.equal(mother.adoptedRevisionId, 'adopted');
    assert.equal(mother.revisions.length, 1);
});
test('legacy schema responses receive project-specific structure and honest design boundaries instead of a bare prompt', () => {
    const state = project();
    const prompt = assetPromptFromPlan({ name: '少女', kind: 'character', description: '短发少女', prompt: '中性角色' }, state, '2K');
    assert.match(prompt, /中性角色/);
    assert.match(prompt, /短发少女/);
    assert.match(prompt, /项目世界模型/);
    assert.match(prompt, /母图/);
    assert.match(prompt, /9:16，2K/);
    assert.match(prompt, /原创身份边界/);
});
test('reference film titles guide style only and never become visual identity instructions', () => {
    const state = project();
    state.styleGoal = '参考《爆笑虫子》的夸张表演与高饱和动画质感，但必须原创角色。';
    const prompt = assetPromptFromPlan({
        key: 'girl', name: '短发少女', kind: 'character', purpose: 'identity', parentKey: '', description: '短发少女', prompt: '原创角色形象', sourceFrameIds: [],
        promptPlan: { ...plan, avoid: '原片角色、外部作品标志' },
    }, state, '2K');
    assert.match(prompt, /原片角色/);
    assert.match(prompt, /原创身份边界/);
    assert.match(prompt, /角色身份来自当前资产描述和同角色项目母图/);
    assert.doesNotMatch(prompt, /爆笑虫子/);
});
test('script analysis persists one character card and refreshes only dependent draft shot inputs', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-script-plan-'));
    const source = project();
    const main = row();
    const analysis = { script: source.script, assets: [main], shots: [{ title: '警觉', scriptSegment: source.script, duration: 4, prompt: '少女警觉近景', assetKeys: ['girl'] }, { title: '空镜', scriptSegment: source.script, duration: 4, prompt: '空场固定全景', assetKeys: [] }] };
    let lastPrompt = '';
    const service = await createProductionService({ dataDir: directory, resourcesDir: path.join(process.cwd(), 'resources'), ffmpeg: '', ffprobe: '', imageSecrets: { get: async () => undefined, set: async () => undefined }, wechatSecrets: { get: async () => undefined, set: async () => undefined }, emit() { }, core: { call: async () => ({}), runProduction: async (_directory, prompt) => { lastPrompt = prompt; return { text: JSON.stringify(analysis) }; } } });
    try {
        const created = await service.dispatch({ action: 'projects.create', payload: { title: '表情资产测试', brief: source.script, styleGoal: source.styleGoal, aspectRatio: '9:16' } }) as ProductionProject;
        const first = await service.dispatch({ action: 'scripts.generate', payload: { projectId: created.id, mode: 'analyze', text: source.script } }) as ProductionProject;
        assert.equal(first.assets.length, 1);
        assert.ok(first.assetMethodSnapshot?.hash);
        assert.equal(first.skillId, undefined);
        const characterRules = await fs.readFile(path.join(process.cwd(), 'resources/skills/film-asset-bible/references/characters.md'), 'utf8');
        assert.ok(lastPrompt.includes(characterRules.trim()), '剧本分析须包含完整人物参考规则');
        assert.match(lastPrompt, /不单独建资产/);
        const store = new Store(path.join(directory, 'production'));
        first.shots.forEach((shot) => { shot.videoPath = `videos/${shot.id}.mp4`; });
        store.put('project', first.id, first);
        store.close();
        main.promptPlan = { ...plan, lighting: '剧本更新后的窗边柔光' };
        const second = await service.dispatch({ action: 'scripts.generate', payload: { projectId: created.id, mode: 'analyze', text: source.script } }) as ProductionProject;
        assert.deepEqual(second.assets.map((asset) => asset.id), first.assets.map((asset) => asset.id));
        assert.match(second.assets[0].prompt, /窗边柔光/);
        assert.equal(second.shots[0].stale, true);
        assert.equal(second.shots[1].stale, false);
        assert.equal(([] as any).length, 0);
    }
    finally {
        service.close();
        await fs.rm(directory, { recursive: true, force: true });
    }
});
