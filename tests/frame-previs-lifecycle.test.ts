import { frameProgramInputSignature } from '../src/main/production/frame/state';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import Ajv2020 from 'ajv/dist/2020';
import { Store } from '../src/main/core/store';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import type { FramePrevisTask } from '../src/shared/frame-previs';
import type { PrevisScene } from '../src/shared/previs-render-types';
import { startFramePrevis, resumeFramePrevis, cancelFramePrevis, adoptFramePrevis, generateFrameDirectSegment, setFrameRoute, framePrevisTasks, recoverFramePrevisTasks } from '../src/main/production/frame/previs';
import { PrevisMotionFailure } from '../src/main/production/previs-motion';
import { PrevisGeometryFailure, untouchedPrevisFailures } from '../src/main/production/previs-geometry';
import { PrevisOcclusionFailure, previsSightTargets } from '../src/main/production/previs-visibility';
import { framePrevisBindingCurrent, framePrevisSourceSignature, framePrevisTaskSourceCurrent } from '../src/main/production/frame/previs-state';
import { frameHash, newFrameState, frameStageReady, frameProgramCurrent, frameProgramDependencySignature, getFrameProgram } from '../src/main/production/frame/state';
import { handleFrameAction } from '../src/main/production/handlers/frame';
import {selectFrameProgram} from '../src/main/production/frame/workspace';
import {removeFrameProgram} from '../src/main/production/frame/prompts';
import { promptHash } from '../src/main/production/prompt-compilation';
import { projectSkillBinding } from '../src/main/production/skill-context';
import { FRAME_PRODUCT_CAPACITY } from '../src/shared/frame-production';
import { videoPromptTimeline } from '../src/shared/video-prompt-timing';
import { renderFrameVideoPromptDocument, frameVideoPromptDocumentDuration,frameVideoSegmentPromptDuration,type FrameVideoPromptDocument } from '../src/shared/frame-video-prompt-document';
import { createFrameAutomation } from '../src/main/production/frame/automation';
import { ensureFrameStory } from '../src/main/production/frame/story-versions';
import { classroomStageSheet } from './helpers/frame-stage-sheet-fixture';
type Json = Record<string, any>;
const whiteDocument = (action = '女孩走到门口并停稳。', references = ['@图片1 保持女孩外观。', '@视频1 参考行动路线和对门的观察方向。']) =>
    ({ overview: '女孩走到门口。', references, notes: [], shots: [{ camera: '侧前方中景', action }] });
