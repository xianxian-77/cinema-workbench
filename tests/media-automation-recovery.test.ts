import { frameProgramInputSignature } from '../src/main/production/frame/state';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { Store } from '../src/main/core/store';
import { createProductionService, type ProductionOptions } from '../src/main/production/service';
import { SubmissionRejectedError } from '../src/main/production/adapters';
import type { ImageGenerationInput, ProductionProject, ProductionTask, VideoSubmissionInput } from '../src/shared/production-types';
type Request = {
    prompt: string;
    images: string[];
    output: string;
};
async function eventually<T>(read: () => T, ready: (value: T) => boolean): Promise<T> {
    for (let attempt = 0; attempt < 500; attempt++) {
        const value = read();
        if (ready(value))
            return value;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('媒体任务未到达预期状态');
}
async function fixture(t: {
    after: (fn: () => Promise<void>) => void;
}) {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'media-project-skill-')));
    const requests: Request[] = [], images: ImageGenerationInput[] = [], videos: VideoSubmissionInput[] = [];
    let compile: ((request: Request) => Promise<string>) | undefined;
    let failImage = false;
    let secret: string | undefined;
    const secrets = { get: async () => secret, set: async (value: string) => { secret = value; } };
    const options: ProductionOptions = {
        dataDir: directory, resourcesDir: path.resolve('resources'), ffmpeg: '/unused', ffprobe: '/unused', imageSecrets: secrets, wechatSecrets: secrets, emit() { },
        core: {
            call: async () => { throw new Error('unexpected core call'); },
            runProduction: async () => { throw new Error('媒体 Skill 应使用内置 Codex'); },
            runFrame: async (_dir, prompt, _schema, run) => {
                const request = { prompt, images: [...(run?.images || [])], output: `融合后的具体制作提示词_${requests.length + 1}：${run?.images?.length ? '@图片1 的' : ''}女孩侧逆光，动作前先停顿。` };
                requests.push(request);
                return { text: compile ? await compile(request) : JSON.stringify({ prompt: request.output }) };
            },
        },
        adapters: {
            imageGenerate: async (input) => {
                images.push(input);
                if (failImage)
                    throw new SubmissionRejectedError('fixture image rejected');
                const filename = path.join(input.outputDir, 'result.png');
                await sharp({ create: { width: 16, height: 16, channels: 3, background: '#abc' } }).png().toFile(filename);
                return filename;
            },
            videoSubmit: async (input) => { videos.push(input); return { status: 'pending', remoteId: `fixture-video-${videos.length}` }; },
            videoQuery: async (remoteId) => ({ status: 'pending', remoteId }), videoProbe: async () => ({ ready: true, detail: '' }),
            videoLogin: async () => ({ detail: '' }), videoLoginCheck: async () => ({ connected: true, detail: '' }),
        },
        createWechat: () => ({ login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }), checkLogin: async () => ({ connected: false, detail: '' }), start() { }, stop() { }, status: () => ({ connected: false, detail: '' }) }),
    };
    const service = await createProductionService(options), store = new Store(path.join(directory, 'production'));
    const call = <T = unknown>(action: string, payload?: Record<string, unknown>) => service.dispatch({ action, payload }) as Promise<T>;
    t.after(async () => { service.close(); await new Promise(resolve => setTimeout(resolve, 30)); store.close(); await fs.rm(directory, { recursive: true, force: true }); });
    await call('settings.save', { image: { provider: 'openai', baseUrl: 'https://fixture.test/v1', model: 'fixture-image', apiKey: 'fixture-key' }, video: { model: 'seedance2.5' } });
    const bind = async (projectId: string, marker: string) => {
        const project = store.get<ProductionProject>('project', projectId)!;
        const relative = `style-${marker}`, skillRoot = path.join(service.projectRoot(projectId), relative);
        await fs.mkdir(path.join(skillRoot, 'rules'), { recursive: true });
        await fs.writeFile(path.join(skillRoot, 'SKILL.md'), `# 项目规则 ${marker}\n${'完整规则正文。'.repeat(6000)}\n主文件末尾_${marker}`);
        await fs.writeFile(path.join(skillRoot, 'rules', 'unlinked.md'), `未链接的光影表演规则_${marker}：侧逆光，动作前先停顿。`);
        project.skillSnapshotPath = relative;
        project.skillHash = `hash-${marker}`;
        project.skillId = marker;
        project.skillVersion = '1';
        if (project.frame) { }
        store.put('project', project.id, project);
    };
    const create = async (marker: string, settings: {
        bound?: boolean;
        single?: boolean;
        atmosphere?: boolean;
        edited?: boolean;
        legacy?: boolean;
    } = {}) => {
        const project = await call<ProductionProject>('projects.create', { title: marker, workflow: 'frame-v1', aspectRatio: '9:16' });
        const reference = path.join(service.projectRoot(project.id), 'reference.png');
        const original = path.join(service.projectRoot(project.id), 'original.png');
        await sharp({ create: { width: 16, height: 16, channels: 3, background: '#def' } }).png().toFile(reference);
        await sharp({ create: { width: 16, height: 16, channels: 3, background: '#a34' } }).png().toFile(original);
        project.script = `原稿_${marker}：女孩在窗边转身。`;
        project.styleGoal = `风格摘要_${marker}`;
        project.assets = [
            { id: 'reference', kind: 'character', name: '女孩', description: '短发蓝衣', prompt: '角色参考', adoptedRevisionId: 'reference-v1', revisions: [{ id: 'reference-v1', number: 1, imagePath: reference, prompt: '角色参考', changeRequest: '', createdAt: '' }] },
            { id: 'target', kind: 'scene', name: '窗边', description: '有窗的房间', prompt: `原始制作提示词_${marker}`, revisions: settings.edited ? [{ id: 'original-v1', number: 1, imagePath: original, prompt: '原图', changeRequest: '', createdAt: '' }] : [],
                ...(settings.edited ? { adoptedRevisionId: 'original-v1' } : {}), ...(settings.single ? { frameLayout: 'single' as const } : {}),
                ...(settings.atmosphere ? { purpose: 'atmosphere' as const, sourceEpisodeId: project.id, frameLayout: 'single' as const } : {}) },
        ];
        project.shots = [{ id: 'shot', order: 0, title: '转身', scriptSegment: project.script, duration: 10, prompt: `视频基础提示词_${marker}：@图片1 的女孩转身。`, assetIds: ['reference'], stale: false }];
        project.frame!.assetReferences = { target: { assetIds: ['reference'], notes: `参考用途_${marker}：保持角色身份` } };
        if (settings.legacy) {
            delete project.frame;
        }
        store.put('project', project.id, project);
        if (settings.bound !== false)
            await bind(project.id, marker);
        return { id: project.id, marker, reference, original };
    };
    const frameVideo = (projectId: string) => {
        const project = store.get<ProductionProject>('project', projectId)!;
        const program = { id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: '', segments: [{ id: 'segment', title: '转身', order: 0, duration: 10, prompt: project.shots[0].prompt, sourceShotIds: ['shot'], referenceAssetIds: ['reference'] }] };
        project.frame!.programs = [program];
        project.frame!.selectedProgramId = program.id;
        store.put('project', project.id, project);
    };
    const settled = (id: string) => eventually(() => store.get<ProductionTask>('task', id)!, task => ['completed', 'pending', 'failed', 'cancelled', 'unknown'].includes(task.status));
    const ledger = (id: string) => store.get<{
        count: number;
    }>('submission-ledger', id)?.count || 0;
    return { directory, options, service, store, call, create, bind, frameVideo, settled, ledger, requests, images, videos, setCompile: (value: typeof compile) => { compile = value; }, setFailImage: (value: boolean) => { failImage = value; } };
}
import { createAssistantTools } from '../src/main/production/assistant-tools';
import type { ProductionRuntime } from '../src/main/production/contracts';
function draftTools(f: Awaited<ReturnType<typeof fixture>>) {
    const runtime = { store: f.store, options: f.options, projectRoot: f.service.projectRoot, resolveAsset: f.service.resolveAsset,
        getProject: (id: unknown) => f.store.get<ProductionProject>('project', String(id))!,
        assetOf: (p: ProductionProject, id: unknown) => p.assets.find(a => a.id === id)!, timestamp: () => new Date().toISOString(),
    } as unknown as ProductionRuntime;
    return createAssistantTools(runtime, f.service.dispatch);
}
async function draftImage(f: Awaited<ReturnType<typeof fixture>>, parent = false) {
    const p = await f.create('draft-style', { single: true, legacy: true });
    const project = f.store.get<ProductionProject>('project', p.id)!;
    project.automationPolicy = { mode: 'draft-auto', maxSubmissions: 500, maxRetries: 1 };
    if (parent)
        project.assets.find(a => a.id === 'target')!.parentAssetId = 'reference';
    f.store.put('project', project.id, project);
    const task = await f.call<ProductionTask>('assets.generate', { projectId: p.id, assetId: 'target' });
    const completed = await f.settled(task.id);
    assert.equal(completed.status, 'completed', completed.error);
    assert.equal(completed.skillApplication?.status, 'applied');
    const asset = f.store.get<ProductionProject>('project', p.id)!.assets.find(item => item.id === 'target')!, revision = asset.revisions.at(-1)!;
    assert.equal(completed.sourcePrompt, asset.prompt);
    assert.equal(revision.prompt, completed.prompt);
    assert.equal(revision.prompt.includes(asset.prompt), false);
    return { p, asset, revision, completed };
}
async function inspectDraft(f: Awaited<ReturnType<typeof fixture>>, source: Awaited<ReturnType<typeof draftImage>>) {
    const audit = await draftTools(f).execute('products.inspect', { projectId: source.p.id, scope: 'assets', targetId: source.asset.id, revisionId: source.revision.id, expectedOutput: true }, { senderId: 'fixture' });
    assert.equal(audit.images?.length, 1);
    assert.ok(!(audit.value as any).issues.some((issue: any) => issue.severity === 'error'));
}
const checkpoint = (f: Awaited<ReturnType<typeof fixture>>, source: Awaited<ReturnType<typeof draftImage>>) => f.call<ProductionProject>('automation.checkpoint', { projectId: source.p.id, stage: 'assets', targetId: source.asset.id, revisionId: source.revision.id, assessment: '已检查实际生成图片，人物形象完整且符合当前规则。' });
test('Skill改写后的真实图片通过检查点，来源提示词无需出现在最终提示词中', async (t) => {
    const f = await fixture(t), source = await draftImage(f);
    await inspectDraft(f, source);
    const saved = await checkpoint(f, source);
    assert.equal(saved.assets.find(a => a.id === 'target')!.draftRevisionId, source.revision.id);
    assert.ok(saved.draftCheckpoints?.assets);
    assert.equal(f.ledger(source.p.id), 1);
});
for (const changed of ['prompt', 'style', 'skill', 'rules', 'reference', 'actual-prompt', 'missing-task'] as const)
    test(`草稿资产检查点拒绝已经变化的${changed}来源，实际图片检查通过也不能放行`, async (t) => {
        const f = await fixture(t), source = await draftImage(f, changed === 'reference');
        if (changed === 'skill')
            await f.bind(source.p.id, 'new-style');
        else if (changed === 'rules')
            await fs.appendFile(path.join(f.service.projectRoot(source.p.id), 'style-draft-style', 'SKILL.md'), '\n新风格规则已修改');
        else if (changed === 'missing-task')
            f.store.delete('task', source.completed.id);
        else {
            const project = f.store.get<ProductionProject>('project', source.p.id)!, asset = project.assets.find(a => a.id === 'target')!;
            if (changed === 'prompt')
                asset.prompt += '新的身份与材料要求';
            if (changed === 'style')
                project.styleGoal += '全新的摄影风格';
            if (changed === 'actual-prompt')
                asset.revisions[0].prompt += '被改写的历史实际提示词';
            if (changed === 'reference') {
                const parent = project.assets.find(a => a.id === 'reference')!;
                parent.revisions.push({ ...parent.revisions[0], id: 'new-parent', imagePath: source.p.original });
                parent.adoptedRevisionId = 'new-parent';
            }
            f.store.put('project', project.id, project);
        }
        await inspectDraft(f, source);
        await assert.rejects(checkpoint(f, source), /已变化|缺少当前生成来源/);
        assert.equal(f.store.get<ProductionProject>('project', source.p.id)!.assets.find(a => a.id === 'target')!.draftRevisionId, undefined);
        assert.equal(f.ledger(source.p.id), 1);
    });
