import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { frameAssetPromptContext } from '../src/main/production/frame/asset-prompt-context';
import { frameProductionContext } from '../src/main/production/frame/production-context';
import type { ProductionAsset, ProductionProject } from '../src/shared/production-types';
function projectWith(asset: ProductionAsset): ProductionProject {
    return { id: 'p', title: '场景', brief: '', styleGoal: '', script: '角色沿原有表面移动并停下。', scriptRevisions: [], assets: [asset],
        shots: [{ id: 's1', order: 1, title: '移动', scriptSegment: '角色沿原有表面移动并停下。', duration: 6, prompt: '角色沿表面移动。', action: '角色沿表面移动。', assetIds: [asset.id], stale: false,
                continuity: '起始 → ' + '保留沿途接触关系。'.repeat(110) + ' → 角色看向场景入口，身体朝向不变。' }],
        timeline: [], references: [], musicVolume: 0, createdAt: '', updatedAt: '' };
}
test('asset context retains late identity details and distinct performance states for the same source and action', () => {
    const asset: ProductionAsset = { id: 'a', name: '原创角色', kind: 'character', description: '表面纹理。'.repeat(1100) + '三对支撑肢，共六条；两对翼，共四片，连接在躯干背侧。', prompt: '当前设计', revisions: [] };
    const project = projectWith(asset), first = project.shots[0];
    project.shots.push({ ...first, id: 's2', order: 2, continuity: '保持原站位；头部先转向入口，再恢复静止。' });
    project.shots.push({ ...first, id: 'duplicate', order: 3 });
    const before = JSON.stringify(project), context = frameAssetPromptContext(project, asset, 'script', []);
    assert.equal(context.asset.description, asset.description);
    assert.equal(context.source.excerpts.length, 2);
    assert.equal(context.source.excerpts[0].continuity, first.continuity);
    assert.equal(context.source.excerpts[1].continuity, project.shots[1].continuity);
    assert.deepEqual(context.references, []);
    assert.equal(context.source.project_brief, '');
    assert.equal(JSON.stringify(project), before);
});
test('text-only asset planning keeps the story but excludes the previous image prompt', () => {
    const asset: ProductionAsset = { id: 'a', name: '灰色米壳虫', kind: 'character', description: '灰色外壳，沿砧板移动。', prompt: '旧参考图里的蓝色外壳', revisions: [] };
    const context = frameAssetPromptContext(projectWith(asset), asset, 'script', [], undefined, undefined, true);
    assert.equal('current_prompt' in context.asset, false);
    assert.equal(context.asset.description, asset.description);
    assert.equal(context.source.source_script, '角色沿原有表面移动并停下。');
});
test('asset prompt context ignores legacy state variants and keeps only the mother image model', () => {
    const base: ProductionAsset = { id: 'plug', name: '下水塞', kind: 'prop', description: '圆形弹跳式下水塞', prompt: '旧提示词', revisions: [] };
    const variant: ProductionAsset = { id: 'plug-open', name: '下水塞 · 开合状态：弹开', kind: 'prop', description: '同一件下水塞', prompt: '', revisions: [], parentAssetId: base.id, library: { role: 'variant', subjectId: base.id, relation: 'variant', traits: { 开合状态: ['弹开'] }, basis: [] } };
    const project = projectWith(base);
    project.assets = [base, variant];
    const baseContext = frameAssetPromptContext(project, base, 'script', []);
    assert.equal('state_variants' in baseContext.asset, false);
    assert.equal('state_policy' in baseContext.asset, false);
    const variantContext = frameAssetPromptContext(project, variant, 'script', []);
    assert.equal('state_traits' in variantContext.asset, false);
    assert.equal('variant_of' in variantContext.asset, false);
    assert.equal('state_policy' in variantContext.asset, false);
});
test('current anatomy, object geometry and metaphor survive local video requests without species defaults', async () => {
    const director = await import(pathToFileURL(path.resolve('resources/frame/video-director.mjs')).href);
    const program = await import(pathToFileURL(path.resolve('resources/frame/video-program-director.mjs')).href);
    for (const description of [
        '一名原创角色，两条支撑肢，直立移动，无翼。',
        '一名原创角色，四条支撑肢，两对翼，共四片，背侧相连。',
        '一名原创角色，以底部滚动结构移动，背面被遮挡，部件总数未确定。',
    ]) {
        const asset: ProductionAsset = { id: 'a', name: '同一个标签', kind: 'character', description, prompt: '身份', revisions: [] };
        const project = projectWith(asset);
        project.script = '木质砧板对角色而言如沙漠般辽阔；木纹延伸出视野。角色沿木纹移动，在板边前停下。';
        const geometry = '一块楔形物体，厚弧形外层承托，三角形切面朝场景入口。';
        project.shots[0].scriptSegment = project.script;
        project.shots[0].continuity = geometry + '角色位于切面前方的木纹沟旁；面向板边，视线转向入口，支点保持原处。';
        const request = director.videoDirectorInput({ scope: 'script', model: 'seedance2.5', source_script: { title: project.title, text: project.script },
            production_context: frameProductionContext(project), visual_references: [director.projectVideoReference(asset, '', 0)] });
        const outline = { visual_bible: '沿用当前实体与观看关系', assets: [{ index: 1, description: '候选概述', adopt: '身份', exclude: '排版' }],
            segments: [{ id: 'S01', title: '移动', duration_sec: 6, reference_ids: ['a'], source_unit_ids: request.source_units.map((unit: {
                        id: string;
                    }) => unit.id), dialogue_ids: [], approved_shot_indices: [1], brief: '移动并停下' }] };
        const local = program.videoProgramSegmentRequest(request, outline, 0);
        assert.equal(local.visual_references[0].adopt, request.visual_references[0].adopt);
        assert.ok(local.visual_references[0].adopt.includes(description.replace(/[。；;\n]+$/u, '')));
        assert.equal(local.production_context.approved_shots[0].continuity, project.shots[0].continuity);
        assert.equal(local.source_script.text.replace(/\s+/gu, ''), project.script.replace(/\s+/gu, ''));
        const output = { duration_sec: 6, mode: 'image2video', overview: '角色沿原路径移动，在板边前停下。', global_settings: description + geometry,
            camera_system: '贴近角色视线，木纹延伸出画框，板边在远处。', reference_bindings: local.visual_references.map(({ id, alias, subject, purpose, adopt, exclude }: Record<string, string>) => ({ id, alias, subject, purpose, adopt, exclude })),
            timeline: [{ start_sec: 0, end_sec: 6, reference_aliases: ['@图片1'], action: '角色先停在木纹沟旁，注意转向板边；支点逐渐向前移动，接近板边时减速停稳，头部朝入口略转后保持。',
                    camera: { position: '角色侧前方，贴近支撑面', framing: '主体与板边同时可辨', movement: '随角色移动，在停稳处停止', focus: '角色与接触面' }, dialogue: [], audio: '音效：接触面轻响；配乐：舒缓低音，停稳时渐弱', text_policy: '无叠字' }],
            ending_state: project.shots[0].continuity, restrictions: [], assumptions: [] };
        const report = director.validateVideoDirectorOutput(output, local);
        assert.equal(report.valid, true, JSON.stringify(report.errors));
        assert.ok(report.output.prompt.includes(description));
        assert.ok(report.output.prompt.includes(geometry));
        assert.ok(report.output.prompt.includes(output.timeline[0].action));
        assert.equal(report.output.ending_state, output.ending_state);
        assert.ok(!report.output.prompt.includes(output.ending_state));
    }
});
test('visual audit requires quantity and space evidence instead of anatomy guesses', async () => {
    const director = await import(pathToFileURL(path.resolve('resources/frame/video-director.mjs')).href);
    const program = await import(pathToFileURL(path.resolve('resources/frame/video-program-director.mjs')).href);
    const asset: ProductionAsset = { id: 'a', name: '原创角色', kind: 'character', description: '角色有两对翼，共四片，接在背侧。', prompt: '身份', revisions: [] };
    const project = projectWith(asset);
    project.shots[0].scriptSegment = project.script;
    const request = director.videoDirectorInput({ scope: 'script', model: 'seedance2.5', source_script: { title: project.title, text: project.script }, production_context: frameProductionContext(project), visual_references: [director.projectVideoReference(asset, '保持支撑面', 0)] });
    const outline = { visual_bible: '保持角色实体和支撑面', assets: [{ index: 1, description: '角色', adopt: '身份', exclude: '排版' }], segments: [{ id: 'S01', title: '移动', duration_sec: 4, reference_ids: ['a'], source_unit_ids: request.source_units.map((unit: {
                    id: string;
                }) => unit.id), dialogue_ids: [], approved_shot_indices: [1], brief: '移动并停下' }] };
    const local = program.videoProgramSegmentRequest(request, outline, 0);
    const output = { duration_sec: 4, mode: 'image2video', overview: '角色沿表面移动后停下。', global_settings: '角色有两对翼，共四片，接在背侧。', camera_system: '侧前方观看支撑关系。', reference_bindings: local.visual_references.map(({ id, alias, subject, purpose, adopt, exclude }: Record<string, string>) => ({ id, alias, subject, purpose, adopt, exclude })),
        timeline: [{ duration_sec: 4, reference_indices: [1], action: '角色沿原有表面移动，两对翼仍接在背侧，随后停下。', timing_basis: { reason: '移动、支撑变化和停稳共四秒', beats: [{ kind: 'action', detail: '移动后停下' }] }, camera: { position: '侧前方', framing: '角色和支撑面同框', movement: '随角色移动', focus: '足部与背侧翼连接' }, dialogue_ids: [], audio: '音效：表面摩擦；配乐：无。', text_policy: '无文字' }], ending_state: '角色停在原支撑面。', restrictions: [], assumptions: [], source_review: [{ aspect: 'event', source_quote: '角色沿原有表面移动并停下。', occurrence: 0, status: 'addressed', detail: '动作和停稳均落实', evidence: [{ field: 'timeline[0].action', quote: '角色沿原有表面移动' }] }],
        visual_audit: [{ aspect: 'quantity', source_quote: '两对翼，', occurrence: 0, status: 'addressed', detail: '保留成对关系与总数', evidence: [{ field: 'global_settings', quote: '两对翼，共四片' }] }, { aspect: 'space', source_quote: '保持支撑面', occurrence: 0, status: 'uncertain', detail: '支撑面仍待人工核对', evidence: [] }] };
    const review = program.validateVideoProgramSegment(output, request, outline, 0);
    assert.equal(review.valid, true, JSON.stringify(review.errors));
    assert.equal(review.output.text_review.visualEvidence.checks.find((item: any) => item.aspect === 'quantity').status, 'addressed');
    assert(review.warnings.some((warning: string) => warning.includes('支撑面仍待人工核对')));
});