const pause = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate: () => boolean) { for (let i = 0; i < 600; i++) {
    if (predicate())
        return;
    await pause();
} throw Error('fixture did not settle'); }
function skeleton(schema: Json, root = schema): any {
    if (schema.$ref)
        return skeleton(schema.$ref.split('/').slice(1).reduce((node: Json, key: string) => node[key], root), root);
    if ('const' in schema)
        return schema.const;
    if (schema.enum)
        return schema.enum[0];
    if (schema.anyOf)
        return skeleton(schema.anyOf[0], root);
    const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
    if (type === 'object')
        return Object.fromEntries((schema.required || []).map((key: string) => [key, skeleton(schema.properties[key], root)]));
    if (type === 'array')
        return Array.from({ length: schema.minItems || 0 }, () => skeleton(schema.items, root));
    if (type === 'number' || type === 'integer')
        return schema.minimum ?? ((schema.exclusiveMinimum ?? 0) + 1);
    if (type === 'boolean')
        return false;
    if (type === 'null')
        return null;
    return '按原稿执行';
}
function scene(): PrevisScene { return { version: '1.0', fps: 24, frameCount: 144, width: 1280, height: 720, unitScale: 1, notes: [], geometryChecks: [], objects: [{ id: 'actor', name: '女孩', role: 'actor', primitive: 'sphere', dimensions: [.5, .4, 1.6], color: [.8, .2, .1], parentId: null, keys: [{ frame: 1, position: [0, 0, .8], rotation: [0, 0, 0], scale: [1, 1, 1] }, { frame: 144, position: [1, 0, .8], rotation: [0, 0, 0], scale: [1, 1, 1] }] }], shots: [{ id: 'shot1', description: '女孩走到门口停下', startFrame: 1, endFrame: 144, lens: 35, qaFrames: { start: 1, contact: 72, end: 144 }, keys: [{ frame: 1, position: [3, -4, 2], target: [0, 0, 1], roll: 0 }, { frame: 144, position: [4, -4, 2], target: [1, 0, 1], roll: 0 }] }] }; }
async function fixture(t: any) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'frame-previs-life-'))), store = new Store(path.join(root, 'db')), projectRoot = path.join(root, 'p');
    await fs.mkdir(projectRoot);
    const image = path.join(projectRoot, 'asset.png');
    await sharp({ create: { width: 32, height: 32, channels: 3, background: '#e1c1a1' } }).png().toFile(image);
    const style = path.join(projectRoot, 'style');
    await fs.mkdir(path.join(style, 'rules'), { recursive: true });
    await fs.writeFile(path.join(style, 'SKILL.md'), '# 测试风格\n[表演](rules/acting.md)\n主文件完整规则标记');
    await fs.writeFile(path.join(style, 'rules/acting.md'), '附属规则标记：先凝视，再抿嘴。');
    const project = { id: 'p', title: '门口', script: '女孩走到门口，停下。', brief: '', styleGoal: '写实', aspectRatio: '16:9', skillId: 'test-skill', skillVersion: '1.0.0', skillHash: 'test-style', skillSnapshotPath: 'style', scriptRevisions: [], references: [], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '', assets: [{ id: 'a', name: '女孩', kind: 'character', description: '女孩穿红外套', prompt: '写实人物', adoptedRevisionId: 'r1', revisions: [{ id: 'r1', number: 1, imagePath: image, prompt: '', changeRequest: '', createdAt: '' }] }], shots: [{ id: 'shot1', order: 0, title: '门口', duration: 6, scriptSegment: '女孩走到门口，停下。', assetIds: ['a'], prompt: '女孩走到门口，停下。', stale: false }], frame: newFrameState() } as ProductionProject;
    project.frame!.productionRoute = 'previs';
    project.frame!.programs = [{ id: 'program1', route: 'previs', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '保留停顿', createdAt: '', planningReferenceAssetIds: ['a'], segments: [{ id: 'segment1', title: '走向门口', order: 0, duration: 6, prompt: '@图片1 女孩走到门口，停下。', route: 'previs', sourceShotIds: ['shot1'], referenceAssetIds: ['a'], executionPlan: { localRequest: { source_dialogue: [] }, brief: '女孩走到门口，停下。' } }] }];
    project.frame!.selectedProgramId = 'program1';
    store.put('project', 'p', project);
    const outputSchema = JSON.parse(await fs.readFile(path.resolve('resources/frame/content/blender-previs/assets/output.schema.json'), 'utf8'));
    const controls: {
        failRender: number;
        missingSource?: boolean;
        wrongAssetRevision?: boolean;
        frozen?: boolean;
        motionRegression?: 'correctable' | 'persistent' | 'still-frozen' | 'repeat';
        jsonRepair?: 'success' | 'invalid' | 'different';
        geometry?: 'correctable' | 'persistent' | 'partial' | 'reverted' | 'empty-pose' | 'second-measurement' | 'still-failing';
        occlusion?: 'correctable' | 'persistent';
        waitStage?: string;
        release?: () => void;
        handoffDocument?: ReturnType<typeof whiteDocument>;
        repairedHandoff?: ReturnType<typeof whiteDocument>;
        legacyHandoffText?: string;
        handoffReview?: Json[];
        extraPlannedShot?: boolean;
        specialCamera?: boolean;
        twoCuts?: boolean;
        patchExtras?: Json;
        editFrames?: number[];
        reviewFrames?: number[];
        repairedFrames?: number[];
        planFrames?: number[];
    } = { failRender: 0 };
    const modelCalls: Array<{
        stage: string;
        prompt: string;
        request?: Json;
        imageCount: number;
        identity?: string;
        schema: Json;
        images: string[];
    }> = [];
    let renderCalls = 0;
    const renderedScenes: PrevisScene[] = [];
    let cleanPlan = '';
    const locks = new Map<string, Promise<void>>();
    const runtime = { store, root, settings: { video: { model: 'seedance2.5', resolution: '720p', ratio: '16:9' } }, options: { dataDir: root, resourcesDir: path.resolve('resources'), ffmpeg: 'unused', ffprobe: 'unused', emit() { }, core: { runFrame: async (directory: string, prompt: string, schema: unknown, options: {
                    stage?: string;
                    signal: AbortSignal;
                    images: string[];
                    executionContext?: {
                        identity: string;
                    };
                }) => {
                    const stage = options.stage || '', request = ['白模计划', '白模单镜摄影修改'].includes(stage) ? JSON.parse(await fs.readFile(path.join(directory, 'request.json'), 'utf8')) : undefined;
                    modelCalls.push({ stage, prompt, request, imageCount: options.images.length, identity: options.executionContext?.identity, schema: schema as Json, images: [...options.images] });
                    if (controls.waitStage === stage)
                        await new Promise<void>((resolve, reject) => { controls.release = resolve; options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }); });
                    options.signal.throwIfAborted();
                    const planFrames = controls.planFrames ?? (controls.twoCuts ? [72, 72] : [144]);
                    if (['白模叙事剪辑', '白模剪辑复核', '白模剪辑校正'].includes(stage)) {
                        const editFrames = controls.editFrames ?? planFrames;
                        const frames = stage === '白模剪辑校正' ? controls.repairedFrames ?? editFrames : stage === '白模剪辑复核' ? controls.reviewFrames ?? editFrames : editFrames;
                        const beats = ['女孩朝门口迈步', '女孩抬眼看门', '女孩收步停稳'];
                        return { text: JSON.stringify({ cuts: frames.map((frames, index) => ({ id: 'shot' + (index + 1), frames, action: beats[index % beats.length],
                                    cut_reason: '在' + beats[index % beats.length] + '时交代新的可见状态', camera: '侧前方观察女孩与门框的距离' })) }) };
                    }
                    if (stage === '白模原稿对白核对')
                        return { text: JSON.stringify({ source_dialogue: [] }) };
                    if (stage === '白模计划') {
                        const task = skeleton(outputSchema);
                        task.source = request.context.source;
                        task.execution_brief = '只制作女孩走到门口停下的白模，不改剧情。';
                        task.plan.spec = { target_duration_sec: 6, planned_duration_sec: 6, fps: 24, ...request.context.resolution, aspect_ratio: request.context.aspect_ratio, audio: '无对白', parameter_basis: '当前片段预算' };
                        const shot = skeleton(outputSchema.properties.plan.anyOf[0].properties.shots.items, outputSchema);
                        Object.assign(shot, { id: 'shot1', segment_id: 'segment1', source_shot_ids: request.context.structured_timeline_candidate.segment_shots.map((s: Json) => s.id), source_unit_ids: [], duration_sec: 6, narrative_purpose: '女孩到达门口', primary_action: '走到门口停下' });
                        task.plan.shots = [shot];
                        if (controls.wrongAssetRevision) {
                            const asset = skeleton(outputSchema.properties.plan.anyOf[0].properties.assets.items, outputSchema);
                            task.plan.assets = [{ ...asset, proxy_id: 'actor', source_asset_id: 'a', source_revision_id: 'older' }];
                        }
                        if (controls.specialCamera) {
                            const relation = '从门框狭缝向外看见女孩的手掌';
                            shot.camera.viewpoint = relation;
                            shot.special_camera = { kind: 'aperture', anchor: '门框狭缝', target: '女孩的手掌', relation };
                        }
                        task.plan.shots = planFrames.map((frames, index) => ({ ...shot, id: 'shot' + (index + 1), duration_sec: frames / 24 }));
                        if (controls.extraPlannedShot) {
                            task.plan.shots[0].duration_sec = 3;
                            task.plan.shots.push({ ...shot, id: 'shot2', duration_sec: 3 });
                        }
                        const plannedScene = scene();
                        if (planFrames.length > 1) {
                            let start = 1;
                            plannedScene.shots = planFrames.map((frames, index) => {
                                const shot = structuredClone(plannedScene.shots[0]), end = start + frames - 1;
                                shot.id = 'shot' + (index + 1);
                                shot.startFrame = start;
                                shot.endFrame = end;
                                shot.keys[0].frame = start;
                                shot.keys[1].frame = end;
                                shot.qaFrames = { start, contact: Math.min(end, start + (index === 0 ? 41 : 27)), end };
                                start = end + 1;
                                return shot;
                            });
                        }
                        for (const shot of plannedScene.shots)
                            shot.motionBeats = [{ mode: 'action', startFrame: shot.startFrame, endFrame: shot.endFrame, objectIds: ['actor'], reason: '女孩走向门口' }];
                        if (controls.geometry)
                            plannedScene.geometryChecks = [{ kind: 'dimension', subjectId: 'actor', otherId: '', axis: 'z', expectedMeters: 1.7, toleranceMeters: .002, start: 1, end: 144, source: '本段人物尺寸表：女孩身高 1.70 米。' }];
                        if (controls.geometry === 'partial' || controls.geometry === 'reverted') {
                            const post = structuredClone(plannedScene.objects[0]);
                            post.id = 'post';
                            post.name = '栏杆';
                            post.role = 'prop';
                            post.keys.forEach(key => { key.position[0] = 3; });
                            plannedScene.objects.push(post);
                            plannedScene.geometryChecks!.push({ ...plannedScene.geometryChecks![0], subjectId: 'post', expectedMeters: .8, source: '栏杆高 0.80 米' });
                        }
                        if (controls.missingSource) {
                            task.status = 'needs_input';
                            task.plan = null;
                            task.questions = [{ id: 'actor', question: '请明确两人之中谁接住物体', reason: '本段对该接触的双方均有互斥要求', recommended_answer: '请指定当事人', blocking: true }];
                        }
                        const response = { task_package: task, scene: controls.missingSource ? null : { ...plannedScene, ...request.context.resolution } };
                        const validateEnvelope = new Ajv2020({ strict: false }).compile(schema as any);
                        assert(validateEnvelope(response), JSON.stringify(validateEnvelope.errors));
                        cleanPlan = JSON.stringify(response);
                        return { text: cleanPlan + (controls.jsonRepair ? '}' : '') };
                    }
                    if (stage === '白模单镜摄影修改') {
                        const id = request.review_notes[0].shot_id;
                        const planned = request.baseline_plan.plan.shots.find((shot: Json) => shot.id === id);
                        const previous = renderedScenes.find(scene => scene.shots.some(shot => shot.id === id))!.shots.find(shot => shot.id === id)!;
                        return { text: JSON.stringify({ shot_id: id, camera: { ...planned.camera, lens_and_sensor: '50毫米' }, special_camera: null, lens: 50, description: '原位收紧景别', keys: previous.keys, ...controls.patchExtras }) };
                    }
                    if (stage === '白模计划格式修复') {
                        assert.match(prompt, /解析错误/);
                        assert(prompt.includes(cleanPlan + '}'));
                        return { text: controls.jsonRepair === 'invalid' ? cleanPlan + '}}' : controls.jsonRepair === 'different' ? cleanPlan.replace('女孩到达门口', '女孩离开门口') : cleanPlan };
                    }
                    if (stage === '白模动作校正' || stage === '白模动作与几何联合校正') {
                        assert.match(prompt, /stationary-proxy/);
                        assert.equal(options.images.length, 1);
                        const joint = stage === '白模动作与几何联合校正';
                        if (joint) {
                            assert.match(prompt, /support-gap/);
                            assert.match(prompt, /几何已通过的基线场景/);
                        }
                        const key = { ...scene().objects[0].keys[0], frame: 36, position: [joint && controls.motionRegression !== 'repeat' ? .6 : .4, 0, .8] };
                        return { text: JSON.stringify({ edits: [{ shotId: 'shot1', startFrame: 1, objectId: 'actor', keys: [key] }], cameras: [] }) };
                    }
                    if (stage === '白模构图校正') {
                        assert.equal(options.images.length, 1);
                        assert.equal(path.basename(options.images[0]), '000001.png');
                        assert.deepEqual(await fs.readFile(options.images[0]), await fs.readFile(image));
                        assert.ok(prompt.includes('"blockerId":"wall"') && prompt.includes('"objectId":"actor"'));
                        const shot = scene().shots[0];
                        for (const key of shot.keys)
                            key.position[0] += 1;
                        return { text: JSON.stringify({ shots: [{ id: shot.id, keys: shot.keys }] }) };
                    }
                    if (stage === '白模几何校正') {
                        const actor = scene().objects[0];
                        if (controls.geometry === 'empty-pose')
                            return { text: '{"edits":[]}' };
                        return { text: JSON.stringify({ edits: [{ id: actor.id, dimensions: [.5, .4, ['persistent', 'second-measurement', 'still-failing'].includes(controls.geometry || '') ? 1.65 : 1.7], keys: actor.keys }] }) };
                    }
                    if (stage === '白模结构修订') {
                        const actor = scene().objects[0], edit = { id: actor.id, primitive: 'sphere', dimensions: [.5, .4, 1.7], keys: actor.keys };
                        const reached = ['empty-pose', 'second-measurement', 'still-failing'].includes(controls.geometry || '');
                        const part = { ...actor, id: 'foot', name: '脚尖', parentId: 'actor', dimensions: [.1, .1, .1] };
                        return { text: JSON.stringify({ edits: reached && controls.geometry !== 'still-failing' ? [edit] : [], parts: reached ? [part] : [], contacts: [] }) };
                    }
                    if (stage === '白模几何补正') {
                        const keys = scene().objects[0].keys.map(key => ({ ...key, position: [3, 0, .8] }));
                        const edits = [{ id: 'post', dimensions: [.5, .4, .8], keys }];
                        if (controls.geometry === 'reverted')
                            edits.push({ id: 'actor', dimensions: [.5, .4, 1.6], keys: scene().objects[0].keys });
                        return { text: JSON.stringify({ edits }) };
                    }
                    if (stage === '白模提示词引用修正')
                        return { text: JSON.stringify({ document: controls.repairedHandoff, warnings: [] }) };
                    assert.equal(stage, '白模提示词回流');
                    const layout = JSON.parse(prompt.split('\n本段正式提示词排版与实渲染镜长：').at(-1)!.split('\n')[0]);
                    const handoff = whiteDocument('女孩走向门口，眼神先落在门框，嘴角收紧。', ['@图片1 只确定正式外观。', '@视频1 仅参考动作空间和摄影，不采用代理颜色。']);
                    handoff.shots = layout.shots.map(() => handoff.shots[0]);
                    const content = controls.legacyHandoffText ? { prompt: controls.legacyHandoffText } : { document: controls.handoffDocument ?? handoff };
                    return { text: JSON.stringify({ ...content, warnings: ['采样未覆盖全程表演'], shot_review: controls.handoffReview ?? [] }) };
                } }, previsRenderer: async (input: Parameters<NonNullable<ProductionRuntime['options']['previsRenderer']>>[0]) => {
                renderedScenes.push(structuredClone(input.scene));
                renderCalls++;
                if (controls.occlusion && (renderCalls === 1 || controls.occlusion === 'persistent')) {
                    const directory = path.join(input.directory, 'blocked-' + renderCalls);
                    await fs.mkdir(directory, { recursive: true });
                    await fs.copyFile(image, path.join(directory, '000001.png'));
                    throw new PrevisOcclusionFailure([{ shotId: 'shot1', target: '女孩', objectId: 'actor', blockerId: 'wall', firstFrame: 1, lastFrame: 144 }], directory);
                }
                if (controls.motionRegression && (renderCalls === 2 || controls.motionRegression === 'persistent' && renderCalls === 3)) {
                    const violation = { frame: 36, reason: 'support-gap', measuredMeters: .012 };
                    const check = { kind: 'support' as const, subjectId: 'actor', otherId: 'floor', axis: 'z' as const, start: 1, end: 144, source: '脚底贴住地面', expectedMeters: 0, toleranceMeters: .001,
                        framesChecked: 144, violationCount: 1, firstViolation: violation, worstViolation: violation };
                    const audit = { version: '1.0', status: 'failed' as const, unitScale: 1, checkedFrames: 144, checks: [check] };
                    const auditPath = path.join(input.directory, 'attempt-' + renderCalls, 'audit.json');
                    await fs.mkdir(path.dirname(auditPath), { recursive: true });
                    await fs.writeFile(auditPath, JSON.stringify(audit));
                    throw new PrevisGeometryFailure(audit, auditPath);
                }
                if (controls.frozen && renderCalls === 1 || controls.motionRegression === 'still-frozen' && renderCalls === 3)
                    throw new PrevisMotionFailure([{
                            shotId: 'shot1', beat: input.scene.shots[0].motionBeats![0], firstFrame: 12, lastFrame: 100, cause: 'stationary-proxy'
                        }], [image]);
                if (controls.geometry) {
                    const checks = (input.scene.geometryChecks ?? []).filter(rule => rule.kind === 'dimension').map(rule => {
                        const height = input.scene.objects.find(obj => obj.id === rule.subjectId)!.dimensions[2];
                        const violation = Math.abs(height - rule.expectedMeters) > rule.toleranceMeters ? { frame: 1, reason: 'dimension-mismatch', measuredMeters: height } : null;
                        return { ...rule, framesChecked: 144, violationCount: violation ? 144 : 0, firstViolation: violation, worstViolation: violation };
                    });
                    if (checks.some(row => row.violationCount)) {
                        const audit = { version: '1.0', status: 'failed' as const, unitScale: input.scene.unitScale, checkedFrames: 144, checks };
                        const auditPath = path.join(input.directory, 'attempt-' + renderCalls, 'audit.json');
                        await fs.mkdir(path.dirname(auditPath), { recursive: true });
                        await fs.writeFile(auditPath, JSON.stringify(audit));
                        throw new PrevisGeometryFailure(audit, auditPath);
                    }
                }
                if (controls.failRender > 0) {
                    controls.failRender--;
                    throw Error('renderer disconnected');
                }
                input.signal.throwIfAborted();
                const dir = input.directory;
                await fs.mkdir(dir, { recursive: true });
                const videoPath = path.join(dir, 'preview.mp4'), blendPath = path.join(dir, 'scene.blend'), reportPath = path.join(dir, 'report.json'), logPath = path.join(dir, 'render.log'), previewPath = path.join(dir, '000072.png');
                await fs.writeFile(videoPath, 'fixture mp4: ' + JSON.stringify(input.scene));
                await fs.writeFile(blendPath, 'fixture blend');
                const hashes = { videoHash: promptHash(await fs.readFile(videoPath)), blendHash: promptHash(await fs.readFile(blendPath)) };
                await fs.writeFile(reportPath, JSON.stringify(hashes));
                await fs.writeFile(logPath, 'rendered fixture');
                await fs.copyFile(image, previewPath);
                if (controls.handoffReview) {
                    assert.deepEqual(input.setOnlyShotIds, input.scene.shots.map(s => s.id));
                    const filePath = path.join(dir, 'set-only', '000072.png');
                    await fs.mkdir(path.dirname(filePath), { recursive: true });
                    await sharp({ create: { width: 32, height: 32, channels: 3, background: '#334455' } }).png().toFile(filePath);
                    const previewPaths = [];
                    for (const frame of input.scene.shots.flatMap(s => Object.values(s.qaFrames!))) {
                        const sample = path.join(dir, String(frame).padStart(6, '0') + '.png');
                        await fs.copyFile(image, sample);
                        previewPaths.push(sample);
                    }
                    return { videoPath, blendPath, ...hashes, fps: 24, duration: 6, frameStart: 1, frameEnd: 144, reportPath, logPath, previewPaths, warnings: [],
                        setOnlyFrames: [{ shot: 'shot1', frame: 72, filePath, hash: promptHash(await fs.readFile(filePath)) }] };
                }
                return { videoPath, blendPath, ...hashes, fps: 24, duration: 6, frameStart: 1, frameEnd: 144, reportPath, logPath, previewPaths: [previewPath], warnings: ['夹具未进行物理检查'] };
            } }, active: new Map(), queryControllers: new Map(), busyProjects: new Set(), uid: randomUUID, timestamp: () => new Date().toISOString(), projectRoot: () => projectRoot,
        getProject: () => store.get<ProductionProject>('project', 'p')!, saveProject: (value: ProductionProject) => { store.put('project', 'p', value); return value; },
        resolveAsset: async (_id: string, filename: string) => { const absolute = await fs.realpath(filename); assert(absolute.startsWith(projectRoot + path.sep)); return { filename: absolute, root: projectRoot }; },
        withSubmissionLock: async (key: string, fn: () => Promise<unknown>) => { const previous = locks.get(key) || Promise.resolve(); let release!: () => void; const gate = new Promise<void>(r => { release = r; }); const next = previous.then(() => gate); locks.set(key, next); await previous; try {
            return await fn();
        }
        finally {
            release();
            if (locks.get(key) === next)
                locks.delete(key);
        } }, isClosed: () => false, closeStoreWhenIdle() { },
    } as unknown as ProductionRuntime;
    t.after(async () => { for (const controller of runtime.active.values())
        controller.abort(); controls.release?.(); await until(() => runtime.active.size === 0 && !runtime.busyProjects.size); store.close(); await fs.rm(root, { recursive: true, force: true }); });
    const task = (id: string) => store.get<FramePrevisTask>('frame-previs-task', id)!;
    const settled = async (id: string) => { await until(() => !runtime.active.has(id) && !runtime.busyProjects.has('p')); return task(id); };
    return { runtime, root, projectRoot, image, controls, modelCalls, renderedScenes, renderCalls: () => renderCalls, task, settled, project: () => runtime.getProject('p'), start: () => startFramePrevis(runtime, { projectId: 'p', segmentId: 'segment1' }) };
}
test('an earlier story plans and adopts its white model with frozen script, style and format while preserving the new manuscript', async (t) => {
    const f = await fixture(t), project = f.project(), program = getFrameProgram(project)!;
    const worldStyle = '门厅保持自然尺度与中性日光。';
    project.frame!.selectedBreakdownId = 'adopted-style';
    project.frame!.breakdownCandidates = [{ id: 'adopted-style', title: '门口', createdAt: '', scriptSignature: '', sourceText: project.script,
        settings: { count: 1, targetDurationSec: 6, density: 'balanced', pacing: { stage_weights: [] } }, stageSheet: { ...classroomStageSheet(), worldStyle },
        output: { schema_version: '1.0', title: '门口', logline: '', estimated_duration_sec: 6, characters: [], locations: [], props: [], shots: [], notes: [],
            scenes: [{ id: 'scene', heading: '门口', source_ids: ['S001'], location_id: null, character_ids: [], prop_ids: [], action: project.script, dialogue: [], sound: [] }] } }];
    const story = ensureFrameStory(f.runtime, project);
    program.storySnapshot = structuredClone(story);
    program.dependencySignature = frameProgramDependencySignature(project, program);
    project.script = '另一份未审核的新故事。';
    project.shots = [];
    project.styleGoal = '新版风格';
    project.aspectRatio = '9:16';
    project.skillId = undefined;
    project.skillHash = undefined;
    project.skillSnapshotPath = undefined;
    f.runtime.saveProject(project);
    const signature = framePrevisSourceSignature(project, program, program.segments[0]);
    const started = await f.start(), done = await f.settled(started.id);
    assert.equal(done.status, 'review', done.error);
    const planning = f.modelCalls.find(call => call.stage === '白模计划')!;
    assert.equal(planning.request!.context.script_text, story.scriptText);
    assert.equal(planning.request!.context.aspect_ratio, '16:9');
    assert.equal(planning.request!.camera_style.notes, story.creative.styleGoal);
    assert.match(done.promptDocument?.styleConcept??'', /^门厅保持自然尺度与中性日光[^\n]*写实$/u);
    assert.ok(done.prompt?.startsWith(`风格＋概念：${done.promptDocument?.styleConcept}\n`));
    assert.ok(planning.prompt.includes('附属规则标记'));
    assert.equal(framePrevisSourceSignature(f.project(), getFrameProgram(f.project())!, getFrameProgram(f.project())!.segments[0]), signature);
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    assert.equal(f.project().script, project.script);
    assert.equal(f.project().styleGoal, '新版风格');
    assert.deepEqual(f.project().shots, []);
    assert.equal(getFrameProgram(f.project())!.storySnapshot!.fingerprint, story.fingerprint);
});
test('legacy previs keeps its saved manuscript when the current manuscript changes',async (t)=>{
    const f=await fixture(t),project=f.project(),program=getFrameProgram(project)!;
    assert.equal(program.storySnapshot,undefined);
    project.script='另一份当前正文。';
    f.runtime.saveProject(project);
    const task=await f.start(),done=await f.settled(task.id);
    assert.equal(done.status,'review',done.error);
    assert.equal(f.modelCalls.find(call=>call.stage==='白模计划')!.request!.context.script_text,program.scriptText);
});
test('previs lifecycle uses valid V3 request, complete style rules and real inputs, then atomically adopts matching prompt', async (t) => {
    const f = await fixture(t),project=f.project();
    const directDocument:FrameVideoPromptDocument={version:1,styleConcept:'写实',sceneTitle:'门厅',overview:'女孩走到门口。',references:['@图片1 固定女孩外形。'],notes:[],
        shots:[{number:1,camera:'固定',duration:6,action:'女孩走到门口，指向墙上的告示。\n镜头2｜中景｜2秒｜营业结束。'}]};
    const sourceSegment=getFrameProgram(project)!.segments[0];
    sourceSegment.promptDocument=directDocument;
    sourceSegment.prompt=renderFrameVideoPromptDocument(directDocument);
    f.runtime.saveProject(project);
    const started = await f.start(), done = await f.settled(started.id);
    assert.equal(done.status, 'review', done.error);
    const planning = f.modelCalls.find(call => call.stage === '白模计划')!, handoff = f.modelCalls.find(call => call.stage === '白模提示词回流')!;
    const request = planning.request!, schema = JSON.parse(await fs.readFile(path.resolve('resources/frame/content/blender-previs/assets/request.schema.json'), 'utf8'));
    const validate = new Ajv2020({ strict: false }).compile(schema);
    assert(validate(request), JSON.stringify(validate.errors));
    assert.equal(request.context.source.program_id, 'program1');
    assert.equal(request.context.segments[0].duration, 6);
    assert.equal(request.context.script_text, f.project().script);
    assert.equal(request.context.adopted_assets[0].revision_id, 'r1');
    assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑', '白模计划', '白模提示词回流']);
    assert.deepEqual(f.modelCalls.map(call => call.imageCount), [1, 3, 2]);
    const edit = f.modelCalls[0];
    assert.deepEqual(edit.images, planning.images.slice(0, request.context.adopted_assets.length));
    assert.notEqual(edit.images[0], f.image);
    assert.match(edit.prompt, /"revision_id":"r1"/);
    assert.match(edit.prompt, /对应的 @图片编号标明实图能辨认的局部轮廓/);
    assert.match(planning.prompt, /"source_shot_id":"shot1"[^\n]*?"reference_images":\["@图片1"\]/);
    assert.match(planning.prompt, /连接端全程跟上主体/);
    // The model must distinguish formal appearance references from this shot's rendered view.
    assert.ok(handoff.prompt.includes(JSON.stringify({ image: 2, frame: 72, shot: 'shot1', labels: ['contact'] })));
    for (const call of f.modelCalls) {
        assert(call.prompt.includes('主文件完整规则标记'));
        assert(call.prompt.includes('附属规则标记'));
    }
    for (const call of [planning, handoff])
        assert(call.prompt.includes('人物关系'));
    const original = getFrameProgram(f.project())!;
    assert.equal(original.id, 'program1');
    assert.equal(original.segments[0].previs, undefined);
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    const adopted = getFrameProgram(f.project())!, part = adopted.segments[0];
    assert.equal(adopted.id, original.id);
    assert.equal(f.project().frame!.programs.length, 1);
    assert.equal(part.prompt, done.prompt);
    assert.deepEqual(part.promptDocument, done.promptDocument);
    assert.equal(renderFrameVideoPromptDocument(part.promptDocument!), part.prompt);
    assert.equal(part.promptDocument?.styleConcept, '写实');
    assert.equal(part.previs?.taskId, started.id);
    assert(framePrevisBindingCurrent(f.project(), adopted, part));
    assert.equal(f.task(started.id).status, 'completed');
    assert.equal(framePrevisTasks(f.runtime, 'p')[0].current, true);
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    assert.equal(f.project().frame!.programs.length, 1, 'repeat adoption is idempotent');
    await setFrameRoute(f.runtime, { projectId: 'p', segmentId: part.id, route: 'direct' });
    const direct = getFrameProgram(f.project())!.segments[0];
    assert.equal(direct.prompt, original.segments[0].prompt);
    assert.deepEqual(direct.promptDocument,directDocument);
    assert.equal(frameVideoSegmentPromptDuration(direct),6);
    assert.deepEqual(f.task(started.id).promptDocument, done.promptDocument);
});
test('independent white-model segments exclude predecessor content and only freeze adopted references used by this segment', async (t) => {
    const f = await fixture(t), project = f.project(), program = getFrameProgram(project)!, segment = program.segments[0];
    const previous = { ...structuredClone(segment), id: 'earlier', order: 0, endState: '前段特有状态', prompt: '前段特有画面' };
    segment.order = 1;
    segment.continuityMode = 'independent';
    segment.startState = '本段的起点';
    Object.assign(segment.executionPlan!.localRequest as object, {
        neighbors: { previous: '过时的前段末帧', next: '后段' }, continuity_plan: { start: '过时的前段末帧', previous_actual: '过时的前段末帧', end: '停下' },
        production_context: { approved_shots: [{ id: 'shot1', authority: 'source_range_events_only', owned_source_text: '停下。' }] },
    });
    Object.assign(segment, { routeSnapshots: { direct: { prompt: '过时的路线文稿' } } });
    program.segments.unshift(previous);
    project.assets.push({ ...structuredClone(project.assets[0]), id: 'optional', kind: 'scene', name: '尚无图的场景', revisions: [], adoptedRevisionId: undefined });
    program.dependencySignature = frameProgramDependencySignature(project, program);
    f.runtime.saveProject(project);
    const task = await f.start();
    assert.equal((await f.settled(task.id)).status, 'review');
    const request = f.modelCalls.find(call => call.stage === '白模计划')!.request!;
    assert.deepEqual(request.context.structured_timeline_candidate.neighbors, []);
    const submittedSegment = request.context.segments[0];
    assert.equal(submittedSegment.executionPlan.localRequest.neighbors.previous, '');
    assert.equal(submittedSegment.executionPlan.localRequest.continuity_plan.start, '本段的起点');
    assert.ok(!('routeSnapshots' in submittedSegment));
    assert.equal(request.context.structured_timeline_candidate.segment_shots[0].action, '停下。');
    assert.deepEqual(request.context.adopted_assets.map((row: Json) => row.id), ['a']);
    const next = f.project(), part = getFrameProgram(next)!.segments[1];
    part.continuityMode = 'previous';
    f.runtime.saveProject(next);
    assert.equal(framePrevisTasks(f.runtime, 'p')[0].current, false);
    const retry = await f.start();
    assert.equal((await f.settled(retry.id)).status, 'review');
    const newRequest = f.modelCalls.filter(call => call.stage === '白模计划').at(-1)!.request!;
    assert.equal(newRequest.baseline_plan, null);
    assert.equal(newRequest.context.segments[0].executionPlan.localRequest.continuity_plan.previous_actual, '前段特有状态');
    assert.deepEqual(newRequest.context.structured_timeline_candidate.neighbors.map((row: Json) => [row.id, row.endState]), [['earlier', '前段特有状态']]);
});
test('older direct plans converted to previs use only this segment’s verified intersection with each adopted shot', async (t) => {
    const f = await fixture(t), project = f.project(), program = getFrameProgram(project)!, segment = program.segments[0];
    const before = '鞋底碰到台阶。', crossing = '女孩走到门口，停下。', after = '门轻轻打开。';
    project.script = [before, crossing, after].join('\n');
    program.scriptText = project.script;
    const original = project.shots[0];
    const outside = { ...original, id: 'before-shot', order: 0, sourceBreakdownShotId: 'before', scriptSegment: before, action: before };
    const inside = { ...original, id: 'after-shot', order: 2, sourceBreakdownShotId: 'after', scriptSegment: after, action: '手推门，只开一线。' };
    Object.assign(original, { order: 1, sourceBreakdownShotId: 'crossing', scriptSegment: crossing, action: crossing, prompt: '上个分段的动作：向前走。' });
    project.shots = [outside, original, inside];
    const frame = project.frame!;
    frame.selectedBreakdownId = 'adopted';
    frame.breakdownCandidates = [{ id: 'adopted', title: '门口', createdAt: '', scriptSignature: "" as any, sourceText: project.script,
            settings: { count: 1, targetDurationSec: 6, density: 'balanced', pacing: { stage_weights: [] } },
            output: { schema_version: '1.0', title: '门口', logline: '', estimated_duration_sec: 6, characters: [], locations: [], props: [], scenes: [], notes: [],
                shots: project.shots.map((shot, i) => ({ id: shot.sourceBreakdownShotId!, source_ids: ['S00' + (i + 1)], scene_id: 'scene', duration_sec: 2, visual: shot.action!, dialogue: [], sound: [], continuity: '' })) } }];
    const start = project.script.indexOf('停下。'), afterStart = project.script.indexOf(after);
    segment.sourceShotIds = project.shots.map(shot => shot.id);
    segment.sourceCoordinateSystem = { version: 1, sourceHash: promptHash(project.script), offsetUnit: 'utf16', interval: 'half-open' };
    segment.sourceAbsoluteRanges = [{ unitId: 'S002', start, end: start + 3 }, { unitId: 'S003', start: afterStart, end: project.script.length }];
    assert.equal((segment.executionPlan!.localRequest as Json).production_context, undefined);
    program.inputSignature = frameProgramInputSignature(project);
    f.runtime.saveProject(project);
    const task = await f.start();
    assert.equal((await f.settled(task.id)).status, 'review');
    const request = f.modelCalls.find(call => call.stage === '白模计划')!.request!;
    const scoped = request.context.structured_timeline_candidate.segment_shots;
    assert.deepEqual(scoped.map((shot: Json) => shot.id), [original.id, inside.id]);
    assert.deepEqual([scoped[0].source_text, scoped[0].action, scoped[0].visual], Array(3).fill('停下。'));
    assert.deepEqual(scoped[0].source_binding.ranges, [{ start, end: start + 3 }]);
    assert.equal(scoped[1].action, inside.action, 'the whole adopted shot retains the user’s authored action');
    const cutPrompt = f.modelCalls.find(call => call.stage === '白模叙事剪辑')!.prompt;
    assert.ok(!cutPrompt.includes(before) && !cutPrompt.includes('女孩走到门口') && cutPrompt.includes('停下。'));
});
test('changing the precise source excerpt or boundary state invalidates its rendered white model without deleting it', async (t) => {
    const f = await fixture(t), project = f.project(), part = getFrameProgram(project)!.segments[0];
    part.sourceAbsoluteRanges = [{ unitId: 'u1', start: 0, end: 6 }];
    part.startState = '门开着';
    part.endState = '门边站定';
    f.runtime.saveProject(project);
    const task = await f.start();
    assert.equal((await f.settled(task.id)).status, 'review');
    for (const [key, value] of Object.entries({ startState: '门原先关闭', endState: '二人离开', sourceAbsoluteRanges: [{ unitId: 'u1', start: 2, end: 6 }] })) {
        const revised = structuredClone(project);
        Object.assign(getFrameProgram(revised)!.segments[0], { [key]: value });
        f.runtime.saveProject(revised);
        assert.equal(framePrevisTasks(f.runtime, 'p')[0].current, false, key);
        await assert.rejects(adoptFramePrevis(f.runtime, { projectId: 'p', id: task.id }), /来源已变化/);
        assert.equal(f.task(task.id).status, 'review');
    }
    f.runtime.saveProject(project);
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: task.id });
    assert.equal(getFrameProgram(f.project())!.segments[0].previs?.taskId, task.id);
});
test('an old white model must prove the excerpt against its frozen request or its first adopted revision', async (t) => {
    const f = await fixture(t), project = f.project(), program = getFrameProgram(project)!, segment = program.segments[0], asset = project.assets[0];
    segment.startState = '门开着';
    const frozen = structuredClone(segment), sourceSignature = frameHash({ script: project.script, programScript: program.scriptText, input: program.inputSignature,
        previous: null, style: projectSkillBinding(project), shots: project.shots, notes: program.notes,
        segment: { id: segment.id, duration: segment.duration, sourceShotIds: segment.sourceShotIds, prompt: segment.prompt, plan: segment.executionPlan },
        references: [[asset.id, asset.adoptedRevisionId, asset.description, asset.prompt, asset.revisions[0].imagePath, undefined]] });
    assert.ok(framePrevisTaskSourceCurrent(project, program, segment, 'old', sourceSignature, frozen));
    assert.equal(framePrevisTaskSourceCurrent(project, program, segment, 'old', sourceSignature), false);
    segment.previs = { taskId: 'old', sourceSignature, originalPrompt: segment.prompt, promptHash: promptHash(segment.prompt) } as NonNullable<typeof segment.previs>;
    const revised = structuredClone(program);
    revised.revision = 2;
    project.frame!.programs.push(revised);
    assert.ok(framePrevisTaskSourceCurrent(project, revised, revised.segments[0], 'old', sourceSignature));
    revised.segments[0].startState = '门关着';
    assert.equal(framePrevisTaskSourceCurrent(project, revised, revised.segments[0], 'old', sourceSignature), false);
    assert.equal(framePrevisTaskSourceCurrent(project, revised, revised.segments[0], 'old', sourceSignature, frozen), false);
});
test('white model planning passes source timing as a suggestion without preassigning the resulting cuts', async (t) => {
    const f = await fixture(t), project = f.project(), program = getFrameProgram(project)!;
    const source = '19be71fd-3be7-48f5-ac8e-2cf5f473da1b';
    project.shots[0].id = source;
    program.segments[0].sourceShotIds = [source];
    program.inputSignature = frameProgramInputSignature(project);
    f.runtime.saveProject(project);
    const task = await f.start();
    await f.settled(task.id);
    const planning = f.modelCalls.find(call => call.stage === '白模计划')!;
    assert.deepEqual(planning.request!.context.structured_timeline_candidate.segment_shots.map((shot: Json) => shot.id), [source]);
    assert.ok(planning.prompt.includes(JSON.stringify({ source_shot_id: source }).slice(0, -1) + ',"suggested_seconds":'));
    assert.ok(!planning.prompt.includes('"previs_shot_id"'));
    assert.ok(planning.prompt.includes('在 source_shot_ids 回填涉及的来源 UUID'));
});
for (const legacy of [false, true])
    test(`manual handoff persists ${legacy ? 'an unconfirmed review without observations' : 'observations of the uploaded full frames and their paired set-only plate'} through adoption`, async (t) => {
        const f = await fixture(t);
        f.controls.specialCamera = true;
        const observation = { shotId: 'shot1', frames: [1, 72, 144], action: 'visible', specialCamera: 'visible',
            observation: '镜头穿过门框狭缝，两侧门框夹住女孩的手掌。女孩逐步靠近，手掌在门框前停稳。' };
        if (!legacy)
            f.controls.handoffReview = [observation];
        const started = await f.start(), done = await f.settled(started.id);
        assert.equal(done.status, 'review', done.error);
        const handoff = f.modelCalls.find(call => call.stage === '白模提示词回流')!;
        assert.ok(handoff.schema.required.includes('shot_review'));
        assert.deepEqual(new Set(handoff.schema.properties.shot_review.items.required), new Set(Object.keys(observation)));
        const stored = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
        const expectedPathList = [stored.images[0].path, ...stored.rendered.previewPaths];
        if (!legacy) {
            expectedPathList.push(stored.rendered.setOnlyFrames[0].filePath);
            assert.ok(handoff.prompt.includes(JSON.stringify({ image: 5, shot: 'shot1', frame: 72, pairedImage: 3 })));
        }
        assert.deepEqual(handoff.images, expectedPathList);
        const review = stored.shotReview;
        assert.equal(review.videoHash, stored.rendered.videoHash);
        assert.equal(review.shotCount, 1);
        assert.equal(review.plannedSpecialShotCount, 1);
        assert.equal(review.confirmedSpecialShotCount, legacy ? 0 : 1);
        assert.deepEqual(review.shots, legacy ? [{ shotId: 'shot1', frames: [], action: 'unclear', specialCamera: 'unclear', observation: '' }] : [observation]);
        const taskDirectory = path.join(f.projectRoot, 'frame', 'previs', started.id);
        const evidence = JSON.parse(await fs.readFile(path.join(taskDirectory, 'visual-review.json'), 'utf8'));
        assert.deepEqual(evidence, review);
        assert.equal(getFrameProgram(f.project())!.segments[0].previs, undefined);
        await adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id });
        const selected = getFrameProgram(f.project())!.segments[0];
        assert.deepEqual(selected.textReview?.previsVisualReview, review);
        assert.deepEqual(selected.referenceAssetIds, ['a']);
        assert.equal(selected.previs?.videoPath, stored.rendered.videoPath);
        assert.deepEqual([...selected.prompt.matchAll(/@(图片|视频)\d+/gu)].map(m => m[0]), ['@图片1', '@视频1']);
    });
