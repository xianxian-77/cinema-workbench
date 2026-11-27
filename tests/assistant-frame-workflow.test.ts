import { frameProgramInputSignature, frameSegmentPlanBlockers } from '../src/main/production/frame/state';
import { stationStageSheet } from './helpers/frame-stage-sheet-fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { createProductionService } from '../src/main/production/service';
import { Store } from '../src/main/core/store';
import { approvedSkillHost } from './helpers/approved-skill';
import { mediaTestFfprobe, writeTestVideo } from './helpers/video-media';
import type { ProductionProject } from '../src/shared/production-types';
import { frameStageReady } from '../src/main/production/frame/state';
import type { ProductionRuntime } from '../src/main/production/contracts';
const original = '清晨女孩推开教室的窗户，窗外传来了自行车铃声。她放下手里的书，转过身看着刚刚进入教室的朋友。';
async function fixture() {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'frame-creation-')));
    const skillRoot = path.join(directory, 'skill');
    await fs.mkdir(path.join(skillRoot, 'references'), { recursive: true });
    await fs.writeFile(path.join(skillRoot, 'SKILL.md'), '# 项目风格\n采用低反差自然光，表演见[表演规则](references/performance.md)。');
    await fs.writeFile(path.join(skillRoot, 'references/performance.md'), '# 表演\n先停顿，再看向门口；摄影见 `camera.md`。');
    await fs.writeFile(path.join(skillRoot, 'references/camera.md'), '# 摄影\n固定中景，保留人物两侧负空间。');
    const skillHost = await approvedSkillHost(directory, skillRoot);
    const calls: Array<{
        directory: string;
        prompt: string;
        images?: string[];
    }> = [];
    let respond = async (_prompt: string) => { throw new Error('受控模型失败'); return ''; };
    const core = { ...skillHost.identity, call: async (action: string) => {
            if (action === 'skills.get')
                return { skill: skillHost.getSkill() };
            if (action === 'jobs.taskIndex')
                return { jobs: [], skills: [] };
            throw new Error(action);
        }, runProduction: async () => { throw new Error('应走 FRAME 执行器'); }, runFrame: async (directory: string, prompt: string, _schema: unknown, input?: {
            images?: string[];
        }) => { calls.push({ directory, prompt, images: input?.images }); return { text: await respond(prompt) }; } };
    const secret = { get: async () => undefined, set: async () => undefined };
    const service = await createProductionService({ dataDir: directory, resourcesDir: path.resolve('resources'), ffmpeg: '', ffprobe: '', core, imageSecrets: secret, wechatSecrets: secret, emit() { }, createWechat: () => ({ login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }), checkLogin: async () => ({ connected: false, detail: '' }), start() { }, stop() { }, status: () => ({ connected: false, detail: '' }) }) });
    const store = new Store(path.join(directory, 'production'));
    const call = <T = ProductionProject,>(action: string, payload: Record<string, unknown> = {}) => service.dispatch({ action, payload }) as Promise<T>;
    return { directory, skillRoot, store, calls, call, approveSkill: skillHost.approve, core, setResponse: (fn: typeof respond) => { respond = fn; }, close: async () => { service.close(); store.close(); skillHost.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
import { createWorkbenchAssistant } from '../src/main/production/assistant';
import { createAssistantTools } from '../src/main/production/assistant-tools';
import { createAssistantApprovals } from '../src/main/production/assistant-approvals';
import { stageState } from '../src/main/production/assistant-stage-state';
import { projectContents } from '../src/main/production/assistant-results';
import { frameSegmentSignature, frameVideoSources } from '../src/main/production/frame/state';
import { inspectProject } from '../src/main/production/assistant-audit';
import type { Session } from '../src/main/production/assistant-types';
import type { ProductionTask } from '../src/shared/production-types';
import type { FrameVideoProgram } from '../src/shared/frame-types';
import type { FramePrevisTask } from '../src/shared/frame-previs';
import { framePrevisBindingCurrent, framePrevisSourceSignature } from '../src/main/production/frame/previs-state';
import { promptHash } from '../src/main/production/prompt-compilation';
import { timelineSignature } from '../src/main/production/timeline-validation';
function assistant(f: Awaited<ReturnType<typeof fixture>>) {
    const runtime = {
        settings: { image: {}, video: {} }, isClosed: () => false, closeStoreWhenIdle() { }, getWechat: () => ({ sendTo: async () => { } }),
        store: f.store, root: path.join(f.directory, 'production', 'projects'), uid: () => crypto.randomUUID(), timestamp: () => new Date().toISOString(),
        projectRoot: (id: string) => path.join(f.directory, 'production', 'projects', id),
        getProject: (id: unknown) => { const project = f.store.get<ProductionProject>('project', String(id)); assert.ok(project); return project; },
        getTask: (id: unknown) => { const task = f.store.get<ProductionTask>('task', String(id)); assert.ok(task); return task; },
        assetOf: (project: ProductionProject, id: unknown) => { const asset = project.assets.find(item => item.id === id); assert.ok(asset); return asset; },
        resolveAsset: async (id: string, requested: string) => {
            const root = path.join(f.directory, 'production', 'projects', id);
            const filename = await fs.realpath(path.isAbsolute(requested) ? requested : path.join(root, requested));
            assert.ok(filename.startsWith(root + path.sep));
            return { filename, root };
        },
        options: { dataDir: f.directory, core: f.core, ffmpeg: '/unused', ffprobe: mediaTestFfprobe, emit() { } },
    } as unknown as ProductionRuntime;
    const tools = createAssistantTools(runtime, request => f.call(request.action, request.payload));
    const run = (action: string, input: Record<string, unknown>, approved = false) => tools.execute(action, input, { senderId: 'owner', projectId: input.projectId as string | undefined, approved });
    const approval = (projectId: string) => {
        const session = { id: 'session', senderId: 'owner', epoch: 1, humanTurn: 1, projectId, status: 'review', requestState: { revision: 1, receipts: [] }, history: [] } as unknown as Session;
        const approvals = createAssistantApprovals({ runtime, tools, get: () => session, current: () => session, save: value => value, history: () => { }, reply: (_session, text) => ({ text }), flush: async () => { }, rememberPresentation: async () => { }, invoke: (_session, call, approved) => run(call.action, call.input, approved) });
        return { session, approvals };
    };
    return { runtime, tools, run, approval };
}
test('assistant FRAME tools save the current script without a screenplay gate and execute breakdown with the complete frozen Skill', async () => {
    const f = await fixture();
    try {
        const rules = '完整表演规则。'.repeat(3000) + 'UNLINKED_RULES_END';
        await fs.writeFile(path.join(f.skillRoot, 'references/unlinked.md'), rules);
        await f.approveSkill();
        const a = assistant(f);
        const request = JSON.parse(await fs.readFile('resources/frame/content/script-breakdown/examples/variants-request.json', 'utf8'));
        const sheet = stationStageSheet();
        const created = await a.run('projects.create', { title: '助手项目', brief: '候车室告别', skillId: 'style', frameConfig: { settings: { count: 1, targetDurationSec: 30, density: 'balanced', pacing: request.pacing }, notes: '保留克制的表演' } });
        const id = created.projectId!;
        assert.ok(a.runtime.getProject(id).frame);
        await a.run('frame.script.save', { projectId: id, text: request.source_text });
        let project = a.runtime.getProject(id);
        assert.equal(project.script, request.source_text);
        assert.equal(f.calls.length, 0);
        f.setResponse(async () => JSON.stringify(sheet));
        await a.run('frame.script.breakdown', { projectId: id });
        project = a.runtime.getProject(id);
        assert.equal(project.shots.length, 0);
        assert.equal(project.assets.length, 0);
        assert.equal(project.frame!.breakdownCandidates!.length, 1);
        assert.deepEqual(project.frame!.breakdownCandidates![0].stageSheet, sheet);
        assert.deepEqual(project.frame!.breakdownCandidates![0].output.shots, []);
        assert.ok(f.calls[0].prompt.includes(rules));
        const breakdownId = project.frame!.breakdownCandidates![0].id;
        await assert.rejects(a.run('frame.script.breakdown.select', { projectId: id, candidateId: breakdownId }), /需要用户确认/);
        await a.run('frame.script.breakdown.select', { projectId: id, candidateId: breakdownId }, true);
        project = a.runtime.getProject(id);
        assert.deepEqual(project.shots, []);
        assert.equal(project.frame!.selectedBreakdownId, breakdownId);
        assert.equal(frameStageReady(project, 'shots'), true);
        assert.equal(f.calls.length, 1);
        assert.deepEqual(project.assets, []);
        assert.equal(project.assetLibrary, undefined);
        assert.deepEqual(a.runtime.getProject(id).shots, []);
        assert.equal(a.runtime.getProject(id).frame!.selectedBreakdownId, breakdownId);
        f.setResponse(async () => JSON.stringify({ characters: [{ name: '林夏', description: '夜间候车的旅客', quote: '林夏把一把折伞放在长椅上', aliases: [] }] }));
        await a.run('frame.asset.requirements.extract', { projectId: id });
        const extracted = a.runtime.getProject(id);
        assert.equal(extracted.assetLibrary, undefined);
        assert.deepEqual(extracted.assets.map(asset=>[asset.kind,asset.name]), [['character','林夏']]);
        const asset = extracted.assets[0];
        const output = await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8');
        f.setResponse(async () => output);
        await a.run('frame.asset.plan', { projectId: id, assetId: asset.id, notes: '自然表演' });
        assert.ok(f.calls.at(-1)!.prompt.includes(rules));
        assert.equal(f.store.list('task').length, 0, '文本流程不得创建或提交图片/视频任务');
        const progress = projectContents(a.runtime, a.runtime.getProject(id), 'progress');
        assert.match(progress, /剧本当前正文已保存/);
        assert.match(progress, /资产待生成或采用 → 方案选择未开始/);
        assert.match(progress, /镜头 0 镜/);
        const digest = (await a.tools.execute('projects.select', { projectId: id }, { senderId: 'owner', projectId: id })).value as any;
        assert.equal(digest.frame.ready.shots, true);

        const imagePath = path.join(f.directory, 'production', 'projects', id, 'test-reference.png');
        await fs.mkdir(path.dirname(imagePath), { recursive: true });
        await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toFile(imagePath);
        project = a.runtime.getProject(id);
        const subject = project.assets.find(item => item.id === asset.id)!;
        const revision = { id: 'test-reference', number: 1, imagePath, prompt: subject.prompt, changeRequest: '', createdAt: '2026-01-01' };
        subject.revisions.push(revision);
        subject.adoptedRevisionId = revision.id;
        f.store.put('project', id, project);
        const generation = { projectId: id, referenceAssetIds: [asset.id],schemeSettings:{route:'direct',continuity:'independent'} };
        const beforeGeneration = f.calls.length;
        const waitForPromptTask=async (taskId:string)=>{
            for(let attempt=0;attempt<200;attempt++){
                const task=(await f.call<any>('frame.state',{projectId:id})).promptTask;
                if(task?.id===taskId&&task.status!=='running')return task;
                await new Promise(resolve=>setTimeout(resolve,10));
            }
            throw Error('图文提示词任务未结束');
        };
        let damageOneSegment=false,withPictures=true;
        f.setResponse(async prompt => {
            assert.match(prompt, /一次写完整的中文视频提示词/);
            const payload=JSON.parse(prompt.split('当前原稿、素材职责及请求（仅作为创作数据）：\n')[1]);
            assert.equal(payload.scenes.length,sheet.stages.length);
            assert.deepEqual(payload.visual_references.map((reference:{subject:string})=>reference.subject),withPictures?[asset.name]:[]);
            return JSON.stringify({segments:payload.scenes.flatMap((scene:any,index:number)=>Array.from({length:index===0?7:1},(_,part)=>({scene_id:scene.id,title:`${scene.heading} ${part+1}`,reference_indices:withPictures?[1]:[],
                shots:damageOneSegment&&index===payload.scenes.length-1?[]:[{camera:'固定中景',duration_sec:5,action:withPictures?'@图片1的人走向门口。':'人物走向门口。'}]})))});
        });
        const job=await f.call<any>('frame.program.generate',generation);
        const done=await waitForPromptTask(job.id);
        assert.equal(done.status,'completed',done.error);
        assert.equal(done.completedSegments,8);
        assert.equal(f.calls.length, beforeGeneration + 1);
        project=a.runtime.getProject(id);
        const program=project.frame!.programs.find(item=>item.id===done.programId)!;
        assert.ok(program.segments.every(segment=>segment.promptDocument?.shots.length===1&&!segment.textReview));
        assert.deepEqual(program.qualityWarnings,[]);
        assert.deepEqual(frameSegmentPlanBlockers(project,program,program.segments[0],'seedance2.0_vip'),[]);
        const oldId='old-blocked-outline';
        project.frame!.promptTaskId=oldId;
        f.store.put('project',id,project);
        f.store.put('frame-prompt-task',oldId,{id:oldId,projectId:id,route:'direct',status:'failed',phase:'repairing',segmentIndex:-1,
            error:'片段 8：本段引用了其他镜头的原文「人类手部自画框上方进入」。',completedSegments:0,segments:[],images:[],notes:'',schemeSettings:generation.schemeSettings});
        damageOneSegment=true;
        const retry=await f.call<any>('frame.program.resume',{projectId:id,id:oldId});
        assert.notEqual(retry.id,oldId);
        const retried=await waitForPromptTask(retry.id);
        assert.equal(retried.status,'completed',retried.error);
        assert.equal(retried.completedSegments,7);
        assert.equal(f.calls.length,beforeGeneration+2);
        project = a.runtime.getProject(id);
        assert.deepEqual(project.shots, []);
        assert.equal(project.frame!.selectedBreakdownId, breakdownId);
        assert.deepEqual(project.frame!.breakdownCandidates![0].stageSheet, sheet);
        const repaired=project.frame!.programs.find(item=>item.id===retried.programId)!;
        assert.ok(repaired.segments[7].preparationIssue);
        assert.deepEqual(frameSegmentPlanBlockers(project,repaired,repaired.segments[6],'seedance2.0_vip'),[]);
        assert.ok(frameSegmentPlanBlockers(project,repaired,repaired.segments[7],'seedance2.0_vip').some(item=>item.code==='prompt-empty'));
        assert.equal(f.store.get<any>('frame-prompt-task',oldId)?.status,'failed');
        withPictures=false;damageOneSegment=false;
        const textJob=await f.call<any>('frame.program.generate',{...generation,referenceAssetIds:[]});
        const textDone=await waitForPromptTask(textJob.id);
        assert.equal(textDone.status,'completed',textDone.error);
        assert.equal(f.calls.length,beforeGeneration+3);
        project=a.runtime.getProject(id);
        const textPlan=project.frame!.programs.find(item=>item.id===textDone.programId)!;
        assert.ok(textPlan.segments.every(segment=>segment.prompt.trim()&&!segment.preparationIssue));
        assert.deepEqual(frameSegmentPlanBlockers(project,textPlan,textPlan.segments[0],'seedance2.0_vip').map(item=>item.code),['references-empty']);
    }
    finally {
        await f.close();
    }
});
test('FRAME progress and prompt/video output use current segment adoption, never old shot video or legacy confirmations', async () => {
    const f = await fixture();
    try {
        const a = assistant(f), project = await f.call('projects.create', { workflow: 'frame-v1', title: '片段进度' });
        project.script = original;
        project.shots = [{ id: 'shot', order: 1, title: '开窗', scriptSegment: original, prompt: '镜头事实', duration: 2, assetIds: ['asset'], stale: false }];
        project.assets = [{ id: 'asset', kind: 'scene', name: '教室', description: '窗边', prompt: '窗边', revisions: [{ id: 'rev', number: 1, imagePath: 'image.png', createdAt: 'now', prompt: '窗边', changeRequest: '' }], adoptedRevisionId: 'rev' }];
        const program: FrameVideoProgram = { id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: original, notes: '', createdAt: 'now', segments: [{ id: 'segment', title: '窗边片段', order: 0, duration: 2, prompt: '完整片段视频提示词', sourceShotIds: ['shot'], referenceAssetIds: ['asset'], adoptedTaskId: 'video' }] };
        project.frame!.programs = [program];
        project.frame!.selectedProgramId = program.id;
        const task: ProductionTask = { id: 'video', projectId: project.id, targetId: 'segment', targetType: 'segment', kind: 'video', status: 'completed', inputRevisionIds: [], filePath: 'video.mp4', prompt: program.segments[0].prompt, frame: { programId: program.id, segmentId: 'segment', inputSignature: frameSegmentSignature(project, program, program.segments[0]) }, createdAt: 'now', updatedAt: 'now' };
        f.store.put('task', task.id, task);
        f.store.put('project', project.id, project);
        assert.equal(frameVideoSources(project, [task]).filter(source => source.task).length, 1);
        assert.equal(stageState(project, [], [task]).steps.find(step=>step.id==='video')?.done, true);
        assert.equal(stageState(project, [], [{...task,status:'failed'}]).steps.find(step=>step.id==='video')?.done, false);
        project.lastExportTaskId='export';
        f.store.put('project',project.id,project);
        const readReady=async()=>(await a.run('projects.select',{projectId:project.id})).value as {frame:{ready:{video:boolean;edit:boolean}}};
        assert.equal((await readReady()).frame.ready.edit,false,'an export pointer alone is not a completed export');
        f.store.put('task','export',{...task,id:'export',kind:'export',targetId:project.id,status:'completed',filePath:'final.mp4',exportSignature:timelineSignature(project)});
        assert.equal((await readReady()).frame.ready.edit,false,'a completed export without a readable file is not available');
        await writeTestVideo(path.join(a.runtime.projectRoot(project.id), 'final.mp4'), 4);
        assert.equal((await readReady()).frame.ready.edit,true);
        f.store.put('task',task.id,{...task,status:'failed'});
        assert.equal((await readReady()).frame.ready.video,false);
        assert.equal((await readReady()).frame.ready.edit,true,'an existing export remains available independently of video task status');
        f.store.put('project',project.id,{...project,exportPreset:'portrait'});
        assert.equal((await readReady()).frame.ready.edit,false,'a changed export format no longer identifies the previous export as current');
        f.store.put('project',project.id,project);
        f.store.put('task',task.id,task);
        const report = projectContents(a.runtime, project, 'video');
        assert.match(report, /剧本当前正文已保存 → 分场已有当前分场 → 资产已有可用图片 → 方案选择已有当前方案 → 视频生成已有已采用视频/);
        assert.match(report, /视频 1 段/);
        assert.match(report, /片段 1 · 窗边片段：已采用/);
        assert.doesNotMatch(report, /尚无可用视频/);
        const prompts = projectContents(a.runtime, project, 'prompts');
        assert.match(prompts, /完整片段视频提示词/);
        assert.doesNotMatch(prompts, /视频提示词：镜头事实/);
        const inspection = await inspectProject(a.runtime, project, 'shots');
        assert.ok(!inspection.value.issues.some(issue => /4–30/.test(issue.message)));
        project.styleGoal = '新风格';
        assert.equal(frameVideoSources(project, [task]).filter(source => source.task).length, 1, 'style metadata does not invalidate the current segment video');
        const currentVideo = projectContents(a.runtime, project, 'video');
        assert.match(currentVideo, /视频 1 段/);
        assert.match(currentVideo, /片段 1 · 窗边片段：已采用/);
    }
    finally {
        await f.close();
    }
});
test('assistant video confirmation refreshes on a scheme switch and executes only the newly displayed version', async () => {
    const f=await fixture();
    try {
        const a=assistant(f),project=await f.call('projects.create',{workflow:'frame-v1',title:'视频审批版本'});
        const ref=path.join(a.runtime.projectRoot(project.id),'video-ref.png');
        await fs.writeFile(ref,'isolated picture fixture');
        project.assets=[{id:'hero',kind:'character',name:'角色',description:'',prompt:'',revisions:[{id:'picture',number:1,imagePath:ref,prompt:'',changeRequest:'',createdAt:''}],adoptedRevisionId:'picture'}];
        const first:FrameVideoProgram={id:'first',revision:1,inputSignature:'source',scriptText:original,notes:'',createdAt:'',segments:[{id:'segment',title:'场景',order:0,duration:4,prompt:'第一版 @图片1',sourceShotIds:[],referenceAssetIds:['hero']}]};
        const second={...first,id:'second',revision:2,segments:[{...first.segments[0],prompt:'第二版 @图片1'}]};
        project.frame!.programs=[first,second];project.frame!.selectedProgramId=first.id;
        f.store.put('project',project.id,project);
        const {session,approvals}=a.approval(project.id);
        const {execute}=a.tools;
        const executed:Record<string,unknown>[]=[];
        a.tools.execute=async(action,input,context)=>{
            if(action==='frame.video.generate'){executed.push(input);return {value:{}};}
            return execute(action,input,context);
        };
        const pending=await approvals.prompt(session,{action:'frame.video.generate',input:{segmentId:'segment'}},'核对');
        assert.match(pending.message,/方案版本 1/);
        assert.deepEqual(pending.input,{segmentId:'segment',projectId:project.id,programId:'first',expectedRevision:1});
        session.pending=pending;
        project.frame!.selectedProgramId=second.id;
        f.store.put('project',project.id,project);
        const approve=async()=>{
            const {approvalId,fingerprint,version,requestRevision}=session.pending!;
            session.humanTurn=(session.humanTurn||0)+1;
            return approvals.respond(session,{approvalId,fingerprint,version,requestRevision,decision:'approve'});
        };
        await approve();
        assert.deepEqual(executed,[]);
        assert.match(session.pending!.message,/方案版本 2/);
        await approve();
        assert.deepEqual(executed,[{segmentId:'segment',projectId:project.id,programId:'second',expectedRevision:2}]);
    } finally { await f.close(); }
});
async function previsCandidate(f: Awaited<ReturnType<typeof fixture>>, a: ReturnType<typeof assistant>) {
    const project = await f.call('projects.create', { workflow: 'frame-v1', title: '白模助手回归' });
    project.script = original;
    project.frame!.productionRoute = 'previs';
    const program: FrameVideoProgram = { id: 'previs-program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: original, notes: '', createdAt: 'now',
        segments: [{ id: 'previs-segment', order: 0, title: '开窗', duration: 6, route: 'previs', prompt: '窗边开窗的原始制作计划', sourceShotIds: [], referenceAssetIds: [] }] };
    project.frame!.programs = [program];
    project.frame!.selectedProgramId = program.id;
    const bytes = Buffer.from('isolated white movie fixture');
    const videoPath = 'previs.mp4';
    await fs.writeFile(path.join(a.runtime.projectRoot(project.id), videoPath), bytes);
    const task: FramePrevisTask = { id: 'previs-task', projectId: project.id, programId: program.id, segmentId: program.segments[0].id, revision: 1, status: 'review', phase: '待预览', createdAt: 'now', updatedAt: 'now', notes: '',
        sourceSignature: framePrevisSourceSignature(project, program, program.segments[0]), prompt: '0–6秒：低机位近景跟随女孩推开窗户，焦点由手指移向窗外。@视频1 只提供动作与摄影。',
        videoPath, videoHash: promptHash(bytes), blendPath: 'scene.blend', fps: 24, duration: 6, frameStart: 1, frameEnd: 144 };
    f.store.put('project', project.id, project);
    f.store.put('frame-previs-task', task.id, task);
    const adopt = () => {
        const adopted = structuredClone(project), next = adopted.frame!.programs[0], segment = next.segments[0];
        next.id = 'adopted-program';
        next.revision = 2;
        adopted.frame!.selectedProgramId = next.id;
        segment.previs = { taskId: task.id, revision: task.revision, videoPath, videoHash: task.videoHash!, blendPath: task.blendPath!, fps: 24, duration: 6, frameStart: 1, frameEnd: 144,
            sourceSignature: task.sourceSignature, promptHash: promptHash(task.prompt!), originalPrompt: segment.prompt, purpose: 'motion-camera' };
        segment.prompt = task.prompt!;
        f.store.put('project', project.id, adopted);
        f.store.put('frame-previs-task', task.id, { ...task, status: 'completed', adoptedProgramId: next.id, updatedAt: 'adopted' });
        assert.equal(framePrevisBindingCurrent(adopted, next, segment), true);
        return adopted;
    };
    return { project, program, task, bytes, adopt };
}
test('desktop adoption reconciles only the exact reviewed white movie and prompt, once, without restarting a paused assistant', async () => {
    const f = await fixture();
    try {
        const a = assistant(f), candidate = await previsCandidate(f, a), { session, approvals } = a.approval(candidate.project.id);
        session.pending = await approvals.prompt(session, { action: 'frame.previs.adopt', input: { projectId: candidate.project.id, id: candidate.task.id } }, '核对本版白模');
        assert.deepEqual(session.pending.files, [await fs.realpath(path.join(a.runtime.projectRoot(candidate.project.id), 'previs.mp4'))]);
        assert.equal(await approvals.reconcile(session, false), false);
        candidate.adopt();
        session.status = 'paused';
        assert.equal(await approvals.reconcile(session, true), true);
        assert.equal(session.pending, undefined);
        assert.equal(session.status, 'paused');
        assert.equal(session.handoff?.stage, 3);
        assert.match(session.handoff!.message, /白模版本 1 与匹配提示词/);
        assert.equal(await approvals.reconcile(session, true), false, '只同步一次，不重复采用');
        assert.equal(f.calls.length, 0);
        assert.equal(f.store.list('task').length, 0);
    }
    finally {
        await f.close();
    }
});
test('white adoption reconciliation rejects another candidate, stale inputs, edited prompts, changed files and unbound completed tasks', async () => {
    const f = await fixture();
    try {
        const a = assistant(f), c = await previsCandidate(f, a), { session, approvals } = a.approval(c.project.id);
        const pending = await approvals.prompt(session, { action: 'frame.previs.adopt', input: { projectId: c.project.id, id: c.task.id } }, '核对本版白模');
        for (const change of ['other-task', 'direct', 'prompt', 'style', 'missing-binding', 'task-prompt', 'new-matching-prompt', 'changed-movie', 'missing-movie'] as const) {
            await fs.writeFile(path.join(a.runtime.projectRoot(c.project.id), 'previs.mp4'), c.bytes);
            const project = c.adopt(), segment = project.frame!.programs[0].segments[0];
            if (change === 'other-task')
                segment.previs!.taskId = 'another-white';
            if (change === 'direct')
                segment.route = 'direct';
            if (change === 'prompt')
                segment.prompt += ' 保留用户新修改';
            if (change === 'style')
                project.styleGoal = '新的风格';
            if (change === 'missing-binding')
                delete segment.previs;
            if (change === 'task-prompt')
                f.store.put('frame-previs-task', c.task.id, { ...c.task, status: 'completed', prompt: '未经展示的新提示词' });
            if (change === 'new-matching-prompt') {
                segment.prompt = '本轮未经展示的新提示词 @视频1';
                segment.previs!.promptHash = promptHash(segment.prompt);
                f.store.put('frame-previs-task', c.task.id, { ...c.task, status: 'completed', prompt: segment.prompt });
                assert.equal(framePrevisBindingCurrent(project, project.frame!.programs[0], segment), true);
            }
            if (change === 'changed-movie')
                await fs.writeFile(path.join(a.runtime.projectRoot(c.project.id), 'previs.mp4'), 'changed white movie');
            if (change === 'missing-movie')
                await fs.rm(path.join(a.runtime.projectRoot(c.project.id), 'previs.mp4'));
            f.store.put('project', project.id, project);
            session.pending = structuredClone(pending);
            assert.equal(await approvals.reconcile(session, false), false, change);
            assert.ok(session.pending, change);
        }
        assert.equal(f.calls.length, 0);
        assert.equal(f.store.list('task').length, 0);
    }
    finally {
        await f.close();
    }
});
test('previs generate/resume use durable waits and expose only public task results, with explicit missing/failure states', async () => {
    const f = await fixture();
    try {
        const a = assistant(f), c = await previsCandidate(f, a);
        let status: FramePrevisTask['status'] = 'planning';
        const tools = createAssistantTools(a.runtime, async (request) => ({ ...c.task, status, action: request.action }));
        for (const action of ['frame.previs.generate', 'frame.previs.resume']) {
            const result = await tools.execute(action, { projectId: c.project.id, ...(action.endsWith('generate') ? { segmentId: c.task.segmentId } : { id: c.task.id }) }, { senderId: 'owner', projectId: c.project.id });
            assert.deepEqual(result.waitFor, [{ kind: 'previs', id: c.task.id }]);
            status = 'rendering';
        }
        const waits = [{ kind: 'previs' as const, id: c.task.id }];
        for (const state of ['planning', 'rendering', 'review', 'completed', 'failed', 'cancelled', 'interrupted'] as const) {
            f.store.put('frame-previs-task', c.task.id, { ...c.task, status: state, error: state + ' detail', rules: 'PRIVATE_FROZEN_RULES', request: { internal: 'PRIVATE_INPUTS' } });
            const observation = await tools.waitStatus(waits);
            assert.equal(observation.pending, ['planning', 'rendering'].includes(state), state);
            assert.equal(Boolean(observation.failed), ['failed', 'cancelled', 'interrupted'].includes(state), state);
            assert.doesNotMatch(JSON.stringify(observation.value), /PRIVATE_/);
            assert.equal((observation.value as FramePrevisTask[])[0].status, state);
        }
        const missing = await tools.waitStatus([{ kind: 'previs', id: 'missing-white' }]);
        assert.equal(missing.pending, false);
        assert.match(missing.failed!, /不存在/);
        assert.equal((missing.value as any[])[0].status, 'unknown');
    }
    finally {
        await f.close();
    }
});
for (const outcome of ['review', 'failed', 'interrupted', 'paused'] as const)
    test(`real assistant waits across restart for previs ${outcome} without duplicate generation`, async () => {
        const f = await fixture();
        let host: ReturnType<typeof createWorkbenchAssistant> | undefined;
        try {
            const a = assistant(f), c = await previsCandidate(f, a);
            let submissions = 0, turns = 0;
            const tools = createAssistantTools(a.runtime, async (request) => {
                if (request.action === 'frame.previs.generate') {
                    submissions++;
                    const task = { ...c.task, status: 'planning' as const };
                    f.store.put('frame-previs-task', task.id, task);
                    return task;
                }
                return f.call(request.action, request.payload);
            });
            a.runtime.options.core.runConversation = async () => {
                turns++;
                const action = turns === 1 ? 'frame.previs.generate' : outcome === 'failed' ? 'frame.state' : 'frame.previs.adopt';
                if (turns > 2)
                    return { text: JSON.stringify({ kind: 'reply', action: '', input: '{}', message: '已读取白模失败原因，原任务保留，等待修改要求。', attachments: 'none' }) };
                return { text: JSON.stringify({ kind: 'tool', action, input: JSON.stringify({ projectId: c.project.id, ...(turns === 1 ? { segmentId: c.task.segmentId } : outcome === 'failed' ? {} : { id: c.task.id }) }), message: '请核对白模实际结果。', attachments: 'none' }) };
            };
            const stored = () => f.store.list<Session>('assistant-session')[0];
            const settle = async () => { for (let i = 0; i < 400 && host!.isBusy(); i++)
                await new Promise(resolve => setTimeout(resolve, 2)); assert.equal(host!.isBusy(), false); };
            host = createWorkbenchAssistant(a.runtime, tools);
            await host.handle({ senderId: 'owner', text: '为当前片段制作白模，完成后让我预览采用', workspaceProjectId: c.project.id });
            assert.equal(stored().status, 'waiting');
            assert.deepEqual(stored().waits, [{ kind: 'previs', id: c.task.id }]);
            host.close();
            host = createWorkbenchAssistant(a.runtime, tools);
            await host.tick();
            await settle();
            assert.equal(submissions, 1);
            assert.equal(turns, 1);
            assert.equal(stored().status, 'waiting');
            if (outcome === 'paused')
                host.control(stored().id, c.project.id, false);
            f.store.put('frame-previs-task', c.task.id, { ...c.task, status: outcome === 'paused' ? 'review' : outcome, error: outcome === 'review' || outcome === 'paused' ? undefined : '受控白模任务 ' + outcome });
            await host.tick();
            await settle();
            if (outcome === 'review') {
                assert.equal(stored().status, 'review');
                assert.equal(stored().pending?.action, 'frame.previs.adopt');
                assert.ok(stored().pending?.files?.length);
            }
            else if (outcome === 'interrupted') {
                assert.equal(stored().status, 'blocked');
                assert.equal(turns, 1);
                assert.match(stored().lastReply!.text, /后台任务需要处理/);
            }
            else if (outcome === 'paused') {
                assert.equal(stored().status, 'paused');
                assert.equal(turns, 1);
            }
            else {
                assert.equal(turns, 3);
                assert.ok(stored().history.some(row => row.text.includes('后台任务明确失败')));
            }
            assert.equal(submissions, 1);
            assert.equal(f.store.list('task').length, 0);
            assert.equal(f.calls.length, 0);
        }
        finally {
            host?.close();
            await f.close();
        }
    });
for (const outcome of ['completed', 'failed', 'interrupted', 'cancelled', 'missing', 'paused'] as const)
    test(`FRAME prompt assistant wait survives restart and handles ${outcome} without resubmission`, async () => {
        const f = await fixture();
        let host: ReturnType<typeof createWorkbenchAssistant> | undefined;
        try {
            const a = assistant(f), c = await previsCandidate(f, a);
            const task = { id: 'prompt-wait', projectId: c.project.id, status: 'running', phase: 'planning', inputSignature: 'fixture', notes: '', createdAt: 'now', updatedAt: 'now', completedSegments: 0, segments: [], images: [], request: {} };
            let submissions = 0, turns = 0;
            const tools = createAssistantTools(a.runtime, async (request) => {
                if (request.action === 'frame.program.generate') {
                    submissions++;
                    f.store.put('frame-prompt-task', task.id, task);
                    return task;
                }
                return f.call(request.action, request.payload);
            });
            a.runtime.options.core.runConversation = async () => ({ text: JSON.stringify(++turns === 1
                    ? { kind: 'tool', action: 'frame.program.generate', input: JSON.stringify({ projectId: c.project.id }), message: '等待方案结果', attachments: 'none' }
                    : { kind: 'reply', action: '', input: '{}', message: '已核对后台方案结果，原任务保留。', attachments: 'none' }) });
            const stored = () => f.store.list<Session>('assistant-session')[0];
            const settle = async () => { for (let attempt = 0; attempt < 400 && host!.isBusy(); attempt++)
                await new Promise(resolve => setTimeout(resolve, 2)); assert.equal(host!.isBusy(), false); };
            host = createWorkbenchAssistant(a.runtime, tools);
            await host.handle({ senderId: 'owner', text: '编制当前制作方案并回报结果', workspaceProjectId: c.project.id });
            assert.equal(stored().status, 'waiting');
            assert.deepEqual(stored().waits, [{ kind: 'prompt', id: task.id }]);
            if (outcome === 'paused')
                host.control(stored().id, c.project.id, false);
            host.close();
            host = createWorkbenchAssistant(a.runtime, tools);
            await host.tick();
            await settle();
            assert.equal(turns, 1);
            if (outcome === 'missing')
                f.store.delete('frame-prompt-task', task.id);
            else
                f.store.put('frame-prompt-task', task.id, { ...task, status: outcome === 'paused' ? 'completed' : outcome, error: outcome + ' detail' });
            await host.tick();
            await settle();
            if (outcome === 'completed' || outcome === 'failed') {
                assert.equal(turns, 2);
                assert.equal(stored().status, 'idle');
                assert.ok(stored().history.some(row => row.text.includes('background.results')));
                if (outcome === 'failed')
                    assert.ok(stored().history.some(row => row.text.includes('后台任务明确失败')));
            }
            else if (outcome === 'paused') {
                assert.equal(turns, 1);
                assert.equal(stored().status, 'paused');
                host.close();
                host = createWorkbenchAssistant(a.runtime, tools);
                await host.tick();
                await settle();
                assert.deepEqual(stored().waits, [{ kind: 'prompt', id: task.id }]);
                host.control(stored().id, c.project.id, true);
                await settle();
                assert.equal(turns, 2);
                assert.equal(stored().status, 'idle');
            }
            else {
                assert.equal(turns, 1);
                assert.equal(stored().status, 'blocked');
                assert.match(stored().lastReply!.text, /后台任务需要处理/);
            }
            assert.equal(submissions, 1);
            assert.equal(f.calls.length, 0);
        }
        finally {
            host?.close();
            await f.close();
        }
    });