for (const response of ['completed', 'pending'] as const)
    test(`图片提交在关停后返回${response}仍持久保留证据，重启不重发`, async (t) => {
        const f = await fixture(t), p = await f.create('shutdown', { single: true, bound: false });
        let release!: () => void, started!: () => void, calls = 0;
        const gate = new Promise<void>(resolve => { release = resolve; }), entered = new Promise<void>(resolve => { started = resolve; });
        let resultPath = '';
        f.options.adapters!.imageSubmit = async (input) => { calls++; started(); await gate; if (response === 'completed') {
            resultPath = path.join(input.outputDir, 'accepted.png');
            await sharp({ create: { width: 16, height: 16, channels: 3, background: '#a34' } }).png().toFile(resultPath);
        } return { status: response, remoteId: 'real-accepted-remote', filePath: resultPath || undefined }; };
        const task = await f.call<ProductionTask>('assets.generate', { projectId: p.id, assetId: 'target' });
        await entered;
        f.service.close();
        release();
        const settled = await eventually(() => f.store.get<ProductionTask>('task', task.id)!, task => task.status === response);
        assert.equal(settled.remoteId, 'real-accepted-remote');
        assert.equal(settled.submissionState, 'submitted');
        await new Promise(resolve => setTimeout(resolve, 10));
        const reboot = await createProductionService(f.options);
        t.after(async () => { reboot.close(); });
        const recovered = f.store.get<ProductionTask>('task', task.id)!;
        assert.equal(recovered.status, response);
        assert.equal(recovered.remoteId, 'real-accepted-remote');
        const revisions = f.store.get<ProductionProject>('project', p.id)!.assets.find(a => a.id === 'target')!.revisions;
        if (response === 'completed') {
            assert.equal(recovered.filePath, resultPath);
            assert.equal(revisions.length, 1);
            assert.equal(revisions[0].imagePath, resultPath);
            assert.equal(revisions[0].prompt, recovered.prompt);
        }
        else
            assert.equal(revisions.length, 0);
        assert.equal(calls, 1);
        assert.equal(f.ledger(p.id), 1);
    });