test('whole-segment reshoot receives the matching render observation for an unreadable cut', async (t) => {
    const f = await fixture(t);
    const observation = '停车时取景落在地面，无法看清展车停稳。';
    f.controls.specialCamera = true;
    f.controls.handoffReview = [{ shotId: 'shot1', frames: [1, 72, 144], action: 'unclear', specialCamera: 'unclear', observation }];
    await f.settled((await f.start()).id);
    const next = await f.start();
    assert.equal((await f.settled(next.id)).status, 'review');
    const request = f.modelCalls.filter(call => call.stage === '白模计划')[1].request!;
    assert.ok(request.review_notes.some((note: Json) => note.shot_id === 'shot1' && note.problem.includes(observation)));
});
for (const reconsider of [false, true])
    test('各镜都顶上限时逐镜复核，可保留等拍或按动作重剪 ' + reconsider, async (t) => {
        const f = await fixture(t), project = f.project();
        project.shots[0].duration = 3;
        project.shots.push({ ...project.shots[0], id: 'shot2', order: 1 });
        project.frame!.scriptSettings = { targetDurationSec: 6, density: 'balanced', count: 1, pacing: { stage_weights: [20, 20, 20, 20, 20] } };
        Object.assign(project.frame!.scriptSettings, { maxShotSeconds: 3 });
        const program = getFrameProgram(project)!;
        program.inputSignature = frameProgramInputSignature(project);
        const { frameProgramDependencySignature } = await import('../src/main/production/frame/dependencies');
        program.dependencySignature = frameProgramDependencySignature(project, program);
        f.runtime.saveProject(project);
        const revised = reconsider ? [38, 64, 42] : [72, 72];
        f.controls.editFrames = [72, 72];
        f.controls.reviewFrames = revised;
        f.controls.planFrames = revised;
        const started = await f.start(), done = await f.settled(started.id);
        assert.equal(done.status, 'review', done.error);
        assert.deepEqual(f.modelCalls.map(call => call.stage), ['白模叙事剪辑', '白模剪辑复核', '白模计划', '白模提示词回流']);
        const [edit, review, plan] = f.modelCalls;
        assert.deepEqual(edit.schema, review.schema);
        assert.equal(edit.imageCount, 1);
        assert.deepEqual(review.images, edit.images);
        assert.doesNotMatch(review.prompt, /"frames":72/);
        assert.match(review.prompt, /prior_visible_beats/);
        const stored = f.runtime.store.get<Json>('frame-previs-task', done.id)!;
        const artifact = JSON.parse(await fs.readFile(path.join(f.projectRoot, 'frame', 'previs', done.id, 'story-edit.json'), 'utf8'));
        assert.deepEqual(artifact, { fps: 24, totalFrames: 144, cuts: stored.storyCuts });
        assert.deepEqual(stored.storyCuts.map((cut: Json) => cut.frames), revised);
        assert.deepEqual(f.renderedScenes[0].shots.map(s => [s.startFrame, s.endFrame]), reconsider ? [[1, 38], [39, 102], [103, 144]] : [[1, 72], [73, 144]]);
        assert.ok(plan.prompt.includes(stored.storyCuts[0].cut_reason));
    });
for (const corrected of [false, true])
    test('叙事剪辑帧数错误只校正一次，连续错误在摄影与渲染前结束 ' + corrected, async (t) => {
        const f = await fixture(t);
        f.controls.editFrames = [37, 64, 42];
        f.controls.repairedFrames = corrected ? [38, 64, 42] : [37, 64, 42];
        f.controls.planFrames = [38, 64, 42];
        const started = await f.start(), done = await f.settled(started.id);
        const expected = ['白模叙事剪辑', '白模剪辑校正'];
        if (corrected)
            expected.push('白模计划', '白模提示词回流');
        assert.deepEqual(f.modelCalls.map(call => call.stage), expected);
        const [initial, repair] = f.modelCalls;
        assert.deepEqual(repair.schema, initial.schema);
        assert.equal(initial.imageCount, 1);
        assert.deepEqual(repair.images, initial.images);
        assert.match(repair.prompt, /143 帧.*144 帧/);
        assert.equal(f.renderCalls(), corrected ? 1 : 0);
        const stored = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
        if (corrected) {
            assert.equal(done.status, 'review', done.error);
            assert.deepEqual(stored.storyCuts.map((cut: Json) => cut.frames), [38, 64, 42]);
        }
        else {
            assert.equal(done.status, 'failed');
            assert.match(done.error!, /143 帧.*144 帧/);
            assert.equal(stored.storyCuts, undefined);
            assert.equal(stored.scene, undefined);
            assert.equal(done.videoPath, undefined);
        }
    });
