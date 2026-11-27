import { frameProgramInputSignature } from '../src/main/production/frame/state';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProductionProject, ProductionTask } from '../src/shared/production-types';
import type { FrameVideoProgram } from '../src/shared/frame-types';
import { frameAdoptableVideoTaskIds, frameBreakdownAvailable, frameHash, frameHistoricalAdoptionSignature, frameProgramCurrent, frameProgramDependencySignature, frameScriptSignature, frameSegmentSignature, frameSegmentVideo, frameStageReady, frameStageSignatures } from '../src/main/production/frame/state';
import { frameScriptDependencySource } from '../src/main/production/frame/dependencies';
import { framePrevisSourceSignature } from '../src/main/production/frame/previs-state';
import { captureFrameStory } from '../src/main/production/frame/story-versions';
import { normalizeProductionProject } from '../src/main/production/workflow-compatibility';
import { frameAutomationInput } from '../src/main/production/frame/automation';
import { setFrameRoute } from '../src/main/production/frame/previs';
import { frameSegmentRoute } from '../src/shared/frame-routes';
import type { ProductionRuntime } from '../src/main/production/contracts';
function fixture() {
    const project = { id: 'p', title: '依赖测试', brief: '', styleGoal: '自然光', aspectRatio: '16:9', script: '女孩在门口停下。\n男孩在窗前看书。', scriptRevisions: [], references: [], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '',
        shots: [{ id: 'shot-a', order: 0, title: '门口', scriptSegment: '女孩在门口停下。', duration: 5, prompt: '', assetIds: ['a'], stale: false }, { id: 'shot-b', order: 1, title: '窗前', scriptSegment: '男孩在窗前看书。', duration: 5, prompt: '', assetIds: ['b'], stale: false }],
        assets: ['a', 'b'].map(id => ({ id, kind: 'character', name: id, description: id, prompt: id, adoptedRevisionId: `${id}-image`, revisions: [{ id: `${id}-image`, number: 1, imagePath: `/${id}.png`, prompt: '', changeRequest: '', createdAt: '' }] })),
        frame: { version: 1, programs: [], selectedProgramId: 'program' },
    } as ProductionProject;
    const program: FrameVideoProgram = { id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: '', planningReferenceAssetIds: ['a', 'b'], segments: [{ id: 'segment-a', title: '门口', order: 0, duration: 5, prompt: '@a 女孩停下', referenceAssetIds: ['a'], sourceShotIds: ['shot-a'] }, { id: 'segment-b', title: '窗前', order: 1, duration: 5, prompt: '@b 男孩看书', referenceAssetIds: ['b'], sourceShotIds: ['shot-b'], continuityMode: 'independent' as const }] };
    const current: FrameVideoProgram = { ...program, dependencySignature: frameProgramDependencySignature(project, program) };
    project.frame!.programs = [current];
    const tasks = current.segments.map(segment => {
        const task = { id: `task-${segment.id}`, kind: 'video', targetType: 'segment', projectId: project.id, targetId: segment.id, status: 'completed', filePath: `/${segment.id}.mp4`, prompt: segment.prompt, inputRevisionIds: [`${segment.referenceAssetIds[0]}-image`], frame: { programId: current.id, segmentId: segment.id, inputSignature: frameSegmentSignature(project, current, segment) }, createdAt: '', updatedAt: '' } as ProductionTask;
        segment.adoptedTaskId = task.id;
        return task;
    });
    return { project, program: current, tasks };
}
test('unversioned projects keep the previous dependency shape and existing adopted media on read', () => {
    const { project, program, tasks } = fixture(), before = JSON.stringify(project);
    assert.deepEqual(frameScriptDependencySource(project), [project.script, project.styleGoal, project.projectFramework, project.skillHash, project.aspectRatio, project.frame?.scriptSettings, project.frame?.creativeSettings, project.frame?.scriptNotes]);
    assert.equal(frameProgramCurrent(project, program), true);
    for (const [index, segment] of program.segments.entries())
        assert.equal(frameSegmentVideo(project, segment, tasks)?.id, tasks[index].id);
    assert.equal(JSON.stringify(project), before);
});
test('switching a segment route during background work leaves the other segment and its white-model source unchanged', async () => {
    const { project, program } = fixture(), [first, second] = program.segments;
    first.route='previs';second.route='direct';
    const signature=framePrevisSourceSignature(project,program,first);
    let saved:ProductionProject|undefined;
    const runtime={getProject:()=>structuredClone(project),saveProject:(value:ProductionProject)=>{saved=value;return value;},store:{query:()=>[],transaction:<T>(work:()=>T)=>work()},busyProjects:new Set([project.id])} as unknown as ProductionRuntime;
    await setFrameRoute(runtime,{projectId:project.id,segmentId:second.id,route:'previs'});
    const switched=saved!.frame!.programs.at(-1)!;
    assert.equal(saved!.frame!.selectedProgramId,switched.id);
    assert.equal(switched.segments[1].route,'previs');
    assert.equal(saved!.frame!.programs.length,1);
    assert.equal(switched.id,program.id);
    assert.equal(switched.versionNumber,program.revision);
    assert.deepEqual(switched.segments[0],first);
    assert.equal(framePrevisSourceSignature(saved!,switched,switched.segments[0]),signature);
});
test('one segment can switch to direct when both inherit the white-model program route', async()=>{
    const {project,program}=fixture(),[first,second]=program.segments;
    program.route='previs';delete first.route;delete second.route;
    assert.equal(frameSegmentRoute(project,second),'previs');
    const runtime={getProject:()=>structuredClone(project),saveProject:(value:ProductionProject)=>value,store:{query:()=>[],transaction:<T>(work:()=>T)=>work()}} as unknown as ProductionRuntime;
    const saved=await setFrameRoute(runtime,{projectId:project.id,segmentId:second.id,route:'direct'});
    const [unchanged,switched]=saved.frame!.programs[0].segments;
    assert.equal(frameSegmentRoute(saved,unchanged),'previs');
    assert.equal(frameSegmentRoute(saved,switched),'direct');
    assert.deepEqual(unchanged,first);
});
test('reading a historical story preserves its saved dependencies and does not re-sign changed content', () => {
    const { project, program } = fixture();
    const story = captureFrameStory(project, {id:'saved-story', createdAt:'before'});
    story.fingerprint = frameHash(['frame-story-v2', story.projectId, undefined, story.breakdownCandidateId, story.scriptText, story.scriptSignature, story.sourceUnits, story.shots, story.breakdown, story.creative]);
    program.storySnapshot = story;
    program.dependencySignature = frameProgramDependencySignature(project, program);
    const reloaded = normalizeProductionProject(structuredClone(project));
    assert.equal(frameProgramCurrent(reloaded, reloaded.frame!.programs[0]), true);
    const changed = structuredClone(project);
    changed.frame!.programs[0].storySnapshot!.scriptText = '错误的备份正文';
    const reloadedChanged = normalizeProductionProject(changed);
    assert.equal(frameProgramCurrent(reloadedChanged, reloadedChanged.frame!.programs[0]), false);
});
test('automation ignores new manuscript and unrelated assets while tracking selected plan inputs', () => {
    const {project} = fixture();
    const before = frameAutomationInput(project);
    project.script += '新的正文待拆解。';
    project.assets.push({...structuredClone(project.assets[0]),id:'unrelated',prompt:'与当前方案无关的改动'});
    assert.equal(frameAutomationInput(project),before);
    project.assets[0].revisions[0].imagePath = '/new-reference.png';
    assert.notEqual(frameAutomationInput(project),before);
});
test('new format versions invalidate adopted media even after returning to the original ratio', () => {
    const { project, program, tasks } = fixture();
    assert.equal(frameSegmentVideo(project, program.segments[0], tasks)?.id, tasks[0].id);
    project.formatVersionId = 'portrait-v2';
    project.aspectRatio = '9:16';
    project.canvasSize = { width: 1080, height: 1920 };
    assert.equal(frameProgramCurrent(project, program), false);
    assert.equal(frameSegmentVideo(project, program.segments[0], tasks), undefined);
    project.formatVersionId = 'landscape-v3';
    project.aspectRatio = '16:9';
    project.canvasSize = { width: 1920, height: 1080 };
    assert.equal(frameProgramCurrent(project, program), false);
    assert.equal(frameSegmentVideo(project, program.segments[0], tasks), undefined);
    assert.equal(tasks[0].status, 'completed');
    assert.equal(program.segments[0].adoptedTaskId, tasks[0].id);
});
test('unreferenced ordinary assets preserve a v2 plan, completed media and current readiness', () => {
    const { project, program, tasks } = fixture(), before = frameSegmentSignature(project, program, program.segments[0]);
    project.assets.push({ ...structuredClone(project.assets[0]), id: 'unused', name: '未引用道具', kind: 'prop' });
    assert.equal(frameProgramCurrent(project, program), true);
    assert.equal(frameSegmentSignature(project, program, program.segments[0]), before);
    assert.equal(frameSegmentVideo(project, program.segments[0], tasks)?.id, tasks[0].id);
    assert.equal(frameStageReady(project, 'assets'), true, 'content readiness does not require a human approval receipt');
    assert.equal(frameStageReady(project, 'video'), true, 'reviewing the changed asset stage need not regenerate unchanged videos');
});
test('reference image and source-shot edits invalidate only affected independent media, even when the full plan needs review', () => {
    const { project, program, tasks } = fixture();
    project.assets[1].referenceRevisionId = 'b-new-reference';
    project.assets[1].revisions.push({ ...project.assets[1].revisions[0], id: 'b-new-reference', imagePath: '/b-new.png' });
    assert.equal(frameProgramCurrent(project, program), false);
    assert.equal(frameSegmentVideo(project, program.segments[0], tasks)?.id, tasks[0].id);
    assert.equal(frameSegmentVideo(project, program.segments[1], tasks), undefined);
    delete project.assets[1].referenceRevisionId;
    project.shots[1].action = '男孩关上书';
    assert.equal(frameSegmentVideo(project, program.segments[0], tasks)?.id, tasks[0].id);
    assert.equal(frameSegmentVideo(project, program.segments[1], tasks), undefined);
});
test('an adopted image change invalidates its plan and video even when the original reference stays fixed', () => {
    const { project, program, tasks } = fixture(), asset = project.assets[1];
    asset.referenceRevisionId = asset.adoptedRevisionId;
    program.dependencySignature = frameProgramDependencySignature(project, program);
    for (const [index, segment] of program.segments.entries())
        tasks[index].frame!.inputSignature = frameSegmentSignature(project, program, segment);
    asset.revisions.push({ ...asset.revisions[0], id: 'new-adopted', imagePath: '/new-adopted.png' });
    asset.adoptedRevisionId = 'new-adopted';
    assert.equal(frameProgramCurrent(project, program), false);
    assert.equal(frameSegmentVideo(project, program.segments[1], tasks), undefined);
    assert.equal(frameSegmentVideo(project, program.segments[0], tasks)?.id, tasks[0].id);
});
test('changing adopted file paths invalidates legacy confirmation when a separate formal reference exists', () => {
    const { project } = fixture(), asset = project.assets[0];
    asset.referenceRevisionId = 'original';
    asset.revisions.push({ ...asset.revisions[0], id: 'original', imagePath: '/original.png' });
    const before = frameStageSignatures(project).assets;
    asset.revisions.find(revision => revision.id === asset.adoptedRevisionId)!.imagePath = '/changed-adopted.png';
    assert.notEqual(frameStageSignatures(project).assets, before);
});
test('independent segments do not depend on a prior failed video; default continuity still does', () => {
    const { project, program, tasks } = fixture();
    tasks[0].status = 'failed';
    assert.equal(frameSegmentVideo(project, program.segments[1], tasks)?.id, tasks[1].id);
    program.segments[1].continuityMode = 'previous';
    tasks[1].frame!.inputSignature = frameSegmentSignature(project, program, program.segments[1]);
    assert.equal(frameSegmentVideo(project, program.segments[1], tasks), undefined);
    tasks[0].status = 'completed';
    assert.equal(frameSegmentVideo(project, program.segments[1], tasks)?.id, tasks[1].id);
    program.segments[0].adoptedTaskId = 'replacement';
    assert.equal(frameSegmentVideo(project, program.segments[1], tasks), undefined);
});
test('an explicitly adopted historical take survives replacement of the preceding take, but not changes to its own inputs', () => {
    const { project, program, tasks } = fixture(), [first, second] = program.segments;
    const historical = tasks[1];
    second.continuityMode = 'previous';
    second.adoptedHistorical = {
        taskInputSignature: historical.frame!.inputSignature,
        currentSignature: frameSegmentSignature(project, program, second),
        scopedSignature: frameHistoricalAdoptionSignature(project, program, second),
        sourceProgramId: program.id,
        sourceProgramRevision: program.revision,
        acceptedAt: '2026-11-21',
    };
    assert.equal(frameSegmentVideo(project, second, tasks)?.id, historical.id);
    first.adoptedTaskId = 'replacement';
    assert.equal(frameSegmentVideo(project, second, tasks)?.id, historical.id);
    second.prompt += '，改为关上书';
    assert.equal(frameSegmentVideo(project, second, tasks), undefined);
});
test('batch video adoption keeps current takes in order and rechecks continuity on each read', () => {
    const { project, program, tasks } = fixture(), [first, second] = program.segments;
    second.continuityMode = 'previous';
    tasks[1].frame!.inputSignature = frameSegmentSignature(project, program, second);
    const currentTake = { ...tasks[1], id: 'current-take' };
    const staleTake = { ...tasks[1], id: 'stale-take', frame: { ...tasks[1].frame!, inputSignature: 'old' } };
    const candidates = [staleTake, currentTake, ...tasks];
    assert.deepEqual(frameAdoptableVideoTaskIds(project, program, candidates), [currentTake.id, tasks[0].id, tasks[1].id]);
    first.adoptedTaskId = 'unavailable-predecessor';
    assert.deepEqual(frameAdoptableVideoTaskIds(project, program, candidates), [tasks[0].id]);
});
test('script text changes preserve the adopted breakdown and its segment media while legacy plans retain conservative validation', () => {
    const { project, program, tasks } = fixture();
    const previsSource = framePrevisSourceSignature(project, program, program.segments[0]);
    project.script += '\n新的剧情。';
    assert.equal(framePrevisSourceSignature(project, program, program.segments[0]), previsSource);
    assert.equal(frameSegmentVideo(project, program.segments[0], tasks)?.id, tasks[0].id);
    assert.equal(frameSegmentVideo(project, program.segments[1], tasks)?.id, tasks[1].id);
    const legacy = fixture();
    delete legacy.program.dependencySignature;
    const [segment] = legacy.program.segments;
    const scoped = frameSegmentSignature(legacy.project, legacy.program, segment);
    legacy.program.inputSignature = frameProgramInputSignature(legacy.project);
    legacy.tasks[0].frame!.inputSignature = frameHash([legacy.program.inputSignature,legacy.program.inputSignature,'direct',segment.id,segment.duration,segment.prompt,segment.startState,segment.endState,[['a','a-image']],null]);
    assert.ok(frameSegmentVideo(legacy.project, segment, legacy.tasks));
    legacy.project.assets.push({ ...structuredClone(legacy.project.assets[0]), id: 'new' });
    assert.equal(frameSegmentVideo(legacy.project, segment, legacy.tasks), undefined, 'unknown historical dependency sets cannot be inferred or re-signed');
    assert.equal(frameSegmentSignature(legacy.project,legacy.program,segment),scoped);
    legacy.tasks[0].frame!.inputSignature = scoped;
    assert.ok(frameSegmentVideo(legacy.project, segment, legacy.tasks), 'new submissions on old plans depend only on their segment');
});
test('adopted shots remain current regardless of later screenplay or framework metadata', () => {
    const { project } = fixture();
    project.projectFramework = { methodVersion: 1, version: 4, compiledAt: '', facts: [{ topic: '空间', value: '门口与窗前连通', source: 'user' }], openQuestions: [], workingAssumptions: [] };
    project.frame!.breakdownCandidates = [{ id: 'breakdown', title: '现有镜头', createdAt: '', sourceText: project.script, scriptSignature: frameScriptSignature(project), sourceUnits: [], settings: { count: 1, targetDurationSec: 10, density: 'balanced', pacing: { stage_weights: [100] } }, output: { schema_version: '1.0', title: '现有镜头', logline: '', estimated_duration_sec: 10, characters: [], locations: [], props: [], scenes: [], shots: [], notes: [] } }];
    project.frame!.selectedBreakdownId = 'breakdown';
    assert.equal(frameBreakdownAvailable(project), true);
    project.projectFramework.version = 5;
    assert.equal(frameBreakdownAvailable(project), true, 'breakdown versions remain usable until the user adopts another one');
});
test('actual sound and camera production fields invalidate affected media while empty optional fields keep legacy signatures', () => {
    for (const [field, value] of Object.entries({ sound: ['清晰脚步声'], shotSize: '全景', cameraAngle: '低机位', narrativeStage: 3, sourceBreakdownShotId: 'source-shot' })) {
        const { project, program, tasks } = fixture(), before = frameSegmentSignature(project, program, program.segments[0]);
        Object.assign(project.shots[0], { [field]: value });
        assert.notEqual(frameSegmentSignature(project, program, program.segments[0]), before, field);
        assert.equal(frameSegmentVideo(project, program.segments[0], tasks), undefined, field);
        assert.ok(frameSegmentVideo(project, program.segments[1], tasks), field);
    }
    const { project, program } = fixture(), before = frameSegmentSignature(project, program, program.segments[0]);
    Object.assign(project.shots[0], { sound: [], shotSize: '', cameraAngle: '' });
    assert.equal(frameSegmentSignature(project, program, program.segments[0]), before);
});
test('editing a source shot visual prompt invalidates its stage and media without changing independent sources', () => {
    const { project, program, tasks } = fixture();
    const before = frameStageSignatures(project);
    project.shots[0].prompt = '女孩转身离开门口，镜头退到室外。';
    assert.notEqual(frameStageSignatures(project).shots, before.shots);
    assert.equal(frameStageReady(project, 'shots'), true);
    assert.equal(frameProgramCurrent(project, program), false);
    assert.equal(frameSegmentVideo(project, program.segments[0], tasks), undefined);
    assert.equal(frameSegmentVideo(project, program.segments[1], tasks)?.id, tasks[1].id);
});
