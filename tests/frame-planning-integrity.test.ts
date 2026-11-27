import { frameProgramInputSignature,frameSegmentBlockers } from '../src/main/production/frame/state';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import { frameHash, newFrameState } from '../src/main/production/frame/state';
import { resumeFrameProgram, startFrameProgram, framePromptTask, frameOutlineStoryReferenceIds } from '../src/main/production/frame/prompts';
import { setFrameRoute } from '../src/main/production/frame/previs';
import { projectSkillBinding } from '../src/main/production/skill-context';
import { promptHash } from '../src/main/production/prompt-compilation';
import {selectFrameReferences} from '../src/main/production/frame/video-reference-selection';
import {validateFrameReferenceBindings} from '../src/main/production/frame/reference-bindings';
import {frameScriptReferenceAssetId} from '../src/shared/frame-references';
const rootDir = path.resolve('resources/frame');
const director = () => import(pathToFileURL(path.join(rootDir, 'video-director.mjs')).href);
const planner = () => import(pathToFileURL(path.join(rootDir, 'video-program-director.mjs')).href);
const reference = { id: 'a', alias: '@图片1', kind: 'character', subject: '女孩', purpose: '身份参考', adopt: '保留身份', exclude: '不采用排版' };
const source = '女孩推开门，跨过门槛，回身关门。';
const fragments = ['女孩推开门，', '跨过门槛，', '回身关门。'];
function proposal(_request: any, texts = fragments) { return { overview: '按原稿动作顺序安排自然切点。', visual_bible: '同一女孩与门口，身份和光线稳定。', source_dialogue: _request.source_dialogue || [], assets: [{ index: 1, description: '女孩', adopt: '保留身份', exclude: '不采用排版' }], segments: texts.map((text, index) => ({ title: `门口事件${index + 1}`, duration_sec: 15, reference_indices: [1], source_unit_ids: ['U0001'], source_ranges: [{ unit_id: 'U0001', text, occurrence: 0 }], brief: text, start_state: '女孩在门口站稳。', end_state: '旧候选中的结束姿势。' })) }; }
function detailed(request: any) {
    const clauses = Array.from(request.shot.description.matchAll(/[^。！？!?；;，,\n]+[。！？!?；;，,]?/gu)).map((match: any) => match[0].trim()).filter(Boolean);
    return { overview: '女孩在门口完成原稿动作。', global_settings: '同一女孩和门口，光线与身份保持一致。', camera_system: '自然观看位置，保持视线连续。', timeline: [{ duration_sec: request.duration, reference_indices: [1], action: request.shot.description, timing_basis: { reason: '按本镜完整动作与反应分配时间', beats: [{ kind: 'action', detail: '完成本段原文动作' }] }, camera: { position: '门口侧面', framing: '人物中景', movement: '固定观看动作落点', focus: '女孩与门' }, dialogue_ids: (request.source_dialogue || []).map((line: any) => line.id), audio: '音效：门轴和脚步声；配乐：无。', text_policy: '无字幕，无叠字' }], source_review: clauses.map((source_quote: string, index: number) => ({ aspect: index === clauses.length - 1 ? 'ending' : 'action', source_quote, occurrence: 0, status: 'addressed', detail: '逐字落实在时间轴动作', evidence: [{ field: 'timeline[0].action', quote: source_quote }] })), visual_audit: [], ending_state: `${request.shot.title}完成后的实际文字状态。`, restrictions: [], assumptions: [] };
}
async function request(text = source) { const d = await director(); return d.videoDirectorInput({ scope: 'script', source_script: { title: '门口', text }, model: 'seedance2.0_vip', notes: '全片时长：45秒', visual_references: [reference] }); }
test('outline references include only the adopted character used by the source shot', () => {
    const revision = (id: string) => ({ id, number: 1, imagePath: id + '.png', prompt: '', changeRequest: '', createdAt: '' });
    const shot = { id: 'shot', order: 1, title: '垃圾桶', scriptSegment: '下水塞弹开后，两虫被丢进垃圾桶。', duration: 10, prompt: '', action: '进入垃圾桶', assetIds: [], stale: false, sourceBreakdownShotId: 'BS1' };
    const project = {
        id: 'p', title: '测试', script: shot.scriptSegment, scriptRevisions: [], references: [], timeline: [], musicVolume: 0, createdAt: '', updatedAt: '',
        assets: [
            { id: 'hero', kind: 'character', name: '女孩', description: '', prompt: '', adoptedRevisionId: 'hero-r1', revisions: [revision('hero-r1')] },
            { id: 'trash', kind: 'prop', name: '垃圾桶内部', description: '', prompt: '', adoptedRevisionId: 'trash-r1', revisions: [revision('trash-r1')] },
            { id: 'drain', kind: 'prop', name: '下水塞', description: '', prompt: '', adoptedRevisionId: 'drain-r1', revisions: [revision('drain-r1')] },
            { id: 'drain-open', kind: 'prop', parentAssetId: 'drain', name: '下水塞 · 开合状态：弹开', description: '', prompt: '', adoptedRevisionId: 'drain-r2', revisions: [revision('drain-r2')], library: { role: 'variant', subjectId: 'drain', traits: { 开合状态: ['弹开'] } } },
        ],
        shots: [shot],
        frame: {
            ...newFrameState(), selectedStoryId: 'story', selectedBreakdownId: 'breakdown',
            storyVersions: [{ id: 'story', scriptText: shot.scriptSegment, shots: [shot], breakdownCandidateId: 'breakdown', breakdown: {
                        characters: [{ id: 'C1', name: '女孩', description: '', source_ids: ['U1'] }], locations: [{ id: 'L1', name: '垃圾桶内部', description: '', source_ids: ['U1'] }], props: [{ id: 'P1', name: '垃圾桶', description: '', source_ids: ['U1'] }, { id: 'P2', name: '下水塞', description: '', source_ids: ['U1'] }],
                        scenes: [{ id: 'SC1', heading: '垃圾桶', location_id: 'L1', character_ids: ['C1'], prop_ids: ['P1', 'P2'], source_ids: ['U1'] }],
                        shots: [{ id: 'BS1', scene_id: 'SC1', source_ids: ['U1'], character_ids: ['C1'], prop_ids: ['P1', 'P2'] }],
                    } }],
        },
        assetLibrary: { schemaVersion: 1, requirements: [
                { id: 'need-hero', kind: 'character', name: '女孩', traits: {}, status: 'resolved', evidence: { projectId: 'p', storyId: 'story', sourceIds: ['C1', 'U1'], quote: shot.scriptSegment, rationale: '' }, candidateSubjectIds: ['hero'] },
                { id: 'need-trash', kind: 'prop', name: '垃圾桶', traits: {}, status: 'resolved', evidence: { projectId: 'p', storyId: 'story', sourceIds: ['P1'], quote: shot.scriptSegment, rationale: '' }, candidateSubjectIds: ['trash'] },
                { id: 'need-drain', kind: 'prop', name: '下水塞', traits: {}, status: 'resolved', evidence: { projectId: 'p', storyId: 'story', sourceIds: ['P2'], quote: shot.scriptSegment, rationale: '' }, candidateSubjectIds: ['drain'] },
            ], matches: [
                { id: 'match-hero', requirementId: 'need-hero', subjectId: 'hero', revisionId: 'hero-r1', source: 'human', confirmedAt: '', createdAt: '', rationale: '' },
                { id: 'match-trash', requirementId: 'need-trash', subjectId: 'trash', revisionId: 'trash-r1', source: 'human', confirmedAt: '', createdAt: '', rationale: '' },
                { id: 'match-drain', requirementId: 'need-drain', subjectId: 'drain', variantId: 'drain-open', revisionId: 'drain-r2', source: 'human', confirmedAt: '', createdAt: '', rationale: '' },
            ], operations: [] },
    } as unknown as ProductionProject;
    assert.deepEqual(frameOutlineStoryReferenceIds(project, ['shot']), ['hero']);
});
test('long action sentence is split by exact source ranges without repeating whole units or altering original text', async () => {
    const p = await planner(), r = await request(), before = JSON.stringify(r), outline = p.validateVideoProgramOutline(proposal(r), r);
    assert.equal(outline.valid, true, JSON.stringify(outline.errors));
    const completed = outline.output.segments.map((_: unknown, index: number) => {
        const local = p.videoProgramSegmentRequest(r, outline.output, index), part = p.validateVideoProgramSegment(detailed(local), r, outline.output, index);
        assert.equal(local.shot.description, fragments[index]);
        assert.equal(local.source_script.text, source);
        assert.equal(part.valid, true, JSON.stringify(part.errors));
        return part.output;
    });
    const assembled = p.assembleProgram(outline.output, completed, r);
    assert.equal(assembled.valid, true, JSON.stringify(assembled.errors));
    assert.equal(JSON.stringify(r), before);
    assert.equal(assembled.output.total_duration_sec, 45);
    assert.deepEqual(outline.output.segments.flatMap((part: any) => part.source_ranges).map((range: any) => r.source_units[0].text.slice(range.start, range.end)), fragments);
});
test('long original dialogue spans tasks with exact speaker and original contiguous speech coverage', async () => {
    const p = await planner(), text = '女孩说：“请先推开门，然后跨过门槛，最后回身关门。”', r = await request(text);
    const texts = ['女孩说：“请先推开门，', '然后跨过门槛，', '最后回身关门。”'];
    const plan = p.validateVideoProgramOutline(proposal(r, texts), r);
    assert.equal(plan.valid, true, JSON.stringify(plan.errors));
    assert.equal(plan.output.source_dialogue.map((line: any) => line.text).join(''), r.source_dialogue[0].text);
    assert(plan.output.source_dialogue.every((line: any) => line.speaker === '女孩'));
    const completed = plan.output.segments.map((_: unknown, index: number) => { const local = p.videoProgramSegmentRequest(r, plan.output, index); const result = p.validateVideoProgramSegment(detailed(local), r, plan.output, index); assert(result.valid, JSON.stringify(result.errors)); return result.output; });
    assert.equal(p.assembleProgram(plan.output, completed, r).valid, true);
    const incomplete = structuredClone(completed);
    incomplete[1].dialogue_ids = [];
    incomplete[1].output.timeline[0].dialogue = [];
    assert.equal(p.assembleProgram(plan.output, incomplete, r).valid, false);
});
test('Codex dialogue catalog is authoritative while code checks only exact source structure', async () => {
    const p = await planner(), d = await director(), text = '砧板上方突然传来咕噜噜的巨响：那杯汽水被打翻了。\n画面定格，花字浮现：“刚躲过蜘蛛，又遇上汽水海啸 😂”';
    const r = d.videoDirectorInput({ scope: 'script', source_script: { title: '汽水海啸', text }, model: 'seedance2.0_vip', visual_references: [reference] });
    assert(r.source_dialogue.length > 0, 'The legacy parser still exposes its old ambiguity for this regression fixture');
    const raw = { overview: '汽水打翻并出现花字。', visual_bible: '同一砧板和两虫，光线稳定。', source_dialogue: [], assets: [{ index: 1, description: '女孩', adopt: '保留身份', exclude: '不采用排版' }], segments: r.source_units.map((unit: any, index: number) => ({ title: `事件${index + 1}`, duration_sec: 15, reference_indices: [1], source_unit_ids: [unit.id], brief: unit.text })) };
    const plan = p.validateVideoProgramOutline(raw, r);
    assert.equal(plan.valid, true, JSON.stringify(plan.errors));
    assert.deepEqual(plan.output.source_dialogue, []);
    assert(plan.output.segments.every((segment: any) => segment.dialogue_ids.length === 0));
    const invalid: any = structuredClone(raw);
    invalid.source_dialogue = [{ id: 'D0001', unit_id: r.source_units[0].id, speaker: '原剧本', text: '清单里不存在的对白', occurrence: 0 }];
    assert.equal(p.validateVideoProgramOutline(invalid, r).valid, false);
});
test('complete manuscript context does not enforce a later segment screen-text requirement on the current segment', async () => {
    const p = await planner(), r = await request('女孩推开门。女孩跨过门槛。屏幕文字：“结束”。'), raw = proposal(r) as any;
    assert.equal(r.source_units.length, 3);
    raw.segments = raw.segments.map((segment: any, index: number) => { const next = { ...segment, source_unit_ids: [r.source_units[index].id] }; delete next.source_ranges; return next; });
    const plan = p.validateVideoProgramOutline(raw, r);
    assert.equal(plan.valid, true, JSON.stringify(plan.errors));
    const local = p.videoProgramSegmentRequest(r, plan.output, 0);
    assert.equal(local.source_script.text, r.source_script.text);
    assert.equal(p.validateVideoProgramSegment(detailed(local), r, plan.output, 0).valid, true);
    const last = p.videoProgramSegmentRequest(r, plan.output, 2);
    assert.equal(p.validateVideoProgramSegment(detailed(last), r, plan.output, 2).valid, false);
});
test('malformed optional shot plan is excluded with a repair diagnostic instead of poisoning later requests', async () => {
    const p = await planner(), r = await request(), raw = proposal(r);
    (raw.segments[0] as any).shot_plan = [null, { duration_sec: -1, event: '错误' }];
    const report = p.validateVideoProgramOutline(raw, r);
    assert.equal(report.valid, true, JSON.stringify(report.errors));
    assert.equal(report.output.segments[0].shot_plan, undefined);
    assert(report.warnings.some((warning: string) => warning.includes('shot_plan')));
    assert.deepEqual(p.videoProgramSegmentRequest(r, report.output, 0).shot_plan, []);
    const wrongSum = proposal(r);
    (wrongSum.segments[0] as any).shot_plan = [{ duration_sec: 4, event: '女孩推门', view: '侧面', movement: '固定' }];
    assert.equal(p.validateVideoProgramOutline(wrongSum, r).output.segments[0].shot_plan, undefined);
    const legacy = p.normalizeVideoProgramPlan({ ...report.output, segments: [{ ...report.output.segments[0], shot_plan: [null] }] });
    assert.equal(legacy.segments[0].shot_plan, undefined);
    assert.deepEqual(legacy.rejected_shot_plans.at(-1), { segment_index: 0, shot_plan: [null] });
});
test('duration metadata is read after long opening metadata without assuming a five-line header', async () => {
    const p = await planner(), d = await director();
    for (const text of ['标题：门口\n类型：生活\n画幅：横向\n地点：门口\n光线：日光\n风格：自然\n时长：45秒\n' + source, '标题：' + '门口'.repeat(180) + '｜时长：45秒\n' + source]) {
        const r = d.videoDirectorInput({ scope: 'script', source_script: { title: '门口', text }, model: 'seedance2.0_vip', visual_references: [reference] });
        const prompt = await p.videoProgramOutlinePrompt(r, { rootDir });
        assert.match(prompt, /全片明确目标为45秒/);
    }
    const r = d.videoDirectorInput({ scope: 'script', source_script: { title: '门口', text: '女孩推开门。\n时长：15秒' }, model: 'seedance2.0_vip', visual_references: [reference] });
    assert.doesNotMatch(await p.videoProgramOutlinePrompt(r, { rootDir }), /全片明确目标为15秒/);
});
test('planning and detailed prompts preserve complete applicable rule documents exactly once', async (t) => {
    const p = await planner(), d = await director(), root = await fs.mkdtemp(path.join(os.tmpdir(), 'planning-complete-rules-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.cp(rootDir, root, { recursive: true });
    const r = await request();
    r.production_context = { target_duration_sec: 45, approved_shots: [], scale_anchors: [{ name: '女孩', heightCm: 5 }] };
    const files = ['vendor/seedance-25-director/SKILL.md', 'vendor/seedance-25-director/references/compact-prompt-structure.md'];
    for (const [index, file] of files.entries())
        await fs.appendFile(path.join(root, file), '\n' + `complete-rule-${index}-` + '完整正文 '.repeat(500));
    const planning = await p.videoProgramOutlinePrompt(r, { rootDir: root }), plan = p.validateVideoProgramOutline(proposal(r), r).output, segment = await p.videoProgramSegmentPrompt(r, plan, 0, { rootDir: root });
    for (const file of files) {
        const content = await fs.readFile(path.join(root, file), 'utf8');
        for (const prompt of [planning, segment])
            assert.equal(prompt.split(content).length - 1, 1, file);
    }
    const direct = await d.videoDirectorSystemPrompt(p.videoProgramSegmentRequest(r, plan, 0), { rootDir: root }), examples = await fs.readFile(path.join(root, files[1]), 'utf8');
    assert.equal(direct.split(examples).length - 1, 1);
    for (const prompt of [planning, segment, direct]) assert.doesNotMatch(prompt, /--- seedance-25-director\/references\/(?:official-manual-writing|cinematography|scale-control)\.md ---/);
});
test('shared approved shot context survives across source ranges without authorizing full replay', async () => {
    const p = await planner(), d = await director(), r = d.videoDirectorInput({ scope: 'script', source_script: { title: '门口', text: source }, model: 'seedance2.0_vip', notes: '全片时长：45秒', visual_references: [reference], production_context: { target_duration_sec: 45, approved_shots: [{ id: 'upstream', source_text: source, duration_sec: 45, continuity: '保持门框位置，动作后回身。', action: source }] } });
    const report = p.validateVideoProgramOutline(proposal(r), r);
    assert(report.valid);
    for (let index = 0; index < 3; index++) {
        const local = p.videoProgramSegmentRequest(r, report.output, index), context = local.production_context;
        assert.equal(context.approved_shots.length + context.source_context_shots.length, 1);
        for (const shot of [...context.approved_shots, ...context.source_context_shots]) {
            assert.equal(shot.source_text, fragments[index]);
            assert.equal(shot.action, fragments[index]);
            assert.equal(shot.upstream_source_text, source);
        }
        if (context.source_context_shots.length) {
            assert.equal(context.source_context_shots[0].authority, 'context_only_do_not_replay');
            assert.equal(context.source_context_shots[0].owned_source_text, fragments[index]);
        }
    }
});
test('invalid occurrence and split surrogate ranges fall back to whole original units', async () => {
    const p = await planner(), r = await request('女孩停步，女孩停步，女孩😀回身。'), raw = proposal(r, ['女孩停步，', '女孩停步，', '女孩😀回身。']);
    raw.segments[1].source_ranges[0].occurrence = 1;
    const accepted = p.validateVideoProgramOutline(raw, r);
    assert.equal(accepted.valid, true);
    assert.equal(accepted.output.segments[1].source_ranges[0].start, '女孩停步，'.length);
    raw.segments[1].source_ranges[0].occurrence = 2;
    const repairedOccurrence = p.validateVideoProgramOutline(raw, r);
    assert.equal(repairedOccurrence.valid, true);
    const whole = [{unit_id:r.source_units[0].id,start:0,end:r.source_units[0].text.length}];
    assert.deepEqual(repairedOccurrence.output.segments[1].source_ranges,whole);
    const partial = proposal(r, ['女孩停步，', '女孩停步，', '女孩😀回身。']) as any;
    partial.segments[1].source_ranges[0].occurrence = 1;
    const start = r.source_units[0].text.indexOf('😀');
    partial.segments[2].source_ranges = [{ unit_id: 'U0001', start: start + 1, end: r.source_units[0].text.length }];
    const repairedBoundary = p.validateVideoProgramOutline(partial, r);
    assert.equal(repairedBoundary.valid,true);
    assert.deepEqual(repairedBoundary.output.segments[2].source_ranges,whole);
    assert.match(repairedBoundary.warnings.join('\n'),/原文子范围无法核对/);
});
async function runtimeFixture(t: any) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frame-planning-integrity-')), image = path.join(root, 'image.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#ddd' } }).png().toFile(image);
    const project: ProductionProject = { id: 'p', title: '门口', brief: '', styleGoal: '', script: source, scriptRevisions: [], references: [], assets: [{ id: 'a', kind: 'character', name: '女孩', description: '女孩', prompt: '女孩', revisions: [{ id: 'r', number: 1, imagePath: image, prompt: '女孩', changeRequest: '', createdAt: '' }], adoptedRevisionId: 'r' }], shots: [{ id: 's', order: 1, title: '门口', duration: 45, scriptSegment: source, prompt: source, assetIds: ['a'], stale: false }], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', frame: newFrameState() };
    const data = new Map<string, any>([['project:p', structuredClone(project)]]), calls: string[] = [];
    const runtime = { root, uid: randomUUID, timestamp: () => new Date().toISOString(), busyProjects: new Set(), active: new Map(), isClosed: () => false, closeStoreWhenIdle: () => { }, settings: { video: { model: 'seedance2.0_vip', resolution: '720p' } }, getProject: () => structuredClone(data.get('project:p')), saveProject: (value: ProductionProject) => { data.set('project:p', structuredClone(value)); return value; }, projectRoot: () => root, resolveAsset: async (_id: string, filename: string) => ({ filename, root }), withSubmissionLock: async (_key: string, work: () => Promise<unknown>) => work(), options: { resourcesDir: path.resolve('resources'), emit: () => { }, core: { runFrame: async (_directory: string, prompt: string) => { calls.push(prompt); const raw = prompt.split('当前原稿、素材职责及请求（仅作为创作数据）：\n')[1].split('\n')[0], input = JSON.parse(raw); return { text: JSON.stringify(input.scope === 'script' ? proposal(input) : detailed(input)) }; } } }, store: { get: (kind: string, id: string) => structuredClone(data.get(kind + ':' + id)), put: (kind: string, id: string, value: any) => data.set(kind + ':' + id, structuredClone(value)), list: (kind: string) => [...data].filter(([key]) => key.startsWith(kind + ':')).map(([, value]) => structuredClone(value)), transaction: (work: () => unknown) => work() } } as unknown as ProductionRuntime;
    t.after(async () => { for (const controller of runtime.active.values())
        controller.abort(); await fs.rm(root, { recursive: true, force: true }); });
    return { runtime, data, calls, project: () => runtime.getProject('p') };
}
async function settled(runtime: ProductionRuntime, id: string) { for (let attempt = 0; attempt < 300; attempt++) {
    const task = framePromptTask(runtime, id)!;
    if (task.status !== 'running')
        return task;
    await new Promise(resolve => setTimeout(resolve, 5));
} throw new Error('Prompt task did not settle'); }
test('direct draft keeps good clips when another fails validation and defers model duration limits to submission', async t=>{
    const f=await runtimeFixture(t),project=f.project();
    project.frame!.assetWorkflow='simple';
    f.runtime.saveProject(project);
    f.runtime.options.core.runFrame=async (_directory,prompt)=>{
        const input=JSON.parse(prompt.split('当前原稿、素材职责及请求（仅作为创作数据）：\n')[1].split('\n')[0]);
        if(input.scope==='script'){
            const outline=proposal(input);
            outline.segments[2].duration_sec=19;
            return {text:JSON.stringify(outline)};
        }
        const result=detailed(input);
        if(input.shot.title.endsWith('2'))result.timeline[0].reference_indices=[8];
        if(input.shot.title.endsWith('1')){
            const first=result.timeline[0];
            result.timeline=[{...first,duration_sec:7,reference_indices:[]},{...first,duration_sec:8}];
        }
        return {text:JSON.stringify(result)};
    };
    const task=await startFrameProgram(f.runtime,{projectId:project.id,referenceAssetIds:['a'],schemeSettings:{route:'direct',continuity:'independent'}});
    const done=await settled(f.runtime,task.id);
    assert.equal(done.status,'completed',done.error);
    assert.equal(done.completedSegments,2);
    const saved=f.project(),program=saved.frame!.programs.at(-1)!;
    const [first,failed,tooLong]=program.segments;
    assert.equal(first.promptDocument?.shots.length,2);
    assert.deepEqual(frameSegmentBlockers(saved,program,first,'seedance2.0_vip'),[]);
    assert.equal(failed.prompt,'');
    assert.match(failed.preparationIssue?.message||'',/图片编号|附图/);
    assert.ok(frameSegmentBlockers(saved,program,failed,'seedance2.0_vip').some(issue=>issue.code==='prompt-review'));
    assert.equal(tooLong.duration,19);
    assert.ok(tooLong.prompt.trim());
    assert.ok(frameSegmentBlockers(saved,program,tooLong,'seedance2.0_vip').some(issue=>issue.code==='duration'));
});
test('historical recovery reuses a later independent segment after a changed middle cut',async t=>{
    const f=await runtimeFixture(t),project=f.project();
    project.frame!.assetWorkflow='simple';
    f.runtime.saveProject(project);
    const started=await startFrameProgram(f.runtime,{projectId:project.id,referenceAssetIds:['a'],schemeSettings:{route:'direct',continuity:'independent'}});
    const first=await settled(f.runtime,started.id);
    assert.equal(first.status,'completed',first.error);
    const interrupted=f.data.get('frame-prompt-task:'+started.id);
    interrupted.id='older-independent';interrupted.status='interrupted';
    interrupted.outline.segments[1].start_state='已变更的旧段落起始状态。';
    f.runtime.store.put('frame-prompt-task',interrupted.id,interrupted);
    f.calls.length=0;
    const resumed=await resumeFrameProgram(f.runtime,{projectId:project.id,id:interrupted.id,acceptHistorical:true});
    const done=await settled(f.runtime,resumed.id);
    assert.equal(done.status,'completed',done.error);
    assert.equal(done.reusedHistoricalSegments,2);
    assert.deepEqual(f.calls.flatMap(prompt=>prompt.match(/只写第\d+段。/u)?.[0]||[]),['只写第2段。']);
});
test('a simple direct project can write prompts when the saved role picture cannot be read', async t=>{
    const f=await runtimeFixture(t),project=f.project();
    project.frame!.assetWorkflow='simple';
    project.assets[0].revisions[0].imagePath=path.join(f.runtime.projectRoot(project.id),'missing.png');
    f.runtime.saveProject(project);
    f.runtime.options.core.runFrame=async (_directory,prompt,_inputSchema,options)=>{
        const input=JSON.parse(prompt.split('当前原稿、素材职责及请求（仅作为创作数据）：\n')[1].split('\n')[0]);
        assert.deepEqual(options?.images,[]);
        if(input.scope==='script'){
            const outline=proposal(input);outline.assets=[];
            for(const segment of outline.segments)segment.reference_indices=[];
            return {text:JSON.stringify(outline)};
        }
        const segment=detailed(input);segment.timeline[0].reference_indices=[];
        return {text:JSON.stringify(segment)};
    };
    const task=await startFrameProgram(f.runtime,{projectId:project.id,referenceAssetIds:['a']});
    const done=await settled(f.runtime,task.id);
    assert.equal(done.status,'completed',done.error);
    const program=f.project().frame!.programs.at(-1)!;
    assert.equal(program.segments.length,3);
    assert.ok(program.segments.every(segment=>segment.prompt&&!segment.referenceAssetIds.length));
    assert.match(program.qualityWarnings!.join('\n'),/角色「女孩」选用的图片文件不可读取/);
});
test('scheme uses pinned scene and prop uploads only in their segment and retains a draft for ambiguous images', async t=>{
    const f=await runtimeFixture(t),project=f.project();
    const beats=['厨房里，钥匙放在木桌上。','走廊尽头的灯亮了。'];
    project.assets=[];
    project.script=beats.join('\n');
    project.shots=beats.map((text,index)=>({...project.shots[0],id:'local-'+index,sourceBreakdownShotId:'original-'+index,order:index,duration:15,scriptSegment:text,action:text,scene:index?'走廊':'厨房',assetIds:[]}));
    project.frame!.selectedBreakdownId='adopted';
    project.frame!.breakdownCandidates=[{
        id:'adopted',sourceText:project.script,settings:{targetDurationSec:30,density:'balanced',pacing:{stage_weights:[100]}},
        output:{characters:[],locations:[{id:'kitchen',name:'厨房'},{id:'hall',name:'走廊'}],props:[{id:'key',name:'钥匙'}],
            scenes:beats.map((text,index)=>({id:'scene-'+index,heading:project.shots[index].scene,action:text,source_ids:['U000'+(index+1)]})),
            shots:beats.map((text,index)=>({id:'original-'+index,scene_id:'scene-'+index,location_id:index?'hall':'kitchen',prop_ids:index?[]:['key'],visual:text,source_ids:['U000'+(index+1)]})),
        },
    } as any];
    const refs=[{id:'kitchen',type:'scene',name:'厨房'},{id:'key',type:'prop',name:'钥匙'},{id:'hall-a',type:'scene',name:'走廊'},{id:'hall-b',type:'scene',name:'走廊'}] as const;
    project.frame!.creativeReferences=await Promise.all(refs.map(async (ref,index)=>{
        const imagePath=path.join(f.runtime.projectRoot(project.id),ref.id+'.png');
        await sharp({create:{width:8,height:8,channels:3,background:{r:index*40+50,g:90,b:140}}}).png().toFile(imagePath);
        return {...ref,imagePath,scope:'project' as const,note:'用于'+ref.name,contentHash:promptHash(await fs.readFile(imagePath))};
    }));
    f.runtime.saveProject(project);
    const calls:string[][]=[];
    const offered=[frameScriptReferenceAssetId(project.id,'kitchen'),frameScriptReferenceAssetId(project.id,'key')];
    f.runtime.options.core.runFrame=async (_directory,prompt)=>{
        const input=JSON.parse(prompt.split('当前原稿、素材职责及请求（仅作为创作数据）：\n')[1].split('\n')[0]);
        if(input.scope==='script')return {text:JSON.stringify({overview:'两场依次发生。',visual_bible:'分开保留两处空间。',source_dialogue:[],
            assets:input.visual_references.map((ref:any,index:number)=>({index:index+1,description:ref.subject})),
            segments:beats.map((text,index)=>({title:index?'走廊':'厨房',duration_sec:15,brief:text,reference_indices:index?[1]:[],source_unit_ids:[input.source_units[index].id],approved_shot_indices:[index+1]})),
        })};
        calls.push(input.visual_references.map((ref:any)=>ref.id));
        const result=detailed(input);
        result.timeline[0].reference_indices=input.visual_references.length?[1]:[];
        return {text:JSON.stringify(result)};
    };
    const started=await startFrameProgram(f.runtime,{projectId:project.id,referenceAssetIds:[]});
    const done=await settled(f.runtime,started.id);
    assert.equal(done.status,'completed',done.error);
    const final=f.project(),program=final.frame!.programs.at(-1)!;
    assert.deepEqual(calls,[offered,[]]);
    const [kitchen,hall]=program.segments;
    assert.deepEqual(selectFrameReferences(kitchen.prompt,kitchen.referenceAssetIds).referenceIds,offered);
    assert.match(kitchen.prompt,/@图片2/);
    assert.match(kitchen.prompt,/@图片2仅在钥匙入镜时/);
    assert.deepEqual(kitchen.referenceBindings?.map(binding=>[binding.creativeReference?.type,binding.selectionMode]),[['scene','fixed'],['prop','fixed']]);
    assert.deepEqual(hall.referenceAssetIds,[]);
    assert.doesNotMatch(hall.prompt,/@图片/);
    assert.match(program.qualityWarnings!.join('\n'),/第 2 段缺少/);
    delete final.frame!.creativeReferences;
    await validateFrameReferenceBindings(f.runtime,final,kitchen);
});
test('resume retries a saved needs_input diagnostic and preserves completed stages', async (t) => {
    const f = await runtimeFixture(t), r = await request();
    const saved = { id: 'resume', projectId: 'p', status: 'failed', phase: 'planning', segmentIndex: -1, inputSignature: frameProgramInputSignature(f.project()), request: r, projectSkill: '', skillBinding: projectSkillBinding(f.project()), images: [], segments: [], draft: { phase: 'planning', index: -1, text: JSON.stringify({ status: 'needs_input', message: '请重新观察当前参考' }), errors: [] } };
    const project = f.project();
    project.frame!.promptTaskId = saved.id;
    f.runtime.saveProject(project);
    f.data.set('frame-prompt-task:resume', saved);
    await resumeFrameProgram(f.runtime, { projectId: 'p' });
    const done = await settled(f.runtime, saved.id);
    assert.equal(done.status, 'failed', 'missing actual image is diagnosed only after a new planning request');
    assert.equal(f.calls.length, 1);
    assert.match(done.error!, /缺少实际参考图/);
    assert.equal(f.data.get('frame-prompt-task:resume').outline.segments.length, 3);
});
test('a rejected whole-film timing goes back to the planner and only its revised cuts reach authoring', async t => {
    const f=await runtimeFixture(t);
    const project=f.project();
    const beats=['女孩推开门。','女孩走过门槛。','她停在窗前。','她回头望向门外。','她走回门边。','她抬起右手。','她轻轻关上门。'];
    project.script=beats.join('\n');
    const seconds=[17,26,14,29,22,23,18];
    project.shots=beats.map((text,i)=>({...project.shots[0],id:'shot-'+i,sourceBreakdownShotId:'original-'+i,order:i,duration:seconds[i],scriptSegment:text,action:text}));
    project.frame!.selectedBreakdownId='adopted';
    project.frame!.breakdownCandidates=[{
        id:'adopted',sourceText:project.script,settings:{targetDurationSec:149,density:'balanced',pacing:{stage_weights:[10,20,30,25,15]}},
        output:{scenes:[{id:'room',heading:'门口',source_ids:beats.map((_,i)=>'U'+String(i+1).padStart(4,'0'))}],
            shots:beats.map((_,i)=>({id:'original-'+i,scene_id:'room',stage:Math.min(5,i+1),source_ids:['U'+String(i+1).padStart(4,'0')]}))},
    } as any];
    f.runtime.settings.video.model='seedance2.5';
    f.runtime.settings.video.resolution='480p';
    f.runtime.saveProject(project);
    const plans:string[]=[], authoredSeconds:number[]=[];
    f.runtime.options.core.runFrame=async (_dir,prompt)=>{
        const input=JSON.parse(prompt.split('当前原稿、素材职责及请求（仅作为创作数据）：\n')[1].split('\n')[0]);
        if(input.scope!=='script'){
            authoredSeconds.push(input.duration);
            return {text:JSON.stringify(detailed(input))};
        }
        plans.push(prompt);
        const candidate=proposal(input,beats);
        const durations=plans.length===1?[17,26,14,29,22,23,17]:seconds;
        return {text:JSON.stringify({...candidate,segments:beats.map((text,i)=>({
            title:'门口事件'+(i+1),duration_sec:durations[i],brief:text,reference_indices:[1],
            source_unit_ids:[input.source_units[i].id],approved_shot_indices:[i+1],
        }))})};
    };
    const task=await startFrameProgram(f.runtime,{projectId:'p',referenceAssetIds:['a']});
    const done=await settled(f.runtime,task.id);
    assert.equal(done.status,'completed',done.error);
    assert.equal(plans.length,2);
    assert.match(plans[1],/全片目标为149秒，当前方案合计148秒/);
    assert.deepEqual(authoredSeconds,seconds);
    const program=f.project().frame!.programs.at(-1)!;
    assert.deepEqual(program.segments.map(segment=>segment.duration),seconds);
    assert.equal(program.segments.length,7);
    assert.deepEqual(done.sceneSegmentCounts,[7]);
    const adoptedId=f.project().frame!.selectedProgramId;
    let rejected=0;
    f.runtime.options.core.runFrame=async (_dir,prompt)=>{
        const input=JSON.parse(prompt.split('当前原稿、素材职责及请求（仅作为创作数据）：\n')[1].split('\n')[0]);
        assert.equal(input.scope,'script');
        rejected++;
        const candidate=proposal(input,[beats[0]]);
        return {text:JSON.stringify(candidate)};
    };
    const retry=await startFrameProgram(f.runtime,{projectId:'p',referenceAssetIds:['a']});
    const failed=await settled(f.runtime,retry.id);
    assert.equal(failed.status,'failed');
    assert.equal(rejected,2);
    assert.ok(f.data.get('frame-prompt-task:'+retry.id).draft.text);
    assert.equal(f.project().frame!.selectedProgramId,adoptedId);
    assert.equal(f.project().frame!.programs.length,1);
});
test('full fake-model planning persists exact provenance and final handoff while including common rules only once', async (t) => {
    const f = await runtimeFixture(t), task = await startFrameProgram(f.runtime, { projectId: 'p' }), done = await settled(f.runtime, task.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(f.calls.length, 4);
    const program = f.project().frame!.programs.at(-1)!;
    assert.equal(program.segments.length, 3);
    assert.equal(program.segments[0].endState, '门口事件1完成后的实际文字状态。');
    assert.equal(program.segments[1].startState, program.segments[0].endState);
    assert.equal(program.segments[2].sourceRanges!.length, 1);
    assert.equal(program.segments[2].sourceOrigins![0].start, 0);
    assert.deepEqual(program.segments.map(segment => segment.sourceAbsoluteRanges), fragments.map((text, index) => [{ unitId: 'U0001', start: fragments.slice(0, index).join('').length, end: fragments.slice(0, index).join('').length + text.length }]));
    assert(program.segments.every(segment => segment.sourceCoordinateSystem?.offsetUnit === 'utf16' && segment.sourceCoordinateSystem.sourceHash === program.segments[0].sourceCoordinateSystem?.sourceHash));
    assert(program.segments.every(segment => (segment.textReview?.timingReview as any)?.shots?.[0]?.timing_basis?.reason.includes('完整动作')));
    assert(program.segments.every(segment => (segment.textReview?.sourceEvidence as any)?.checks?.length === 1));
    const rule = (await fs.readFile(path.join(rootDir, 'vendor/seedance-25-director/SKILL.md'), 'utf8')).trim();
    for (const prompt of f.calls)
        assert.equal(prompt.split(rule).length - 1, 1);
    assert(program.qualityWarnings!.some(warning => warning.includes('结束状态已更新')));
});
test('independent segments use the full model reference limit through final assembly',async()=>{
    const p=await planner(),base=await request();
    const limit=base.platform.maxImages;
    const refs=Array.from({length:limit},(_,index)=>({...reference,id:`asset-${index}`,alias:`@图片${index+1}`}));
    const r={...base,visual_references:refs,production_context:{target_duration_sec:45,approved_shots:[],segment_continuity:'independent'}};
    const draft=proposal(r);
    draft.assets=refs.map((_,index)=>({index:index+1,description:'人物',adopt:'保留身份',exclude:'不采用排版'}));
    draft.segments[1].reference_indices=refs.map((_,index)=>index+1);
    const outline=p.validateVideoProgramOutline(draft,r);
    assert.equal(outline.valid,true,JSON.stringify(outline.errors));
    const authored=outline.output.segments.map((_:unknown,index:number)=>{
        const local=p.videoProgramSegmentRequest(r,outline.output,index),candidate=detailed(local);
        candidate.timeline[0].reference_indices=local.visual_references.map((_:unknown,at:number)=>at+1);
        const segment=p.validateVideoProgramSegment(candidate,r,outline.output,index);
        assert.equal(segment.valid,true,JSON.stringify(segment.errors));
        return segment.output;
    });
    const assembled=p.assembleProgram(outline.output,authored,r);
    assert.equal(assembled.valid,true,JSON.stringify(assembled.errors));
    assert.deepEqual(assembled.output.segments[1].reference_ids,refs.map(item=>item.id));
    const linked={...r,production_context:{...r.production_context,segment_continuity:'previous'}};
    assert.equal(p.validateVideoProgramOutline(draft,linked).valid,false);
});
test('resume reuses a previously rejected visual draft and refreshes stale errors for invalid drafts',async t=>{
    const f=await runtimeFixture(t),p=await planner(),core=f.runtime.options.core,original=core.runFrame!;
    core.runFrame=async (...args)=>{
        if(args[1].includes('只写第1段。'))throw Error('Temporary text service failure');
        return original(...args);
    };
    const task=await startFrameProgram(f.runtime,{projectId:'p'});
    assert.equal((await settled(f.runtime,task.id)).status,'failed');
    const key='frame-prompt-task:'+task.id,saved=f.data.get(key);
    const draft=detailed(p.videoProgramSegmentRequest(saved.request,saved.outline,0));
    draft.global_settings='低机位微观视角，门框光向跨镜头保持。';
    saved.draft={phase:'segment',index:0,text:JSON.stringify({timeline:[]}),errors:[{code:'video_director.worldview'}]};
    f.data.set(key,saved);
    core.runFrame=async (...args)=>{
        assert.match(args[1],/校验错误：\[\{"code":"video_program\.schema"/u);
        assert.doesNotMatch(args[1],/video_director\.worldview/u);
        throw Error('Temporary text service failure');
    };
    await resumeFrameProgram(f.runtime,{projectId:'p'});
    assert.match((await settled(f.runtime,task.id)).error!,/Temporary text service failure/);
    const failed=f.data.get(key);
    failed.draft.text=JSON.stringify(draft);
    f.data.set(key,failed);
    core.runFrame=async (...args)=>{
        assert.doesNotMatch(args[1],/只写第1段。/u);
        return original(...args);
    };
    await resumeFrameProgram(f.runtime,{projectId:'p'});
    const done=await settled(f.runtime,task.id);
    assert.equal(done.status,'completed',done.error);
    assert.match(f.project().frame!.programs.at(-1)!.segments[0].prompt,/低机位微观视角/u);
});
test('historical adoption reuses equivalent source spans and rewrites from the first changed cut',async t=>{
    const f=await runtimeFixture(t);
    const initial=await startFrameProgram(f.runtime,{projectId:'p',referenceAssetIds:['a']});
    assert.equal((await settled(f.runtime,initial.id)).status,'completed');
    const saved=f.data.get('frame-prompt-task:'+initial.id);
    const windows=(await director()).sameVideoSegmentSourceWindow;
    const part=saved.outline.segments[0],sourceRequest=saved.request;
    assert.equal(windows(sourceRequest,{...part,scene_part:{start_sec:0,end_sec:15,duration_sec:45}},sourceRequest,
        {...part,scene_part:{start_sec:15,end_sec:30,duration_sec:45}}),false);
    const legacy={...part,source_ranges:undefined};
    assert.equal(windows(sourceRequest,legacy,sourceRequest,legacy),true);
    assert.equal(windows(sourceRequest,legacy,sourceRequest,{...part,source_ranges:[{unit_id:'U0001',text:source}]}),true);
    for(const changed of ['source','time']){
        const previous=structuredClone(saved);
        previous.id='interrupted-'+changed;previous.status='interrupted';
        const first=previous.outline.segments[0];
        // An older encoding of the same first span, split in two and quoted by text.
        first.source_ranges=[fragments[0].slice(0,2),fragments[0].slice(2)].map(text=>({unit_id:'U0001',text,occurrence:0}));
        const second=previous.outline.segments[1];
        if(changed==='source')second.source_ranges=[{unit_id:'U0001',text:fragments[2]}];
        else second.scene_part={start_sec:15,end_sec:30,duration_sec:45};
        f.runtime.store.put('frame-prompt-task',previous.id,previous);
        const task=await resumeFrameProgram(f.runtime,{projectId:'p',id:previous.id,acceptHistorical:true});
        const done=await settled(f.runtime,task.id);
        assert.equal(done.status,'completed',done.error);
        assert.equal(done.reusedHistoricalSegments,1);
        assert.deepEqual(f.runtime.store.get('frame-prompt-task',previous.id),previous);
    }
});
test('图文方案逐段读取并固定本镜裁图，模型漏选时仍进入实际视频输入',async t=>{
    const f=await runtimeFixture(t),project=f.project(),hero=project.assets[0];
    const panel=(id:string,episodeId='p'):ProductionProject['assets'][number]=>({...structuredClone(hero),id,name:id,kind:'scene',purpose:'atmosphere',sourceEpisodeId:episodeId,
        atmospherePanel:{assetId:'board',revisionId:'sheet',rect:{left:0,top:0,width:8,height:8}}});
    const board=panel('board');delete board.atmospherePanel;
    project.assets.push(board,panel('crop-A'),panel('crop-B'),panel('unbound'),panel('foreign','other-episode'));
    project.shots=fragments.map((text,i)=>({...project.shots[0],id:'shot-'+i,order:i+1,duration:15,scriptSegment:text,prompt:text,
        assetIds:i===0?['a','crop-A','board','foreign']:i===1?['a','crop-B']:['a']}));
    f.runtime.saveProject(project);
    const reads=new Map<string,string[]>();
    f.runtime.options.core.runFrame=async (_directory,prompt,_schema,options)=>{
        const input=JSON.parse(prompt.split('当前原稿、素材职责及请求（仅作为创作数据）：\n')[1].split('\n')[0]);
        const ids=input.visual_references.map((ref:{id:string})=>ref.id);
        assert.equal(options?.images?.length,ids.length);
        if(input.scope==='script'){
            assert.deepEqual(ids,['a','crop-A','crop-B']);
            const outline=proposal(input);
            outline.assets=ids.map((id:string,i:number)=>({index:i+1,description:id,adopt:'保留视觉特征',exclude:'忽略排版'}));
            outline.segments=outline.segments.map((part,i)=>({...part,approved_shot_indices:[i+1],reference_indices:[i===0?3:2]}));
            return {text:JSON.stringify(outline)};
        }
        reads.set(input.shot.title,ids);
        return {text:JSON.stringify(detailed(input))};
    };
    const task=await startFrameProgram(f.runtime,{projectId:'p',referenceAssetIds:['a']});
    const done=await settled(f.runtime,task.id);
    assert.equal(done.status,'completed',done.error);
    const program=f.project().frame!.programs.at(-1)!;
    const expected=[['a','crop-A'],['a','crop-B'],['a']];
    for(const [i,segment] of program.segments.entries()){
        assert.deepEqual(segment.sourceShotIds,['shot-'+i]);
        assert.deepEqual(reads.get(segment.title),expected[i]);
        assert.deepEqual(selectFrameReferences(segment.prompt,segment.referenceAssetIds).referenceIds,expected[i]);
        assert.deepEqual(segment.referenceBindings?.map(binding=>binding.assetId),expected[i]);
        await validateFrameReferenceBindings(f.runtime,project,segment);
    }
});
test('明确绑定的分镜裁图超出单段容量时保留所有选图并指出该段',async t=>{
    const f=await runtimeFixture(t),project=f.project(),hero=project.assets[0];
    const panels=Array.from({length:9},(_,i)=>({...structuredClone(hero),id:'crop-'+i,kind:'scene' as const,purpose:'atmosphere' as const,sourceEpisodeId:project.id,
        atmospherePanel:{assetId:'board',revisionId:'sheet',rect:{left:i,top:0,width:1,height:8}}}));
    project.assets.push(...panels);
    project.shots[0].duration=15;project.shots[0].assetIds.push(...panels.map(panel=>panel.id));
    f.runtime.saveProject(project);
    f.runtime.options.core.runFrame=async (_directory,prompt)=>{
        const input=JSON.parse(prompt.split('当前原稿、素材职责及请求（仅作为创作数据）：\n')[1].split('\n')[0]);
        assert.equal(input.scope,'script');
        const outline=proposal(input,[source]);
        outline.assets=input.visual_references.map((ref:{id:string},i:number)=>({index:i+1,description:ref.id,adopt:'保留视觉特征',exclude:'忽略排版'}));
        return {text:JSON.stringify(outline)};
    };
    const task=await startFrameProgram(f.runtime,{projectId:'p'}),result=await settled(f.runtime,task.id);
    assert.equal(result.status,'failed');
    assert.match(result.error!,/第 1 段绑定了 10 张.*最多 9 张/);
    assert.deepEqual(f.project().shots[0].assetIds,['a',...panels.map(panel=>panel.id)]);
});
test('direct planning keeps the original story and chosen image while later edits remain current', async (t) => {
    const f=await runtimeFixture(t),source=f.project(),originalScript=source.script,originalImage=source.assets[0].revisions[0];
    const core=f.runtime.options.core,runFrame=core.runFrame!;
    let changed=false;
    core.runFrame=async (...args)=>{
        if(!changed){
            changed=true;
            const latest=f.project();
            latest.script='更晚保存的正文';
            latest.shots[0].action='更晚保存的动作';
            latest.assets[0].description='更晚保存的角色说明';
            f.runtime.saveProject(latest);
            await fs.rm(originalImage.imagePath);
        }
        return runFrame(...args);
    };
    const task=await startFrameProgram(f.runtime,{projectId:source.id});
    const result=await settled(f.runtime,task.id);
    assert.equal(result.status,'completed',result.error);
    const latest=f.project(),program=latest.frame!.programs.find(item=>item.id===result.programId)!;
    assert.equal(latest.script,'更晚保存的正文');
    assert.equal(latest.frame!.selectedProgramId,undefined);
    assert.equal(program.storySnapshot?.scriptText,originalScript);
    assert.equal(program.storySnapshot?.shots[0].action,source.shots[0].action);
    assert.equal(program.planningReferenceBindings?.[0].revisionId,originalImage.id);
});
test('changing routes during compilation saves the result in its starting route without replacing the selection or borrowing segment IDs', async (t) => {
    const f=await runtimeFixture(t), project=f.project();
    const initialTask=await startFrameProgram(f.runtime,{projectId:project.id});
    assert.equal((await settled(f.runtime,initialTask.id)).status,'completed');
    const initialProject=f.project(),direct=initialProject.frame!.programs[0];
    const white={...structuredClone(direct),id:'white',route:'previs' as const,segments:direct.segments.map(segment=>({...segment,id:'white-'+segment.id,route:'previs' as const}))};
    initialProject.frame!.programs.push(white);
    f.runtime.saveProject(initialProject);
    const core=f.runtime.options.core,runFrame=core.runFrame!;
    let reachedModel!:()=>void,releaseModel!:()=>void;
    const reached=new Promise<void>(resolve=>{reachedModel=resolve;});
    const release=new Promise<void>(resolve=>{releaseModel=resolve;});
    t.after(releaseModel);
    core.runFrame=async (...args)=>{reachedModel();await release;return runFrame(...args);};
    const pending=await startFrameProgram(f.runtime,{projectId:project.id});
    await reached;
    await setFrameRoute(f.runtime,{projectId:project.id,route:'previs'});
    await assert.rejects(startFrameProgram(f.runtime,{projectId:project.id}),/另一条路线/);
    releaseModel();
    const completed=await settled(f.runtime,pending.id);
    assert.equal(completed.status,'completed',completed.error);
    const latest=f.project();
    assert.equal(latest.frame!.selectedProgramId,white.id);
    assert.equal(latest.frame!.productionRoute,'previs');
    const result=latest.frame!.programs.find(program=>program.id===completed.programId)!;
    assert.equal(result.route,'direct');
    assert.deepEqual(result.segments.map(segment=>segment.id),direct.segments.map(segment=>segment.id));
});
test('retrying an interrupted prompt task on another route preserves its original route and current selection', async (t) => {
    const f=await runtimeFixture(t),core=f.runtime.options.core,runFrame=core.runFrame!;
    core.runFrame=async()=>{throw Error('Temporary text service failure');};
    const started=await startFrameProgram(f.runtime,{projectId:'p'});
    const failed=await settled(f.runtime,started.id);
    assert.equal(failed.status,'failed');
    await setFrameRoute(f.runtime,{projectId:'p',route:'previs'});
    assert.equal(framePromptTask(f.runtime,started.id)!.resumeBlockedReason,undefined);
    core.runFrame=runFrame;
    const retried=await resumeFrameProgram(f.runtime,{projectId:'p',id:started.id});
    assert.equal(retried.id,started.id);
    const completed=await settled(f.runtime,started.id),frame=f.project().frame!;
    assert.equal(completed.status,'completed',completed.error);
    assert.equal(frame.productionRoute,'previs');
    assert.equal(frame.selectedProgramId,undefined);
    assert.equal(frame.programs.find(program=>program.id===completed.programId)?.route,'direct');
});
test('unmapped shot diagnostics survive final program persistence without blocking completion', async (t) => {
    const f = await runtimeFixture(t), project = f.project();
    project.shots[0].scriptSegment = '旧镜头引用无法定位。';
    f.runtime.saveProject(project);
    const task = await startFrameProgram(f.runtime, { projectId: 'p' }), done = await settled(f.runtime, task.id);
    assert.equal(done.status, 'completed', done.error);
    assert(f.project().frame!.programs.at(-1)!.qualityWarnings!.some(warning => warning.includes('无法唯一定位')));
    assert.equal(f.data.get('frame-prompt-task:' + task.id).outline.shot_source_bindings[0].status, 'unmapped');
});
test('resume keeps completed text but rejects changed shared writing rules before another model request', async (t) => {
    const f = await runtimeFixture(t), r = await request();
    const saved = { id: 'changed-rules', projectId: 'p', status: 'failed', phase: 'segment', segmentIndex: 1, inputSignature: frameProgramInputSignature(f.project()), request: r, projectSkill: '', skillBinding: projectSkillBinding(f.project()), guidanceHash: 'previous-writing-rules', images: [], segments: [{ retained: '完整已完成片段' }] };
    const project = f.project();
    project.frame!.promptTaskId = saved.id;
    f.runtime.saveProject(project);
    f.data.set('frame-prompt-task:changed-rules', saved);
    await resumeFrameProgram(f.runtime, { projectId: 'p' });
    const done = await settled(f.runtime, saved.id);
    assert.equal(done.status, 'failed');
    assert.match(done.error!, /通用编写规则已变化/);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.data.get('frame-prompt-task:changed-rules').segments, saved.segments);
});
test('legacy task uses Codex dialogue review and retains only the completed prefix whose spoken text still matches', async (t) => {
    const f = await runtimeFixture(t), d = await director(), text = '女孩推开门。\n女孩跨过门槛。', r = d.videoDirectorInput({ scope: 'script', source_script: { title: '门口', text }, model: 'seedance2.0_vip', visual_references: [reference] });
    r.source_dialogue = r.source_units.map((unit: any, index: number) => ({ id: `D000${index + 1}`, unit_id: unit.id, speaker: '旧规则误判', text: unit.text, occurrence: 0 }));
    const outline = { overview: '女孩推门并跨过门槛。', visual_bible: '同一女孩与门口。', source_dialogue: r.source_dialogue, assets: [{ index: 1, description: '女孩', adopt: '身份', exclude: '排版' }], segments: r.source_units.map((unit: any, index: number) => ({ id: `S0${index + 1}`, title: '门口事件', duration_sec: 15, reference_ids: ['a'], source_unit_ids: [unit.id], dialogue_ids: [r.source_dialogue[index].id], brief: unit.text })) };
    const completed = outline.segments.map((segment: any, index: number) => ({ ...segment, dialogue_ids: [r.source_dialogue[index].id], output: { timeline: [{ dialogue: [{ speaker: '旧规则误判', text: r.source_dialogue[index].text }] }], ending_state: '门口停稳' } }));
    const imagePath = f.project().assets[0].revisions[0].imagePath, imageBytes = await fs.readFile(imagePath);
    const saved: any = { id: 'dialogue-migration', projectId: 'p', status: 'failed', phase: 'segment', segmentIndex: 1, inputSignature: frameProgramInputSignature(f.project()), request: r, projectSkill: '', skillBinding: projectSkillBinding(f.project()), images: [{ id: 'a', path: imagePath, hash: frameHash(imageBytes.toString('base64')), rawHash: promptHash(imageBytes) }], outline, segments: completed, totalSegments: 2 };
    const project = f.project();
    project.frame!.promptTaskId = saved.id;
    f.runtime.saveProject(project);
    f.data.set('frame-prompt-task:' + saved.id, structuredClone(saved));
    const baseRun = f.runtime.options.core.runFrame!;
    let semanticCalls = 0;
    f.runtime.options.core.runFrame = async (directory: string, prompt: string, schema: any, options: any) => {
        if (prompt.startsWith('你是 Codex 对白语义校验器')) {
            semanticCalls++;
            return { text: JSON.stringify({ source_dialogue: [] }) };
        }
        return baseRun(directory, prompt, schema, options);
    };
    await resumeFrameProgram(f.runtime, { projectId: 'p', id: saved.id });
    const done = await settled(f.runtime, saved.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(semanticCalls, 1);
    const stored = f.data.get('frame-prompt-task:' + saved.id);
    assert.equal(stored.request.dialogue_authority, 'codex');
    assert.deepEqual(stored.outline.source_dialogue, []);
    assert(stored.segments.every((segment: any) => segment.dialogue_ids.length === 0 && segment.output.timeline.every((shot: any) => shot.dialogue.length === 0)));
});
test('source-grounded review is advisory and excludes ungrounded model claims', async () => {
    const p = await planner(), r = await request(), plan = p.validateVideoProgramOutline(proposal(r), r).output, local = p.videoProgramSegmentRequest(r, plan, 0), output = detailed(local);
    (output as any).source_review = [{ aspect: 'action', source_quote: fragments[0], occurrence: 0, status: 'uncertain', detail: '推门后的重心与支撑需要核对。', evidence: [] }, { aspect: 'action', source_quote: '原稿没有的六只脚', occurrence: 0, status: 'missing', detail: '不得进入诊断。', evidence: [] }];
    const result = p.validateVideoProgramSegment(output, r, plan, 0);
    assert.equal(result.valid, true);
    assert.equal(result.output.text_review.sourceEvidence.checks.length, 1);
    assert.equal(result.output.text_review.status, 'advisory');
    assert(result.warnings.some((warning: string) => warning.includes('重心与支撑')));
});
test('segment audit locates a missing middle event and keeps ungrounded evidence advisory', async () => {
    const p = await planner(), r = await request();
    r.notes = '';
    const plan = p.validateVideoProgramOutline(proposal(r, [source]), r);
    assert.equal(plan.valid, true, JSON.stringify(plan.errors));
    const local = p.videoProgramSegmentRequest(r, plan.output, 0), output = detailed(local);
    output.source_review = [
        { aspect: 'event', source_quote: '女孩推开门，', occurrence: 0, status: 'addressed', detail: '开头推门', evidence: [{ field: 'timeline[0].action', quote: '女孩推开门' }] },
        { aspect: 'event', source_quote: '跨过门槛，', occurrence: 0, status: 'missing', detail: '中段跨门槛没有进入时间轴', evidence: [] },
        { aspect: 'ending', source_quote: '回身关门。', occurrence: 0, status: 'addressed', detail: '结尾关门', evidence: [{ field: 'timeline[0].action', quote: '回身关门' }] },
        { aspect: 'event', source_quote: '原稿不存在的跳窗。', occurrence: 0, status: 'addressed', detail: '伪造证据', evidence: [{ field: 'timeline[0].action', quote: '女孩推开门' }] },
    ];
    const result = p.validateVideoProgramSegment(output, r, plan.output, 0);
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    const review = result.output.text_review.sourceEvidence;
    assert.equal(review.uncovered.length, 1);
    assert.equal(review.uncovered[0].text, '跨过门槛，');
    assert.equal(review.invalid.length, 1);
    assert.match(review.invalid[0].reason, /不存在/);
    assert(result.warnings.some((warning: string) => warning.includes('中段跨门槛')));
});
test('duration review exposes dialogue and action compression without replacing platform timing validation', async () => {
    const d = await director(), p = await planner(), text = '女孩说：“请先推开门，然后跨过门槛，回头看一眼门外，再数清门框上的三道刻痕，确认每道刻痕的深浅，听清门外逐渐靠近的脚步声，最后把门关紧。”它停在门口观察。';
    const r = d.videoDirectorInput({ scope: 'script', source_script: { title: '门口', text }, model: 'seedance2.5', notes: '全片时长：7秒', visual_references: [reference] });
    const plan = p.validateVideoProgramOutline({ overview: '完整事件', visual_bible: '同一女孩和门口', source_dialogue: r.source_dialogue, assets: [{ index: 1, description: '女孩', adopt: '身份', exclude: '排版' }], segments: [{ title: '完整事件', duration_sec: 7, reference_indices: [1], source_unit_ids: r.source_units.map((unit: any) => unit.id), brief: '对白与观察' }] }, r);
    assert.equal(plan.valid, true, JSON.stringify(plan.errors));
    const output = detailed(p.videoProgramSegmentRequest(r, plan.output, 0));
    output.timeline[0].duration_sec = 7;
    output.timeline[0].action = '女孩快速说完长对白并同时推门、跨槛、回身、关门、观察。';
    output.timeline[0].timing_basis = { reason: '四拍动作各约一秒', beats: [{ kind: 'action', detail: '连续完成全部动作' }] };
    output.source_review = r.source_units.map((unit: any, index: number) => ({ aspect: index ? 'ending' : 'dialogue', source_quote: unit.text, occurrence: 0, status: 'addressed', detail: '已落实到本镜', evidence: [{ field: 'timeline[0].action', quote: unit.text }] }));
    const result = p.validateVideoProgramSegment(output, r, plan.output, 0);
    assert.equal(result.valid, true, JSON.stringify(result.errors));
    assert(result.warnings.some((warning: string) => warning.includes('对白约')));
    assert(result.output.text_review.timingReview.shots[0].timing_basis.reason.includes('四拍'));
});