test('摄影场景移动已定切点时拒渲，重试继续使用已保存的原剪辑与逐镜依据', async (t) => {
    const f = await fixture(t), frames = [38, 64, 42];
    f.controls.editFrames = frames;
    f.controls.planFrames = [40, 62, 42];
    const started = await f.start(), failed = await f.settled(started.id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error!, /第 1–38 帧.*第 1–40 帧/);
    assert.equal(f.renderCalls(), 0);
    assert.equal(failed.videoPath, undefined);
    const dir = path.join(f.projectRoot, 'frame', 'previs', started.id), before = await fs.readFile(path.join(dir, 'story-edit.json'), 'utf8');
    const record = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
    assert.deepEqual(record.storyCuts, JSON.parse(before).cuts);
    assert.equal(record.scene, undefined);
    f.controls.planFrames = frames;
    f.controls.editFrames = [144];
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    const resumed = await f.settled(started.id);
    assert.equal(resumed.status, 'review', resumed.error);
    assert.equal(f.renderCalls(), 1);
    assert.deepEqual(f.modelCalls.map(call => call.stage), ['白模叙事剪辑', '白模计划', '白模计划', '白模提示词回流']);
    assert.equal(await fs.readFile(path.join(dir, 'story-edit.json'), 'utf8'), before);
    assert.deepEqual(f.renderedScenes[0].shots.map(s => [s.startFrame, s.endFrame]), [[1, 38], [39, 102], [103, 144]]);
});
test('取消正在等待的叙事剪辑后保留原段，恢复时重新取回未完成的剪辑', async (t) => {
    const f = await fixture(t);
    f.controls.waitStage = '白模叙事剪辑';
    const started = await f.start();
    await until(() => f.modelCalls.some(call => call.stage === '白模叙事剪辑'));
    cancelFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    const stopped = await f.settled(started.id);
    assert.equal(stopped.status, 'cancelled');
    assert.equal(f.renderCalls(), 0);
    assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑']);
    assert.equal(getFrameProgram(f.project())!.segments[0].previs, undefined);
    delete f.controls.waitStage;
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    const resumed = await f.settled(started.id);
    assert.equal(resumed.status, 'review', resumed.error);
    assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑', '白模叙事剪辑', '白模计划', '白模提示词回流']);
    assert.equal(f.renderCalls(), 1);
});
test('previs accepts the complete shared instruction capacity as characters and rejects overflow before creating a task', async (t) => {
    const f = await fixture(t), notes = '🌧'.repeat(FRAME_PRODUCT_CAPACITY.instructionChars);
    const started = await startFramePrevis(f.runtime, { projectId: 'p', segmentId: 'segment1', notes });
    const done = await f.settled(started.id);
    assert.equal(done.status, 'review', done.error);
    const planning = f.modelCalls.find(call => call.stage === '白模计划')!;
    assert.equal(done.notes, notes);
    assert.equal(planning.request!.instruction, notes);
    assert.equal(planning.request!.review_notes[0].problem, notes);
    assert(planning.prompt.includes(notes));
    await assert.rejects(startFramePrevis(f.runtime, { projectId: 'p', segmentId: 'segment1', notes: notes + '字' }), /产品容量/);
    assert.equal(f.runtime.store.list('frame-previs-task').length, 1);
});
test('current adopted appearance images are reused atomically for white-model planning', async (t) => {
        const f = await fixture(t), project = f.project(), program = getFrameProgram(project)!;
        const selected = project.assets[0], parent = structuredClone(selected), extra = structuredClone(selected);
        parent.id = 'parent';
        parent.name = '母图';
        parent.adoptedRevisionId = parent.revisions[0].id = 'parent1';
        extra.id = 'out-of-scope';
        extra.name = '未选素材';
        delete extra.adoptedRevisionId;
        selected.parentAssetId = parent.id;
        selected.revisions[0].sourceRevisionIds = ['parent1'];
        project.assets.push(parent, extra);
        program.inputSignature = frameProgramInputSignature(project);
        program.dependencySignature = frameProgramDependencySignature(project, program);
        f.runtime.saveProject(project);
        assert.equal(frameStageReady(f.project(), 'assets'), true);
        const action = { projectId: 'p', segmentId: 'segment1', notes: '维持画面和母图' };
        const refs = [{ assetId: 'parent', revisionId: 'parent1' }, { assetId: 'a', revisionId: 'r1' }];
        for (const approved of [refs.slice(0, 1), [refs[0], { assetId: 'a', revisionId: 'stale' }]]) {
            await assert.rejects(handleFrameAction('frame.previs.generate', { ...action, reviewedReferences: approved }, f.runtime), /核对|变化/);
            assert.deepEqual(f.project(), project);
            assert.equal(f.runtime.store.list('frame-previs-task').length, 0);
            assert.equal(f.modelCalls.length, 0);
        }
        const originalBytes = await fs.readFile(f.image);
        await fs.unlink(f.image);
        for (const failure of ['missing', 'corrupt'] as const) {
            if (failure === 'corrupt')
                await fs.writeFile(f.image, 'fixture with invalid image bytes');
            const reason = /核对|变化/;
            await assert.rejects(handleFrameAction('frame.previs.generate', { ...action, reviewedReferences: refs }, f.runtime), reason);
            assert.deepEqual(f.project(), project);
            assert.equal(f.runtime.store.list('frame-previs-task').length, 0);
            assert.equal(f.modelCalls.length, 0);
            assert.equal(f.runtime.busyProjects.size, 0);
            assert.deepEqual(await fs.readdir(path.join(f.projectRoot, 'frame', 'previs')).catch(() => []), []);
        }
        await fs.writeFile(f.image, originalBytes);
        const task = await handleFrameAction('frame.previs.generate', action, f.runtime) as FramePrevisTask;
        const done = await f.settled(task.id);
        assert.equal(done.status, 'review', done.error);
        const saved = f.project(), revised = saved.assets.find(a => a.id === 'a')!, revisedParent = saved.assets.find(a => a.id === 'parent')!;
        assert.equal(revised.adoptedRevisionId, 'r1');
        assert.equal(revisedParent.adoptedRevisionId, 'parent1');
        assert.equal(revised.revisions.at(-1)!.imagePath, selected.revisions[0].imagePath);
        assert.deepEqual(revised.revisions.at(-1)!.sourceRevisionIds, ['parent1']);
        assert.deepEqual(saved.assets.find(a => a.id === 'out-of-scope'), extra);
        assert.equal(frameStageReady(saved, 'assets'), true);
        assert.equal(frameProgramCurrent(saved, getFrameProgram(saved)!), true);
        assert.equal(saved.frame!.selectedProgramId, program.id);
        const record = f.runtime.store.get<Json>('frame-previs-task', task.id)!;
        assert.deepEqual(record.images.map((img: Json) => [img.id, img.revisionId, img.sourcePath]), [['a', revised.adoptedRevisionId, f.image]]);
        assert.deepEqual(f.modelCalls.map(call => call.stage), ['白模叙事剪辑', '白模计划', '白模提示词回流']);
        assert.equal(getFrameProgram(saved)!.segments[0].previs, undefined);
        await adoptFramePrevis(f.runtime, { projectId: 'p', id: task.id });
        assert.equal(getFrameProgram(f.project())!.segments[0].previs?.taskId, task.id);
});
test('previs uses the adopted asset when an older formal reference is different', async (t) => {
    const f = await fixture(t), project = f.project(), asset = project.assets[0];
    const official = path.join(f.projectRoot, 'official.png');
    await sharp({ create: { width: 32, height: 32, channels: 3, background: '#334455' } }).png().toFile(official);
    asset.revisions.push({ ...asset.revisions[0], id: 'official', number: 2, imagePath: official });
    asset.referenceRevisionId = 'official';
    project.frame!.programs[0].inputSignature = frameProgramInputSignature(project);
    f.runtime.saveProject(project);
    const started = await f.start(), done = await f.settled(started.id);
    assert.equal(done.status, 'review', done.error);
    const saved = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
    assert.equal(saved.images[0].revisionId, 'r1');
    assert.equal(saved.images[0].sourcePath, f.image);
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    assert.equal(getFrameProgram(f.project())!.segments[0].previs!.taskId, started.id);
});
test('explicit automatic draft adopts a checked previs candidate without recording human confirmation', async (t) => {
    const f = await fixture(t), started = await f.start();
    assert.equal((await f.settled(started.id)).status, 'review');
    const dispatches: string[] = [];
    f.runtime.options.core.runFrame = async () => ({ text: JSON.stringify({ passed: true, detail: '已检查实际白模采样与当前计划，等待人工预览采用。', selectedId: '' }) });
    const automation = createFrameAutomation(f.runtime, async (request) => { dispatches.push(request.action); assert.equal(request.action, 'frame.previs.adopt'); return adoptFramePrevis(f.runtime, request.payload || {}); });
    await automation.action('frame.automation.start', { projectId: 'p', maxSubmissions: 2, maxModelCalls: 10 });
    await until(() => f.task(started.id).status === 'completed' || f.project().frame!.automation?.status === 'paused');
    assert.equal(f.project().frame!.automation?.status, 'running', f.project().frame!.automation?.detail);
    assert.deepEqual(dispatches, ['frame.previs.adopt']);
    assert.equal(f.task(started.id).status, 'completed');
    assert.equal(getFrameProgram(f.project())!.segments[0].previs!.taskId, started.id);
    assert.equal(f.project().frame!.automation?.previsAdoption, 'automatic-draft');
});
test('automatic draft retains a checked previs candidate when story changes need human adoption', async (t) => {
    const f = await fixture(t), started = await f.start();
    await f.settled(started.id);
    const task = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
    task.plan.change_proposals = [{ requires_user_adoption: true, kind: 'story' }];
    f.runtime.store.put('frame-previs-task', task.id, task);
    f.runtime.options.core.runFrame = async () => ({ text: JSON.stringify({ passed: true, detail: '采样已检查', selectedId: '' }) });
    const automation = createFrameAutomation(f.runtime, async (request) => { assert.equal(request.action, 'frame.previs.adopt'); return adoptFramePrevis(f.runtime, request.payload || {}); });
    await automation.action('frame.automation.start', { projectId: 'p', maxSubmissions: 2, maxModelCalls: 10 });
    await until(() => f.project().frame!.automation?.status === 'paused');
    assert.match(f.project().frame!.automation!.detail, /未采用的剧情或时长变更/);
    assert.equal(f.task(started.id).status, 'review');
    assert.equal(getFrameProgram(f.project())!.segments[0].previs, undefined);
});
for (const policy of [undefined, 'manual'] as const)
    test(`historical previs adoption policy ${policy || 'missing'} retains manual review`, async (t) => {
        const f = await fixture(t), started = await f.start();
        await f.settled(started.id);
        f.runtime.options.core.runFrame = async () => ({ text: JSON.stringify({ passed: true, detail: '当前采样检查完成', selectedId: '' }) });
        const automation = createFrameAutomation(f.runtime, async () => { throw Error('manual policy must not adopt'); });
        f.runtime.busyProjects.add('p');
        await automation.action('frame.automation.start', { projectId: 'p', maxSubmissions: 2, maxModelCalls: 10 });
        const project = f.project();
        if (policy)
            project.frame!.automation!.previsAdoption = policy;
        else
            delete project.frame!.automation!.previsAdoption;
        f.runtime.saveProject(project);
        f.runtime.busyProjects.delete('p');
        automation.tick();
        await until(() => f.project().frame!.automation?.status === 'paused');
        assert.match(f.project().frame!.automation!.detail, /人工预览/);
        assert.equal(f.task(started.id).status, 'review');
        assert.equal(getFrameProgram(f.project())!.segments[0].previs, undefined);
    });
for (const mode of ['matched', 'legacy', 'different-video'])
    test(`automatic previs review attaches matching observations and pauses for manual adoption (${mode})`, async (t) => {
        const legacy = mode === 'legacy', f = await fixture(t);
        if (!legacy) {
            f.controls.specialCamera = true;
            f.controls.handoffReview = [{ shotId: 'shot1', frames: [1, 72, 144], action: 'visible', specialCamera: 'unclear',
                    observation: '女孩靠近门框时停住，门框边缘被手掌遮住，无法判断狭缝的层次。' }];
        }
        const started = await f.start();
        assert.equal((await f.settled(started.id)).status, 'review');
        const stored = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
        if (legacy) {
            delete stored.scene;
            delete stored.shotReview;
        }
        if (mode === 'different-video')
            stored.shotReview.videoHash = promptHash('a previous candidate');
        const expectedReview = mode === 'matched' ? stored.shotReview : undefined;
        f.runtime.store.put('frame-previs-task', started.id, stored);
        const dispatches: string[] = [];
        let reviewedSamples: Json[] | undefined;
        f.runtime.options.core.runFrame = async (_directory: string, prompt: string, _schema: unknown, options: Json) => {
            const review = JSON.parse(prompt.split('待检查数据：')[1].split('\n实际附图')[0]);
            reviewedSamples = review.samples;
            assert.equal(review.taskId, started.id);
            assert.equal(review.videoHash, stored.rendered.videoHash);
            assert.deepEqual(review.shotReview, expectedReview);
            assert.deepEqual(options.images, [...stored.previewPaths, ...(stored.rendered.setOnlyFrames ?? []).map((item: Json) => item.filePath)]);
            if (!legacy)
                assert.deepEqual(review.setOnlySamples, [{ image: options.images.length, shot: 'shot1', frame: 72, pairedImage: stored.previewPaths.findIndex((file: string) => path.basename(file) === '000072.png') + 1 }]);
            return { text: JSON.stringify({ passed: true, detail: '已检查实际白模采样与当前计划，等待人工预览采用。', selectedId: '' }) };
        };
        const automation = createFrameAutomation(f.runtime, async (request) => { dispatches.push(request.action); throw Error('unexpected ' + request.action); });
        f.runtime.busyProjects.add('p');
        await automation.action('frame.automation.start', { projectId: 'p', maxSubmissions: 2, maxModelCalls: 10 });
        const project = f.project();
        project.frame!.automation!.previsAdoption = 'manual';
        f.runtime.saveProject(project);
        f.runtime.busyProjects.delete('p');
        automation.tick();
        await until(() => f.project().frame!.automation?.status === 'paused');
        assert.match(f.project().frame!.automation!.detail, /人工预览/);
        assert.deepEqual(dispatches, []);
        assert.equal(f.task(started.id).status, 'review');
        assert.equal(getFrameProgram(f.project())!.segments[0].previs, undefined);
        const peak = stored.previewPaths.findIndex((file: string) => path.basename(file) === '000072.png');
        assert(peak >= 0);
        assert.deepEqual(reviewedSamples?.[peak], legacy ? { image: peak + 1 } : { image: peak + 1, frame: 72, shot: 'shot1', labels: ['contact'] });
        const audit = f.runtime.store.list<Json>('frame-automatic-review').find(row => row.stage === 'previs')!;
        assert.equal(audit.runId, f.project().frame!.automation!.id);
        assert.equal(audit.taskId, started.id);
        assert.equal(audit.videoHash, stored.rendered.videoHash);
        assert.deepEqual(audit.shotReview, expectedReview);
        assert.deepEqual(f.runtime.store.get<Json>('frame-previs-task', started.id)!.shotReview, stored.shotReview);
        if (mode !== 'different-video') {
            await adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id });
            const segment = getFrameProgram(f.project())!.segments[0];
            assert.equal(segment.previs!.taskId, started.id);
            assert.deepEqual(segment.textReview?.previsVisualReview, expectedReview);
        }
    });
for (const format of [{ ratio: '9:16', width: 720, height: 1280 }, { ratio: '1:1', width: 720, height: 720 }, { ratio: undefined, preset: 'portrait', width: 720, height: 1280 }] as const)
    test(`previs preserves ${format.ratio || 'legacy portrait'} project framing throughout planning and rendering`, async (t) => {
        const f = await fixture(t), project = f.project();
        project.aspectRatio = format.ratio as any;
        project.exportPreset = 'preset' in format ? format.preset : undefined;
        project.frame!.programs[0].inputSignature = frameProgramInputSignature(project);
        f.runtime.saveProject(project);
        const started = await f.start(), done = await f.settled(started.id);
        assert.equal(done.status, 'review', done.error);
        const saved = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
        assert.deepEqual(saved.request.context.resolution, { width: format.width, height: format.height });
        assert.equal(saved.scene.width, format.width);
        assert.equal(saved.scene.height, format.height);
        assert.equal(f.renderCalls(), 1);
    });
