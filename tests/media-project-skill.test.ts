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
}, resourcesDir = path.resolve('resources')) {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'media-project-skill-')));
    const requests: Request[] = [], images: ImageGenerationInput[] = [], videos: VideoSubmissionInput[] = [];
    let compile: ((request: Request) => Promise<string>) | undefined;
    let failImage = false;
    let secret: string | undefined;
    const secrets = { get: async () => secret, set: async (value: string) => { secret = value; } };
    const options: ProductionOptions = {
        dataDir: directory, resourcesDir, ffmpeg: '/unused', ffprobe: '/unused', imageSecrets: secrets, wechatSecrets: secrets, emit() { },
        core: {
            call: async () => { throw new Error('unexpected core call'); },
            runProduction: async () => { throw new Error('媒体 Skill 应使用内置 Codex'); },
            runFrame: async (_dir, prompt, _schema, run) => {
                const request = { prompt, images: [...(run?.images || [])], output: `融合后的具体制作提示词_${requests.length + 1}：@图片1 的女孩侧逆光，动作前先停顿。${(run?.images?.length || 0) > 1 ? ' @图片2 是本段九宫格。' : ''}` };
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
        store.put('project', project.id, project);
    };
    const create = async (marker: string, settings: {
        bound?: boolean;
        single?: boolean;
        atmosphere?: boolean;
        edited?: boolean;
        legacy?: boolean;
        referenceCount?: number;
    } = {}) => {
        const project = await call<ProductionProject>('projects.create', { title: marker, workflow: 'frame-v1', aspectRatio: '9:16' });
        project.projectFramework = { methodVersion: 1, version: 1, compiledAt: '', facts: [], openQuestions: [], workingAssumptions: [{ topic: '物理尺度与比例', value: '按项目尺寸表制作', basis: '项目设定', constraint: '所有画面保持同一比例' }], scaleAnchors: [
                { name: `角色_${marker}`, quantity: 1, lengthCm: 120, widthCm: 45, heightCm: 168, source: 'derived' },
                { name: `房间_${marker}`, quantity: 1, lengthCm: 600, widthCm: 400, heightCm: 280, source: 'derived' },
            ] };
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
        for (let index = 1; index < (settings.referenceCount || 1); index++) {
            const id = `reference-${index + 1}`, filename = path.join(service.projectRoot(project.id), `${id}.png`);
            await fs.copyFile(reference, filename);
            project.assets.push({ id, kind: 'prop', name: `参考物件${index + 1}`, description: '本画面的真实道具', prompt: '道具参考', adoptedRevisionId: `${id}-v1`, revisions: [{ id: `${id}-v1`, number: 1, imagePath: filename, prompt: '道具参考', changeRequest: '', createdAt: '' }] });
            project.frame!.assetReferences.target.assetIds.push(id);
        }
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
    const prepareVideo = async (projectId: string) => {
        return call<ProductionTask>('frame.video.generate', { projectId, segmentId: 'segment' });
    };
    return { store, call, create, bind, frameVideo, prepareVideo, settled, ledger, requests, images, videos, setCompile: (value: typeof compile) => { compile = value; }, setFailImage: (value: boolean) => { failImage = value; } };
}
test('裁图改版按原图、外部图片、固定资产版本顺序发送，原输入重试沿用同一批字节', async t => {
    const f = await fixture(t);
    const created = await f.create('裁图编辑', {atmosphere:true, edited:true, bound:false});
    const project = f.store.get<ProductionProject>('project',created.id)!;
    const crop = project.assets.find(asset => asset.id === 'target')!;
    const reference = project.assets.find(asset => asset.id === 'reference')!;
    crop.atmospherePanel = {assetId:'sheet',revisionId:'sheet-v1',rect:{left:0,top:0,width:16,height:16}};
    delete project.frame!.assetReferences!.target;
    const newer = path.join(path.dirname(created.reference),'reference-v2.png');
    await sharp({create:{width:16,height:16,channels:3,background:'#812'}}).png().toFile(newer);
    reference.revisions.push({...reference.revisions[0],id:'reference-v2',number:2,imagePath:newer});
    reference.adoptedRevisionId='reference-v2';
    f.store.put('project',project.id,project);
    const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dropped-crop-image-'));
    t.after(()=>fs.rm(dir,{recursive:true,force:true}));
    const dropped=path.join(dir,'照片.jpg');
    await sharp({create:{width:8,height:8,channels:3,background:'#987'}}).jpeg().toFile(dropped);
    const request={projectId:project.id,assetId:crop.id,revisionId:'original-v1',editSelectedRevision:true,useRevisionAsBase:true,changeRequest:'保留构图，把钥匙换成参考物件'};
    const external={path:dropped},historical={assetId:reference.id,revisionId:'reference-v1'};
    const invalid=path.join(dir,'伪装图片.png');await fs.writeFile(invalid,'not an image');
    for(const [editReferences,error] of [
        [[{path:invalid}],/PNG、JPEG 或 WebP/],
        [[{assetId:'other-project',revisionId:'reference-v1'}],/不属于/],
        [[{assetId:reference.id,revisionId:'missing'}],/所选版本不可用/],
        [[historical,historical],/重复/],
    ] as const) await assert.rejects(f.call('assets.generate',{...request,editReferences}),error);
    assert.equal(f.images.length,0);
    const expected=await Promise.all([created.original,dropped,created.reference].map(file=>fs.readFile(file)));
    f.setFailImage(true);
    const task=await f.call<ProductionTask>('assets.generate',{...request,editReferences:[external,historical]});
    const failed=await f.settled(task.id);
    assert.equal(failed.status,'failed',failed.error);
    assert.deepEqual(failed.inputRevisionIds,['original-v1','reference-v1']);
    assert.deepEqual(failed.inputAssetReferenceIds,['reference']);
    assert.ok(!failed.inputImagePaths?.includes(dropped));
    assert.deepEqual(await Promise.all(f.images[0].references.map(file=>fs.readFile(file))),expected);
    assert.ok(f.images[0].prompt.includes(request.changeRequest));
    await fs.unlink(dropped);
    await fs.copyFile(newer,created.reference);
    f.setFailImage(false);
    const retried=await f.call<ProductionTask>('tasks.retry',{id:task.id});
    const done=await f.settled(retried.id);
    assert.equal(done.status,'completed',done.error);
    assert.deepEqual(await Promise.all(f.images[1].references.map(file=>fs.readFile(file))),expected);
    const updated=f.store.get<ProductionProject>('project',project.id)!;
    assert.equal(updated.assets.find(asset=>asset.id===crop.id)?.revisions.at(-1)?.imagePath,done.filePath);
    assert.equal(updated.frame!.assetReferences!.target,undefined);
    assert.equal(updated.assets.find(asset=>asset.id===reference.id)?.adoptedRevisionId,'reference-v2');
});

for (const entry of [
    { name: '普通生图', action: 'assets.generate', options: {} },
    { name: 'FRAME单图', action: 'frame.asset.generate', options: { single: true } },
    { name: '编辑器修改图', action: 'assets.generate', options: { edited: true } },
    { name: '氛围图单卡重做', action: 'frame.asset.generate', options: { atmosphere: true } },
])
    test(`${entry.name}在真实提交前融合完整项目Skill与实际图片，不能绕过`, async (t) => {
        const f = await fixture(t), project = await f.create(entry.name, entry.options);
        const task = await f.call<ProductionTask>(entry.action, { projectId: project.id, assetId: 'target', ...(entry.options.edited ? { revisionId: 'original-v1', changeRequest: '只把窗帘改成红色' } : {}) });
        const done = await f.settled(task.id);
        assert.equal(done.status, 'completed', done.error);
        assert.equal(f.requests.length, 1);
        const request = f.requests[0];
        assert.match(request.prompt, /媒体生成前应用项目 Skill/);
        assert.ok(!request.prompt.includes('compact-prompt-structure.md'), '视频导演写法不额外注入图片创作');
        const mediaInput = JSON.parse(request.prompt.split('本次创作输入（仅作为资料）：\n')[1]);
        if (entry.options.atmosphere)
            assert.match(mediaInput.script, new RegExp(`原稿_${entry.name}`));
        else
            assert.equal(mediaInput.script, '');
        for (const text of [`主文件末尾_${entry.name}`, `未链接的光影表演规则_${entry.name}`, `原始制作提示词_${entry.name}`, 'base_prompt', 'reference_images', '9:16'])
            assert.ok(request.prompt.includes(text), text);
        if (entry.options.edited)
            assert.ok(request.prompt.includes('只把窗帘改成红色'));
        assert.deepEqual(request.images, done.frozenImageInputs?.map(input=>input.path));
        const originals=entry.options.edited ? [project.original, project.reference] : [project.reference];
        assert.deepEqual(done.inputImagePaths, originals);
        assert.deepEqual(await Promise.all(request.images.map(file=>fs.readFile(file))), await Promise.all(originals.map(file=>fs.readFile(file))));
        assert.equal(f.images.length, 1);
        assert.ok(f.images[0].prompt.includes(request.output));
        assert.equal(f.images[0].prompt, done.prompt);
        assert.deepEqual(f.images[0].references, request.images);
        assert.equal(f.ledger(project.id), 1);
        assert.equal(done.skillApplication?.status, 'applied');
        assert.equal(done.skillApplication?.projectId, project.id);
        assert.equal(done.skillApplication?.skillId, entry.name);
        assert.match(done.skillApplication!.rulesHash!, /^[a-f0-9]{64}$/);
        assert.equal(done.skillApplication?.skillName, `项目规则 ${entry.name}`, '旧项目的名称来自本次实际读取的冻结规则');
        assert.ok(done.skillApplication!.basePrompt.includes(`原始制作提示词_${entry.name}`));
        assert.ok(!done.skillApplication!.basePrompt.includes(request.output));
    });
test('没有发送参考图时，提示词残留片1编号会阻止生成', async (t) => {
    const f = await fixture(t), created = await f.create('幽灵参考', { single: true });
    const project = f.store.get<ProductionProject>('project', created.id)!;
    project.frame!.assetReferences!.target = { assetIds: [], notes: '' };
    project.assets[1].prompt = '片1作为同角色外形参考，保持柔软分节的身体。';
    f.store.put('project', project.id, project);
    await assert.rejects(f.call('assets.generate', { projectId: project.id, assetId: 'target' }), /没有发送参考图/);
    assert.equal(f.requests.length, 0);
    assert.equal(f.images.length, 0);
    assert.equal(f.ledger(project.id), 0);
});
test('资产参考固定在其他资产的指定版本，不随之后采用的新版本漂移', async (t) => {
    const f = await fixture(t), created = await f.create('固定参考', { single: true });
    const project = f.store.get<ProductionProject>('project', created.id)!, nextPath = path.join(path.dirname(created.reference), 'reference-v2.png');
    await sharp({ create: { width: 18, height: 18, channels: 3, background: '#fed' } }).png().toFile(nextPath);
    project.assets[0].revisions.push({ id: 'reference-v2', number: 2, imagePath: nextPath, prompt: '角色参考 v2', changeRequest: '', createdAt: '' });
    project.assets[0].adoptedRevisionId = 'reference-v2';
    project.frame!.assetReferences!.target = { assetIds: ['reference'], assetRevisionIds: { reference: 'reference-v1' }, notes: '固定第一版身份' };
    f.store.put('project', project.id, project);
    const first = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target' }), done = await f.settled(first.id);
    assert.equal(done.status, 'completed', done.error);
    assert.deepEqual(first.inputRevisionIds, ['reference-v1']);
    assert.deepEqual(first.inputAssetReferenceIds, ['reference']);
    assert.deepEqual(first.inputImagePaths, [created.reference]);
    const revision = f.store.get<ProductionProject>('project', project.id)!.assets[1].revisions.at(-1)!;
    assert.deepEqual(revision.sourceAssetReferenceIds, ['reference']);
    assert.ok(revision.sourceRevisionIds?.includes('reference-v1'));
});
test('single asset generation shares a project form reference across assets', async (t) => {
    const f = await fixture(t), project = await f.create('剧本上传参考', { single: true });
    const saved = f.store.get<ProductionProject>('project', project.id)!;
    const scenePath = path.join(path.dirname(project.reference), 'screenplay-scene.png');
    const formPath = path.join(path.dirname(project.reference), 'screenplay-form.png');
    await sharp({ create: { width: 18, height: 10, channels: 3, background: '#456' } }).png().toFile(scenePath);
    await sharp({ create: { width: 9, height: 18, channels: 3, background: '#654' } }).png().toFile(formPath);
    saved.frame!.creativeReferences = [
        { id: 'screenplay-scene', type: 'scene', name: '剧本场景图', note: '采用空间关系', imagePath: scenePath, scope: 'project' },
        { id: 'screenplay-form', type: 'form', name: '剧本形体图', note: '采用物体比例', imagePath: formPath, scope: 'project' },
    ];
    f.store.put('project', saved.id, saved);
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: saved.id, assetId: 'target' });
    const done = await f.settled(task.id);
    assert.equal(done.status, 'completed', done.error);
    assert.deepEqual(task.inputCreativeReferenceIds, ['screenplay-scene', 'screenplay-form']);
    assert.deepEqual(task.inputImagePaths, [scenePath, formPath, project.reference]);
    assert.deepEqual(f.images[0].references, task.frozenImageInputs?.map(input=>input.path));
    assert.deepEqual(f.store.get<ProductionProject>('project', saved.id)!.frame!.assetReferences!.target.creativeReferenceIds, ['screenplay-scene', 'screenplay-form']);
});
test('参考图变化后当前保存提示词可以直接生成，不要求先重写提示词', async (t) => {
    const f = await fixture(t), created = await f.create('旧参考提示词', { single: true });
    const project = f.store.get<ProductionProject>('project', created.id)!, nextPath = path.join(path.dirname(created.reference), 'reference-v2.png');
    await sharp({ create: { width: 19, height: 19, channels: 3, background: '#dfe' } }).png().toFile(nextPath);
    project.assets[0].revisions.push({ id: 'reference-v2', number: 2, imagePath: nextPath, prompt: '角色参考 v2', changeRequest: '', createdAt: '' });
    project.frame!.assetReferences!.target = { assetIds: ['reference'], assetRevisionIds: { reference: 'reference-v1' }, notes: '旧参考说明' };
    project.frame!.assetReferences!.target.assetRevisionIds!.reference = 'reference-v2';
    f.store.put('project', project.id, project);
    const task = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target' });
    assert.equal((await f.settled(task.id)).status, 'completed');
});
test('未绑定Skill的项目不增加文字模型请求，但角色资产只附加自己的项目尺寸', async (t) => {
    const f = await fixture(t), project = await f.create('无Skill', { bound: false, single: true });
    const saved = f.store.get<ProductionProject>('project', project.id)!;
    saved.assets[1].name = '房间_无Skill';
    f.store.put('project', project.id, saved);
    const created = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: 'target' });
    const done = await f.settled(created.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(f.requests.length, 0);
    assert.ok(f.images[0].prompt.startsWith(created.prompt));
    assert.equal(f.ledger(project.id), 1);
    assert.match(f.images[0].prompt, /当前资产物理尺度锁定/);
    assert.match(f.images[0].prompt, /房间_无Skill × 1：长度 600 cm/);
    assert.doesNotMatch(f.images[0].prompt, /角色_无Skill/);
    assert.equal(done.skillApplication?.status, 'unbound');
});
test('任务冻结实际应用的Skill名称，后续项目改名或切换风格不会重标历史', async (t) => {
    const f = await fixture(t), project = await f.create('已绑定名称', { single: true });
    const bound = f.store.get<ProductionProject>('project', project.id)!;
    bound.skillName = '暴躁厨房 · 项目风格';
    f.store.put('project', bound.id, bound);
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: 'target' });
    const done = await f.settled(task.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.skillApplication?.skillName, '暴躁厨房 · 项目风格');
    const changed = f.store.get<ProductionProject>('project', project.id)!;
    changed.title = '另一个片名';
    changed.skillName = '后来绑定的电影风格';
    f.store.put('project', changed.id, changed);
    assert.equal(f.store.get<ProductionTask>('task', task.id)?.skillApplication?.skillName, '暴躁厨房 · 项目风格');
});
test('任务中心重试重新读取当前Skill，但保留原基础提示词、修改要求和原图片', async (t) => {
    const f = await fixture(t), project = await f.create('旧规则', { edited: true });
    f.setFailImage(true);
    const created = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target', revisionId: 'original-v1', changeRequest: '只把窗帘改成红色' });
    const failed = await f.settled(created.id);
    assert.equal(failed.status, 'failed');
    assert.equal(f.images.length, 1);
    await f.bind(project.id, '新规则');
    const changed = f.store.get<ProductionProject>('project', project.id)!;
    changed.assets[1].prompt = '重试不能使用的后来新提示词';
    f.store.put('project', project.id, changed);
    f.setFailImage(false);
    const retry = await f.call<ProductionTask>('tasks.retry', { id: created.id }), done = await f.settled(retry.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(f.requests.length, 2);
    const request = f.requests[1];
    assert.ok(request.prompt.includes('主文件末尾_新规则'));
    assert.ok(!request.prompt.includes('主文件末尾_旧规则'));
    assert.ok(request.prompt.includes('原始制作提示词_旧规则'));
    assert.ok(request.prompt.includes('只把窗帘改成红色'));
    assert.ok(!request.prompt.includes('重试不能使用的后来新提示词'));
    assert.ok(!request.prompt.includes(f.requests[0].output));
    assert.deepEqual(request.images, failed.frozenImageInputs?.map(input=>input.path));
    assert.deepEqual(f.images[1].references, request.images);
    assert.ok(f.images[1].prompt.includes(request.output));
    assert.equal(done.retryOfTaskId, created.id);
    assert.equal(done.skillApplication?.skillId, '新规则');
    assert.equal(done.skillApplication?.basePrompt, failed.skillApplication?.basePrompt);
});
for (const legacy of [false, true])
    test(`${legacy ? '原版队列' : 'FRAME片段'}视频提交使用本项目Skill和实际上传图片`, async (t) => {
        const f = await fixture(t), project = await f.create(legacy ? '原版视频' : '分段视频', { legacy });
        if (!legacy)
            f.frameVideo(project.id);
        const task = legacy ? await f.call<ProductionTask>('videos.generate', { projectId: project.id, shotId: 'shot' }) : await f.prepareVideo(project.id);
        const done = await f.settled(task.id);
        assert.equal(done.status, 'pending', done.error);
        assert.equal(f.videos.length, 1);
        assert.deepEqual(f.videos[0].images, done.inputImagePaths);
        assert.deepEqual(await fs.readFile(done.inputImagePaths![0]), await fs.readFile(project.reference));
        if (legacy) {
            assert.equal(f.requests.length, 1);
            const request = f.requests[0];
            assert.ok(request.prompt.includes(`主文件末尾_${project.marker}`));
            assert.ok(request.prompt.includes(`视频基础提示词_${project.marker}`));
            assert.ok(request.prompt.includes('duration_sec'));
            assert.ok(request.prompt.includes('9:16'));
            const examples = await fs.readFile('resources/frame/vendor/seedance-25-director/references/compact-prompt-structure.md', 'utf8');
            assert.ok(request.prompt.includes(examples.trim()), '最终视频风格编写也接收同一套案例');
            assert.match(request.prompt, /保留 base_prompt 中已确定的引用编号及其用途、原对白和已确定的视频时间轴/);
            assert.deepEqual(request.images, done.inputImagePaths);
            assert.deepEqual(f.videos[0].images, request.images);
            assert.ok(f.videos[0].prompt.includes(request.output));
        } else {
            assert.equal(f.requests.length, 0, 'FRAME 直接使用已保存提示词，不再经过旧视频编译流程');
            assert.equal(f.videos[0].prompt, done.prompt);
        }
    });
test('不同项目并行提交时不会串用冻结Skill或参考图', async (t) => {
    const f = await fixture(t), a = await f.create('项目甲'), b = await f.create('项目乙');
    const tasks = await Promise.all([a, b].map(project => f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target' })));
    for (const task of tasks)
        assert.equal((await f.settled(task.id)).status, 'completed');
    assert.equal(f.requests.length, 2);
    for (const [project, other] of [[a, b], [b, a]]) {
        const task=tasks.find(item=>item.projectId===project.id)!;
        const frozen=task.frozenImageInputs![0].path;
        const request = f.requests.find(item => item.images.includes(frozen))!;
        assert.ok(request);
        assert.ok(request.prompt.includes(`主文件末尾_${project.marker}`));
        assert.ok(!request.prompt.includes(`主文件末尾_${other.marker}`));
        assert.deepEqual(request.images,[frozen]);
        assert.deepEqual(await fs.readFile(frozen),await fs.readFile(project.reference));
        const input = f.images.find(item => item.references.includes(frozen))!;
        assert.ok(input.prompt.includes(request.output));
    }
});
test('Skill编译失败不提交图片，也不预留生成额度', async (t) => {
        const f = await fixture(t), project = await f.create('图片失败', { single: true });
        f.setCompile(async () => { throw new Error('fixture Skill编译连接失败'); });
        const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: 'target' });
        const done = await f.settled(task.id);
        assert.equal(done.status, 'failed');
        assert.match(done.error!, /Skill编译连接失败/);
        assert.equal(done.submissionState, 'not-submitted');
        assert.equal(done.budgetReservation, undefined);
        assert.equal(f.images.length, 0);
        assert.equal(f.videos.length, 0);
        assert.equal(f.ledger(project.id), 0);
        f.setCompile(undefined);
        const retry = await f.call<ProductionTask>('tasks.retry', { id: task.id }), recovered = await f.settled(retry.id);
        assert.equal(recovered.status, 'completed', recovered.error);
        assert.equal(f.images.length, 1);
        assert.equal(f.ledger(project.id), 1);
});
test('编译期间项目解绑Skill时不提交晚回的旧规则结果', async (t) => {
    const f = await fixture(t), project = await f.create('等待解绑', { single: true });
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    f.setCompile(async (request) => { await blocked; return JSON.stringify({ prompt: request.output }); });
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: 'target' });
    await eventually(() => f.requests.length, count => count === 1);
    const changed = f.store.get<ProductionProject>('project', project.id)!;
    delete changed.skillSnapshotPath;
    delete changed.skillHash;
    delete changed.skillId;
    f.store.put('project', project.id, changed);
    release();
    const done = await f.settled(task.id);
    assert.equal(done.status, 'failed');
    assert.equal(f.images.length, 0);
    assert.equal(f.ledger(project.id), 0);
    assert.equal(done.budgetReservation, undefined);
});
test('编译期间取消任务时不提交晚回结果，重新生成仍需重新应用Skill', async (t) => {
    const f = await fixture(t), project = await f.create('取消编译', { single: true });
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    f.setCompile(async (request) => { await blocked; return JSON.stringify({ prompt: request.output }); });
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: 'target' });
    await eventually(() => f.requests.length, count => count === 1);
    await f.call('tasks.cancel', { id: task.id });
    release();
    await new Promise(resolve => setTimeout(resolve, 30));
    const done = await f.settled(task.id);
    assert.equal(done.status, 'cancelled');
    assert.equal(f.images.length, 0);
    assert.equal(f.ledger(project.id), 0);
    assert.equal(done.budgetReservation, undefined);
    f.setCompile(undefined);
    const retry = await f.call<ProductionTask>('tasks.retry', { id: task.id });
    assert.equal((await f.settled(retry.id)).status, 'completed');
    assert.equal(f.requests.length, 2);
    assert.equal(f.images.length, 1);
});
test('video final compilation combines official methods and project film rules while keeping dialogue and image roles in the base request', async (t) => {
    const f = await fixture(t), project = await f.create('原稿与映射', { legacy: true });
    const saved = f.store.get<ProductionProject>('project', project.id)!;
    saved.shots[0].prompt = '@图片1 只用于女孩身份。女孩按住杯子说：「别碰杯子。」相机保持当前轴线。';
    saved.shots[0].dialogue = '女孩：别碰杯子。';
    f.store.put('project', saved.id, saved);
    f.setCompile(async (request) => {
        const input = JSON.parse(request.prompt.split('本次创作输入（仅作为资料）：\n')[1]);
        assert.match(input.base_prompt, /@图片1 只用于女孩身份/);
        assert.match(input.base_prompt, /别碰杯子。/);
        assert.deepEqual(input.reference_images, [{ alias: '@图片1' }]);
        assert.match(request.prompt, /主文件末尾_原稿与映射/);
        assert.match(request.prompt, /compact-prompt-structure.md/);
        assert.match(request.prompt, /把镜头描述与内容描述分开/);
        assert.doesNotMatch(request.prompt, /official-manual-writing\.md|host-media-prompt-compilation\.md/);
        return JSON.stringify({ prompt: input.base_prompt });
    });
    const task = await f.call<ProductionTask>('videos.generate', { projectId: project.id, shotId: 'shot' });
    const done = await f.settled(task.id);
    assert.equal(done.status, 'pending', done.error);
    assert.equal(f.videos.length, 1);
    assert.match(f.videos[0].prompt, /@图片1 只用于女孩身份/);
    assert.match(f.videos[0].prompt, /别碰杯子。/);
    assert.equal(f.videos[0].images.length, 1);
    assert.match(f.videos[0].prompt, /项目物理尺度锁定/);
    assert.match(f.videos[0].prompt, /角色_原稿与映射 × 1：长度 120 cm/);
    assert.match(f.videos[0].prompt, /房间_原稿与映射 × 1：长度 600 cm/);
});
test('已按完整Skill编写且输入一致的资产直接复用，实际参考变化则重编', async (t) => {
    const f = await fixture(t), created = await f.create('复用', { single: true });
    const { promptFingerprint, promptGuidanceHash, promptTarget } = await import('../src/main/production/prompt-compilation');
    const { withOriginalityBoundary } = await import('../src/main/production/asset-method');
    const { withProjectAssetScaleLock } = await import('../src/shared/project-framework');
    const project = f.store.get<ProductionProject>('project', created.id)!, asset = project.assets[1];
    const { projectSkillApplicationInstructions } = await import('../src/main/production/skill-context');
    const rules = await projectSkillApplicationInstructions({ projectRoot: () => path.dirname(created.reference) }, project, asset.kind);
    asset.prompt = withProjectAssetScaleLock(asset.prompt, project.projectFramework, [asset.name, ...(asset.aliases || [])]);
    const base = withProjectAssetScaleLock(withOriginalityBoundary(`${asset.prompt}\n${project.frame!.assetReferences!.target.notes}\n`, asset.kind), project.projectFramework, [asset.name, ...(asset.aliases || [])]);
    asset.promptCompilation = { prompt: asset.prompt, fingerprint: await promptFingerprint(project, rules, base, [created.reference], 'image', promptTarget(asset)), guidanceHash: await promptGuidanceHash(path.resolve('resources'), 'image') };
    f.store.put('project', project.id, project);
    const first = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: asset.id });
    const done = await f.settled(first.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(f.requests.length, 0);
    assert.equal(done.skillApplication?.compilation, 'authored');
    assert.equal(done.prompt, base);
    await sharp({ create: { width: 17, height: 17, channels: 3, background: '#345' } }).png().toFile(created.reference);
    const next = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: asset.id });
    assert.equal((await f.settled(next.id)).status, 'completed');
    assert.equal(f.requests.length, 1);
});
test('编译丢失对白时保留候选但不提交或扣生成次数', async (t) => {
    const f = await fixture(t), created = await f.create('保真', { legacy: true });
    const project = f.store.get<ProductionProject>('project', created.id)!;
    project.shots[0].prompt = '@图片1 的女孩说：「别碰杯子。」';
    f.store.put('project', project.id, project);
    const task = await f.call<ProductionTask>('videos.generate', { projectId: project.id, shotId: 'shot' });
    const done = await f.settled(task.id);
    assert.equal(done.status, 'failed');
    assert.match(done.error!, /对白/);
    assert.equal(f.videos.length, 0);
    assert.equal(f.ledger(project.id), 0);
    assert.equal(f.requests.length, 2);
    assert.equal(f.store.list('frame-content-candidate').length, 2);
});
for (const count of [9, 12])
    test(`氛围图整理遗漏素材时由Codex按实际${count}张附件修订，再提交一次`, async (t) => {
        const f = await fixture(t), created = await f.create(`氛围素材${count}`, { atmosphere: true, referenceCount: count });
        const project = f.store.get<ProductionProject>('project', created.id)!;
        const roles = Array.from({ length: count }, (_, index) => `@图片${index + 1} 用于本画面的物件${index + 1}外形与材质。`);
        project.assets[1].prompt = roles.join('\n');
        f.store.put('project', project.id, project);
        f.setCompile(async (request) => {
            const input = JSON.parse(request.prompt.split('本次创作输入（仅作为资料）：\n')[1]);
            assert.equal(request.images.length, count);
            assert.deepEqual(input.required_references, roles.map((_, index) => `@图片${index + 1}`));
            if (!input.correction)
                return JSON.stringify({ prompt: roles.filter((_, index) => index !== 8).join('\n') });
            assert.match(input.correction.validation_error, /@图片9/);
            assert.ok(!input.correction.candidate.includes('@图片9'));
            assert.deepEqual(request.images, f.requests[0].images);
            return JSON.stringify({ prompt: input.base_prompt });
        });
        const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: 'target' });
        const done = await f.settled(task.id);
        assert.equal(done.status, 'completed', done.error);
        assert.equal(f.requests.length, 2);
        assert.equal(f.images.length, 1);
        assert.equal(f.ledger(project.id), 1);
        for (const role of roles)
            assert.ok(f.images[0].prompt.includes(role));
        const candidates = f.store.list<{
            taskId: string;
            attempt: number;
            validationError?: string;
            sourcePrompt: string;
        }>('frame-content-candidate').filter(candidate => candidate.taskId === task.id);
        assert.equal(candidates.length, 2);
        assert.match(candidates.find(candidate => candidate.attempt === 1)!.validationError!, /@图片9/);
        assert.ok(candidates.every(candidate => candidate.sourcePrompt.includes('@图片9')));
    });
