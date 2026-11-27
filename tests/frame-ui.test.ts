import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProductionProject, ProductionTask } from '../src/shared/production-types';
import type { FrameState } from '../src/shared/frame-types';
import { Context } from '../src/renderer/production/shared';
import { FrameScript, FrameShots } from '../src/renderer/production/frame/FrameScript';
import { FrameAssets } from '../src/renderer/production/frame/FrameAssets';
import { FrameProgram, FrameVideos } from '../src/renderer/production/frame/FrameProgram';
import { frameNavigation, frameTaskBlocked, frameVideoTaskLabel, videoBlockReason, frameStageForFocus } from '../src/renderer/production/frame/model';
import { frameFlowNodes } from '../src/shared/frame-workflow';
import { FramePacing } from '../src/renderer/production/frame/FramePacing';
import { defaultFrameWeights, frameWeights, movePacingBoundary, moveFiveSceneBoundary, pacingBoundaries, pacingGripLayout, pacingSeconds, pacingStageLabels } from '../src/renderer/production/frame/pacing';
import { contentSettings, contentSettingsNotice, contentSettingsProblem, contentSettingsSaveProblem } from '../src/renderer/production/frame/use-content-settings';
import { mediaActivity, videoSequenceStatus } from '../src/renderer/production/frame/media-activity';
const at = '2026-10-31T00:00:00Z';
function fixture() {
    const project: ProductionProject = { id: 'episode', title: '示例', brief: '一段原创故事', styleGoal: '', script: '完整原稿，不用摘要替代。', scriptRevisions: [], references: [], assets: [{ id: 'hero', kind: 'character', name: '主角', prompt: '蓝色外套', description: '', revisions: [] }], shots: [{ id: 'shot', order: 1, title: '出发', scriptSegment: '完整原稿', duration: 3, prompt: '走向门外', assetIds: ['hero'], stale: false }], timeline: [], musicVolume: 0.2, createdAt: at, updatedAt: at, frame: { version: 1, programs: [] } };
    const state: FrameState = { readySegmentIds: [], frame: project.frame!, signatures: {}, program: { id: 'program', revision: 1, inputSignature: 'source', scriptText: project.script, notes: '', createdAt: at, segments: [{ id: 'one', title: '起步', order: 1, duration: 10, prompt: '第一段完整提示词', sourceShotIds: ['shot'], referenceAssetIds: ['hero'] }, { id: 'two', title: '远行', order: 2, duration: 15, prompt: '第二段完整提示词', sourceShotIds: ['shot'], referenceAssetIds: ['hero'] }] } };
    const context: React.ContextType<typeof Context> = { project, tasks: [], batches: [], settings: { image: { baseUrl: '', model: 'fixture', hasKey: false, quality: 'auto', size: 'auto' }, video: { cliPath: '', model: 'fixture', resolution: '480p', ratio: '16:9' }, wechat: { enabled: false, baseUrl: '', connected: false }, movieSearchUrl: '' }, act: async () => undefined, busy: '', dirty() { }, hasUnsaved: () => false, goToStage() { }, scriptVersion: null, loadScriptVersion() { } };
    return { project, state, context, render: (node: React.ReactNode) => renderToStaticMarkup(React.createElement(Context.Provider, { value: context }, node)) };
}
function task(patch: Partial<ProductionTask> = {}): ProductionTask { return { id: 't1', projectId: 'episode', kind: 'video', targetId: 'one', status: 'completed', prompt: '', inputRevisionIds: [], filePath: 'video.mp4', createdAt: at, updatedAt: at, ...patch }; }
test('资产页不展示内置并发信息，任务状态仍供视频反馈使用', () => {
    const { render } = fixture();
    const list = [task({ kind: 'image', status: 'running' }), task({ status: 'queued' }), task({ status: 'pending', queuePaused: true }), task({ status: 'unknown' })];
    assert.deepEqual(list.map(mediaActivity), ['active', 'queued', 'paused', 'attention']);
    assert.doesNotMatch(render(React.createElement(FrameAssets, { ready: true })), /路并行|图片并行队列|双路/);
});
test('视频顺序反馈等待有效采用，完成未采用或过期尾帧不能解锁接续', () => {
    const { state } = fixture(), [first, second] = state.program!.segments;
    const completed = task();
    assert.equal(videoSequenceStatus(state, first, []).label, '可生成');
    assert.equal(videoSequenceStatus(state, first, [completed]).label, '待采用');
    assert.equal(videoSequenceStatus(state, second, [completed]).label, '待上段采用');
    first.adoptedTaskId = completed.id;
    state.readySegmentIds = ['one'];
    assert.equal(videoSequenceStatus(state, first, [completed]).label, '已采用');
    assert.equal(videoSequenceStatus(state, second, [completed]).label, '可生成');
    state.readySegmentIds = [];
    assert.equal(videoSequenceStatus(state, first, [completed]).label, '需更新');
    assert.equal(videoSequenceStatus(state, second, [completed]).label, '可生成', 'readable frozen predecessor video remains available');
    assert.equal(videoSequenceStatus(state, first, [task({ status: 'pending', queuePaused: true })]).label, '已暂停');
    assert.equal(videoSequenceStatus(state, first, [task({ status: 'unknown' })]).label, '待核对');
    const otherPlan=task({status:'unknown',frame:{programId:'other',segmentId:first.id,inputSignature:'source'}});
    assert.equal(videoSequenceStatus(state, first, [otherPlan]).label, '可生成');
    assert.equal(videoBlockReason(state, first, [otherPlan]), '');
    assert.equal(videoSequenceStatus(state, first, [{...otherPlan,frame:{...otherPlan.frame!,programId:state.program!.id}}]).label, '待核对');
});
test('新版流程从剧本并行进入分场和资产，再汇合到方案选择', () => {
    assert.deepEqual(frameNavigation.map(s => s.id), ['script', 'shots', 'assets', 'prompts', 'video', 'edit']);
    assert.deepEqual(frameFlowNodes.map(node => node.stages), [['script'], ['shots', 'assets'], ['prompts'], ['video'], ['edit']]);
    assert.equal(frameNavigation.find(stage => stage.id === 'shots')?.label, '分场');
    assert.equal(frameNavigation.find(stage => stage.id === 'assets')?.label, '资产');
    assert.equal(frameNavigation.find(stage => stage.id === 'prompts')?.label, '方案选择');
});
test('后段必须等待前段实际完成且采用；未知与停止跟踪的提交不可再次生成', () => {
    const { state } = fixture();
    const segments = state.program!.segments;
    assert.equal(videoBlockReason(state, segments[0], []), '');
    assert.match(videoBlockReason(state, segments[1], [task()]), /采用上一段/);
    segments[0].adoptedTaskId = 't1';
    state.readySegmentIds = ['one'];
    assert.equal(videoBlockReason(state, segments[1], [task()]), '');
    assert.match(videoBlockReason(state, segments[1], [task({ status: 'pending' })]), /上一段/);
    assert.equal(frameTaskBlocked(task({ status: 'unknown' })), true);
    assert.equal(frameTaskBlocked(task({ status: 'cancelled', submissionState: 'submitted' })), true);
    assert.equal(frameTaskBlocked(task({ status: 'cancelled', submissionState: 'submitted', remoteResolution: 'failed' })), false);
    assert.match(videoBlockReason(state, segments[1], [task(), task({ id: 't2', targetId: 'two', status: 'unknown' })]), /已有任务/);
    state.readySegmentIds = [];
    assert.equal(videoBlockReason(state, segments[1], [task()]), '', 'readable frozen predecessor video remains available');
    assert.equal(videoBlockReason(state, segments[0], []), '', 'saved direct video submission does not require a second prompt-stage confirmation');
});
test('剧本页展示当前单一正文，分场只依赖当前正文和版本内容', () => {
    const f = fixture();
    const scripts = f.render(React.createElement(FrameScript));
    assert.match(scripts, /完整原稿，不用摘要替代。/);
    assert.doesNotMatch(scripts, /采用剧本|移除剧本版本|剧本版本/);
    assert.doesNotMatch(scripts, /aria-label="故事方向"|aria-label="创作目标时长"/, '结果页默认不重复展示创建参数表');
    assert.match(scripts, /<pre class="script-prose">完整原稿，不用摘要替代。<\/pre>/);
    assert.doesNotMatch(scripts, /生成剧本方案/);
    const shots = f.render(React.createElement(FrameShots, {}));
    assert.doesNotMatch(shots, /请先填写或导入剧本/);
    assert.match(shots, /生成镜头/);
    assert.doesNotMatch(shots, /<button[^>]*disabled=""[^>]*>.*?生成镜头/s);
});
test('空项目直接输入剧本正文并保存当前稿，不再提供剧本生成入口', () => {
    const f = fixture();
    f.project.script = '';
    f.project.frame!.scriptSettings = { count: 3, targetDurationSec: 120, density: 'brisk', pacing: { stage_weights: [6, 15, 25, 39, 15] } };
    const html = f.render(React.createElement(FrameScript));
    assert.match(html, /aria-label="剧本正文"/);
    assert.match(html, /保存剧本/);
    assert.match(html, /120 秒/);
    assert.doesNotMatch(html, /生成剧本方案/);
    assert.doesNotMatch(html, /aria-label="故事方向"/);
});
test('分场页直接展示当前版本并提供一个生成入口，不重复显示创作参数控件', () => {
    const f = fixture();
    f.project.frame!.scriptSettings = { count: 3, targetDurationSec: 120, density: 'brisk', pacing: { stage_weights: [6, 15, 25, 39, 15] } };
    f.project.frame!.breakdownSettings = { count: 2, targetDurationSec: 30, density: 'relaxed', pacing: { stage_weights: [20, 20, 20, 20, 20] } };
    const html = f.render(React.createElement(FrameShots, {}));
    assert.match(html, /当前分场/);
    assert.match(html, /生成镜头 · 1 案/);
    assert.doesNotMatch(html, /拆解要求|上传参考图/);
    assert.doesNotMatch(html, /拆解目标时长|frame-content-controls|role="slider"|备选方案|120 秒|180 秒/);
    assert.doesNotMatch(html, /<details[^>]*open/);
});
test('角色素材分组保留单图模式与明确生成入口，不为缺失变体伪造卡片', () => {
    const f = fixture();
    const html = f.render(React.createElement(FrameAssets, { ready: false }));
    assert.match(html, /角色资产/);
    assert.match(html, /生成图片/);
    assert.doesNotMatch(html, /aria-label="表情素材"|aria-label="动作素材"/);
    assert.match(html, /新建资产/);
    assert.match(html, /已有资产和历史仍可查看/);
});
test('资产卡片区分失败、结果不明与真正生成中，未知任务提供就地恢复入口', () => {
    const f = fixture();
    const render = () => f.render(React.createElement(FrameAssets, { ready: true }));
    f.context.tasks = [task({ kind: 'image', targetId: 'hero', status: 'failed', submissionState: 'submitted', remoteResolution: 'failed', error: '服务返回生成失败' })];
    let html = render();
    assert.match(html, /asset-gallery-card is-failed/);
    assert.doesNotMatch(html, /asset-failure-mark|aria-label="查看生成失败详情"|服务返回生成失败|个版本/);
    const retry = html.match(/<button[^>]*>(?:(?!<button)[\s\S])*?重新生成图片<\/button>/)?.[0];
    assert.ok(retry);
    assert.doesNotMatch(retry, /disabled=""/);
    assert.doesNotMatch(html, /生成中，稍后查询结果|核对后恢复生成/);
    f.context.tasks.push(task({ id: 'unknown', kind: 'image', targetId: 'hero', status: 'unknown', submissionState: 'unknown', error: 'fetch failed', createdAt: '2026-10-31T01:00:00Z' }));
    html = render();
    assert.match(html, /核对后恢复生成/);
    assert.doesNotMatch(html, /fetch failed/);
    assert.doesNotMatch(html, /生成中，稍后查询结果|上次生成失败，可重新生成/);
    for (const status of ['queued', 'running', 'pending'] as const) {
        f.context.tasks = [task({ kind: 'image', targetId: 'hero', status, submissionState: 'submitting' })];
        html = render();
        if (status === 'queued') {
            assert.match(html, /排队中/);
            assert.doesNotMatch(html, /图片生成中|is-generating/);
            assert.match(html, /<button[^>]*disabled=""[^>]*>.*?生成图片<\/button>/s);
        }
        else {
            assert.match(html, /图片生成中/);
            assert.match(html, /is-generating/);
            assert.match(html, /<button[^>]*disabled=""[^>]*>.*?处理中<\/button>/s);
        }
        assert.doesNotMatch(html, /核对后恢复生成/);
    }
});
test('提示词持久任务展示部分结果与恢复入口，视频页只提供单段提交', () => {
    const f = fixture();
    f.state.promptTask = { id: 'job', projectId: 'episode', status: 'interrupted', phase: 'segment', segmentIndex: 1, inputSignature: 'source', notes: '', createdAt: at, updatedAt: at, completedSegments: 1, totalSegments: 2, partialSegments: [f.state.program!.segments[0]] };
    const html = f.render(React.createElement(FrameProgram, { state: f.state, run: async () => undefined }));
    assert.match(html, /继续未完成部分/);
    assert.match(html, /aria-label="已保存片段"/);
    assert.match(html, /第一段完整提示词/);
    const videos = f.render(React.createElement(FrameVideos, { state: f.state, run: async () => undefined }));
    assert.match(videos, /生成本段视频/);
    assert.doesNotMatch(videos, /批量生成/);
    assert.match(videos, /生成本段视频/);
});
test('上游变化后的旧提示词任务保留片段并给出手工采用入口', () => {
    const f = fixture();
    f.state.promptTask = { id: 'job', projectId: 'episode', status: 'interrupted', phase: 'segment', segmentIndex: 1, inputSignature: 'source', notes: '', createdAt: at, updatedAt: at, completedSegments: 1, totalSegments: 2, resumeBlockedReason: '镜头、资产或项目设置已变化，旧任务与已保存片段保留；请按当前内容重新生成制作方案。', partialSegments: [f.state.program!.segments[0]] };
    const html = f.render(React.createElement(FrameProgram, { state: f.state, run: async () => undefined }));
    assert.match(html, /采用已保存片段并继续/);
    assert.match(html, /只有原文来源、镜头、素材、时长和状态边界都兼容/);
    assert.doesNotMatch(html, /继续未完成部分/);
});
test('生成等待片段输入状态，历史采用独立核对已完成视频和来源', () => {
    const f = fixture();
    f.state.adoptableVideoTaskIds = [];
    const old = {...f.state.program!,id:'old-program'};
    f.project.frame!.programs=[old];
    f.context.tasks = [task({ frame: { programId: 'old-program', segmentId: 'one', inputSignature: 'old' } }) as ProductionTask];
    const html = f.render(React.createElement(FrameVideos, { state: f.state, run: async () => undefined }));
    assert.match(html, /再次生成本段/);
    assert.match(html, /采用历史结果/);
    assert.match(html, /aria-description="正在读取片段状态"/);
    assert.match(html, /disabled=""[^>]*aria-description="正在读取片段状态"/);
    assert.doesNotMatch(html, /<button\b[^>]*disabled=""[^>]*>采用历史结果<\/button>/);
    assert.doesNotMatch(html, /请先确认当前制作方案/);
    assert.doesNotMatch(html, /当前预览来自方案|保留旧方案来源|保存后会生成|来源为历史方案|video-result-status/);
});
test('任务跳转优先查项目保存的旧方案，原方案移除后仍可预览已有文件', () => {
    const f=fixture(), old={...f.state.program!,id:'old-program',segments:[{...f.state.program!.segments[0],id:'old-segment',title:'原片段'}]};
    f.project.frame!.programs=[old];
    f.context.tasks=[task({id:'historical-video',targetId:'old-segment',prompt:'旧任务的实际提示词',frame:{programId:old.id,segmentId:'old-segment',inputSignature:'old'}})];
    f.context.focus={kind:'shot',id:'old-segment',taskId:'historical-video'};
    const render=()=>f.render(React.createElement(FrameVideos,{state:{...f.state,frame:{version:1,programs:[]}},run:async()=>undefined}));
    assert.match(render(),/原片段/);
    assert.match(render(),/旧任务的实际提示词/);
    f.project.frame!.programs=[];
    assert.match(render(),/原方案片段已不在工作台/);
    assert.match(render(),/旧任务的实际提示词/);
});
test('制作方案界面只提供图片和白模路线', () => {
    const f = fixture();
    const html = f.render(React.createElement(FrameProgram, { state: f.state, run: async () => undefined }));
    assert.doesNotMatch(html, /纯文本提示词|name="纯文本"|>纯文本</);
    assert.doesNotMatch(html, /旧版纯文本路线/);
    assert.match(html, /图＋提示词方案/);
    assert.match(html, /白模方案/);
});
test('没有分场时只停用整集生成和空白方案，已存在的独立片段仍可修改', () => {
    const f = fixture();
    f.project.shots = [];
    const [asset] = f.project.assets;
    asset.adoptedRevisionId = 'hero-v1';
    asset.revisions = [{id:'hero-v1',number:1,imagePath:'hero.png',prompt:'',changeRequest:'',createdAt:at}];
    f.state.frame.routePlanning = {direct:{notes:'',referenceAssetIds:[asset.id]}};
    const render = (state: FrameState) => f.render(React.createElement(FrameProgram, {state,run:async()=>undefined}));
    const button = (html: string, label: string) => {
        const match = html.match(new RegExp(`<button\\b([^>]*)>(?:(?!<button)[\\s\\S])*?${label}</button>`));
        assert.ok(match, label);
        return match[1];
    };
    const existing = render(f.state);
    assert.doesNotMatch(button(existing,'修改当前片段'), /\bdisabled=/);
    assert.doesNotMatch(existing, /前往分场/);
    const empty = render({...f.state,program:undefined});
    assert.match(button(empty,'生成制作方案'), /\bdisabled=/);
    assert.match(button(empty,'创建空白方案'), /\bdisabled=/);
    assert.match(empty, /前往分场/);
});
test('当前方案指针缺失时仍可从方案历史载入旧提示词', () => {
    const f = fixture();
    const old = { ...f.state.program!, id: 'old-program', revision: 6 };
    f.state.program = undefined;
    f.state.frame.productionRoute = 'direct';
    f.state.frame.selectedProgramId = undefined;
    f.state.frame.programs = [old];
    const html = f.render(React.createElement(FrameProgram, { state: f.state, run: async () => undefined }));
    assert.match(html, /方案历史 · 1/);
    assert.match(html, /方案 v6 · 2 段/);
    assert.match(html, /移除方案 v6/);
});
test('任务与助手目标准确定位提示词、片段视频和叙事镜头', () => {
    assert.equal(frameStageForFocus({ kind: 'frame-prompt', id: 'job' }, ['segment']), 'prompts');
    assert.equal(frameStageForFocus({ kind: 'shot', id: 'segment' }, ['segment']), 'video');
    assert.equal(frameStageForFocus({ kind: 'shot', id: 'narrative' }, ['segment']), 'shots');
    assert.equal(frameStageForFocus({ kind: 'shot', id: 'historical-segment' }, ['current-segment'], 'video'), 'video');
    assert.equal(frameStageForFocus({ kind: 'asset', id: 'hero' }, []), 'assets');
    assert.equal(frameStageForFocus({ kind: 'task', id: 'export-task' }, [], 'export'), 'edit');
    assert.equal(frameStageForFocus({ kind: 'task', id: 'video-task' }, [], 'video'), 'video');
    assert.equal(frameStageForFocus(null, []), undefined);
});
test('节奏边界可还原指定占比，跨界产生零阶段后仍能恢复，总和始终100', () => {
    let weights = movePacingBoundary(defaultFrameWeights, 0, 6);
    weights = movePacingBoundary(weights, 1, 21);
    weights = movePacingBoundary(weights, 2, 46);
    assert.deepEqual(weights, [6, 15, 25, 39, 15]);
    const collapsed = movePacingBoundary(weights, 0, 100);
    assert.deepEqual(collapsed, [100, 0, 0, 0, 0]);
    const restored = movePacingBoundary(collapsed, 2, 70);
    assert.deepEqual(restored, [70, 0, 0, 30, 0]);
    const allZeroStart = movePacingBoundary(weights, 3, 0);
    assert.deepEqual(allZeroStart, [0, 0, 0, 0, 100]);
    assert.deepEqual(movePacingBoundary(allZeroStart, 0, 6), [6, 0, 0, 0, 94]);
    for (let index = 0; index < 4; index++)
        for (const percent of [-50, 0, 6, 25.5, 70, 100, 150]) {
            const moved = movePacingBoundary(weights, index, percent);
            assert.equal(moved.reduce((sum, value) => sum + value, 0), 100);
            assert.ok(moved.every(value => Number.isInteger(value) && value >= 0));
        }
    assert.deepEqual(defaultFrameWeights, [15, 20, 25, 25, 15]);
});
test('零占比持久恢复不被重置，重叠拖柄分别可达，秒数分配无舍入丢失', () => {
    assert.deepEqual(frameWeights([0, 0, 0, 0, 100]), [0, 0, 0, 0, 100]);
    assert.equal(new Set(pacingGripLayout([0, 0, 0, 0, 100], 320).tops).size, 4);
    for (const duration of [15, 37, 90, 600, 7200]) {
        const seconds = pacingSeconds(duration, [6, 15, 25, 39, 15]);
        assert.equal(seconds.reduce((sum, value) => sum + value, 0), duration);
    }
    assert.deepEqual(pacingSeconds(90, [0, 0, 0, 0, 100]), [0, 0, 0, 0, 90]);
});
test('节奏条提供四个键盘滑块、明确百分比和重置入口', () => {
    const html = renderToStaticMarkup(React.createElement(FramePacing, { weights: [6, 15, 25, 39, 15], total: 90, onChange() { } }));
    assert.equal((html.match(/role="slider"/g) || []).length, 4);
    assert.match(html, /建立与推进分界/);
    assert.match(html, /aria-valuenow="46"/);
    assert.match(html, /6%/);
    assert.match(html, /39%/);
    assert.match(html, /Shift/);
    assert.match(html, /重置/);
});
test('节奏权重接受任意正长度，阶段数不写死且五阶段行为保持不变', () => {
    const seven = [10, 10, 15, 15, 15, 15, 20];
    assert.deepEqual(frameWeights(seven), seven, 'a seven-stage weight array is kept instead of silently falling back');
    assert.deepEqual(frameWeights([]), defaultFrameWeights, 'an empty array still falls back to the default');
    assert.deepEqual(frameWeights([20, 20, 20, 20, 19]), defaultFrameWeights, 'a total other than 100 still falls back');
    assert.deepEqual(frameWeights([20, 20, 20, 20, 20, 20.5]), defaultFrameWeights, 'non-integer weights still fall back');
    assert.deepEqual(frameWeights(defaultFrameWeights), defaultFrameWeights, 'the five-stage default is unchanged');
    assert.deepEqual(pacingStageLabels(7), ['建立', '推进', '变化', '高潮', '余韵', '阶段6', '阶段7']);
    assert.deepEqual(pacingStageLabels(5), ['建立', '推进', '变化', '高潮', '余韵']);
    // Boundaries follow the actual stage count instead of the former fixed four.
    assert.deepEqual(pacingBoundaries(seven), [10, 20, 35, 50, 65, 80]);
    assert.equal(pacingBoundaries(seven).length, 6);
    const moved = movePacingBoundary(seven, 5, 85);
    assert.equal(moved.reduce((sum, value) => sum + value, 0), 100);
    assert.equal(moved.length, 7);
    const movedFive = moveFiveSceneBoundary(seven, 5, 85, 90);
    assert.equal(movedFive.reduce((sum, value) => sum + value, 0), 100);
    assert.equal(movedFive.length, 7);
    assert.deepEqual(pacingGripLayout(seven, 320).tops.length, 6);
    assert.deepEqual(pacingSeconds(90, seven).reduce((sum, value) => sum + value, 0), 90);
    assert.equal(pacingSeconds(90, seven).length, 7);
    // The five-stage path keeps its previous numbers.
    assert.deepEqual(pacingBoundaries(defaultFrameWeights), [15, 35, 60, 85]);
    assert.deepEqual(movePacingBoundary(defaultFrameWeights, 0, 6), [6, 29, 25, 25, 15]);
    assert.deepEqual(movePacingBoundary(defaultFrameWeights, 3, 0), [0, 0, 0, 0, 100]);
    assert.deepEqual(moveFiveSceneBoundary(defaultFrameWeights, 0, 6, 90), [6, 29, 25, 25, 15]);
    assert.equal(pacingGripLayout(defaultFrameWeights, 320).tops.length, 4);
});
test('七阶段节奏条渲染七段、六个分界与阶段名，文案不写死数量', () => {
    const html = renderToStaticMarkup(React.createElement(FramePacing, { weights: [10, 10, 15, 15, 15, 15, 20], total: 90, onChange() { } }));
    assert.equal((html.match(/role="slider"/g) || []).length, 6);
    assert.equal((html.match(/frame-pacing-stage /g) || []).length, 7);
    assert.match(html, /叙事阶段节奏/);
    assert.match(html, /阶段6/);
    assert.match(html, /阶段7/);
    assert.doesNotMatch(html, /五阶段节奏|五场对应五段节奏/);
});
test('旧项目缺少剧本设置时仍保留当前分场，生成数量固定一案', () => {
    const f = fixture();
    f.project.frame!.breakdownSettings = { count: 3, targetDurationSec: 90, density: 'brisk', pacing: { stage_weights: [6, 15, 25, 39, 15] } };
    const html = f.render(React.createElement(FrameShots, {}));
    assert.match(html, /当前分场/);
    assert.doesNotMatch(html, /6 \/ 15 \/ 25 \/ 39 \/ 15/);
    assert.match(html, /生成镜头 · 1 案/);
    assert.doesNotMatch(html, /3 案|拆解目标时长|role="slider"/);
    assert.equal(contentSettings({ density: 'dense' as never }, 'breakdown').density, 'brisk');
    assert.equal(contentSettings(undefined, 'breakdown').targetDurationSec, null);
    assert.match(contentSettingsProblem({ ...f.project.frame!.breakdownSettings, targetDurationSec: 7201 }, 'breakdown'), /1–7200/);
});
test('拆解候选展示各镜原文并要求明确采用，不替换当前镜头', () => {
    const f = fixture();
    f.project.frame!.breakdownCandidates = [{ id: 'breakdown', title: '方案二', createdAt: at, scriptSignature: 'source', sourceText: f.project.script, sourceUnits: [{ id: 'S001', text: '候选原文依据' }], settings: contentSettings(undefined, 'breakdown'), output: { schema_version: '1.0', title: '方案二', logline: '另一种叙事节奏', estimated_duration_sec: 15, characters: [], locations: [], props: [], scenes: [{ id: 'SC001', heading: '街口', source_ids: ['S001'], location_id: null, character_ids: [], prop_ids: [], action: '', dialogue: [], sound: [] }], shots: [{ id: 'SH001', scene_id: 'SC001', source_ids: ['S001'], duration_sec: 15, visual: '候选画面动作', dialogue: [], sound: [], continuity: '' }], notes: [] } }];
    f.context.focus = { kind: 'breakdown', id: 'breakdown' };
    const html = f.render(React.createElement(FrameShots, {}));
    assert.match(html, /采用此拆解方案/);
    assert.match(html, /移除此拆解方案/);
    assert.match(html, /候选原文依据/);
    assert.match(html, /候选画面动作/);
    assert.doesNotMatch(html, /历史采用镜头/);
    assert.equal(f.project.shots[0].title, '出发');
});
test('旧正文生成的拆解仍作为普通分场版本直接采用', () => {
    const f = fixture(), candidate = { id: 'historical-breakdown', title: '旧稿拆解', createdAt: at, scriptSignature: 'old-source', sourceText: '旧的完整原稿', sourceUnits: [{ id: 'S001', text: '旧原稿镜头依据' }], settings: contentSettings(undefined, 'breakdown'), output: { schema_version: '1.0' as const, title: '旧稿拆解', logline: '旧稿', estimated_duration_sec: 15, characters: [], locations: [], props: [], scenes: [{ id: 'SC001', heading: '旧街口', source_ids: ['S001'], location_id: null, character_ids: [], prop_ids: [], action: '', dialogue: [], sound: [] }], shots: [{ id: 'SH001', scene_id: 'SC001', source_ids: ['S001'], duration_sec: 15, visual: '旧稿画面动作', dialogue: [], sound: [], continuity: '' }], notes: [] } };
    f.project.frame!.breakdownCandidates = [candidate];
    f.project.shots = [];
    assert.match(f.render(React.createElement(FrameShots, {})), /采用此拆解方案/);
    f.context.focus = { kind: 'breakdown', id: candidate.id };
    const html = f.render(React.createElement(FrameShots, {}));
    assert.match(html, /采用此拆解方案/);
    assert.match(html, /旧稿画面动作/);
    assert.doesNotMatch(html, /历史镜头|返回当前剧本|采用历史拆解/);
});
test('零权重塌缩的镜头台只显示实际交付的阶段，镜头阶段号与主进程一致', () => {
    const f = fixture();
    // The main process delivers only stage 5: stages 1–4 carry zero seconds.
    f.project.frame!.scriptSettings = { count: 1, targetDurationSec: 90, density: 'balanced', pacing: { stage_weights: [0, 0, 0, 0, 100] } };
    f.project.frame!.breakdownSettings = { count: 1, targetDurationSec: 90, density: 'balanced', pacing: { stage_weights: [0, 0, 0, 0, 100] } };
    f.project.shots = [{ id: 'shot', order: 1, title: '第 5 场 · 1', scriptSegment: '完整原稿', duration: 3, prompt: '走向门外', action: '走向门外', assetIds: [], narrativeStage: 5, stale: false }];
    const html = f.render(React.createElement(FrameShots, {}));
    assert.equal((html.match(/class="shot-phase-cell"/g) || []).length, 1, 'only the delivered stage occupies a scrubber cell');
    assert.doesNotMatch(html, /data-narrative-stage="1"/, 'a skipped stage never appears in the desk');
    assert.doesNotMatch(html, /data-narrative-stage="4"/);
    assert.match(html, /data-narrative-stage="5"/, 'the delivered shot keeps its real stage number');
    assert.match(html, /余韵/, 'the fifth stage keeps the label of the fifth stage');
    assert.doesNotMatch(html, /建立|推进|变化|高潮/, 'no label shifts onto a skipped stage');
});
test('零秒阶段只提示不阻断保存，渲染层没有残留的阻断文案', () => {
    const zero = contentSettings({ targetDurationSec: 90, pacing: { stage_weights: [0, 0, 0, 0, 100] } }, 'breakdown');
    assert.equal(contentSettingsProblem(zero, 'breakdown'), '', 'a zero-second stage never blocks the breakdown');
    assert.equal(contentSettingsProblem(zero, 'script'), '', 'a zero-second stage never blocks the script');
    assert.equal(contentSettingsSaveProblem(zero, 'breakdown', zero), '', 'a zero-second stage never blocks saving');
    assert.equal(contentSettingsSaveProblem(zero, 'script', zero), '', 'a zero-second stage never blocks saving the script settings');
    assert.match(contentSettingsNotice(zero), /按零秒跳过/, 'the notice explains that the stage is skipped');
    assert.doesNotMatch(contentSettingsNotice(zero), /各需至少|还未分配时长/, 'the notice no longer states the former blocking rule');
    // An automatic length keeps the same rule: a zero-weight stage is skipped.
    const auto = contentSettings({ targetDurationSec: null, pacing: { stage_weights: [0, 0, 0, 0, 100] } }, 'breakdown');
    assert.equal(contentSettingsProblem(auto, 'breakdown'), '');
    assert.match(contentSettingsNotice(auto), /按零秒跳过/);
    // The default five stages allocate a second each and never raise a notice.
    const five = contentSettings({ targetDurationSec: 90, pacing: { stage_weights: [15, 20, 25, 25, 15] } }, 'breakdown');
    assert.equal(contentSettingsProblem(five, 'breakdown'), '');
    assert.equal(contentSettingsNotice(five), '', 'the default pacing allocates every stage');
    // The real duration range is still enforced.
    assert.match(contentSettingsProblem(contentSettings({ targetDurationSec: 7201, pacing: { stage_weights: [0, 0, 0, 0, 100] } }, 'breakdown'), 'breakdown'), /1–7200/);
});
test('权重全为正时镜头台仍显示全部阶段', () => {
    const f = fixture();
    f.project.frame!.scriptSettings = { count: 1, targetDurationSec: 90, density: 'balanced', pacing: { stage_weights: [15, 20, 25, 25, 15] } };
    f.project.frame!.breakdownSettings = { count: 1, targetDurationSec: 90, density: 'balanced', pacing: { stage_weights: [15, 20, 25, 25, 15] } };
    f.project.shots = [1, 2, 3, 4, 5].map(stage => ({ id: `shot-${stage}`, order: stage, title: `第 ${stage} 场 · 1`, scriptSegment: '完整原稿', duration: 3, prompt: '动作', action: '动作', assetIds: [], narrativeStage: stage, stale: false }));
    const html = f.render(React.createElement(FrameShots, {}));
    assert.equal((html.match(/class="shot-phase-cell"/g) || []).length, 5, 'every delivered stage keeps its own cell');
    for (const name of ['建立', '推进', '变化', '高潮', '余韵'])
        assert.match(html, new RegExp(name), `${name} keeps its label`);
});
test('视频状态按提交证据区分本地准备、提交中、远端生成与未知，准备期不会诱导查询', () => {
    const f = fixture(), segment = f.state.program!.segments[0];
    const preparing = task({ status: 'running', submissionState: 'not-submitted', filePath: undefined, sourceDuration: 7 });
    assert.equal(videoBlockReason(f.state, segment, [preparing]), '准备素材 · 尚未提交即梦');
    preparing.events = [{ id: 'skill', createdAt: at, status: 'running', type: 'skill', message: '正在读取本项目完整 Skill' }];
    assert.equal(frameVideoTaskLabel(preparing), '正在应用项目 Skill · 尚未提交即梦');
    preparing.queuePaused = true;
    assert.equal(frameVideoTaskLabel(preparing), '生成准备已暂停 · 尚未提交即梦');
    delete preparing.queuePaused;
    preparing.skillApplication = { status: 'applied', projectId: 'episode', binding: 'b', basePrompt: 'p', appliedAt: at };
    assert.equal(frameVideoTaskLabel(preparing), '提示词已就绪 · 尚未提交即梦');
    assert.equal(frameVideoTaskLabel({ ...preparing, submissionState: 'submitting' }), '正在提交即梦');
    assert.equal(frameVideoTaskLabel({ ...preparing, submissionState: 'submitted', remoteId: 'remote-current' }), '即梦排队或生成中');
    assert.equal(frameVideoTaskLabel({ ...preparing, submissionState: 'submitted', remoteId: 'remote-current', queuePaused: true }), '即梦任务已提交 · 本地查询已暂停');
    assert.match(frameVideoTaskLabel({ ...preparing, status: 'unknown', submissionState: 'unknown' })!, /结果待核对/);
    assert.match(frameVideoTaskLabel({ ...preparing, remoteId: 'remote-current', status: 'cancelled', submissionState: 'submitted' })!, /结果待核对/);
    // Legacy missing state and reserved requests cannot claim that no submission occurred.
    assert.doesNotMatch(frameVideoTaskLabel({ ...preparing, submissionState: undefined })!, /尚未提交/);
    assert.doesNotMatch(frameVideoTaskLabel({ ...preparing, budgetReservation: { reservedAt: at, submission: 1 } })!, /尚未提交/);
    assert.equal(frameVideoTaskLabel({ ...preparing, status: 'completed' }), undefined);
    assert.equal(frameVideoTaskLabel({ ...preparing, status: 'failed' }), '生成准备失败 · 尚未提交即梦');
    assert.equal(frameVideoTaskLabel({ ...preparing, status: 'cancelled' }), '已停止生成准备 · 尚未提交即梦');
});
test('historical adopted title citations are separated from story evidence without inventing a replacement', () => {
    const f = fixture();
    f.project.script = '微波炉倒计时：抢先一步\n第 1 场 厨房台面 DAY\n红虫抓住盒沿，蛾子仍站在原地。';
    f.project.shots[0].scriptSegment = '微波炉倒计时：抢先一步';
    const html = f.render(React.createElement(FrameShots, {}));
    assert.match(html, /缺少正文依据/);
    assert.match(html, /标题与场次信息（非剧情依据）/);
    assert.doesNotMatch(html, /红虫抓住盒沿/);
    assert.equal(f.project.shots[0].scriptSegment, '微波炉倒计时：抢先一步');
});
test('screenplay has no version selector or screenplay adoption gate', () => {
    const f = fixture();
    const html = f.render(React.createElement(FrameScript));
    assert.equal((html.match(/aria-label="剧本版本"/g) || []).length, 0);
    assert.doesNotMatch(html, /持续约束|script-paper-footer|script-lineage|本集制作概览|自动制作草稿/);
    assert.doesNotMatch(html, /采用剧本|生成剧本方案/);
    assert.match(html, /aria-haspopup="dialog"/);
});
test('阶段编辑允许零秒，旧零权重读取不被重写', () => {
    for (const duration of [15, 37, 90, 600])
        for (const start of [defaultFrameWeights, [4, 13, 31, 38, 14], [0, 0, 0, 0, 100]])
            for (let index = 0; index < 4; index++)
                for (const percent of [-50, 0, 25, 100, 150]) {
                    const changed = moveFiveSceneBoundary(start, index, percent, duration);
                    assert.equal(changed.reduce((a, b) => a + b, 0), 100);
                    assert.ok(changed.every(n => Number.isInteger(n) && n >= 0));
                    assert.ok(pacingSeconds(duration, changed).every(n => n >= 0));
                }
    const old = contentSettings({ targetDurationSec: 90, pacing: { stage_weights: [0, 0, 0, 0, 100] } }, 'script');
    assert.deepEqual(old.pacing.stage_weights, [0, 0, 0, 0, 100]);
    assert.match(contentSettingsNotice(old), /按零秒跳过/);
    assert.equal(contentSettingsProblem(old, 'script'), '', 'zero-second stages are skipped instead of blocking');
    assert.equal(contentSettingsProblem(contentSettings({ targetDurationSec: 90, pacing: { stage_weights: [4, 13, 31, 38, 14] } }, 'script'), 'script'), '');
    assert.deepEqual(pacingSeconds(90, [4, 13, 31, 38, 14]), [4, 12, 28, 34, 12]);
});
test('historical pacing preservation does not bypass validation of edited settings or new generation', () => {
    const old = contentSettings({ targetDurationSec: 90, pacing: { stage_weights: [0, 0, 0, 0, 100] } }, 'script');
    assert.equal(contentSettingsSaveProblem(old, 'script', old), '');
    assert.equal(contentSettingsSaveProblem({ ...old, count: 2 }, 'script', old), '');
    assert.equal(contentSettingsProblem(old, 'breakdown'), '');
    assert.equal(contentSettingsSaveProblem({ ...old, pacing: { stage_weights: [20, 20, 20, 20, 20] } }, 'script', old), '');
    assert.match(contentSettingsSaveProblem({ ...old, targetDurationSec: 7201 }, 'script', old), /1–7200/);
});