test('custom canvas uses its actual ratio and changing it invalidates the old white model', async (t) => {
    const f = await fixture(t), project = f.project();
    project.canvasSize = { width: 2048, height: 1024 };
    project.frame!.programs[0].inputSignature = frameProgramInputSignature(project);
    f.runtime.saveProject(project);
    const started = await f.start(), done = await f.settled(started.id);
    assert.equal(done.status, 'review', done.error);
    const saved = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
    assert.equal(saved.request.context.aspect_ratio, '2:1');
    assert.deepEqual(saved.request.context.resolution, { width: 1280, height: 640 });
    assert.equal(saved.scene.width, 1280);
    assert.equal(saved.scene.height, 640);
    const changed = f.project();
    changed.canvasSize = { width: 2048, height: 1536 };
    f.runtime.saveProject(changed);
    await assert.rejects(adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id }), /变化/);
});
test('duplicate clicks reuse the running task and make one planning request', async (t) => {
    const f = await fixture(t);
    f.controls.waitStage = '白模计划';
    const first = await f.start();
    await until(() => f.modelCalls.some(call => call.stage === '白模计划'));
    const second = await f.start();
    assert.equal(second.id, first.id);
    assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑', '白模计划']);
    assert.equal(f.runtime.store.list('frame-previs-task').length, 1);
    f.controls.release?.();
    assert.equal((await f.settled(first.id)).status, 'review');
    assert.equal(f.renderCalls(), 1);
});
test('failed render resumes from persisted scene without another model plan', async (t) => {
    const f = await fixture(t);
    f.controls.failRender = 1;
    const started = await f.start(), failed = await f.settled(started.id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error!, /renderer disconnected/);
    assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑', '白模计划']);
    const saved = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
    assert(saved.scene);
    assert(saved.plan);
    assert.equal(saved.rendered, undefined);
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    const resumed = await f.settled(started.id);
    assert.equal(resumed.status, 'review', resumed.error);
    assert.equal(f.renderCalls(), 2);
    assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑', '白模计划', '白模提示词回流']);
});
test('geometry repair retains the current script, images, shots, style and task identity through prompt handoff', async (t) => {
    const f = await fixture(t);
    f.controls.geometry = 'correctable';
    const started = await f.start(), done = await f.settled(started.id);
    assert.equal(done.status, 'review', done.error);
    assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑', '白模计划', '白模几何校正', '白模提示词回流']);
    for (const call of f.modelCalls)
        assert.equal(call.identity, started.id);
    const repair = f.modelCalls.find(call => call.stage === '白模几何校正')!, request = f.modelCalls.find(call => call.stage === '白模计划')!.request!;
    assert.equal(repair.imageCount, 1);
    assert.ok(repair.prompt.includes(request.context.source.program_id));
    assert.match(repair.prompt, /"revision_id":"r1"/);
    assert.equal(request.context.script_text, f.project().script);
    assert.equal(request.context.source.program_id, 'program1');
    assert.equal(request.context.adopted_assets[0].revision_id, 'r1');
    assert.doesNotMatch(repair.prompt, /主文件完整规则标记|附属规则标记|# 两条制作路线共用/);
    assert.match(repair.prompt, /dimension-mismatch/);
    assert.match(repair.prompt, /"measuredMeters":1.6/);
    const [before, after] = f.renderedScenes;
    assert.equal(f.renderCalls(), 2);
    assert.equal(before.objects[0].dimensions[2], 1.6);
    const expected = structuredClone(before);
    expected.objects[0].dimensions[2] = 1.7;
    assert.deepEqual(after, expected, 'repair changes the failing measurement and preserves cameras, timing, keys, subject and rule');
    assert.ok(f.modelCalls.find(call => call.stage === '白模提示词回流')!.prompt.includes(JSON.stringify(after)));
    assert.equal(f.runtime.store.list('frame-previs-task').length, 1);
    assert.equal(getFrameProgram(f.project())!.segments[0].previs, undefined);
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    assert.equal(getFrameProgram(f.project())!.segments[0].previs!.taskId, started.id);
});
test('a geometry repair must affect each failed pair or its world-space ancestors', () => {
    const input = scene(), actor = input.objects[0];
    input.objects.push({ ...actor, id: 'hand', parentId: actor.id }, { ...actor, id: 'door' }, { ...actor, id: 'wall' });
    const failures = [['hand', 'door'], ['door', 'wall']].map(([subjectId, otherId]) => ({ kind: 'collision' as const, subjectId, otherId, axis: 'z' as const, expectedMeters: 0, toleranceMeters: .001, start: 1, end: 1, source: 'test', framesChecked: 1, violationCount: 1, firstViolation: null, worstViolation: null }));
    assert.deepEqual(untouchedPrevisFailures(input, new Set(['actor']), failures), [failures[1]]);
    assert.deepEqual(untouchedPrevisFailures(input, new Set(['door']), failures), []);
    const assembly = { ...failures[0], kind: 'dimension' as const, subjectId: 'actor', otherId: 'actor' };
    assert.deepEqual(untouchedPrevisFailures(input, new Set(['hand']), [assembly]), []);
});
test('a second geometry failure retries an empty structural response once and never approves it', async (t) => {
    const f = await fixture(t);
    f.controls.geometry = 'persistent';
    const started = await f.start(), failed = await f.settled(started.id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error!, /可执行的修改/);
    assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑', '白模计划', '白模几何校正', '白模结构修订', '白模结构修订']);
    assert.equal(f.renderCalls(), 2);
    assert.equal(failed.videoPath, undefined);
    assert.equal(failed.prompt, undefined);
    const directory = path.join(f.projectRoot, 'frame', 'previs', started.id, 'render');
    const heights = await Promise.all([1, 2].map(async (attempt) => {
        const evidence = JSON.parse(await fs.readFile(path.join(directory, 'attempt-' + attempt, 'audit.json'), 'utf8'));
        return evidence.checks[0].firstViolation.measuredMeters;
    }));
    assert.deepEqual(heights, [1.6, 1.65]);
    await assert.rejects(adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id }));
    const program = getFrameProgram(f.project())!;
    assert.equal(program.id, 'program1');
    assert.equal(program.segments[0].previs, undefined);
});
for (const mode of ['empty-pose', 'second-measurement', 'still-failing'] as const) {
    test('structural correction uses the measured baseline and renders it again: ' + mode, async (t) => {
        const f = await fixture(t);
        f.controls.geometry = mode;
        const task = await f.start(), done = await f.settled(task.id);
        const calls = f.modelCalls.filter(row => row.stage === '白模结构修订');
        assert.equal(calls.length, 1);
        assert.equal(calls[0].imageCount, 1);
        assert.ok(calls[0].prompt.includes('dimension-mismatch'));
        assert.equal(f.renderCalls(), mode === 'empty-pose' ? 2 : 3);
        assert.deepEqual(f.renderedScenes.at(-1)!.shots, f.renderedScenes[0].shots);
        assert.ok(f.renderedScenes.at(-1)!.objects.some(part => part.id === 'foot'));
        if (mode === 'still-failing') {
            assert.equal(done.status, 'failed');
            assert.match(done.error!, /尺寸偏差/);
            assert.equal(done.videoPath, undefined);
            assert.ok(!f.modelCalls.some(c => c.stage === '白模提示词回流'));
        }
        else
            assert.equal(done.status, 'review', done.error);
    });
}
for (const mode of ['partial', 'reverted'] as const) {
    test('a partial geometry repair gets one source-bound supplement: ' + mode, async (t) => {
        const f = await fixture(t);
        f.controls.geometry = mode;
        const started = await f.start(), finished = await f.settled(started.id);
        const supplement = f.modelCalls.filter(c => c.stage === '白模几何补正');
        assert.equal(supplement.length, 1);
        assert.equal(supplement[0].imageCount, 1);
        assert.match(supplement[0].prompt, /dimension-mismatch/);
        const base = path.join(f.projectRoot, 'frame', 'previs', started.id);
        const first = JSON.parse(await fs.readFile(path.join(base, 'geometry-repair.json'), 'utf8'));
        assert.deepEqual(first.untouched, [{ subjectId: 'post', otherId: '' }]);
        const second = JSON.parse(await fs.readFile(path.join(base, 'geometry-repair-supplement.json'), 'utf8'));
        assert.deepEqual(second.missed.map((r: Json) => r.subjectId), ['post']);
        if (mode === 'partial') {
            assert.equal(finished.status, 'review', finished.error);
            assert.deepEqual(second.untouched, []);
            assert.equal(f.renderCalls(), 2);
            const corrected = f.renderedScenes[1];
            assert.deepEqual(corrected.objects.map(obj => obj.dimensions[2]), [1.7, .8]);
            assert.deepEqual(corrected.geometryChecks, f.renderedScenes[0].geometryChecks);
        }
        else {
            assert.equal(finished.status, 'failed');
            assert.match(finished.error!, /遗漏 1 项.*actor/);
            assert.deepEqual(second.untouched, [{ subjectId: 'actor', otherId: '' }]);
            assert.equal(f.renderCalls(), 1);
            assert.equal(finished.videoPath, undefined);
            assert.deepEqual(f.runtime.store.get<Json>('frame-previs-task', started.id)!.scene, f.renderedScenes[0]);
        }
    });
}
test('a new revision receives the last Blender measurements alongside user notes', async (t) => {
    const f = await fixture(t);
    f.controls.geometry = 'persistent';
    const previous = await f.start();
    assert.equal((await f.settled(previous.id)).status, 'failed');
    f.controls.geometry = 'correctable';
    const next = await startFramePrevis(f.runtime, { projectId: 'p', segmentId: 'segment1', notes: '保留机位' });
    assert.equal((await f.settled(next.id)).status, 'review');
    const request = f.modelCalls.filter(call => call.stage === '白模计划').at(-1)!.request!;
    assert.equal(request.operation, 'revise');
    assert.equal(request.review_notes[0].problem, '保留机位');
    assert.match(request.review_notes[1].problem, /"subject":"actor"/);
    assert.match(request.review_notes[1].problem, /"measuredMeters":1\.65/);
    assert.match(request.review_notes[1].problem, /"expectedMeters":1\.7/);
});
for (const change of ['shot', 'frozen-style-file'] as const) {
    test('changes to ' + change + ' during geometry correction stop the stale render and handoff', async (t) => {
        const f = await fixture(t);
        f.controls.geometry = 'correctable';
        f.controls.waitStage = '白模几何校正';
        const started = await f.start();
        await until(() => f.modelCalls.some(call => call.stage === '白模几何校正'));
        if (change === 'frozen-style-file')
            await fs.appendFile(path.join(f.projectRoot, 'style', 'rules', 'acting.md'), '改用远景观察停顿。');
        else {
            const project = f.project();
            project.shots[0].prompt = '女孩从远处走来，镜头留在门内。';
            f.runtime.saveProject(project);
        }
        f.controls.release?.();
        const failed = await f.settled(started.id);
        assert.equal(failed.status, 'failed');
        assert.match(failed.error!, /来源已变化|Skill 内容已变化/);
        assert.equal(f.renderCalls(), 1);
        assert.equal(failed.videoPath, undefined);
        assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑', '白模计划', '白模几何校正']);
        assert.equal(getFrameProgram(f.project())!.segments[0].previs, undefined);
    });
}
test('cancel during prompt handoff retains rendered files and resume does not rerender', async (t) => {
    const f = await fixture(t);
    f.controls.waitStage = '白模提示词回流';
    const started = await f.start();
    await until(() => f.modelCalls.some(call => call.stage === '白模提示词回流'));
    cancelFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    const stopped = await f.settled(started.id);
    assert.equal(stopped.status, 'cancelled');
    assert(stopped.videoPath);
    assert.equal(f.renderCalls(), 1);
    f.controls.waitStage = undefined;
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    assert.equal((await f.settled(started.id)).status, 'review');
    assert.equal(f.renderCalls(), 1);
    assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑', '白模计划', '白模提示词回流', '白模提示词回流']);
});
test('edited prompt invalidates completed candidate without overwriting its history', async (t) => {
    const f = await fixture(t), started = await f.start();
    assert.equal((await f.settled(started.id)).status, 'review');
    await handleFrameAction('frame.program.save', { projectId: 'p', programId: 'program1', segmentId: 'segment1', prompt: '@图片1 女孩停在门口，改用远景观察。' }, f.runtime);
    const edited = getFrameProgram(f.project())!;
    assert.equal(edited.id, 'program1');
    assert.equal(f.project().frame!.programs.length,1);
    assert.equal(framePrevisTasks(f.runtime, 'p')[0].current, false);
    await assert.rejects(adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id }), /来源已变化/);
    assert.equal(getFrameProgram(f.project())!.id, edited.id);
    assert.equal(f.task(started.id).status, 'review');
});
test('changed asset version or original image bytes block adoption while retaining candidate', async (t) => {
    for (const change of ['revision', 'bytes'] as const) {
        const f = await fixture(t), started = await f.start();
        assert.equal((await f.settled(started.id)).status, 'review');
        if (change === 'revision') {
            const project = f.project();
            project.assets[0].revisions.push({ ...project.assets[0].revisions[0], id: 'r2', number: 2 });
            project.assets[0].adoptedRevisionId = 'r2';
            f.runtime.saveProject(project);
        }
        else
            await fs.appendFile(f.image, 'edited');
        await assert.rejects(adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id }), /变化/);
        assert.equal(f.project().frame!.programs.length, 1);
        assert.equal(f.task(started.id).status, 'review');
    }
});
test('historical white model can be explicitly adopted while preserving its old source and becoming current', async (t) => {
    const f = await fixture(t), started = await f.start();
    assert.equal((await f.settled(started.id)).status, 'review');
    const historical = f.task(started.id);
    historical.sourceSignature = 'older-source-signature';
    f.runtime.store.put('frame-previs-task', historical.id, historical);
    await assert.rejects(adoptFramePrevis(f.runtime, { projectId: 'p', id: historical.id }), /历史白模/);
    const project = await adoptFramePrevis(f.runtime, { projectId: 'p', id: historical.id, acceptHistorical: true });
    const program = getFrameProgram(project)!, segment = program.segments[0];
    assert.ok(framePrevisBindingCurrent(project, program, segment));
    assert.equal(segment.previs?.acceptedHistorical?.sourceSignature, 'older-source-signature');
    assert.equal(segment.previs?.acceptedHistorical?.promptHash, promptHash(segment.prompt));
    assert.equal(segment.previs?.acceptedHistorical?.duration, segment.duration);
    assert.equal(f.task(historical.id).status, 'completed');
});
test('route switching preserves both program histories and each route planning settings', async (t) => {
    const f = await fixture(t), project = f.project(), white = getFrameProgram(project)!;
    white.planningSettings = { notes: '白模接触细节', referenceAssetIds: ['a'] };
    project.frame!.programs.unshift({ ...structuredClone(white), id: 'direct-program', route: 'direct', dependencySignature: 'stale-image-binding', planningSettings: { notes: '图片路线近景', referenceAssetIds: ['a'] }, segments: white.segments.map(s => ({ ...s, route: 'direct', prompt: '@图片1 女孩走向门口。' })) });
    f.runtime.saveProject(project);
    await setFrameRoute(f.runtime, { projectId: 'p', route: 'direct' });
    assert.equal(getFrameProgram(f.project())!.id, 'direct-program');
    assert.equal(f.project().frame!.routePlanning!.previs!.notes, '白模接触细节');
    await setFrameRoute(f.runtime, { projectId: 'p', route: 'previs' });
    assert.equal(getFrameProgram(f.project())!.id, 'program1');
    assert.equal(f.project().frame!.routePlanning!.direct!.notes, '图片路线近景');
    assert.equal(f.project().frame!.programs.length, 2);
    await assert.rejects(setFrameRoute(f.runtime, { projectId: 'p', route: 'text' }), /制作路线无效/);
    await setFrameRoute(f.runtime, { projectId: 'p', route: 'previs' });
    assert.equal(getFrameProgram(f.project())!.id, 'program1');
    assert.equal(f.project().frame!.programs.length, 2);
});
test('routes restore each manually selected version, ignore repeated selections and recover a deleted preference',async t=>{
    const f=await fixture(t),project=f.project(),frame=project.frame!,white=getFrameProgram(project)!;
    const version=(id:string,route:'previs'|'direct',revision:number)=>({...structuredClone(white),id,route,revision});
    frame.programs.push(version('white-later','previs',2),version('direct-old','direct',3),version('direct-new','direct',4));
    f.runtime.saveProject(project);
    const chooseRoute=(route:'direct'|'previs')=>setFrameRoute(f.runtime,{projectId:'p',route});
    const chosen=()=>getFrameProgram(f.project())?.id;
    await chooseRoute('previs');assert.equal(chosen(),white.id);
    await chooseRoute('direct');assert.equal(chosen(),'direct-new','legacy projects use the existing fallback');
    selectFrameProgram(f.runtime,f.project(),{programId:'direct-old'});
    await chooseRoute('direct');assert.equal(chosen(),'direct-old');
    await chooseRoute('previs');assert.equal(chosen(),white.id);
    await chooseRoute('direct');assert.equal(chosen(),'direct-old');
    selectFrameProgram(f.runtime,f.project(),{programId:'white-later'});
    await chooseRoute('direct');assert.equal(chosen(),'direct-old');
    removeFrameProgram(f.runtime,{projectId:'p',programId:'white-later'});
    await chooseRoute('previs');assert.equal(chosen(),white.id);
});
test('a white model finishes on its original program after a route switch without changing the current selection', async (t) => {
    const f=await fixture(t);
    f.controls.waitStage='白模提示词回流';
    const task=await f.start();
    await until(()=>f.modelCalls.some(call=>call.stage==='白模提示词回流'));
    await setFrameRoute(f.runtime,{projectId:'p',route:'direct'});
    f.controls.release?.();
    const completed=await f.settled(task.id);
    assert.equal(completed.status,'review',completed.error);
    assert.equal(f.project().frame!.productionRoute,'direct');
    assert.equal(f.project().frame!.selectedProgramId,undefined);
    assert.equal(framePrevisTasks(f.runtime,'p').find(row=>row.id===task.id)?.current,false);
    await assert.rejects(adoptFramePrevis(f.runtime,{projectId:'p',id:task.id}),/当前白模路线/);
    await setFrameRoute(f.runtime,{projectId:'p',route:'previs'});
    assert.equal(framePrevisTasks(f.runtime,'p').find(row=>row.id===task.id)?.current,true);
});
test('a validated direct segment updates its source plan without adding history when the current route changes', async (t) => {
    const f=await fixture(t),project=f.project(),white=getFrameProgram(project)!;
    const actor=project.assets.find(asset=>asset.id==='a')!;
    const cropRevision={...actor.revisions[0],id:'crop-v1'};
    project.assets.push({...actor,id:'crop',name:'侧光裁图',kind:'scene',purpose:'atmosphere',sourceEpisodeId:project.id,
        atmospherePanel:{assetId:'sheet',revisionId:'sheet-v1',rect:{left:0,top:0,width:2,height:1}},adoptedRevisionId:cropRevision.id,revisions:[cropRevision]});
    const direct={...structuredClone(white),id:'direct',route:'direct' as const,segments:white.segments.map(segment=>({...segment,route:'direct' as const,prompt:'分场十二｜门厅\n分场描述：女孩走到门口。\n@图片2 为女孩参考。\n@图片3 作为视频氛围参考。\n镜头7｜全景｜2秒｜女孩起步。\n镜头8｜中景｜4秒｜女孩到门口停下。',referenceAssetIds:['unused-missing','a','crop'],referenceBindings:undefined,executionPlan:undefined}))};
    project.frame!.programs.push(direct);
    f.runtime.saveProject(project);
    await setFrameRoute(f.runtime,{projectId:'p',route:'direct'});
    let release!:()=>void,entered!:()=>void;
    const writing=new Promise<void>(resolve=>{entered=resolve;});
    const wait=new Promise<void>(resolve=>{release=resolve;});
    t.after(release);
    f.runtime.options.core.runFrame=async(_directory,prompt,_schema,options)=>{
        const request=JSON.parse(prompt.split('\n请求：').at(-1)!.split('\n当前用户修订')[0]);
        assert.deepEqual(request.current_timeline,[{start_sec:0,end_sec:2},{start_sec:2,end_sec:6}]);
        assert.deepEqual(request.prompt_layout,{title:'门厅',sceneIndex:12,shotOffset:6});
        assert.equal(request.current_breakdown_shots.length,1);
        assert.deepEqual(request.visual_references.map(({id,alias}:Json)=>[id,alias]),[['a','@图片1'],['crop','@图片2']]);
        assert.equal(options?.images?.length,2);
        assert.match(prompt,/当前片段原提示词：\n分场十二｜门厅\n分场描述：女孩走到门口。\n@图片1 为女孩参考。\n@图片2 作为视频氛围参考。/);
        entered();await wait;
        return {text:JSON.stringify({duration_sec:request.duration,mode:request.platform.mode,overview:'女孩走到门口后停下。',reference_bindings:request.visual_references.map(({id,alias}:Json)=>({id,alias,subject:'女孩',purpose:'人物身份',adopt:'保留外形',exclude:'不采用排版'})),timeline:[{start_sec:0,end_sec:request.duration,reference_aliases:request.visual_references.map(({alias}:Json)=>alias),action:'女孩走到门口，停下。',camera:{position:'门口侧面',framing:'中景',movement:'固定',focus:'女孩'},dialogue:request.shot.dialogue,audio:'自然脚步声',text_policy:'无字幕'}],restrictions:[],assumptions:[]})};
    };
    const pending=generateFrameDirectSegment(f.runtime,{projectId:'p',segmentId:direct.segments[0].id,programId:direct.id,adopt:true});
    await writing;
    await setFrameRoute(f.runtime,{projectId:'p',route:'previs'});
    release();
    await pending;
    const latest=f.project(),candidate=latest.frame!.programs.find(program=>program.id===direct.id)!;
    assert.equal(latest.frame!.selectedProgramId,white.id);
    assert.equal(latest.frame!.programs.length,2);
    assert.equal(candidate.route,'direct');
    assert.match(candidate.segments[0].prompt,/^风格＋概念：写实\n分场十二｜门厅\n分场描述：女孩走到门口后停下。/);
    assert.equal(renderFrameVideoPromptDocument(candidate.segments[0].promptDocument!),candidate.segments[0].prompt);
    assert.match(candidate.segments[0].prompt,/^镜头7｜/m);
    assert.deepEqual(candidate.segments[0].referenceAssetIds,['a','crop']);
});
test('restart recovery pauses local tasks and leaves rendered candidate untouched', async (t) => {
    const f = await fixture(t), started = await f.start();
    assert.equal((await f.settled(started.id)).status, 'review');
    const before = f.task(started.id);
    f.runtime.store.put('frame-previs-task', 'interrupted-plan', { ...before, id: 'interrupted-plan', status: 'planning' });
    f.runtime.store.put('frame-previs-task', 'interrupted-render', { ...before, id: 'interrupted-render', status: 'rendering' });
    const calls = f.modelCalls.length;
    recoverFramePrevisTasks(f.runtime.store);
    assert.equal(f.task('interrupted-plan').status, 'interrupted');
    assert.equal(f.task('interrupted-render').status, 'interrupted');
    assert.deepEqual(f.task(started.id), before);
    assert.equal(f.modelCalls.length, calls);
    assert.equal(f.renderCalls(), 1);
});
test('successive revisions increment monotonically and refine the most recent plan', async (t) => {
    const f = await fixture(t), first = await f.start();
    assert.equal((await f.settled(first.id)).status, 'review');
    const second = await startFramePrevis(f.runtime, { projectId: 'p', segmentId: 'segment1', notes: '第二版加强近景' });
    assert.equal((await f.settled(second.id)).status, 'review');
    const latest = f.runtime.store.get<Json>('frame-previs-task', second.id)!;
    latest.plan.execution_brief = '第二版明确空间计划';
    f.runtime.store.put('frame-previs-task', second.id, latest);
    const third = await startFramePrevis(f.runtime, { projectId: 'p', segmentId: 'segment1', notes: '第三版修正接触' });
    assert.equal((await f.settled(third.id)).status, 'review');
    assert.deepEqual([first.revision, second.revision, third.revision], [1, 2, 3]);
    assert.equal(f.modelCalls.filter(c => c.stage === '白模计划').at(-1)!.request!.baseline_plan.execution_brief, '第二版明确空间计划');
});
test('whole-segment revision uses the newest valid matching scene once and keeps revision numbers after failed attempts', async (t) => {
    const f = await fixture(t), first = await f.start();
    assert.equal((await f.settled(first.id)).status, 'review');
    const store = f.runtime.store, base = store.get<Json>('frame-previs-task', first.id)!;
    base.scene.notes.push('此版真实场景节点');
    store.put('frame-previs-task', first.id, base);
    // A completed task from another source and a malformed legacy record can both precede the latest empty failure.
    const entries = [
        { id: 'wrong-source', revision: 2, sourceSignature: 'older-source' },
        { id: 'wrong-bytes', revision: 3, images: base.images.map((im: Json) => ({ ...im, sourceHash: 'previous-image' })) },
        { id: 'invalid-scene', revision: 4, scene: { ...base.scene, shots: [] } },
        { id: 'latest-no-plan', revision: 5, plan: undefined, scene: undefined },
    ];
    for (const row of entries)
        store.put('frame-previs-task', row.id, { ...base, ...row, status: 'failed' });
    const next = await f.start(), done = await f.settled(next.id);
    assert.equal(done.status, 'review', done.error);
    assert.equal(next.revision, 6);
    const saved = store.get<Json>('frame-previs-task', next.id)!;
    assert.equal(saved.request.operation, 'revise');
    assert.equal(saved.revisionBaseline.taskId, base.id);
    const calls = f.modelCalls.filter(c => c.identity === next.id), plan = calls.find(c => c.stage === '白模计划')!;
    const planningPayload = JSON.parse(plan.prompt.split('\n当前请求：').at(-1)!.split('\n前1张')[0]);
    assert.deepEqual(planningPayload.baseline_scene, base.scene);
    assert.equal(planningPayload.baseline_revision, 1);
    assert.equal(plan.prompt.split('此版真实场景节点').length, 2);
    assert.ok(!plan.prompt.includes(base.rendered.blendPath));
    assert.equal(plan.imageCount, 3);
    assert.ok(calls.filter(c => c !== plan).every(c => !c.prompt.includes('此版真实场景节点')));
    assert.ok(!Object.hasOwn(saved.request, 'baseline_scene'));
    const frozen = JSON.parse(await fs.readFile(path.join(f.projectRoot, 'frame', 'previs', next.id, 'baseline-scene.json'), 'utf8'));
    assert.deepEqual(frozen, base.scene);
});
test('resuming a historical whole-segment revision recovers the actual scene for the originally selected plan', async (t) => {
    const f = await fixture(t), base = await f.start();
    assert.equal((await f.settled(base.id)).status, 'review');
    f.controls.missingSource = true;
    const revision = await f.start();
    assert.equal((await f.settled(revision.id)).status, 'failed');
    const store = f.runtime.store, saved = store.get<Json>('frame-previs-task', revision.id)!;
    delete saved.revisionBaseline;
    saved.revision = 3;
    store.put('frame-previs-task', revision.id, saved);
    await fs.unlink(path.join(f.projectRoot, 'frame', 'previs', revision.id, 'baseline-scene.json'));
    const original = store.get<Json>('frame-previs-task', base.id)!;
    store.put('frame-previs-task', 'unrelated-plan', { ...original, id: 'unrelated-plan', revision: 2, plan: { ...original.plan, execution_brief: '其他计划' }, scene: { ...original.scene, notes: ['其他场景'] } });
    f.controls.missingSource = false;
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: revision.id });
    const done = await f.settled(revision.id);
    assert.equal(done.status, 'review', done.error);
    assert.equal(store.get<Json>('frame-previs-task', revision.id)!.revisionBaseline.taskId, base.id);
    const plan = f.modelCalls.filter(c => c.identity === revision.id && c.stage === '白模计划').at(-1)!;
    const payload = JSON.parse(plan.prompt.split('\n当前请求：').at(-1)!.split('\n前1张')[0]);
    assert.deepEqual(payload.baseline_scene, original.scene);
    assert.equal(payload.baseline_revision, base.revision);
});
test('a genuine creative needs_input response with no scene retains the question and cannot render', async (t) => {
    const f = await fixture(t);
    f.controls.missingSource = true;
    const done = await f.settled((await f.start()).id);
    assert.equal(done.status, 'failed');
    assert.match(done.error!, /请明确两人之中谁接住物体/);
    assert.equal(f.renderCalls(), 0);
});
test('single-camera revision preserves corrected geometry, timed action, other cameras, and formal references through adoption', async (t) => {
    const f = await fixture(t);
    f.controls.twoCuts = true;
    f.controls.geometry = 'correctable';
    const first = await f.start();
    assert.equal((await f.settled(first.id)).status, 'review');
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: first.id });
    const base = f.runtime.store.get<Json>('frame-previs-task', first.id)!;
    assert.equal(base.scene.objects[0].dimensions[2], 1.7);
    const state = framePrevisTasks(f.runtime, 'p')[0];
    assert.deepEqual(state.cameraShots, [{ id: 'shot1', startFrame: 1, endFrame: 72 }, { id: 'shot2', startFrame: 73, endFrame: 144 }]);
    const cameraRevision = { baseTaskId: first.id, shotId: 'shot2' };
    const start = { projectId: 'p', segmentId: 'segment1', notes: '第二镜换为50毫米', cameraRevision };
    f.controls.waitStage = '白模单镜摄影修改';
    const next = await handleFrameAction('frame.previs.generate', start, f.runtime) as FramePrevisTask;
    await until(() => !!f.controls.release);
    assert.equal((await startFramePrevis(f.runtime, start)).id, next.id);
    await assert.rejects(startFramePrevis(f.runtime, { ...start, cameraRevision: { ...cameraRevision, shotId: 'shot1' } }), /其他白模修改/);
    f.controls.release!();
    const done = await f.settled(next.id);
    assert.equal(done.status, 'review', done.error);
    const revised = f.runtime.store.get<Json>('frame-previs-task', next.id)!;
    const expectedScene = structuredClone(base.scene);
    Object.assign(expectedScene.shots[1], { description: '原位收紧景别', lens: 50 });
    assert.deepEqual(revised.scene, expectedScene);
    assert.deepEqual(f.renderedScenes.at(-1), expectedScene);
    const expectedPlan = structuredClone(base.plan);
    expectedPlan.source = revised.request.context.source;
    expectedPlan.plan.shots[1].camera.lens_and_sensor = '50毫米';
    assert.deepEqual(revised.plan, expectedPlan);
    assert.deepEqual(revised.cameraRevision, cameraRevision);
    assert.equal(revised.request.scope, 'shot_patch');
    assert.deepEqual(revised.request.review_notes, [{ shot_id: 'shot2', time_seconds: null, problem: start.notes }]);
    assert.deepEqual(revised.request.context.adopted_assets, base.request.context.adopted_assets);
    assert.notEqual(revised.images[0].path, base.images[0].path);
    assert.deepEqual({ ...revised.images[0], path: base.images[0].path }, base.images[0]);
    assert.deepEqual(await fs.readFile(revised.images[0].path), await fs.readFile(base.images[0].path));
    assert.deepEqual(f.modelCalls.filter(call => call.identity === next.id).map(call => call.stage), ['白模单镜摄影修改', '白模提示词回流']);
    assert.deepEqual(f.runtime.store.get('frame-previs-task', first.id), base);
    assert.equal(getFrameProgram(f.project())!.segments[0].previs?.taskId, first.id);
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: next.id });
    assert.equal(getFrameProgram(f.project())!.segments[0].previs?.taskId, next.id);
    await assert.rejects(startFramePrevis(f.runtime, start), /请重新选择/);
});
test('invalid or out-of-scope camera edits fail before rendering and resume against the same baseline', async (t) => {
    const f = await fixture(t);
    f.controls.twoCuts = true;
    const base = await f.start();
    assert.equal((await f.settled(base.id)).status, 'review');
    const input = { projectId: 'p', segmentId: 'segment1', notes: '仅改第二镜焦距', cameraRevision: { baseTaskId: base.id, shotId: 'shot2' } };
    await assert.rejects(startFramePrevis(f.runtime, { ...input, cameraRevision: { ...input.cameraRevision, shotId: 'missing' } }), /镜头不在/);
    for (const patchExtras of [{ shot_id: 'shot1' }, { startFrame: 12 }, { objects: [] }, { qaFrames: { start: 80, contact: 100, end: 120 } }]) {
        f.controls.patchExtras = patchExtras;
        const next = await startFramePrevis(f.runtime, input), failed = await f.settled(next.id);
        assert.equal(failed.status, 'failed');
        assert.match(failed.error!, /选定镜头/);
        assert.equal(f.renderCalls(), 1);
        assert.equal(failed.videoPath, undefined);
    }
    const failed = framePrevisTasks(f.runtime, 'p').at(-1)!;
    delete f.controls.patchExtras;
    f.controls.failRender = 1;
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: failed.id });
    assert.match((await f.settled(failed.id)).error!, /renderer disconnected/);
    const calls = f.modelCalls.length, scene = f.renderedScenes.at(-1);
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: failed.id });
    assert.equal((await f.settled(failed.id)).status, 'review');
    assert.deepEqual(f.renderedScenes.at(-1), scene);
    assert.deepEqual(f.modelCalls.slice(calls).map(call => call.stage), ['白模提示词回流']);
});
test('a camera revision of an older adopted cut resumes after cancellation without copying an unadopted cut or rendering twice', async (t) => {
    const f = await fixture(t);
    f.controls.twoCuts = true;
    const adopted = await f.start();
    assert.equal((await f.settled(adopted.id)).status, 'review');
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: adopted.id });
    const revise = (shotId: string) => startFramePrevis(f.runtime, { projectId: 'p', segmentId: 'segment1', notes: '把镜头收紧至50毫米', cameraRevision: { baseTaskId: adopted.id, shotId } });
    const alternative = await revise('shot1');
    assert.equal((await f.settled(alternative.id)).status, 'review');
    assert.equal(f.renderedScenes.at(-1)!.shots[0].lens, 50);
    const original = f.runtime.store.get<Json>('frame-previs-task', adopted.id)!;
    const sibling = f.runtime.store.get<Json>('frame-previs-task', alternative.id)!;
    f.controls.waitStage = '白模单镜摄影修改';
    const newest = await revise('shot2');
    await until(() => !!f.controls.release);
    const stop = () => cancelFramePrevis(f.runtime, { projectId: 'p', id: newest.id });
    const resume = () => resumeFramePrevis(f.runtime, { projectId: 'p', id: newest.id });
    const dir = path.join(f.projectRoot, 'frame', 'previs', newest.id);
    stop();
    assert.equal((await f.settled(newest.id)).status, 'cancelled');
    assert.equal(f.renderCalls(), 2);
    assert.deepEqual((await fs.readdir(dir)).sort(), ['inputs', 'request.json']);
    delete f.controls.release;
    f.controls.waitStage = '白模提示词回流';
    await resume();
    await until(() => !!f.controls.release);
    stop();
    assert.equal((await f.settled(newest.id)).status, 'cancelled');
    const before = f.runtime.store.get<Json>('frame-previs-task', newest.id)!;
    const files = await fs.readdir(path.join(dir, 'render'));
    assert.equal(before.scene.shots[0].lens, 35);
    assert.equal(before.scene.shots[1].lens, 50);
    delete f.controls.waitStage;
    await resume();
    const done = await f.settled(newest.id);
    assert.equal(done.status, 'review', done.error);
    const after = f.runtime.store.get<Json>('frame-previs-task', newest.id)!;
    assert.equal(f.renderCalls(), 3);
    assert.deepEqual(before.rendered, after.rendered);
    assert.deepEqual(await fs.readdir(path.join(dir, 'render')), files);
    assert.deepEqual((await fs.readdir(path.dirname(dir))).sort(), [adopted.id, alternative.id, newest.id].sort());
    assert.deepEqual(f.runtime.store.get('frame-previs-task', adopted.id), original);
    assert.deepEqual(f.runtime.store.get('frame-previs-task', alternative.id), sibling);
    assert.equal(getFrameProgram(f.project())!.segments[0].previs?.taskId, adopted.id);
});
test('camera-only revision rejects changed formal image bytes and preserves unrelated shots during QA failures', async (t) => {
    const f = await fixture(t);
    f.controls.twoCuts = true;
    const base = await f.start();
    assert.equal((await f.settled(base.id)).status, 'review');
    const input = { projectId: 'p', segmentId: 'segment1', notes: '收紧第二镜', cameraRevision: { baseTaskId: base.id, shotId: 'shot2' } };
    const bytes = await fs.readFile(f.image);
    await fs.writeFile(f.image, 'changed');
    await assert.rejects(startFramePrevis(f.runtime, input), /参考图内容已变化/);
    await fs.writeFile(f.image, bytes);
    f.controls.occlusion = 'persistent';
    const next = await startFramePrevis(f.runtime, input);
    assert.equal((await f.settled(next.id)).status, 'failed');
    assert.deepEqual(f.modelCalls.filter(call => call.identity === next.id).map(call => call.stage), ['白模单镜摄影修改']);
    assert.deepEqual(f.renderedScenes.at(-1)!.shots[0], f.renderedScenes[0].shots[0]);
});
if (process.env.PREVIS_PIPELINE_TEST === '1')
    test('isolated host pipeline actually renders Blender and adopts the verified clip with its matching prompt', async (t) => {
        const f = await fixture(t), { renderPrevis } = await import('../src/main/production/previs-renderer');
        f.runtime.options.previsRenderer = renderPrevis;
        f.runtime.options.ffmpeg = path.resolve('resources/runtime/bin/ffmpeg');
        f.runtime.options.ffprobe = path.resolve('resources/runtime/bin/ffprobe');
        f.controls.editFrames = [38, 64, 42];
        f.controls.planFrames = [38, 64, 42];
        const started = await f.start();
        for (let i = 0; i < 2400 && f.runtime.active.has(started.id); i++)
            await pause(100);
        const done = f.task(started.id);
        assert.equal(done.status, 'review', done.error);
        assert.equal(done.duration, 6);
        assert.equal(done.fps, 24);
        assert.equal(done.frameEnd, 144);
        const report = JSON.parse(await fs.readFile(done.reportPath!, 'utf8'));
        assert.equal(report.decodedFrames, 144);
        assert.equal(report.visualReview, 'pending');
        const stored = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
        assert.deepEqual(stored.scene.shots.map((shot: Json) => [shot.startFrame, shot.endFrame]), [[1, 38], [39, 102], [103, 144]]);
        await adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id });
        const program = getFrameProgram(f.project())!;
        assert(framePrevisBindingCurrent(f.project(), program, program.segments[0]));
        assert.equal(program.segments[0].previs!.videoHash, promptHash(await fs.readFile(done.videoPath!)));
        const output = path.resolve('.tmp/previs-pipeline-smoke');
        await fs.mkdir(output, { recursive: true });
        for (const [key, name] of [['videoPath', 'preview.mp4'], ['blendPath', 'scene.blend'], ['reportPath', 'render-report.json']] as const)
            await fs.copyFile(done[key]!, path.join(output, name));
        await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ scope: 'isolated fixture; no external image/video generation', task: done, program }, null, 2));
        t.diagnostic('Pipeline artifacts: ' + output);
    });