test('取消提交中图片后关停，晚到成功仅保留原结果，不恢复取消任务或追加资产', async (t) => {
    const f = await fixture(t), p = await f.create('cancel-close', { single: true, bound: false });
    let release!: () => void, started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), entered = new Promise<void>(resolve => { started = resolve; });
    f.options.adapters!.imageSubmit = async (input) => { started(); await gate; const filePath = path.join(input.outputDir, 'accepted.png'); await sharp({ create: { width: 16, height: 16, channels: 3, background: '#a34' } }).png().toFile(filePath); return { status: 'completed', remoteId: 'cancelled-remote', filePath }; };
    const task = await f.call<ProductionTask>('assets.generate', { projectId: p.id, assetId: 'target' });
    await entered;
    await f.call('tasks.cancel', { id: task.id });
    f.service.close();
    release();
    const completed = await eventually(() => f.store.get<ProductionTask>('task', task.id)!, task => task.remoteResolution === 'completed');
    assert.equal(completed.status, 'cancelled');
    assert.equal(completed.remoteId, 'cancelled-remote');
    assert.ok(completed.filePath);
    await new Promise(resolve => setTimeout(resolve, 10));
    const reboot = await createProductionService(f.options);
    t.after(async () => { reboot.close(); });
    assert.equal(f.store.get<ProductionTask>('task', task.id)!.status, 'cancelled');
    assert.equal(f.store.get<ProductionProject>('project', p.id)!.assets.find(a => a.id === 'target')!.revisions.length, 0);
    assert.equal(f.ledger(p.id), 1);
});
for (const changed of ['skill', 'prompt'] as const)
    test(`最终Skill来源读取期间修改${changed}不会被旧检查点覆盖`, async (t) => {
        const f = await fixture(t), source = await draftImage(f);
        await inspectDraft(f, source);
        const read = fs.readdir;
        let release!: () => void, entered!: () => void, count = 0, finished = false;
        const gate = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { entered = resolve; });
        const target = path.join(f.service.projectRoot(source.p.id), 'style-draft-style');
        fs.readdir = (async (...args: Parameters<typeof fs.readdir>) => { const entries = await read(...args); if (String(args[0]) === target && ++count === 2) {
            entered();
            await gate;
        } return entries; }) as typeof fs.readdir;
        t.after(() => { fs.readdir = read; release(); });
        const pending = checkpoint(f, source);
        void pending.then(() => { finished = true; }, () => { finished = true; });
        assert.equal(await Promise.race([ready.then(() => true), pending.then(() => false, () => false)]), true, '最终来源检查必须正在枚举当前 Skill 快照，不能在并发修改前已完成');
        assert.equal(count, 2, '首次与最终来源检查分别枚举当前快照');
        assert.equal(finished, false);
        const result = assert.rejects(pending, /检查期间资产版本或策略已变化/);
        if (changed === 'skill')
            await f.bind(source.p.id, 'new-during-read');
        else {
            const project = f.store.get<ProductionProject>('project', source.p.id)!;
            project.assets.find(a => a.id === 'target')!.prompt = '用户并发修改后的新要求';
            f.store.put('project', project.id, project);
        }
        assert.equal(finished, false, '并发修改必须发生在最终来源读取完成之前');
        release();
        await result;
        const saved = f.store.get<ProductionProject>('project', source.p.id)!;
        if (changed === 'skill')
            assert.equal(saved.skillId, 'new-during-read');
        else
            assert.equal(saved.assets.find(a => a.id === 'target')!.prompt, '用户并发修改后的新要求');
        assert.equal(saved.assets.find(a => a.id === 'target')!.draftRevisionId, undefined);
    });