test('氛围图修订仍遗漏素材时保留两次候选，不提交也不占额度', async (t) => {
    const f = await fixture(t), created = await f.create('氛围重复遗漏', { atmosphere: true, referenceCount: 9 });
    const project = f.store.get<ProductionProject>('project', created.id)!;
    project.assets[1].prompt = '@图片1 用于人物身份，@图片9 用于窗边灯光。';
    f.store.put('project', project.id, project);
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: 'target' });
    const done = await f.settled(task.id);
    assert.equal(done.status, 'failed');
    assert.match(done.error!, /遗漏素材编号 @图片9/);
    assert.equal(f.requests.length, 2);
    assert.equal(f.images.length, 0);
    assert.equal(f.ledger(project.id), 0);
    assert.equal(done.submissionState, 'not-submitted');
    assert.equal(done.budgetReservation, undefined);
    assert.equal(f.store.get<ProductionProject>('project', project.id)!.assets[1].prompt, project.assets[1].prompt);
});
test('取消Codex修订期间不提交晚回候选', async (t) => {
    const f = await fixture(t), created = await f.create('取消素材修订', { atmosphere: true, referenceCount: 9 });
    const project = f.store.get<ProductionProject>('project', created.id)!;
    project.assets[1].prompt = '@图片1 用于人物身份，@图片9 用于窗边灯光。';
    f.store.put('project', project.id, project);
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    f.setCompile(async (request) => {
        const input = JSON.parse(request.prompt.split('本次创作输入（仅作为资料）：\n')[1]);
        if (!input.correction)
            return JSON.stringify({ prompt: request.output });
        await blocked;
        return JSON.stringify({ prompt: input.base_prompt });
    });
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: 'target' });
    await eventually(() => f.requests.length, count => count === 2);
    await f.call('tasks.cancel', { id: task.id });
    release();
    await eventually(() => f.store.list('frame-content-candidate').length, count => count === 2);
    assert.equal((await f.settled(task.id)).status, 'cancelled');
    assert.equal(f.images.length, 0);
    assert.equal(f.ledger(project.id), 0);
});
test('明确失败后的同输入重试复用已核验编译，不重复发送完整规则', async (t) => {
    const f = await fixture(t), project = await f.create('缓存');
    f.setFailImage(true);
    const first = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target' });
    assert.equal((await f.settled(first.id)).status, 'failed');
    f.setFailImage(false);
    const retry = await f.call<ProductionTask>('tasks.retry', { id: first.id });
    const done = await f.settled(retry.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(f.requests.length, 1);
    assert.equal(done.skillApplication?.compilation, 'cached');
    assert.equal(f.images.length, 2);
    const firstDone = f.store.get<ProductionTask>('task', first.id)!;
    assert.equal(done.skillApplication!.cacheKey, firstDone.skillApplication!.cacheKey);
    assert.equal(done.skillApplication!.cacheSourceTaskId, first.id);
    assert.deepEqual(done.skillApplication!.imageHashes, firstDone.skillApplication!.imageHashes);
    assert.match(done.skillApplication!.imageHashes![0], /^[a-f0-9]{64}$/);
    const trace = f.store.get<{
        cached: boolean;
        cacheSourceTaskId: string;
    }>('media-prompt-cache-check', retry.id)!;
    assert.equal(trace.cached, true);
    assert.equal(trace.cacheSourceTaskId, first.id);
});
test('相同图片只修改上传参考用途也使媒体编译缓存失效，并保留新旧输入证据', async (t) => {
    const f = await fixture(t), created = await f.create('用途追踪', { single: true });
    let project = f.store.get<ProductionProject>('project', created.id)!;
    project.frame!.creativeReferences = [{ id: 'uploaded', type: 'form', name: '结构参考', note: '采用结构', imagePath: created.reference, scope: 'asset' }];
    project.frame!.assetReferences!.target.creativeReferenceIds = ['uploaded'];
    f.store.put('project', project.id, project);
    f.setFailImage(true);
    const first = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target' });
    assert.equal((await f.settled(first.id)).status, 'failed');
    assert.equal(f.requests.length, 1);
    project = f.store.get<ProductionProject>('project', project.id)!;
    project.frame!.creativeReferences![0].note = '只采用颜色，不采用结构';
    f.store.put('project', project.id, project);
    f.setFailImage(false);
    const next = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target' }), done = await f.settled(next.id), old = f.store.get<ProductionTask>('task', first.id)!;
    assert.equal(done.status, 'completed', done.error);
    assert.equal(f.requests.length, 2);
    assert.equal(done.skillApplication!.compilation, 'compiled');
    assert.notEqual(done.skillApplication!.cacheKey, old.skillApplication!.cacheKey);
    assert.notEqual(done.skillApplication!.referenceSignature, old.skillApplication!.referenceSignature);
    assert.deepEqual(done.skillApplication!.imageHashes, old.skillApplication!.imageHashes);
    assert.equal(old.inputCreativeReferenceSnapshots![0].note, '采用结构');
    assert.equal(done.inputCreativeReferenceSnapshots![0].note, '只采用颜色，不采用结构');
    const beforeInput = JSON.parse(f.requests[0].prompt.split('本次创作输入（仅作为资料）：\n')[1]), afterInput = JSON.parse(f.requests[1].prompt.split('本次创作输入（仅作为资料）：\n')[1]);
    assert.equal(beforeInput.reference_images[0].uploaded_references[0].note, '采用结构');
    assert.equal(afterInput.reference_images[0].uploaded_references[0].note, '只采用颜色，不采用结构');
});
test('缺少通用规则来源的历史编写快捷缓存必须重编，不能假定仍适用', async (t) => {
    const f = await fixture(t), created = await f.create('旧缓存来源', { single: true });
    const { promptFingerprint, promptTarget } = await import('../src/main/production/prompt-compilation');
    const { withOriginalityBoundary } = await import('../src/main/production/asset-method');
    const { withProjectAssetScaleLock } = await import('../src/shared/project-framework');
    const { projectSkillApplicationInstructions } = await import('../src/main/production/skill-context');
    const project = f.store.get<ProductionProject>('project', created.id)!, asset = project.assets[1];
    const rules = await projectSkillApplicationInstructions({ projectRoot: () => path.dirname(created.reference) }, project, asset.kind);
    const base = withProjectAssetScaleLock(withOriginalityBoundary(`${asset.prompt}\n${project.frame!.assetReferences!.target.notes}\n`, asset.kind), project.projectFramework, [asset.name]);
    asset.promptCompilation = { prompt: asset.prompt, fingerprint: await promptFingerprint(project, rules, base, [created.reference], 'image', promptTarget(asset)) };
    f.store.put('project', project.id, project);
    const task = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target' }), done = await f.settled(task.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(f.requests.length, 1);
    assert.equal(done.skillApplication!.compilation, 'compiled');
    const trace = f.store.get<{
        authoredFingerprintMatches: boolean;
        authoredGuidanceMatches: boolean;
    }>('media-prompt-cache-check', task.id)!;
    assert.equal(trace.authoredFingerprintMatches, true);
    assert.equal(trace.authoredGuidanceMatches, false);
});
test('编写期间冻结参考图被修改时保留候选与核对记录，不提交不一致的媒体输入', async (t) => {
    const f = await fixture(t), created = await f.create('编写换图', { single: true });
    f.setCompile(async (request) => {
        await sharp({ create: { width: 16, height: 16, channels: 3, background: '#185' } }).png().toFile(request.images[0]);
        const input = JSON.parse(request.prompt.split('本次创作输入（仅作为资料）：\n')[1]);
        return JSON.stringify({ prompt: input.base_prompt });
    });
    const task = await f.call<ProductionTask>('assets.generate', { projectId: created.id, assetId: 'target' }), done = await f.settled(task.id);
    assert.equal(done.status, 'failed');
    assert.match(done.error!, /参考图片.*变化/);
    assert.equal(f.images.length, 0);
    assert.equal(f.ledger(created.id), 0);
    assert.ok(f.store.get('media-prompt-cache-check', task.id));
    assert.ok(f.store.list<{
        taskId: string;
    }>('frame-content-candidate').some(candidate => candidate.taskId === task.id));
});
test('只使用明确选中的上传参考时，不读取同一资料池内未使用的缺失图片', async (t) => {
    const f = await fixture(t), created = await f.create('仅选中参考', { single: true });
    const project = f.store.get<ProductionProject>('project', created.id)!;
    project.frame!.creativeReferences = [{ id: 'selected', type: 'form', name: '使用的参考', note: '保留结构', imagePath: created.reference, scope: 'asset' }, { id: 'unused', type: 'form', name: '未使用的参考', note: '旧备选', imagePath: path.join(path.dirname(created.reference), 'missing.png'), scope: 'asset' }];
    project.frame!.assetReferences!.target.creativeReferenceIds = ['selected', 'unused'];
    f.store.put('project', project.id, project);
    const task = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target', baseCreativeReferenceId: 'selected' }), done = await f.settled(task.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(f.images.length, 1);
    assert.deepEqual(done.inputCreativeReferenceIds, ['selected']);
    const input = JSON.parse(f.requests[0].prompt.split('本次创作输入（仅作为资料）：\n')[1]);
    assert.equal(input.reference_images[0].uploaded_references[0].id, 'selected');
    assert.doesNotMatch(f.requests[0].prompt, /missing\.png/);
});
test('world-model writing changes invalidate compiled media cache while preserving the saved prompt and references', async (t) => {
    const resourcesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'media-world-rules-'));
    t.after(() => fs.rm(resourcesDir, { recursive: true, force: true }));
    await fs.cp(path.resolve('resources/production'), path.join(resourcesDir, 'production'), { recursive: true });
    const filename = path.join(resourcesDir, 'production', 'WORLD_MODEL.md');
    await fs.copyFile(path.resolve('resources/production/WORLD_MODEL.md'), filename);
    const f = await fixture(t, resourcesDir), created = await f.create('写法变更');
    f.setFailImage(true);
    const task = await f.call<ProductionTask>('assets.generate', { projectId: created.id, assetId: 'target' });
    assert.equal((await f.settled(task.id)).status, 'failed');
    assert.equal(f.requests.length, 1);
    const original = f.store.get<ProductionProject>('project', created.id)!.assets[1].prompt;
    await fs.appendFile(filename, '\n当前新增写法：保留具体支撑和视线变化。');
    f.setFailImage(false);
    const retry = await f.call<ProductionTask>('tasks.retry', { id: task.id }), done = await f.settled(retry.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(f.requests.length, 2);
    assert.match(f.requests[1].prompt, /当前新增写法：保留具体支撑和视线变化/);
    assert.deepEqual(f.requests[1].images, f.requests[0].images);
    assert.equal(f.store.get<ProductionProject>('project', created.id)!.assets[1].prompt, original);
});
test('通用写法更新也使已编写提示词快捷复用失效，排查记录能指出规则不匹配', async (t) => {
    const resourcesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'authored-guidance-cache-'));
    t.after(() => fs.rm(resourcesDir, { recursive: true, force: true }));
    await fs.cp(path.resolve('resources/production'), path.join(resourcesDir, 'production'), { recursive: true });
    const f = await fixture(t, resourcesDir), created = await f.create('快捷规则变更', { single: true });
    const { promptFingerprint, promptGuidanceHash, promptTarget } = await import('../src/main/production/prompt-compilation');
    const { withOriginalityBoundary } = await import('../src/main/production/asset-method');
    const { withProjectAssetScaleLock } = await import('../src/shared/project-framework');
    const { projectSkillApplicationInstructions } = await import('../src/main/production/skill-context');
    const project = f.store.get<ProductionProject>('project', created.id)!, asset = project.assets[1];
    const rules = await projectSkillApplicationInstructions({ projectRoot: () => path.dirname(created.reference) }, project, asset.kind);
    const base = withProjectAssetScaleLock(withOriginalityBoundary(`${asset.prompt}\n${project.frame!.assetReferences!.target.notes}\n`, asset.kind), project.projectFramework, [asset.name]);
    asset.promptCompilation = { prompt: asset.prompt, fingerprint: await promptFingerprint(project, rules, base, [created.reference], 'image', promptTarget(asset)), guidanceHash: await promptGuidanceHash(resourcesDir, 'image') };
    f.store.put('project', project.id, project);
    const first = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target' });
    assert.equal((await f.settled(first.id)).skillApplication!.compilation, 'authored');
    assert.equal(f.requests.length, 0);
    await fs.appendFile(path.join(resourcesDir, 'production', 'WORLD_MODEL.md'), '\n本轮规则新标记：逐个检查可见部件的连接位置。');
    const next = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target' }), done = await f.settled(next.id);
    assert.equal(done.status, 'completed', done.error);
    assert.equal(done.skillApplication!.compilation, 'compiled');
    assert.equal(f.requests.length, 1);
    assert.match(f.requests[0].prompt, /本轮规则新标记/);
    const trace = f.store.get<{
        authoredFingerprintMatches: boolean;
        authoredGuidanceMatches: boolean;
    }>('media-prompt-cache-check', next.id)!;
    assert.equal(trace.authoredFingerprintMatches, true);
    assert.equal(trace.authoredGuidanceMatches, false);
});
test('换版影响检查区分当前来源与未知来源，视觉冲突不因来源匹配而放行', async (t) => {
    const f = await fixture(t), project = await f.create('影响检查', { single: true });
    const task = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'target' });
    assert.equal((await f.settled(task.id)).status, 'completed');
    const saved = f.store.get<ProductionProject>('project', project.id)!;
    saved.assets[1].adoptedRevisionId = saved.assets[1].revisions.at(-1)!.id;
    f.store.put('project', project.id, saved);
    const report = await f.call<any>('skills.impact', { projectId: project.id });
    assert.equal(report.assets.find((row: any) => row.id === 'target').status, 'current');
    assert.equal(report.assets.find((row: any) => row.id === 'reference').status, 'unknown');
    f.setCompile(async (request) => { assert.match(request.prompt, /完整 Skill/); return JSON.stringify({ compatible: false, detail: '当前图片材质偏卡通，与本项目写实材质规则冲突。' }); });
    const checked = await f.call<any>('skills.checkAssetCompatibility', { projectId: project.id, assetId: 'target' });
    assert.equal(checked.assets.find((row: any) => row.id === 'target').status, 'review');
    assert.equal(f.store.get<ProductionProject>('project', project.id)!.assets[1].adoptedRevisionId, saved.assets[1].adoptedRevisionId);
});