test('editing frozen Skill files after adoption cannot submit old white motion under new rules', async (t) => {
    const f = await fixture(t), started = await f.start();
    assert.equal((await f.settled(started.id)).status, 'review');
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    const binding = getFrameProgram(f.project())!.segments[0].previs!;
    await fs.appendFile(path.join(f.projectRoot, 'style/rules/acting.md'), '\n改变既有摄影与动作约束');
    const { validatePrevisVideo, previsVideoInput } = await import('../src/main/production/frame/previs-video');
    await assert.rejects(validatePrevisVideo(f.runtime, 'p', previsVideoInput(binding), 6), /Skill 内容已变化/);
});
test('resume reserves the project during input checks and releases it on failure', async (t) => {
    const f = await fixture(t), project = f.project(), program = getFrameProgram(project)!;
    program.segments.push({ ...structuredClone(program.segments[0]), id: 's2', route: 'direct', order: 1 });
    f.runtime.saveProject(project);
    f.controls.failRender = 1;
    const started = await f.start();
    assert.equal((await f.settled(started.id)).status, 'failed');
    const resolve = f.runtime.resolveAsset.bind(f.runtime);
    let enter!: () => void, release!: () => void;
    const checking = new Promise<void>(done => { enter = done; }), gate = new Promise<void>(done => { release = done; });
    f.runtime.resolveAsset = async (...args) => { enter(); await gate; return resolve(...args); };
    const resuming = resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    try {
        await checking;
        await assert.rejects(generateFrameDirectSegment(f.runtime, { projectId: 'p', segmentId: 's2' }), /当前集正在处理/);
        await fs.appendFile(f.image, 'changed');
    }
    finally {
        release();
    }
    await assert.rejects(resuming, /白模参考图内容已变化/);
    assert.equal(f.runtime.busyProjects.has('p'), false);
    assert.equal(f.task(started.id).status, 'failed');
});
test('handoff repairs absent media references using the rendered frames and retains review warnings', async (t) => {
    const f = await fixture(t);
    f.controls.handoffDocument = whiteDocument(undefined, ['@图片1 保持女孩外观。']);
    f.controls.repairedHandoff = whiteDocument(undefined, ['@视频2 女孩在门前停稳。']);
    const task = await f.start();
    assert.match((await f.settled(task.id)).error!, /须明确引用/);
    f.controls.repairedHandoff = whiteDocument();
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: task.id });
    const revised = await f.settled(task.id);
    assert.equal(revised.status, 'review', revised.error);
    assert.equal(f.renderCalls(), 1);
    assert.ok(revised.warnings?.includes('采样未覆盖全程表演'));
    assert.deepEqual(revised.promptDocument?.references, f.controls.repairedHandoff.references);
    assert.equal(revised.prompt, renderFrameVideoPromptDocument(revised.promptDocument!));
    const call = f.modelCalls.find(row => row.stage === '白模提示词引用修正')!;
    assert.equal(call.imageCount, 2);
    assert.ok(call.prompt.includes(JSON.stringify(f.controls.handoffDocument)));
});
test('handoff uses rendered frame boundaries and keeps a cached legacy prompt', async (t) => {
    const f = await fixture(t), project = f.project(), segment = getFrameProgram(project)!.segments[0];
    segment.executionPlan!.localRequest = { source_dialogue: [], prompt_layout: { title: '门厅', sceneIndex: 2, shotOffset: 6 } };
    f.runtime.saveProject(project);
    f.controls.planFrames = [43, 101];
    f.controls.legacyHandoffText = '分场二｜门厅\n分场描述：女孩走到门口。\n@图片1 保持女孩外观。@视频1 参考行动路线。\n镜头7｜中景｜2秒｜女孩起步。\n镜头8｜近景｜4秒｜女孩停稳。';
    const started = await f.start();
    assert.match((await f.settled(started.id)).error!, /提示词文档结构/);
    f.controls.legacyHandoffText = undefined;
    f.controls.handoffDocument = whiteDocument();
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    assert.match((await f.settled(started.id)).error!, /镜头数量不符合实际渲染/);
    f.controls.handoffDocument = undefined;
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    const done = await f.settled(started.id);
    assert.equal(done.status, 'review', done.error);
    assert.match(done.prompt!, /^风格＋概念：写实\n分场二｜门厅\n分场描述：/);
    assert.match(done.prompt!, /^镜头7｜[^｜]+｜2秒｜/m);
    assert.match(done.prompt!, /^镜头8｜[^｜]+｜4秒｜/m);
    assert.deepEqual(videoPromptTimeline(done.prompt!), [{start_sec:0,end_sec:2},{start_sec:2,end_sec:6}]);
    assert.deepEqual(done.promptDocument?.shots.map(({ number, duration }) => [number, duration]), [[7, 2], [8, 4]]);
    assert.deepEqual(f.renderedScenes[0].shots.map(({endFrame})=>endFrame),[43,144]);
    assert.equal(frameVideoPromptDocumentDuration(done.promptDocument!), 6);
    assert.equal(f.modelCalls.find(call => call.stage === '白模提示词回流')!.schema.properties.prompt, undefined);

    const legacy = '0–6秒：女孩走到门口，停下。@图片1 保持外观。@视频1 参考行动路线。';
    const calls = f.modelCalls.length;
    f.runtime.store.put('frame-previs-task', started.id, { ...done, status: 'interrupted', prompt: legacy, promptDocument: undefined });
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    assert.equal((await f.settled(started.id)).prompt, legacy);
    assert.equal(f.modelCalls.length, calls);
    assert.equal(f.renderCalls(), 1);
});
test('wrong speaker and repeated lines fail at handoff; corrected prompt can resume and be confirmed', async (t) => {
    const f = await fixture(t), project = f.project(), segment = getFrameProgram(project)!.segments[0];
    segment.executionPlan!.localRequest = { source_dialogue: [{ speaker: '女孩', text: '停稳' }] };
    f.runtime.saveProject(project);
    f.controls.handoffDocument = whiteDocument('男孩：「停稳」');
    const started = await f.start();
    assert.match((await f.settled(started.id)).error!, /原对白不能删除或改写/);
    f.controls.handoffDocument = whiteDocument('女孩：「停稳」女孩：「停稳」');
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    assert.match((await f.settled(started.id)).error!, /出现规定次数/);
    f.controls.handoffDocument = whiteDocument('女孩：「停稳」');
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
    assert.equal((await f.settled(started.id)).status, 'review');
    assert.equal(f.renderCalls(), 1);
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id });
});
test('an edited Blender project cannot be reused or adopted, including legacy render records', async (t) => {
    for (const legacy of [false, true]) {
        const f = await fixture(t);
        f.controls.waitStage = '白模提示词回流';
        const started = await f.start();
        await until(() => f.modelCalls.some(call => call.stage === '白模提示词回流'));
        cancelFramePrevis(f.runtime, { projectId: 'p', id: started.id });
        await f.settled(started.id);
        f.controls.waitStage = undefined;
        const checkpoint = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
        if (legacy) {
            delete checkpoint.rendered.blendHash;
            delete checkpoint.blendHash;
            f.runtime.store.put('frame-previs-task', started.id, checkpoint);
        }
        const original = await fs.readFile(checkpoint.blendPath);
        await fs.writeFile(checkpoint.blendPath, 'changed blend of the same scene');
        await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
        assert.match((await f.settled(started.id)).error!, /白模工程已变化/);
        assert.deepEqual(f.modelCalls.map(c => c.stage), ['白模叙事剪辑', '白模计划', '白模提示词回流']);
        await fs.writeFile(checkpoint.blendPath, original);
        await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
        assert.equal((await f.settled(started.id)).status, 'review');
        assert.equal(f.renderCalls(), 1);
        await fs.writeFile(checkpoint.blendPath, '');
        await assert.rejects(adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id }), /白模工程已变化/);
        assert.equal(f.task(started.id).status, 'review');
        assert.equal(getFrameProgram(f.project())!.segments[0].previs, undefined);
    }
});
test('a plan that omits a camera cut never reaches a render checkpoint and can be corrected on resume', async (t) => {
    const f = await fixture(t);
    f.controls.extraPlannedShot = true;
    const task = await f.start(), failed = await f.settled(task.id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error!, /镜头数量/);
    assert.equal(f.renderCalls(), 0);
    const saved = f.runtime.store.get<Json>('frame-previs-task', task.id)!;
    assert(saved.rawPlan);
    assert.equal(saved.plan, undefined);
    assert.equal(saved.scene, undefined);
    assert.match(f.modelCalls.find(call => call.stage === '白模计划')!.prompt, /累计秒数乘以 fps 后四舍五入/);
    f.controls.extraPlannedShot = false;
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: task.id });
    assert.equal((await f.settled(task.id)).status, 'review');
    assert.equal(f.renderCalls(), 1);
});
test('mismatched legacy camera cuts remain reviewable, block reuse and adoption, and permit a new corrected revision', async (t) => {
    const f = await fixture(t), first = await f.start();
    assert.equal((await f.settled(first.id)).status, 'review');
    const legacy = f.runtime.store.get<Json>('frame-previs-task', first.id)!;
    legacy.plan.plan.shots[0].duration_sec = 4;
    f.runtime.store.put('frame-previs-task', first.id, legacy);
    await assert.rejects(adoptFramePrevis(f.runtime, { projectId: 'p', id: first.id }), /计划切点/);
    assert.equal(f.task(first.id).videoPath, legacy.videoPath);
    f.runtime.store.put('frame-previs-task', first.id, { ...legacy, status: 'interrupted' });
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: first.id });
    assert.match((await f.settled(first.id)).error!, /计划切点/);
    assert.equal(f.renderCalls(), 1);
    const fresh = await f.start();
    assert.equal(fresh.revision, 2);
    assert.equal((await f.settled(fresh.id)).status, 'review');
    await adoptFramePrevis(f.runtime, { projectId: 'p', id: fresh.id });
    assert.equal(getFrameProgram(f.project())!.segments[0].previs!.taskId, fresh.id);
});
test('an old candidate missing both the original engineering hash and report stays available for review', async (t) => {
    const f = await fixture(t), started = await f.start();
    assert.equal((await f.settled(started.id)).status, 'review');
    const saved = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
    delete saved.rendered.blendHash;
    delete saved.rendered.reportPath;
    f.runtime.store.put('frame-previs-task', started.id, saved);
    await assert.rejects(adoptFramePrevis(f.runtime, { projectId: 'p', id: started.id }), /缺少对应工程的渲染记录/);
    assert.equal(f.task(started.id).status, 'review');
});
test('旧制作方案只存作者备注，白模计划获得全片配额且在渲染前拦截普通机位', async (t) => {
    const f = await fixture(t), project = f.project(), program = getFrameProgram(project)!;
    program.notes = '单镜最长3秒，特殊机位最低占比80%。';
    f.runtime.saveProject(project);
    f.controls.planFrames = [48, 42, 54];
    f.controls.editFrames = f.controls.planFrames;
    const failed = await f.settled((await f.start()).id);
    const plan = f.modelCalls.find(call => call.stage === '白模计划')!;
    assert.deepEqual(plan.request!.context.structured_timeline_candidate.production_context.camera_constraints, { maxShotSeconds: 3, minSpecialShotPercent: 80 });
    assert.match(plan.prompt, /全片/);
    assert.match(failed.error ?? '', /0\/3/);
    assert.equal(f.renderCalls(), 0);
});
test('白模规划按项目摄影上限核对实镜，超限在渲染前拦截', async (t) => {
    const f = await fixture(t), project = f.project();
    f.controls.editFrames = [48, 36, 60];
    project.shots[0].duration = 3;
    project.shots.push({ ...project.shots[0], id: 'shot2', order: 1 });
    project.frame!.scriptSettings = { targetDurationSec: 6, density: 'balanced', pacing: { stage_weights: [20, 20, 20, 20, 20] }, count: 1 };
    Object.assign(project.frame!.scriptSettings, { maxShotSeconds: 3 });
    const program = getFrameProgram(project)!;
    program.inputSignature = frameProgramInputSignature(project);
    const { frameProgramDependencySignature } = await import('../src/main/production/frame/dependencies');
    program.dependencySignature = frameProgramDependencySignature(project, program);
    f.runtime.saveProject(project);
    const started = await f.start(), done = await f.settled(started.id);
    assert.match(done.error!, /6 秒，超过设定的单镜上限 3 秒/);
    assert.equal(f.renderCalls(), 0);
    assert.match(f.modelCalls.find(call => call.stage === '白模计划')!.prompt, /每一镜时长上限为 3 秒/);
});
for (const mode of ['success', 'invalid', 'different'] as const) {
    test('白模原生计划 JSON 格式修复一次并保留两份原文 ' + mode, async (t) => {
        const f = await fixture(t);
        f.controls.jsonRepair = mode;
        const started = await f.start(), result = await f.settled(started.id);
        assert.equal(f.modelCalls.filter(call => call.stage === '白模计划格式修复').length, 1);
        const raw = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
        const dir = path.join(f.projectRoot, 'frame/previs', started.id);
        assert.equal(raw.rawPlan, await fs.readFile(path.join(dir, 'planning-response.json'), 'utf8'));
        assert.equal(raw.rawPlanRepair, await fs.readFile(path.join(dir, 'planning-response-repaired.json'), 'utf8'));
        assert.throws(() => JSON.parse(raw.rawPlan));
        assert.notEqual(raw.rawPlan, raw.rawPlanRepair);
        if (mode === 'success') {
            assert.equal(result.status, 'review', result.error);
            assert.equal(f.renderCalls(), 1);
        }
        else {
            assert.equal(result.status, 'failed');
            assert.equal(f.renderCalls(), 0);
            assert.equal(raw.plan, undefined);
            assert.match(result.error!, mode === 'invalid' ? /修复后仍无法解析/ : /更改了原有内容/);
        }
    });
}
test('resume a rejected camera plan with its missing shot and whole-program quota, recheck before Blender', async (t) => {
    const f = await fixture(t), project = f.project(), relation = '从门框狭缝向外看见女孩的手掌';
    project.shots[0].cameraAngle = relation;
    Object.assign(project.shots[0], { specialCamera: { kind: 'aperture', anchor: '门框狭缝', target: '女孩的手掌', relation } });
    project.frame!.scriptSettings = { targetDurationSec: 6, density: 'balanced', pacing: { stage_weights: [20, 20, 20, 20, 20] }, count: 1 };
    Object.assign(project.frame!.scriptSettings, { minSpecialShotPercent: 80 });
    const program = getFrameProgram(project)!;
    program.inputSignature = frameProgramInputSignature(project);
    const { frameProgramDependencySignature } = await import('../src/main/production/frame/dependencies');
    program.dependencySignature = frameProgramDependencySignature(project, program);
    f.runtime.saveProject(project);
    const initial = await f.start(), failed = await f.settled(initial.id);
    assert.match(failed.error!, /0\/1.*至少需要 1 镜/);
    assert.equal(f.renderCalls(), 0);
    const raw = f.runtime.store.get<Json>('frame-previs-task', initial.id)!;
    delete raw.cameraPlanRejected; // Same task stored by the prior desktop version.
    f.runtime.store.put('frame-previs-task', initial.id, raw);
    f.controls.specialCamera = true;
    await resumeFramePrevis(f.runtime, { projectId: 'p', id: initial.id });
    const resumed = await f.settled(initial.id);
    assert.equal(resumed.status, 'review', resumed.error);
    const retry = f.modelCalls.filter(c => c.stage === '白模计划')[1].prompt;
    assert.match(retry, /本段至少需要 1 镜，上一版有 0 镜/);
    assert.match(retry, /shot1：普通镜头/);
    assert.equal(f.renderCalls(), 1);
});
test('only unambiguous direct sight targets qualify for occlusion checks', () => {
    const src = scene(), plan = (target: string, kind: string) => ({ shots: [{ id: 'shot1', special_camera: { target, kind } }], assets: [{ proxy_id: 'actor', label: '女孩乘客' }] });
    assert.deepEqual(previsSightTargets(src, plan('女孩', 'nonhuman_pov')), [{ shotId: 'shot1', target: '女孩', objectId: 'actor' }]);
    assert.deepEqual(previsSightTargets(src, plan('乘客', 'attached')), [{ shotId: 'shot1', target: '乘客', objectId: 'actor' }]);
    assert.deepEqual(previsSightTargets(src, plan('女孩', 'reflection')), []);
    assert.deepEqual(previsSightTargets(src, plan('门框', 'aperture')), []);
    const ambiguous = plan('乘客', 'attached');
    src.objects.push({ ...src.objects[0], id: 'actor2', name: '另一位女孩' });
    ambiguous.assets.push({ proxy_id: 'actor2', label: '另一位乘客' });
    assert.deepEqual(previsSightTargets(src, ambiguous), []);
});
test('普通镜依照明示摄影目标检查，局部静态特写保留原景别，单镜修改不重审冻结相邻镜构图', () => {
    const value = scene(), first = value.shots[0], second = { ...first, id: 'shot2' };
    value.shots.push(second);
    const shots = [{ id: first.id, camera: { focus_and_readability: '女孩全身与背景环境须清晰。' } },
        { id: second.id, camera: { focus_and_readability: '女孩局部特写，背景完全虚化。' }, special_camera: { target: '女孩', kind: 'nonhuman_pov' } }];
    const all = previsSightTargets(value, { shots });
    assert.equal(all.length, 2);
    assert.equal(all[0].needsSurroundings, true);
    assert.equal(all[0].inspectActionFrames, true);
    assert.equal(all[1].needsSurroundings, undefined);
    assert.equal(all[1].inspectActionFrames, undefined);
    assert.equal(previsSightTargets(value, { shots }, first.id)[1].fullOcclusionOnly, true);
    assert.deepEqual(previsSightTargets(value, { shots }, second.id), [all[1]]);
});
for (const mode of ['correctable', 'persistent'] as const) {
    test('白模构图用实际首帧、目标与遮挡物校正相机，仅复验一次 ' + mode, async (t) => {
        const f = await fixture(t);
        f.controls.occlusion = mode;
        const task = await f.start(), ended = await f.settled(task.id);
        assert.equal(ended.status, mode === 'correctable' ? 'review' : 'failed', ended.error);
        assert.equal(f.renderCalls(), 2);
        assert.equal(f.modelCalls.filter(c => c.stage === '白模构图校正').length, 1);
        assert.equal(f.modelCalls.filter(c => c.stage === '白模提示词回流').length, mode === 'correctable' ? 1 : 0);
        const [before, after] = f.renderedScenes;
        assert.deepEqual(after.objects, before.objects);
        assert.notDeepEqual(after.shots[0].keys, before.shots[0].keys);
        assert.deepEqual(after.shots.map(({ keys, ...cut }) => cut), before.shots.map(({ keys, ...cut }) => cut));
    });
}
test('real task orchestration repairs a measured action once, then rerenders before prompt handoff', async (t) => {
    const f = await fixture(t);
    f.controls.frozen = true;
    const started = await f.start(), done = await f.settled(started.id);
    assert.equal(done.status, 'review', done.error);
    assert.equal(f.renderCalls(), 2);
    assert.equal(f.modelCalls.filter(c => c.stage === '白模动作校正').length, 1);
    assert.equal(f.modelCalls.filter(c => c.stage === '白模提示词回流').length, 1);
    const [base, repaired] = f.renderedScenes;
    assert.deepEqual(base.shots, repaired.shots);
    assert.notDeepEqual(base.objects[0].keys, repaired.objects[0].keys);
});
test('motion regression takes one joint correction from the last geometry-tested scene', async (t) => {
    const f = await fixture(t);
    f.controls.frozen = true;
    f.controls.motionRegression = 'correctable';
    const task = await f.start(), done = await f.settled(task.id);
    assert.equal(done.status, 'review');
    assert.equal(f.renderCalls(), 3);
    const [base, rejected, revised] = f.renderedScenes;
    assert.deepEqual(base.geometryChecks, revised.geometryChecks);
    assert.equal(rejected.objects[0].keys.find(k => k.frame === 36)?.position[0], .4);
    assert.equal(revised.objects[0].keys.find(k => k.frame === 36)?.position[0], .6);
    const joint = f.modelCalls.filter(m => m.stage === '白模动作与几何联合校正');
    assert.equal(joint.length, 1);
    assert.ok(joint[0].prompt.endsWith(JSON.stringify(base)));
    assert.deepEqual(joint[0].images, [f.image]);
    const dir = path.join(f.projectRoot, 'frame/previs', task.id);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'motion-geometry-baseline.json'), 'utf8')).scene, base);
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'motion-geometry-regression.json'), 'utf8')).geometry[0].subjectId, 'actor');
});
for (const outcome of ['persistent', 'still-frozen', 'repeat'] as const)
    test('joint motion correction preserves a geometry-tested checkpoint on ' + outcome, async (t) => {
        const f = await fixture(t);
        f.controls.frozen = true;
        f.controls.motionRegression = outcome;
        const task = await f.start(), done = await f.settled(task.id);
        assert.equal(done.status, 'failed');
        assert.equal(done.videoPath, undefined);
        assert.equal(done.prompt, undefined);
        assert.equal(f.modelCalls.filter(m => m.stage === '白模动作与几何联合校正').length, 1);
        assert.equal(f.renderCalls(), outcome === 'repeat' ? 2 : 3);
        assert.ok(!f.modelCalls.some(m => ['白模提示词回流', '白模几何校正', '白模结构修订'].includes(m.stage)));
        const stored = f.runtime.store.get<Json>('frame-previs-task', task.id)!;
        const dir = path.join(f.projectRoot, 'frame/previs', task.id);
        assert.deepEqual(stored.scene, f.renderedScenes[outcome === 'still-frozen' ? 2 : 0]);
        assert.equal(stored.rendered, undefined);
        assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'motion-joint-repair.json'), 'utf8')).motion[0].shotId, 'shot1');
        if (outcome !== 'repeat')
            await fs.access(path.join(dir, outcome === 'persistent' ? 'motion-joint-rejected.json' : 'motion-retest.json'));
    });
