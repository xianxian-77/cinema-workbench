import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { frameProductionContext } from '../src/main/production/frame/production-context';
import { frameStageSignatures } from '../src/main/production/frame/state';
import { projectAssetScaleGuidance, projectScaleAnchorForAsset, projectScaleGuidance, withProjectAssetScaleLock, withProjectScaleLock, withoutProjectScaleLock } from '../src/shared/project-framework';
import type { ProductionProject } from '../src/shared/production-types';
const load = (file: string) => import(pathToFileURL(path.resolve('resources/frame', file)).href);
test('视频规划继承当前剧本时长与镜头，不锁定镜头建议秒数', async () => {
    const project = { script: '甲推开门。', aspectRatio: '16:9', assets: [], frame: { programs: [], scriptSettings: { targetDurationSec: 90, density: 'relaxed', pacing: { stage_weights: [10, 20, 30, 30, 10] } }, scriptNotes: '保留停顿' }, shots: [{ id: 'sh', order: 1, scriptSegment: '甲推开门。', duration: 15, action: '推门后停顿', cameraMovement: '固定机位', continuity: '门关闭 → 推门并停顿 → 门半开，甲停在门口', assetIds: ['a'] }] } as unknown as ProductionProject;
    const context = frameProductionContext(project);
    assert.equal(context.target_duration_sec, 90);
    assert.equal(context.creative_target_duration_sec, 90);
    assert.equal(context.approved_shots[0].duration_sec, 15);
    assert.equal(context.approved_shots[0].camera_movement, '固定机位');
    assert.equal(context.approved_shots[0].continuity, project.shots[0].continuity);
    assert.match(context.continuity_contract.handoff, /结束状态|下一段/);
    const before = frameStageSignatures(project).shots;
    project.shots[0].continuity = '门半开 → 甲迈入 → 门在身后关闭';
    assert.notEqual(frameStageSignatures(project).shots, before);
    project.shots[0].locationReferenceNotes = '门内 / 门外为参考候选，不能断言已到室外';
    project.shots[0].propReferenceNotes = '怀表沿用上一镜，仍须核对；后续台灯不提前入镜';
    const spatialContext = frameProductionContext(project);
    const d = await load('video-director.mjs'), p = await load('video-program-director.mjs');
    const request = d.videoDirectorInput({ scope: 'script', source_script: { title: '片名', text: '目标时长98秒\n甲推开门。\n甲站住。\n甲转身。\n甲坐下。\n甲闭眼。' }, notes: '全片目标时长90秒', model: 'seedance2.5', production_context: spatialContext, visual_references: [{ id: 'a', alias: '@图片1', kind: 'character', subject: '甲', purpose: '身份', adopt: '身份', exclude: '排版' }] });
    const prompt = await p.videoProgramOutlinePrompt(request, { rootDir: path.resolve('resources/frame') });
    assert.match(prompt, /明确目标为90秒/);
    assert.match(prompt, /已采用/);
    const outline = { overview: '自然事件', visual_bible: '固定光源和角色身份', source_dialogue: request.source_dialogue, assets: [{ index: 1, description: '甲', adopt: '身份', exclude: '排版' }], segments: request.source_units.map((unit: {
            id: string;
        }) => ({ title: '事件', duration_sec: 90 / request.source_units.length, reference_indices: [1], source_unit_ids: [unit.id], brief: '保留剧情' })) };
    assert.equal(p.validateVideoProgramOutline(outline, request).valid, true);
    outline.segments[0].duration_sec += 1;
    assert.equal(p.validateVideoProgramOutline(outline, request).valid, false);
    const local = p.videoProgramSegmentRequest(request, { ...outline, segments: [{ id: 'seg', title: '事件', duration_sec: 15, reference_ids: ['a'], source_unit_ids: request.source_units.filter((u: {
                    text: string;
                }) => u.text === '甲推开门。').map((u: {
                    id: string;
                }) => u.id), dialogue_ids: [], brief: '推门' }] }, 0);
    assert.equal(local.production_context.approved_shots[0].id, 'sh');
    assert.equal(local.production_context.approved_shots[0].location_reference_notes, project.shots[0].locationReferenceNotes);
    assert.match(local.production_context.location_reference_policy, /不是已确认剧情/);
    assert.equal(local.production_context.approved_shots[0].prop_reference_notes, project.shots[0].propReferenceNotes);
    assert.match(local.production_context.prop_reference_policy, /不得提前出场/);
});
test('没有可映射的分场时，镜头建议秒数不阻拦方案', async () => {
    const source = '第一场，甲推开门。第二场，甲停在门口。';
    const project = { script: source, aspectRatio: '16:9', assets: [], frame: { scriptSettings: { targetDurationSec: 10, density: 'balanced', pacing: { stage_weights: [50, 50] } }, selectedBreakdownId: 'b', breakdownCandidates: [{ id: 'b', sourceText: source, settings: { sceneStructure: 'flexible', targetDurationSec: 10, density: 'balanced', pacing: { stage_weights: [50, 50] } }, output: { scenes: [], shots: [] } }] }, shots: [
            { id: 'first', order: 1, scriptSegment: '第一场，甲推开门。', duration: 5, action: '甲推开门', assetIds: ['a'] },
            { id: 'second', order: 2, scriptSegment: '第二场，甲停在门口。', duration: 5, action: '甲停在门口', assetIds: ['a'] },
        ] } as unknown as ProductionProject;
    const d = await load('video-director.mjs'), p = await load('video-program-director.mjs'), context = frameProductionContext(project);
    const request = d.videoDirectorInput({ scope: 'script', source_script: { title: '门口', text: source }, model: 'seedance2.5', production_context: context, visual_references: [{ id: 'a', alias: '@图片1', kind: 'character', subject: '甲', purpose: '身份', adopt: '身份', exclude: '排版' }] });
    assert.equal(context.target_duration_sec, 10);
    const outline = { overview: '甲推门后停在门口', visual_bible: '同一人物和门口光源', source_dialogue: request.source_dialogue, assets: [{ index: 1, description: '甲', adopt: '身份', exclude: '排版' }], segments: request.source_units.map((unit: {
            id: string;
        }, index: number) => ({ title: `第${index + 1}场`, duration_sec: 5, reference_indices: [1], source_unit_ids: [unit.id], approved_shot_indices: [index + 1], brief: index ? '停在门口' : '推门' })) };
    assert.equal(p.validateVideoProgramOutline(outline, request).valid, true);
    outline.segments[0].duration_sec = 6;
    outline.segments[1].duration_sec = 4;
    const adjusted = p.validateVideoProgramOutline(outline, request);
    assert.equal(adjusted.valid, true, JSON.stringify(adjusted.errors));
    assert.deepEqual(adjusted.output.segments.map((part: any) => part.duration_sec), [6, 4]);
});
test('同一来源镜头被拆成多个视频片段时，可按本次明确的总时长重新分配', async () => {
    const source = '甲推开门。甲站住。';
    const project = { script: source, aspectRatio: '16:9', assets: [], frame: { scriptSettings: { targetDurationSec: 20, density: 'balanced', pacing: { stage_weights: [50, 50] } }, selectedBreakdownId: 'b', breakdownCandidates: [{ id: 'b', sourceText: source, settings: { sceneStructure: 'flexible', targetDurationSec: 20, density: 'balanced', pacing: { stage_weights: [50, 50] } }, output: { scenes: [], shots: [] } }] }, shots: [{ id: 'shot', order: 1, scriptSegment: source, duration: 10, action: '推门后站住', assetIds: ['a'] }] } as unknown as ProductionProject;
    const d = await load('video-director.mjs'), p = await load('video-program-director.mjs');
    const request = d.videoDirectorInput({ scope: 'script', source_script: { title: '门口', text: source }, notes: '全片目标时长20秒。', model: 'seedance2.5', production_context: frameProductionContext(project), visual_references: [{ id: 'a', alias: '@图片1', kind: 'character', subject: '甲', purpose: '身份', adopt: '身份', exclude: '排版' }] });
    const outline = { overview: '推门后停住', visual_bible: '同一人物和门口光源', source_dialogue: request.source_dialogue, assets: [{ index: 1, description: '甲', adopt: '身份', exclude: '排版' }], segments: [
            { title: '推门铺垫', duration_sec: 8, reference_indices: [1], source_unit_ids: [request.source_units[0].id], approved_shot_indices: [1], brief: '推开门的动作' },
            { title: '站定反应', duration_sec: 12, reference_indices: [1], source_unit_ids: [request.source_units[1].id], brief: '门开后站稳的反应' },
        ] };
    const report = p.validateVideoProgramOutline(outline, request);
    assert.equal(report.valid, true, JSON.stringify(report.errors));
    assert.deepEqual(report.output.segments.map((segment: any) => segment.approved_shot_indices), [[1], []]);
    assert.deepEqual(report.output.segments[1].context_shot_indices, [1]);
});
function paragraphRequest(d: any) {
    const source = '红虫先爬上奶油。蛾子随后把它推开。米虫最后撞了过来。';
    return d.videoDirectorInput({ scope: 'script', source_script: { title: '虫子', text: source }, model: 'seedance2.5', production_context: { target_duration_sec: 15, approved_shots: ['红虫先爬上奶油。', '蛾子随后把它推开。', '米虫最后撞了过来。'].map((action, i) => ({ id: 'sh' + (i + 1), source_text: source, duration_sec: 5, action })) }, visual_references: [{ id: 'a', alias: '@图片1', kind: 'character', subject: '虫', purpose: '身份', adopt: '身份', exclude: '排版' }] });
}
function paragraphOutline(request: any, indices?: number[][]) {
    return { overview: '三虫先后争抢', visual_bible: '虫眼高度保持台面比例与光源', source_dialogue: request.source_dialogue, assets: [{ index: 1, description: '虫', adopt: '身份', exclude: '排版' }], segments: request.source_units.map((unit: any, i: number) => ({ title: '事件' + i, duration_sec: 5, reference_indices: [1], source_unit_ids: [unit.id], brief: unit.text, ...(indices ? { approved_shot_indices: indices[i] } : {}) })) };
}
test('同一原文段落跨片段时每个已确认镜头只传入一个片段，旧规划与缺漏索引不阻挡结果', async () => {
    const d = await load('video-director.mjs'), p = await load('video-program-director.mjs'), request = paragraphRequest(d);
    for (const indices of [undefined, [[1, 2, 3], [1, 2, 3], [1, 2, 3]], [[3], [2], [1]], [[], [2], []]]) {
        const report = p.validateVideoProgramOutline(paragraphOutline(request, indices), request);
        assert.equal(report.valid, true, JSON.stringify(report.errors));
        assert.deepEqual(report.output.segments.map((part: any) => part.approved_shot_indices), [[1], [2], [3]]);
        assert.ok(report.output.shot_binding_notes.length);
        assert.deepEqual(report.output.segments.map((_: any, i: number) => p.videoProgramSegmentRequest(request, report.output, i).production_context.approved_shots.map((shot: any) => shot.id)), [['sh1'], ['sh2'], ['sh3']]);
        // An interrupted legacy outline has no new field, so direct resume also normalizes.
        const legacy = { ...report.output, segments: report.output.segments.map(({ approved_shot_indices: _, ...part }: any) => part) };
        assert.deepEqual(legacy.segments.map((_: any, i: number) => p.videoProgramSegmentRequest(request, legacy, i).production_context.approved_shots.map((shot: any) => shot.id)), [['sh1'], ['sh2'], ['sh3']]);
    }
});
test('明确且有来源的镜头归属保持不变，来源不匹配的旧镜头保留一次并附诊断', async () => {
    const d = await load('video-director.mjs'), p = await load('video-program-director.mjs'), request = paragraphRequest(d);
    const report = p.validateVideoProgramOutline(paragraphOutline(request, [[1, 2], [], [3]]), request);
    assert.equal(report.valid, true);
    assert.deepEqual(report.output.segments.map((part: any) => part.approved_shot_indices), [[1, 2], [], [3]]);
    assert.equal(report.output.shot_binding_notes, undefined);
    request.production_context.approved_shots[1].source_text = '旧版逐字引用已经不可定位';
    const fallback = p.validateVideoProgramOutline(paragraphOutline(request), request);
    assert.equal(fallback.valid, true);
    assert.deepEqual(fallback.output.segments.flatMap((part: any) => part.approved_shot_indices), [1, 2, 3]);
    assert.match(fallback.output.shot_binding_notes.join('\n'), /未找到.*来源/);
});
test('最终视频方案保存同一套唯一镜头来源，不再按整段引用重复反查', async () => {
    const d = await load('video-director.mjs'), p = await load('video-program-director.mjs'), request = paragraphRequest(d);
    const outline = p.validateVideoProgramOutline(paragraphOutline(request, [[1], [2], [3]]), request).output;
    const segments = outline.segments.map((part: any, i: number) => {
        const result = p.validateVideoProgramSegment({ overview: part.brief, global_settings: '台面上的微小虫体保持同一尺度和光源', camera_system: '虫眼高度的虚拟微距视场', timeline: [{ duration_sec: 5, reference_indices: [1], action: request.production_context.approved_shots[i].action, camera: { lens: '虚拟35mm', aperture: '虫体清楚，后景虚化', position: '虫眼高度', framing: '虫体占画面三分之一', support: '虚拟稳定器', movement: '随虫体小幅移动', focus: '焦点跟随当前虫体', stability: '稳定' }, dialogue_ids: [], audio: '台面接触拟音，无对白', text_policy: '无叠字' }], ending_state: '虫体保持当前落脚位置', restrictions: [], assumptions: [] }, request, outline, i);
        assert.equal(result.valid, true, JSON.stringify(result.errors));
        return result.output;
    });
    const assembled = p.assembleProgram(outline, segments, request);
    assert.equal(assembled.valid, true, JSON.stringify(assembled.errors));
    assert.deepEqual(assembled.output.segments.map((part: any) => part.source_shot_ids), [['sh1'], ['sh2'], ['sh3']]);
});
test('85秒的23镜建议预算可按当前90秒要求重新切镜规划，且权限随逐段请求保留', async () => {
    const d = await load('video-director.mjs'), p = await load('video-program-director.mjs');
    const shots = Array.from({ length: 23 }, (_, i) => ({ id: 'shot' + i, order: i + 1, scriptSegment: `人物沿原路径完成第${i + 1}步动作。`, duration: i < 16 ? 4 : 3, action: `完成第${i + 1}步动作`, prompt: `第${i + 1}步动作`, assetIds: ['a'] }));
    const project = { aspectRatio: '16:9', frame: { scriptSettings: { targetDurationSec: 85, density: 'brisk', pacing: { stage_weights: [20, 20, 20, 20, 20] } }, scriptNotes: '原稿中的连续表演按明确要求保留' }, shots } as unknown as ProductionProject;
    const context = frameProductionContext(project);
    assert.equal(context.suggested_shots_duration_sec, 85);
    assert.equal(context.target_duration_sec, 85);
    assert.ok(context.shot_planning_authority.duration);
    assert.ok(context.shot_planning_authority.cuts);
    assert.ok(context.shot_planning_authority.protected);
    const notes = '全片目标时长90秒；单镜最长3秒，超过2秒的镜头不超过8个。';
    const request = d.videoDirectorInput({ scope: 'script', source_script: { title: '连续事件', text: shots.map(shot => shot.scriptSegment).join('\n') }, notes, model: 'seedance2.5', production_context: context, visual_references: [{ id: 'a', alias: '@图片1', kind: 'character', subject: '人物', purpose: '身份', adopt: '身份', exclude: '排版' }] });
    const chunks = [3, 3, 3, 3, 3, 2, 2, 2, 2];
    let offset = 0;
    const proposal = { overview: '按当前总长规划完整动作', visual_bible: '固定人物身份和空间', source_dialogue: request.source_dialogue, assets: [{ index: 1, description: '人物', adopt: '身份', exclude: '排版' }], segments: chunks.map(size => { const start = offset; offset += size; return { title: '连续动作', duration_sec: 10, reference_indices: [1], source_unit_ids: request.source_units.slice(start, offset).map((unit: any) => unit.id), approved_shot_indices: Array.from({ length: size }, (_, i) => start + i + 1), brief: '按原路径继续动作和反应' }; }) };
    const plan = p.validateVideoProgramOutline(proposal, request);
    assert.equal(plan.valid, true, JSON.stringify(plan.errors));
    assert.equal(plan.output.segments.reduce((sum: number, segment: any) => sum + segment.duration_sec, 0), 90);
    const local = p.videoProgramSegmentRequest(request, plan.output, 0);
    assert.deepEqual(local.production_context.shot_planning_authority, context.shot_planning_authority);
    assert.equal(local.notes, notes);
    const timeline = Array.from({ length: 5 }, (_, i) => ({ duration_sec: 2, reference_indices: [1], action: `连续观察本段原动作的第${i + 1}个可见变化，不增加新事件。`, camera: { lens: '35mm', aperture: '人物清楚，背景虚化', position: '人物眼平', framing: '人物与行进路径', support: '稳定器', movement: '跟随动作', focus: '人物眼睛', stability: '稳定' }, dialogue_ids: [], audio: '原场景环境声', text_policy: '无文字' }));
    const segment = p.validateVideoProgramSegment({ overview: '动作与反应细拆', global_settings: '保持人物与原路径', camera_system: '统一视场', timeline, ending_state: '完成本段既定动作', restrictions: [], assumptions: [] }, request, plan.output, 0);
    assert.equal(segment.valid, true, JSON.stringify(segment.errors));
    assert.equal(segment.output.output.timeline.length, 5);
    assert.ok(segment.output.output.timeline.length > local.production_context.approved_shots.length);
    const guidance = await p.videoProgramOutlinePrompt(request, { rootDir: path.resolve('resources/frame') });
    assert.match(guidance, /明确目标为90秒/);
    // Budget adaptation never mutates the adopted upstream breakdown.
    assert.equal(context.approved_shots.reduce((sum, shot) => sum + shot.duration_sec, 0), 85);
    assert.equal(project.shots.length, 23);
});
test('project scale anchors become deterministic limits without project-specific hardcoding', () => {
    const framework = { methodVersion: 1 as const, version: 2, compiledAt: '', facts: [], openQuestions: [], workingAssumptions: [{ topic: '物理尺度与比例', value: '按项目尺寸表制作', basis: '项目设定', constraint: '同一画面保持连续比例' }], scaleAnchors: [
            { name: '角色甲', quantity: 1, lengthCm: 1.2, widthCm: .45, heightCm: .45, source: 'derived' as const },
            { name: '容器甲', quantity: 1, lengthCm: 15, widthCm: 15, heightCm: 12, source: 'derived' as const },
        ] };
    const guidance = projectScaleGuidance(framework);
    assert.match(guidance, /角色甲 × 1：长度 1.2 cm/);
    assert.match(guidance, /容器甲 × 1：长度 15 cm/);
    assert.match(guidance, /推算数量和尺寸只是连续性设计候选/);
    assert.match(guidance, /原文明示的数量、尺度与结构必须保留/);
    assert.match(guidance, /近景、特写和参考图裁切/);
    assert.doesNotMatch(guidance, /蛋糕|草莓|冰箱|虫/);
    const changed = { ...framework, scaleAnchors: [framework.scaleAnchors[0], { name: '容器甲', quantity: 1, lengthCm: 30, widthCm: 30, heightCm: 24, source: 'derived' as const }] };
    const locked = withProjectScaleLock(`画面提示词\n\n${guidance}\n\n后续声音说明`, changed);
    assert.match(locked, /容器甲 × 1：长度 30 cm/);
    assert.doesNotMatch(locked, /长度 15 cm/);
    assert.match(locked, /后续声音说明/);
    assert.equal((locked.match(/项目物理尺度锁定/g) || []).length, 1);
    const editable = withoutProjectScaleLock(locked);
    assert.doesNotMatch(editable, /尺度锁定|容器甲 × 1|角色甲 × 1/);
    assert.match(editable, /画面提示词/);
    assert.match(editable, /后续声音说明/);
});
test('scale anchors resolve renamed assets through aliases and source keys', () => {
    const framework = { methodVersion: 1 as const, version: 2, compiledAt: '', facts: [], openQuestions: [], workingAssumptions: [{ topic: '物理尺度与比例', value: '按项目尺寸表制作', basis: '项目设定', constraint: '同一画面保持连续比例' }], scaleAnchors: [
            { name: '角色甲', aliases: ['小甲', 'C001'], quantity: 1, lengthCm: 1.2, widthCm: .45, heightCm: .45, source: 'derived' as const },
            { name: '容器甲', quantity: 1, lengthCm: 15, widthCm: 15, heightCm: 12, source: 'derived' as const },
        ] };
    assert.equal(projectScaleAnchorForAsset(framework, { name: '改名后的角色', aliases: ['小甲'] })?.name, '角色甲');
    assert.equal(projectScaleAnchorForAsset(framework, { name: '当前角色', sourceKey: 'frame:character:C001' })?.name, '角色甲');
    assert.equal(projectScaleAnchorForAsset(framework, { name: '另一个角色' }), undefined);
    assert.match(projectScaleGuidance(framework), /角色甲（别名：小甲、C001）/);
});
test('single asset prompts keep only their own scale anchor and replace an inherited project table', () => {
    const framework = { methodVersion: 1 as const, version: 3, compiledAt: '', facts: [], openQuestions: [], workingAssumptions: [{ topic: '物理尺度与比例', value: '按项目尺寸表制作', basis: '项目设定', constraint: '同一画面保持连续比例' }], scaleAnchors: [
            { name: '红色蠕虫', aliases: ['红虫'], quantity: 1, lengthCm: 3, widthCm: .6, heightCm: .6, source: 'derived' as const },
            { name: '灰壳米虫', quantity: 1, lengthCm: 1.2, widthCm: .6, heightCm: .5, source: 'derived' as const },
            { name: '蛋糕盒', quantity: 1, lengthCm: 20, widthCm: 20, heightCm: 12, source: 'derived' as const },
        ] };
    const full = projectScaleGuidance(framework), asset = projectAssetScaleGuidance(framework, ['红色蠕虫', '红虫']);
    assert.match(asset, /当前资产物理尺度锁定/);
    assert.match(asset, /红色蠕虫（别名：红虫）/);
    assert.doesNotMatch(asset, /灰壳米虫|蛋糕盒/);
    const prompt = withProjectAssetScaleLock(`红色蠕虫角色卡提示词\n\n${full}\n\n后续材质说明`, framework, ['红色蠕虫']);
    assert.match(prompt, /红色蠕虫角色卡提示词/);
    assert.match(prompt, /后续材质说明/);
    assert.doesNotMatch(prompt, /灰壳米虫|蛋糕盒/);
    assert.equal((prompt.match(/尺度锁定/g) || []).length, 1);
});