test('legacy spoken labels are rechecked against the segment manuscript before the model and handoff', async (t) => {
    const f = await fixture(t), project = f.project(), segment = getFrameProgram(project)!.segments[0];
    delete segment.executionPlan;
    segment.prompt += '\n原对白：门：「女孩走到门口。」';
    f.runtime.saveProject(project);
    const task = await f.start();
    await f.settled(task.id);
    const stages = f.modelCalls.map(row => row.stage);
    assert.ok(stages.includes('白模原稿对白核对'));
    for (const stage of ['白模叙事剪辑', '白模计划', '白模提示词回流']) {
        const message = f.modelCalls.find(row => row.stage === stage)!.prompt;
        assert.ok(!message.includes('原对白：门：「女孩走到门口。」'));
    }
    assert.equal(f.project().frame!.programs[0].segments[0].prompt, segment.prompt);
});
test('equal cuts below the ceiling are independently timed from story events', async (t) => {
    const f = await fixture(t);
    f.controls.editFrames = [48, 48, 48];
    f.controls.reviewFrames = [24, 72, 48];
    f.controls.planFrames = [24, 72, 48];
    const task = await f.start();
    await f.settled(task.id);
    assert.equal(f.modelCalls.filter(row => row.stage === '白模剪辑复核').length, 1);
    assert.deepEqual(f.renderedScenes[0].shots.map(row => row.endFrame - row.startFrame + 1), [24, 72, 48]);
});
test('a plan cannot claim an asset version different from the image actually supplied', async (t) => {
    const f = await fixture(t);
    f.controls.wrongAssetRevision = true;
    const task = await f.start(), result = await f.settled(task.id);
    assert.match(result.error || '', /素材或版本/);
    assert.equal(f.renderedScenes.length, 0);
});
for (const kind of ['retake', 'staging'] as const)
    for (const improved of [true, false])
        test('关键镜头盲审以匿名实帧复核一次补拍，绑定最终视频 ' + kind + ' ' + improved, async (t) => {
            const f = await fixture(t);
            f.controls.specialCamera = true;
            f.controls.handoffReview = [{ shotId: 'shot1', frames: [1, 72, 144], action: 'visible', specialCamera: 'visible', observation: '门框旁的角色先靠近再停下。' }];
            const core = f.runtime.options.core, original = core.runFrame!.bind(core);
            const seen: string[] = [];
            core.runFrame = async (directory, prompt, schema, options = {}) => {
                const stage = options.stage || '';
                if (stage === '白模匿名观片') {
                    seen.push(stage);
                    assert.deepEqual((options.images || []).map(file => path.basename(file)), ['image-1.png', 'image-2.png', 'image-3.png']);
                    assert(!prompt.includes('主文件完整规则标记'));
                    assert(!prompt.includes('女孩'));
                    assert(!prompt.includes('shot1'));
                    assert.equal(options.restartConversation, true);
                    await assert.rejects(fs.access(path.join(directory, 'request.json')));
                    return { text: JSON.stringify({ shots: [{ take: 1, frames: [1, 2, 3], observation: '轮廓从后方移动并停稳。', ambiguity: '' }] }) };
                }
                if (stage === '白模观片核对') {
                    seen.push(stage);
                    assert.equal(options.images?.length, 0);
                    assert.match(prompt, /走到门口停下/);
                    return { text: JSON.stringify({ shots: [{ take: 1, readable: improved && f.renderCalls() === 2, reason: '按实帧核对主体轮廓与门口的前后距离。', framing: 'other' }] }) };
                }
                if (stage === '白模关键镜头补拍') {
                    seen.push(stage);
                    return { text: JSON.stringify(kind === 'retake' ?
                            { reason: '调整取景以分开两个轮廓。', stagingShotIds: [], shots: [{ id: 'shot1', lens: 52, keys: scene().shots[0].keys }] } :
                            { reason: '缺少可辨认的收步姿态。', stagingShotIds: ['shot1'], shots: [] }) };
                }
                if (stage === '白模关键镜头造型与表演补拍') {
                    seen.push(stage);
                    assert.deepEqual(options.images?.map(f => path.basename(f)), ['1.jpg', '000001.png', '000072.png', '000144.png']);
                    assert.match(prompt, /@图片1 女孩/);
                    return { text: JSON.stringify({ reason: '靠近门口时侧身，再收步。', parts: [], bridges: [],
                            poses: [{ id: 'actor', shotId: 'shot1', evidenceId: 'shot1:E1', keys: [{ frame: 72, position: [0.4, 0, .8], rotation: [0, 0, 25] }] }] }) };
                }
                const result = await original(directory, prompt, schema, options);
                if (stage === '白模叙事剪辑') {
                    const edit = JSON.parse(result.text);
                    edit.cuts[0].audience_cue = '女孩走到门口停下';
                    return { text: JSON.stringify(edit) };
                }
                return result;
            };
            const started = await f.start(), done = await f.settled(started.id);
            assert.equal(done.status, 'review', done.error);
            assert.equal(f.renderCalls(), 2);
            assert.deepEqual(seen, ['白模匿名观片', '白模观片核对', '白模关键镜头补拍', ...(kind === 'staging' ? ['白模关键镜头造型与表演补拍'] : []), '白模匿名观片', '白模观片核对']);
            const task = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
            assert.equal(task.blindReview.videoHash, task.rendered.videoHash);
            assert.equal(task.blindReview.shots[0].readable, improved);
            assert.equal(task.rendered.videoPath.includes('render-blind-' + kind), improved);
            assert.equal(task.shotReview.shots[0].action, improved ? 'visible' : 'unclear');
            const directory = path.join(f.projectRoot, 'frame', 'previs', started.id);
            const baseline = JSON.parse(await fs.readFile(path.join(directory, 'blind-review-original.json'), 'utf8'));
            const candidate = JSON.parse(await fs.readFile(path.join(directory, 'blind-review-' + kind + '.json'), 'utf8'));
            assert.notEqual(baseline.videoHash, candidate.videoHash);
            assert.equal(candidate.baseVideoHash, baseline.videoHash);
            assert.equal(candidate.accepted, improved);
            assert.equal(task.rendered.videoHash, improved ? candidate.videoHash : baseline.videoHash);
            await fs.access(baseline.videoPath);
            await fs.access(candidate.videoPath);
            if (kind === 'staging' && !improved) {
                // A partially completed task from before model/acting retakes may have a saved handoff.
                delete task.blindReview.stagingReviewed;
                task.status = 'interrupted';
                f.runtime.store.put('frame-previs-task', started.id, task);
                seen.length = 0;
                const review = core.runFrame.bind(core);
                core.runFrame = async (...args) => {
                    if (args[3]?.stage === '白模关键镜头造型与表演补拍')
                        throw new Error('model connection closed');
                    return review(...args);
                };
                await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
                const failed = await f.settled(started.id);
                assert.equal(failed.status, 'failed');
                assert.match(failed.error || '', /model connection closed/);
                assert.deepEqual(seen, ['白模关键镜头补拍']);
                const pending = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
                assert.deepEqual(pending.blindReview.stagingPending, ['shot1']);
                assert.equal(pending.rendered.videoHash, baseline.videoHash);
                let called = false;
                core.runFrame = async (...args) => {
                    if (args[3]?.stage === '白模关键镜头造型与表演补拍') {
                        const signal = args[3].signal!;
                        called = true;
                        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
                    }
                    return review(...args);
                };
                await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
                await until(() => called);
                cancelFramePrevis(f.runtime, { projectId: 'p', id: started.id });
                assert.equal((await f.settled(started.id)).status, 'cancelled');
                core.runFrame = review;
                await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
                await f.settled(started.id);
                assert.deepEqual(seen, ['白模关键镜头补拍', '白模关键镜头造型与表演补拍', '白模匿名观片', '白模观片核对']);
                const upgraded = f.runtime.store.get<Json>('frame-previs-task', started.id)!;
                assert.equal(upgraded.blindReview.stagingReviewed, true);
                upgraded.status = 'interrupted';
                f.runtime.store.put('frame-previs-task', started.id, upgraded);
                seen.length = 0;
                await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
                await f.settled(started.id);
                assert.deepEqual(seen, []);
                f.controls.patchExtras = { special_camera: upgraded.plan.plan.shots[0].special_camera };
                const camera = await startFramePrevis(f.runtime, { projectId: 'p', segmentId: 'segment1', notes: '收紧取景', cameraRevision: { baseTaskId: started.id, shotId: 'shot1' } });
                const edited = await f.settled(camera.id);
                assert.equal(edited.status, 'review', edited.error);
                assert.deepEqual(seen, ['白模匿名观片', '白模观片核对', '白模关键镜头补拍']);
                const locked = f.runtime.store.get<Json>('frame-previs-task', camera.id)!;
                assert.deepEqual(locked.scene.objects, upgraded.scene.objects);
            }
        });
for (const keepEarlier of [true, false])
    test('联合摄影依据已实渲的局部返工，核对已接受母版并保护其他镜头 ' + keepEarlier, async (t) => {
        const f = await fixture(t);
        f.controls.twoCuts = true;
        f.controls.specialCamera = true;
        f.controls.handoffReview = [{ shotId: 'shot1', frames: [1, 42, 72], action: 'visible', specialCamera: 'visible', observation: '迈步可见。' },
            { shotId: 'shot2', frames: [73, 100, 144], action: 'visible', specialCamera: 'visible', observation: '鞋跟抵门。' }];
        const core = f.runtime.options.core, original = core.runFrame!.bind(core);
        let askJoint = 0, disconnect = keepEarlier, awaiting = false, stopObservation = keepEarlier;
        core.runFrame = async (directory, prompt, schema, options = {}) => {
            switch (options.stage) {
                case '白模匿名观片':
                    if (stopObservation && f.renderCalls() === 3) {
                        stopObservation = false;
                        awaiting = true;
                        const signal = options.signal!;
                        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
                    }
                    return { text: JSON.stringify({ shots: [1, 2].map((take, i) => ({ take, frames: [1, 2, 3].map(n => i * 3 + n), observation: '从左向右靠近。',
                                ambiguity: i ? '边缘部分遮住作用点。' : '' })) }) };
                case '白模观片核对': {
                    const round = f.renderCalls(), ok = [round === 1 || round === 3 && keepEarlier, round === 3];
                    return { text: JSON.stringify({ shots: ok.map((readable, i) => ({ take: i + 1, readable, reason: '可从两点在同一平面的位置比对。', framing: readable ? 'none' : 'contact_unclear' })) }) };
                }
                case '白模关键镜头补拍':
                    return { text: JSON.stringify({ reason: '足下压力面未读清。', shots: [], stagingShotIds: ['shot2'] }) };
                case '白模关键镜头造型与表演补拍':
                    return { text: JSON.stringify({ reason: '补运动端点。', poses: [], bridges: [], parts: [{ id: 'toe', shotId: 'shot2', evidenceId: 'shot2:E1',
                                    parentId: 'actor', primitive: 'cube', dimensions: [.1, .1, .1], position: [0, 0, -.75], rotation: [0, 0, 0] }] }) };
                case '白模局部补拍摄影校正':
                    askJoint++;
                    assert.ok(options.images?.every(file => file.includes('render-blind-staging')));
                    assert.ok(prompt.includes('"id":"toe"') && prompt.includes('作用点'));
                    assert.deepEqual((schema as Json).properties.shots.items.properties.id.enum, ['shot2']);
                    if (disconnect) {
                        disconnect = false;
                        throw new Error('joint camera offline');
                    }
                    return { text: JSON.stringify({ reason: '从两端均可辨的一侧重新取景。', stagingShotIds: [],
                            shots: [{ id: 'shot2', lens: 58, keys: f.renderedScenes[1].shots[1].keys }] }) };
            }
            const result = await original(directory, prompt, schema, options);
            if (options.stage === '白模叙事剪辑') {
                const edit = JSON.parse(result.text);
                edit.cuts.forEach((c: Json) => c.audience_cue = c.action);
                return { text: JSON.stringify(edit) };
            }
            return result;
        };
        const started = await f.start();
        let done = await f.settled(started.id);
        const task = () => f.runtime.store.get<Json>('frame-previs-task', started.id)!;
        if (keepEarlier) {
            assert.equal(done.status, 'failed', done.error);
            assert.match(done.error || '', /joint camera offline/);
            assert.equal(f.renderCalls(), 2);
            assert.ok(task().blindReview.jointPending);
            await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
            await until(() => awaiting);
            cancelFramePrevis(f.runtime, { projectId: 'p', id: started.id });
            assert.equal((await f.settled(started.id)).status, 'cancelled');
            assert.ok(task().blindReview.jointCamera.rendered.videoHash);
            await resumeFramePrevis(f.runtime, { projectId: 'p', id: started.id });
            done = await f.settled(started.id);
        }
        assert.equal(done.status, 'review', done.error);
        assert.equal(f.renderCalls(), 3);
        assert.equal(askJoint, keepEarlier ? 2 : 1);
        const dir = path.join(f.projectRoot, 'frame', 'previs', started.id);
        const read = async (name: string) => JSON.parse(await fs.readFile(path.join(dir, 'blind-review-' + name + '.json'), 'utf8'));
        const base = await read('original'), staged = await read('staging'), joint = await read('joint-camera');
        assert.equal(staged.accepted, false);
        assert.notEqual(base.videoHash, staged.videoHash);
        assert.equal(joint.parentVideoHash, staged.videoHash);
        assert.equal(joint.baseVideoHash, base.videoHash);
        assert.deepEqual(joint.targets, ['shot2']);
        assert.equal(joint.accepted, keepEarlier);
        assert.equal(task().rendered.videoHash, keepEarlier ? joint.videoHash : base.videoHash);
        assert.deepEqual(f.renderedScenes[2].objects, f.renderedScenes[1].objects);
        assert.deepEqual(f.renderedScenes[2].shots[0], f.renderedScenes[0].shots[0]);
        assert.equal(f.renderedScenes[2].shots[1].lens, 58);
    });
test('explicit re-adoption binds an already adopted historical clip to the changed segment only once', async (t) => {
    const f = await fixture(t), task = await f.start(), options = { projectId: 'p', id: task.id };
    assert.equal((await f.settled(task.id)).status, 'review');
    assert.equal(framePrevisTasks(f.runtime, 'p')[0].bindingCurrent, undefined);
    const first = await adoptFramePrevis(f.runtime, options);
    const previous = getFrameProgram(first)!, changed = structuredClone(previous);
    changed.id = 'new-end-state';
    changed.revision = previous.revision + 1;
    changed.segments[0].endState = '女孩停在门框内，面朝左侧。';
    first.frame!.programs.push(changed);
    first.frame!.selectedProgramId = changed.id;
    f.runtime.saveProject(first);
    const before = structuredClone(first.frame!.programs);
    assert.equal(framePrevisTasks(f.runtime, 'p')[0].bindingCurrent, false);
    await assert.rejects(adoptFramePrevis(f.runtime, options), /白模来源已变化/);
    assert.deepEqual(f.project().frame!.programs, before);
    const adopted = await adoptFramePrevis(f.runtime, { ...options, acceptHistorical: true });
    const next = getFrameProgram(adopted)!, part = next.segments[0], binding = part.previs!;
    assert.equal(adopted.frame!.programs.length, before.length);
    assert.equal(next.id,changed.id);
    assert.deepEqual(adopted.frame!.programs.filter(program=>program.id!==next.id),before.filter(program=>program.id!==next.id));
    assert.equal(binding.videoHash, changed.segments[0].previs!.videoHash);
    assert.equal(binding.acceptedHistorical?.sourceSignature, task.sourceSignature);
    assert.equal(binding.acceptedHistorical?.currentSignature, framePrevisSourceSignature(adopted, next, part));
    assert(framePrevisBindingCurrent(adopted, next, part));
    const summary = framePrevisTasks(f.runtime, 'p')[0];
    assert.equal(summary.current, false);
    assert.equal(summary.bindingCurrent, true);
    await adoptFramePrevis(f.runtime, { ...options, acceptHistorical: true });
    assert.deepEqual(f.project().frame!.programs, adopted.frame!.programs);
});
test('restored whole-segment revision checks the recorded baseline after task IDs change', async (t) => {
    const f = await fixture(t), base = await f.start();
    assert.equal((await f.settled(base.id)).status, 'review');
    f.controls.missingSource = true;
    const revision = await f.start();
    assert.equal((await f.settled(revision.id)).status, 'failed');
    f.controls.missingSource = false;
    const saved = f.runtime.store.get<Json>('frame-previs-task', revision.id)!;
    const originalPath = path.join(f.projectRoot, 'frame', 'previs', revision.id, 'baseline-scene.json');
    assert.equal(saved.revisionBaseline.filePath, originalPath);
    const contents = await fs.readFile(originalPath);
    const restoredId = 'restored-revision';
    const restored = { ...saved, id: restoredId, status: 'interrupted' };
    f.runtime.store.put('frame-previs-task', restoredId, restored);
    const resume = async () => { await resumeFramePrevis(f.runtime, { projectId: 'p', id: restoredId }); return f.settled(restoredId); };
    const resolved: string[] = [];
    const resolve = f.runtime.resolveAsset.bind(f.runtime);
    f.runtime.resolveAsset = async (id, requested) => { if (requested === originalPath) {
        assert.equal(id, 'p');
        resolved.push(requested);
    } return resolve(id, requested); };
    await fs.writeFile(originalPath, JSON.stringify({ ...JSON.parse(contents.toString()), notes: ['changed after restore'] }));
    assert.match((await resume()).error!, /修订基线数据已变化/);
    await fs.writeFile(originalPath, contents);
    const done = await resume();
    assert.equal(done.status, 'review', done.error);
    assert.equal(resolved.length, 2);
    const resumedPlan = f.modelCalls.find(call => call.identity === restoredId && call.stage === '白模计划')!;
    assert.deepEqual(JSON.parse(resumedPlan.prompt.split('\n当前请求：').at(-1)!.split('\n前1张')[0]).baseline_scene, JSON.parse(contents.toString()));
});
