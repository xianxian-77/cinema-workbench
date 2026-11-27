import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { Store } from '../src/main/core/store';
import { createProductionService, type ProductionOptions } from '../src/main/production/service';
import { frameScriptSignature } from '../src/main/production/frame/state';
import { frameStoryFingerprint } from '../src/main/production/frame/story-source';
import { promptFileHash } from '../src/main/production/prompt-compilation';
import type { FrameBreakdownOutput } from '../src/shared/frame-types';
import type { FrameStoryVersion } from '../src/shared/frame-story';
import type { ImageGenerationInput, ProductionProject, ProductionTask } from '../src/shared/production-types';
type Prepared = {
    project: ProductionProject;
    assetIds: string[];
};
async function fixture(t: {
    after: (fn: () => Promise<void>) => void;
}) {
    const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'frame-atmosphere-')));
    const requests: Array<{
        prompt: string;
        images: string[];
    }> = [];
    const images: ImageGenerationInput[] = [];
    let output = JSON.stringify({ images: [{ name: '清晨与尘埃', description: '入场时刻', prompt: '女孩坐在木桌前，窗侧晨光穿过浮尘，冷色背景与暖光脸部，电影单幅画面。', reference_asset_ids: ['girl'] }, { name: '风起窗边', description: '结尾时刻', prompt: '女孩站在窗边，逆光与青绿色阴影，静谧而期待，完整电影单幅画面。', reference_asset_ids: ['girl'] }] });
    let custom: ((prompt:string) => Promise<{
        text: string;
    }>) | undefined;
    let secret: string | undefined;
    const secrets = { get: async () => secret, set: async (value: string) => { secret = value; } };
    const options: ProductionOptions = {
        dataDir: directory, resourcesDir: path.resolve('resources'), ffmpeg: '/unused', ffprobe: '/unused', imageSecrets: secrets, wechatSecrets: secrets, emit() { },
        core: { call: async () => { throw Error('unexpected core call'); }, runProduction: async () => { throw Error('must use bundled Codex'); },
            runFrame: async (_dir, prompt, _schema, run) => { if (prompt.includes('媒体生成前应用项目 Skill')) {
                const input = JSON.parse(prompt.split('本次创作输入（仅作为资料）：\n')[1]);
                return { text: JSON.stringify({ prompt: input.base_prompt }) };
            } requests.push({ prompt, images: run?.images || [] }); return custom ? custom(prompt) : { text: output }; } },
        adapters: { imageGenerate: async (input) => { images.push(input); const filename = path.join(input.outputDir, 'image.png'); await fs.mkdir(input.outputDir, { recursive: true }); await sharp({ create: { width: 16, height: 16, channels: 3, background: '#abc' } }).png().toFile(filename); return filename; },
            videoSubmit: async () => { throw Error('unexpected video'); }, videoQuery: async () => { throw Error('unexpected video'); }, videoProbe: async () => ({ ready: true, detail: '' }), videoLogin: async () => ({ detail: '' }), videoLoginCheck: async () => ({ connected: true, detail: '' }) },
        createWechat: () => ({ login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }), checkLogin: async () => ({ connected: false, detail: '' }), start() { }, stop() { }, status: () => ({ connected: false, detail: '' }) }),
    };
    const service = await createProductionService(options);
    const store = new Store(path.join(directory, 'production'));
    const call = <T = unknown>(action: string, payload?: Record<string, unknown>) => service.dispatch({ action, payload }) as Promise<T>;
    t.after(async () => { service.close(); await new Promise(resolve => setTimeout(resolve, 25)); store.close(); await fs.rm(directory, { recursive: true, force: true }); });
    const project = await call<ProductionProject>('projects.create', { title: '氛围图测试', workflow: 'frame-v1', aspectRatio: '9:16' });
    const ref = path.join(service.projectRoot(project.id), 'girl.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#def' } }).png().toFile(ref);
    project.script = '女孩走进教室，坐在木桌前。她抬起头看向窗外，光线逐渐变暖。';
    project.styleGoal = '低饱和电影光影';
    project.projectFramework = { methodVersion: 1, version: 1, compiledAt: '', facts: [], openQuestions: [], workingAssumptions: [{ topic: '物理尺度与比例', value: '按项目尺寸表制作', basis: '项目设定', constraint: '所有画面保持同一比例' }], scaleAnchors: [
            { name: '女孩', quantity: 1, lengthCm: 165, widthCm: 45, heightCm: 168, source: 'derived' },
            { name: '教室', quantity: 1, lengthCm: 900, widthCm: 600, heightCm: 320, source: 'derived' },
        ] };
    project.assets = [
        { id: 'girl', kind: 'character', name: '女孩', description: '蓝色外套，短发', prompt: '女孩形象', adoptedRevisionId: 'girl-ref', revisions: [{ id: 'girl-ref', number: 1, imagePath: ref, prompt: '', changeRequest: '', createdAt: '' }] },
        { id: 'girl-expression', kind: 'character', name: '女孩 · 表情', description: '表情多格板', prompt: '表情多格板', parentAssetId: 'girl', purpose: 'expression', adoptedRevisionId: 'girl-expression-ref', revisions: [{ id: 'girl-expression-ref', number: 1, imagePath: ref, prompt: '', changeRequest: '', createdAt: '' }] },
    ];
    project.shots = [{ id: 'shot', order: 0, title: '入场', scriptSegment: project.script, duration: 10, prompt: project.script, assetIds: ['girl'], stale: false }];
    const skill = path.join(service.projectRoot(project.id), 'style');
    await fs.mkdir(skill);
    await fs.writeFile(path.join(skill, 'SKILL.md'), '使用柔和窗光与克制的表演。');
    project.skillSnapshotPath = 'style';
    store.put('project', project.id, project);
    await call('settings.save', { image: { provider: 'openai', baseUrl: 'https://fixture.test/v1', model: 'fixture-image', apiKey: 'fixture-key' } });
    return { store, call, project, requests, images, ref, setOutput: (value: string) => { output = value; }, setRun: (value: typeof custom) => { custom = value; } };
}
test('氛围设计用完整剧本、风格和资产缩略图供 Codex 生成联系表并送入现有图片任务', async (t) => {
    const f = await fixture(t);
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 2, notes: '突出时间流逝' });
    assert.equal(prepared.assetIds.length, 2);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].images.length, 1);
    assert.match(f.requests[0].images[0], /\.studio\/atmosphere-planning\/atmosphere-planning-v1-/);
    assert.notEqual(f.requests[0].images[0], f.ref, '规划阶段使用缩略图，不提交全部高清资产');
    assert.ok(f.requests[0].prompt.includes(f.project.script));
    assert.match(f.requests[0].prompt, /低饱和电影光影|柔和窗光/);
    assert.match(f.requests[0].prompt, /突出时间流逝/);
    assert.match(f.requests[0].prompt, /9:16/);
    assert.match(f.requests[0].prompt, /身份锚点/);
    assert.match(f.requests[0].prompt, /眼睛形状与眼睑关系/);
    assert.match(f.requests[0].prompt, /通用物种常识不能替参考图补画/);
    const request = JSON.parse(f.requests[0].prompt.split('创作资料：\n')[1]);
    assert.equal(request.delivery_mode, 'contact_sheet');
    assert.equal(request.contact_sheet.layout_explicit, false);
    assert.deepEqual({ rows: request.contact_sheet.rows, columns: request.contact_sheet.columns, panels: request.contact_sheet.panels }, { rows: 3, columns: 3, panels: 9 });
    assert.ok(!('scale_lock' in request), '氛围联系表不再计算或注入项目尺度比例');
    assert.deepEqual(request.references.map((item: {
        id: string;
    }) => item.id), ['girl']);
    assert.ok(!request.assets.some((item: {
        id: string;
    }) => item.id === 'girl-expression'), '默认氛围图规划不携带表情动作多格板');
    assert.equal(f.images.length, 0); // preparation never submits a paid image
    for (const id of prepared.assetIds) {
        const asset = prepared.project.assets.find(item => item.id === id)!;
        assert.equal(asset.purpose, 'atmosphere');
        assert.equal(asset.kind, 'scene');
        assert.equal(asset.frameLayout, 'single');
        assert.equal(asset.sourceEpisodeId, f.project.id);
        assert.deepEqual(asset.promptPlan?.imageBasis?.inputs?.referenceLabels,[{kind:'role',name:'女孩',version:1,imageIndex:1}]);
        assert.doesNotMatch(asset.prompt, /项目物理尺度锁定/);
        assert.deepEqual(prepared.project.frame!.assetReferences?.[id], { assetIds: ['girl'], assetRevisionIds: { girl: 'girl-ref' }, notes: '突出时间流逝' });
        const polluted = f.store.get<ProductionProject>('project', f.project.id)!;
        polluted.frame!.assetReferences![id].creativeReferenceIds = ['legacy-script-upload'];
        f.store.put('project', polluted.id, polluted);
        if(id===prepared.assetIds[0])await assert.rejects(f.call('frame.asset.generate',{projectId:f.project.id,assetId:id,expectedReferenceFingerprint:'stale'}),/图片参考版本已变化/);
        const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: f.project.id, assetId: id, expectedReferenceFingerprint:asset.promptPlan?.fingerprint });
        assert.deepEqual(task.inputImagePaths, [f.ref]);
        assert.ok(task.inputRevisionIds.includes('girl-ref'));
        assert.equal(f.store.get<ProductionProject>('project', f.project.id)!.frame!.assetReferences![id].creativeReferenceIds, undefined, '第一帧资产清除旧剧本上传参考');
        assert.equal(task.executionSettings?.image.aspectRatio, '9:16');
        for (let index = 0; index < 100 && f.store.get<ProductionTask>('task', task.id)!.status !== 'completed'; index++)
            await new Promise(resolve => setTimeout(resolve, 5));
        const finished = f.store.get<ProductionTask>('task', task.id)!;
        assert.equal(finished.status, 'completed', finished.error);
        assert.doesNotMatch(finished.prompt, /\d+%/);
    }
    assert.equal(f.requests.length, 1); // no second asset planner / 3x3 scene plan
    assert.equal(f.images.length, 2);
    assert.deepEqual(await Promise.all(f.images[0].references.map(filename=>promptFileHash(filename))), [await promptFileHash(f.ref)]);
});
test('氛围要求明确指定联系表时使用六格模式并带上全部当前角色资产', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    const boyPath = path.join(path.dirname(f.ref), 'boy.png');
    const scenePath = path.join(path.dirname(f.ref), 'kitchen-scene.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#123' } }).png().toFile(boyPath);
    await sharp({ create: { width: 18, height: 10, channels: 3, background: '#456' } }).png().toFile(scenePath);
    project.assets.push({ id: 'boy', kind: 'character', name: '男孩', description: '灰色外套', prompt: '男孩', adoptedRevisionId: 'boy-ref', revisions: [{ id: 'boy-ref', number: 1, imagePath: boyPath, prompt: '', changeRequest: '', createdAt: '' }] });
    project.frame!.creativeReferences!.push({ id: 'kitchen-scene', type: 'scene', name: '厨房场景参考', note: '浅木色操作台与后方沥水架，右侧窗户投下硬侧光。', scope: 'project', imagePath: scenePath });
    const scenes = Array.from({ length: 5 }, (_, index) => ({
        id: `SC00${index + 1}`,
        heading: `第${index + 1}场`,
        source_ids: [],
        location_id: null,
        character_ids: ['girl', 'boy'],
        prop_ids: [],
        action: index === 4 ? '手部捏住菜叶并提起。手部在垃圾桶上方松开，菜叶与角色一起坠落。' : `第${index + 1}场完整动作。`,
        dialogue: [],
        sound: [],
    }));
    const breakdown: FrameBreakdownOutput = {
        schema_version: '1.0',
        title: '联系表测试',
        logline: '完整剧情',
        estimated_duration_sec: 10,
        characters: [],
        locations: [],
        props: [],
        scenes,
        shots: scenes.map((scene, index) => ({
            id: `SH00${index + 1}`,
            scene_id: scene.id,
            source_ids: [],
            duration_sec: 2,
            visual: `${scene.action}镜头动作${index + 1}。`,
            dialogue: [],
            sound: [],
            continuity: `${scene.action}连续关系${index + 1}。`,
            start_state: `开始${index + 1}`,
            end_state: `结束${index + 1}`,
            character_ids: ['girl', 'boy'],
            prop_ids: [],
        })),
        notes: [],
    };
    project.shots = scenes.map((scene, index) => ({
        ...project.shots[0],
        id: `shot-${index + 1}`,
        order: index,
        title: scene.heading,
        scriptSegment: scene.action,
        prompt: scene.action,
        sourceBreakdownShotId: `SH00${index + 1}`,
        assetIds: ['girl', 'boy'],
    }));
    const creative = { styleGoal: project.styleGoal, aspectRatio: project.aspectRatio, projectFramework: project.projectFramework };
    const story: FrameStoryVersion = {
        version: 1,
        id: 'story',
        projectId: project.id,
        breakdownCandidateId: 'breakdown',
        scriptText: project.script,
        scriptSignature: frameScriptSignature(project),
        sourceUnits: [],
        shots: project.shots,
        breakdown,
        creative,
        fingerprint: '',
        mappings: [],
        mappingRevision: 0,
        createdAt: '',
    };
    story.fingerprint = frameStoryFingerprint(story);
    project.frame!.storyVersions = [story];
    project.frame!.selectedStoryId = story.id;
    project.frame!.selectedBreakdownId = 'breakdown';
    f.store.put('project', project.id, project);
    f.setOutput(JSON.stringify({ images: [{
                name: '六格电影分镜联系表',
                description: '完整剧情联系表',
                prompt: '16:9横向电影分镜联系表，2行3列共6格，按01至06阅读。@图片1女孩穿蓝外套、@图片2男孩穿灰外套，依次表现进入教室、看向窗外、坐下、交谈、起身、离开。@图片1女孩穿蓝外套、@图片2男孩穿灰外套，依次表现进入教室、看向窗外、坐下、交谈、起身、离开。',
                environment_state: '窗光穿过教室浮尘',
                depth_of_field: '主体眼睛和手部清楚，前后景按格分层',
                character_locks: [
                    { asset_id: 'girl', reference: '@图片1', identity_anchor: '短发、蓝外套、双足人形轮廓', movement: '仅用参考图可见四肢和身体姿态表演', forbidden_additions: '不新增参考图没有的肢体' },
                    { asset_id: 'boy', reference: '@图片2', identity_anchor: '灰外套、男孩轮廓', movement: '仅用参考图可见四肢和身体姿态表演', forbidden_additions: '不新增参考图没有的肢体' },
                ],
                reference_asset_ids: ['girl'],
            }] }));
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: project.id, count: 1, notes: '生成一张完整电影分镜联系表，2行3列，共6格' });
    const request = JSON.parse(f.requests[0].prompt.split('创作资料：\n')[1]);
    assert.equal(request.delivery_mode, 'contact_sheet');
    assert.equal(request.scene_references[0].name, '厨房场景参考');
    assert.equal(request.scene_references[0].image, 3);
    assert.equal(request.scene_references[0].direct_image_reference, true);
    assert.deepEqual({ rows: request.contact_sheet.rows, columns: request.contact_sheet.columns, panels: request.contact_sheet.panels }, { rows: 2, columns: 3, panels: 6 });
    assert.equal(request.contact_sheet.layout_explicit, true);
    assert.deepEqual(request.contact_sheet.panel_assignments.map((item: {
        panel: number;
        scene_id: string;
        action: string;
    }) => [item.panel, item.scene_id, item.action]), [
        [1, 'SC001', '第1场完整动作。'],
        [2, 'SC002', '第2场完整动作。'],
        [3, 'SC003', '第3场完整动作。'],
        [4, 'SC004', '第4场完整动作。'],
        [5, 'SC005', '手部捏住菜叶并提起。'],
        [6, 'SC005', '手部在垃圾桶上方松开，菜叶与角色一起坠落。'],
    ]);
    assert.equal(request.contact_sheet.panel_assignments[4].shots[0].id, 'SH005');
    assert.equal(request.contact_sheet.panel_assignments[5].shots[0].id, 'SH005');
    assert.equal(request.contact_sheet.panel_assignments[4].scene_actions[0].action, '手部捏住菜叶并提起。手部在垃圾桶上方松开，菜叶与角色一起坠落。');
    assert.equal(request.contact_sheet.panel_assignments[5].scene_actions[0].action, '手部捏住菜叶并提起。手部在垃圾桶上方松开，菜叶与角色一起坠落。');
    assert.match(f.requests[0].prompt, /联系表模式/);
    assert.match(f.requests[0].prompt, /3列×2行/);
    assert.match(f.requests[0].prompt, /每个有效宫格都写成16:9宽银幕构图/);
    assert.match(f.requests[0].prompt, /不写画面百分比/);
    assert.deepEqual(new Set(prepared.project.frame!.assetReferences![prepared.assetIds[0]].assetIds), new Set(['girl', 'boy']));
    const prompt = prepared.project.assets.find(asset => asset.id === prepared.assetIds[0])!.prompt;
    assert.match(prompt, /@图片\d+[^。]*蓝外套/);
    assert.match(prompt, /@图片\d+[^。]*灰外套/);
    assert.match(prompt, /角色描述（只用于造型/);
    assert.match(prompt, /场景参考图（直接作为视觉参考/);
    assert.match(prompt, /场景「厨房场景参考」的视觉参考见@图片\d+/);
    assert.doesNotMatch(prompt, /浅木色操作台与后方沥水架/);
    assert.equal(prompt.match(/依次表现进入教室、看向窗外、坐下、交谈、起身、离开/gu)?.length, 1);
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: prepared.assetIds[0] });
    assert.deepEqual(new Set(task.inputImagePaths), new Set([f.ref, boyPath, scenePath]));
    assert.deepEqual(new Set(task.inputCreativeReferenceIds), new Set(['kitchen-scene']));
    for (let index = 0; index < 100 && f.store.get<ProductionTask>('task', task.id)!.status !== 'completed'; index++)
        await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.store.get<ProductionTask>('task', task.id)!.status, 'completed');
});
test('氛围方案的环境和景深进入实际生图请求且不计算画面比例', async (t) => {
    const f = await fixture(t);
    const environment = '窗边光束里浮尘可见，教室远端较暗';
    const focus = '焦点落在手与桌面的接触处，近处桌沿轻虚，远处窗框柔和虚化';
    f.setOutput(JSON.stringify({ images: [{ prompt: `女孩坐在木桌前。${environment}。${focus}。`, environment_state: environment, depth_of_field: focus, reference_asset_ids: ['girl'] }] }));
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 });
    assert.equal(f.images.length, 0);
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: f.project.id, assetId: prepared.assetIds[0] });
    for (let attempt = 0; attempt < 100 && f.store.get<ProductionTask>('task', task.id)!.status !== 'completed'; attempt++)
        await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.images.length, 1);
    assert.equal(f.images[0].prompt.split(environment).length, 2);
    assert.ok(f.images[0].prompt.includes(focus));
    assert.doesNotMatch(f.images[0].prompt, /\d+%/);
});
test('新增氛围设计按请求数量追加独立资产，保留旧图版本、原稿、引用与未采用的候选', async (t) => {
    const f = await fixture(t);
    f.setOutput('```json\n{"images":[{"name":"晨光","prompt":"一幅完整晨光中的教室画面"}]}\n```');
    const first = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 2 });
    assert.equal(first.assetIds.length, 1);
    assert.equal(f.requests.length,1);
    const seed = f.store.get<ProductionProject>('project', f.project.id)!;
    const atmosphere = seed.assets.find(asset => asset.id === first.assetIds[0])!;
    atmosphere.revisions.push({ id: 'old-image', number: 1, imagePath: f.ref, prompt: '旧氛围图', changeRequest: '', createdAt: '' });
    atmosphere.adoptedRevisionId = 'old-image';
    f.store.put('project', seed.id, seed);
    const oldPanel={assetId:atmosphere.id,revisionId:'old-image',rect:{left:0,top:0,width:4,height:4}};
    const [oldCrop]=await f.call<ProductionProject['assets']>('frame.atmosphere.crop',{projectId:seed.id,panels:[oldPanel]});
    f.setOutput(JSON.stringify({ images: [{ prompt: '新的晨光方案' }, { prompt: '新的傍晚方案' }, { prompt: '不应建立第三个槽位' }] }));
    const second = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 2 });
    assert.equal(second.assetIds.length, 2);
    assert.equal(new Set([...first.assetIds,...second.assetIds]).size,3);
    const preserved=second.project.assets.find(asset=>asset.id===atmosphere.id)!;
    assert.equal(preserved.name,atmosphere.name);
    assert.equal(preserved.prompt,atmosphere.prompt);
    assert.deepEqual(preserved.promptPlan,atmosphere.promptPlan);
    assert.deepEqual(preserved.revisions,atmosphere.revisions);
    assert.deepEqual(second.project.frame!.assetReferences![atmosphere.id],seed.frame!.assetReferences![atmosphere.id]);
    assert.equal(second.project.assets.find(asset => asset.id === first.assetIds[0])!.adoptedRevisionId, 'old-image');
    assert.equal(second.project.assets.find(asset => asset.id === first.assetIds[0])!.revisions.length, 1);
    const again = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 });
    assert.equal(again.assetIds.length, 1);
    assert.equal(again.project.assets.filter(asset => asset.purpose === 'atmosphere'&&!asset.atmospherePanel).length, 4);
    assert.equal(new Set([...first.assetIds,...second.assetIds,...again.assetIds]).size,4);
    const latest=f.store.get<ProductionProject>('project',seed.id)!;
    const third=latest.assets.find(asset=>asset.id===second.assetIds[1])!;
    third.revisions=[{...atmosphere.revisions[0],id:'third-image'}];third.adoptedRevisionId='third-image';
    f.store.put('project',latest.id,latest);
    const thirdPanel={...oldPanel,assetId:third.id,revisionId:'third-image'};
    const crops=await f.call<ProductionProject['assets']>('frame.atmosphere.crop',{projectId:seed.id,panels:[oldPanel,thirdPanel]});
    assert.equal(crops[0].id,oldCrop.id);
    assert.deepEqual(crops.map(crop=>crop.atmospherePanel),[oldPanel,thirdPanel]);
    const calls = f.requests.length;
    await assert.rejects(f.call('frame.atmosphere.prepare', { projectId: f.project.id, count: 3 }), /1 张或 2 张|制作参数无效：payload.count/);
    assert.equal(f.requests.length, calls);
});
test('氛围规划和图片任务使用已采用成图，单张重新设计刷新旧方案固定的上传版本', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    const original = path.join(path.dirname(f.ref), 'original-upload.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#123' } }).png().toFile(original);
    const girl = project.assets.find(asset => asset.id === 'girl')!;
    girl.referenceRevisionId = 'original';
    girl.revisions.push({ id: 'original', number: 2, imagePath: original, prompt: '原始参考', changeRequest: '', createdAt: '' });
    f.store.put('project', project.id, project);
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: project.id, count: 1 });
    const assetId = prepared.assetIds[0];
    assert.equal(f.requests.at(-1)!.images.length, 1);
    assert.match(f.requests.at(-1)!.images[0], /atmosphere-planning-v1-/);
    assert.deepEqual(prepared.project.frame!.assetReferences![assetId].assetRevisionIds, { girl: 'girl-ref' });
    const saved = f.store.get<ProductionProject>('project', project.id)!;
    saved.frame!.assetReferences![assetId].assetRevisionIds = { girl: 'original' };
    f.store.put('project', project.id, saved);
    const replanned = await f.call<ProductionProject>('frame.asset.plan', { projectId: project.id, assetId });
    assert.equal(f.requests.at(-1)!.images.length, 1);
    assert.match(f.requests.at(-1)!.images[0], /atmosphere-planning-v1-/);
    assert.deepEqual(replanned.frame!.assetReferences![assetId].assetRevisionIds, { girl: 'girl-ref' });
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId });
    assert.deepEqual(task.inputImagePaths, [f.ref]);
    assert.deepEqual(task.inputRevisionIds, ['girl-ref']);
    for (let index = 0; index < 100 && f.store.get<ProductionTask>('task', task.id)!.status !== 'completed'; index++)
        await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.store.get<ProductionTask>('task', task.id)!.status, 'completed');
    assert.deepEqual(f.images.at(-1)!.references, task.frozenImageInputs?.map(input=>input.path));
    assert.deepEqual(task.frozenImageInputs?.map(input=>input.hash), [await promptFileHash(f.ref)]);
});
test('剧本未分场时，手动上传并采用的角色版本进入氛围图设计和实际生图', async t=>{
    const f=await fixture(t);
    const project=f.store.get<ProductionProject>('project',f.project.id)!;
    project.shots=[];
    assert.equal(project.frame!.selectedBreakdownId,undefined);
    assert.equal(project.assetLibrary,undefined);
    f.store.put('project',project.id,project);
    const uploadedPath=path.join(path.dirname(f.ref),'manual.png');
    await sharp({create:{width:16,height:16,channels:3,background:'#e65'}}).png().toFile(uploadedPath);
    const uploaded=await f.call<ProductionProject>('assets.upload',{projectId:project.id,assetId:'girl',path:uploadedPath});
    const current=uploaded.assets.find(asset=>asset.id==='girl')!;
    const adopted=current.revisions.find(revision=>revision.id===current.adoptedRevisionId)!;
    assert.notEqual(adopted.id,'girl-ref');
    const prepared=await f.call<Prepared>('frame.atmosphere.prepare',{projectId:project.id});
    const assetId=prepared.assetIds[0];
    assert.equal(f.requests[0].images.length,1);
    assert.deepEqual(prepared.project.frame!.assetReferences![assetId].assetRevisionIds,{girl:adopted.id});
    await f.call('assets.adopt',{projectId:project.id,assetId:'girl',revisionId:'girl-ref',useSelectedVersion:true});
    const task=await f.call<ProductionTask>('frame.asset.generate',{projectId:project.id,assetId});
    assert.deepEqual(task.inputRevisionIds,[adopted.id]);
    assert.deepEqual(task.frozenImageInputs?.map(input=>input.hash),[await promptFileHash(uploadedPath)]);
    const replanned=await f.call<ProductionProject>('frame.asset.plan',{projectId:project.id,assetId});
    assert.deepEqual(replanned.frame!.assetReferences![assetId].assetRevisionIds,{girl:'girl-ref'});
});
test('角色提取不会阻塞氛围图设计，重复的氛围图设计仍受保护', async t=>{
    const f=await fixture(t);
    const deferred=()=>{
        let resolve!:()=>void;
        const promise=new Promise<void>(done=>{resolve=done;});
        return {promise,resolve};
    };
    const roleStarted=deferred(),releaseRole=deferred();
    const atmosphereStarted=deferred(),releaseAtmosphere=deferred();
    f.setRun(async prompt=>{
        if(prompt.includes('只从当前完整剧本提取出镜角色')){
            roleStarted.resolve();
            await releaseRole.promise;
            return {text:JSON.stringify({characters:[{name:'女孩',description:'短发女孩',quote:'女孩走进教室',aliases:[]}]})};
        }
        atmosphereStarted.resolve();
        await releaseAtmosphere.promise;
        return {text:JSON.stringify({images:[{prompt:'晨光照亮教室木桌。',reference_asset_ids:['girl']}]})};
    });
    const projectId=f.project.id;
    const role=f.call('frame.asset.requirements.extract',{projectId});
    let atmosphere:Promise<Prepared>|undefined;
    try{
        await Promise.race([roleStarted.promise,role]);
        atmosphere=f.call<Prepared>('frame.atmosphere.prepare',{projectId});
        await Promise.race([atmosphereStarted.promise,atmosphere]);
        await assert.rejects(f.call('frame.atmosphere.prepare',{projectId}),/已有氛围图正在设计/);
    }finally{
        releaseAtmosphere.resolve();
        releaseRole.resolve();
        await Promise.allSettled([role,atmosphere]);
    }
    assert.equal((await atmosphere)!.assetIds.length,1);
});
test('重新生成图片复用当前提示词，不把已采用旧图当作改图基图', async (t) => {
    const f = await fixture(t);
    const before = f.store.get<ProductionProject>('project', f.project.id)!;
    const task = await f.call<ProductionTask>('assets.generate', { projectId: f.project.id, assetId: 'girl', reroll: true });
    assert.equal(task.sourcePrompt, '女孩形象');
    assert.deepEqual(task.inputImagePaths, []);
    assert.deepEqual(task.inputRevisionIds, []);
    for (let index = 0; index < 100 && f.store.get<ProductionTask>('task', task.id)!.status !== 'completed'; index++)
        await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.store.get<ProductionTask>('task', task.id)!.status, 'completed');
    assert.equal(f.images.at(-1)!.references.length, 0);
    const after = f.store.get<ProductionProject>('project', f.project.id)!;
    const girl = after.assets.find(asset => asset.id === 'girl')!;
    assert.equal(girl.adoptedRevisionId, before.assets.find(asset => asset.id === 'girl')!.adoptedRevisionId, '重新生成只新增候选，不自动采用');
    assert.equal(girl.revisions.length, 2);
    const submissions = f.images.length;
    await assert.rejects(f.call('assets.generate', { projectId: f.project.id, assetId: 'girl', reroll: true, revisionId: 'girl-ref' }), /重新生成不能同时指定/);
    assert.equal(f.images.length, submissions);
});
test('重生成按已编写提示词的顺序保留指定基图和上传角色图', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    const uploadPath = path.join(path.dirname(f.ref), 'role-upload.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#123' } }).png().toFile(uploadPath);
    const girl = project.assets.find(asset => asset.id === 'girl')!;
    girl.prompt = '@图片1 是基图，@图片2 仅参考外套。';
    girl.promptPlan = { fingerprint: 'plan', prompt: girl.prompt, imageBasis: {
        revisionId: 'girl-ref', explicitRevision: true, hashes: await Promise.all([f.ref, uploadPath].map(file => promptFileHash(file))),
    } };
    project.frame!.creativeReferences = [{ id: 'role-upload', type: 'character', name: '外套', note: '', scope: 'asset', imagePath: uploadPath }];
    project.frame!.assetReferences = { girl: { assetIds: [], notes: '', creativeReferenceIds: ['role-upload'], excludedProjectCreativeReferenceIds: [] } };
    f.store.put('project', project.id, project);
    const task = await f.call<ProductionTask>('assets.generate', { projectId: project.id, assetId: 'girl', reroll: true });
    assert.deepEqual(task.inputImagePaths, [f.ref, uploadPath]);
    assert.deepEqual(task.inputRevisionIds, ['girl-ref']);
});
test('仅有场景参考图时保留分镜内的图片编号', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    project.assets = [];
    project.shots[0].assetIds = [];
    project.frame!.creativeReferences = [{ id: 'scene-only', type: 'scene', name: '教室', note: '', scope: 'project', imagePath: f.ref }];
    f.store.put('project', project.id, project);
    f.setOutput(JSON.stringify({ images: [{ name: '窗边', description: '', prompt: '第一格沿@图片1 的前景窗框低角度看向木桌。', reference_asset_ids: [] }] }));
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: project.id });
    const asset = prepared.project.assets.find(item=>item.id===prepared.assetIds[0])!;
    assert.match(asset.prompt, /第一格沿@图片1/);
    assert.deepEqual(prepared.project.frame!.assetReferences![asset.id].creativeReferenceIds, ['scene-only']);
});
test('删除旧氛围图再上传场景后，仍按当前分场带入已采用的角色母图', async (t) => {
    const f=await fixture(t);
    const first=await f.call<Prepared>('frame.atmosphere.prepare',{projectId:f.project.id});
    await f.call('frame.asset.remove',{projectId:f.project.id,assetId:first.assetIds[0]});

    const project=f.store.get<ProductionProject>('project',f.project.id)!;
    project.assets[0].name='红衣女孩';
    project.assets[0].aliases=['女孩'];
    project.assets.push({...structuredClone(project.assets[0]),id:'unused',name:'未出场角色',aliases:[]});
    project.shots[0].assetIds=[];
    project.shots[0].sourceBreakdownShotId='B1';
    project.frame!.selectedBreakdownId='current';
    project.frame!.breakdownCandidates=[{
        id:'current', title:'教室', createdAt:'', sourceText:project.script, scriptSignature:frameScriptSignature(project),
        settings:{count:1,targetDurationSec:10,density:'balanced',pacing:{stage_weights:[100]}},
        output:{ schema_version:'1.0', title:'教室', logline:'女孩走进教室', estimated_duration_sec:10,
            characters:[{id:'C1',name:'女孩',description:'走进教室',source_ids:[]}], locations:[],props:[],notes:[],
            scenes:[{id:'S1',heading:'教室',source_ids:[],location_id:null,character_ids:['C1'],prop_ids:[],action:'女孩走进教室',dialogue:[],sound:[]}],
            shots:[{id:'B1',scene_id:'S1',source_ids:[],duration_sec:10,visual:'女孩走进教室',character_ids:['C1'],dialogue:[],sound:[],continuity:''}],
        },
    }];
    f.store.put('project',project.id,project);
    const scenePath=path.join(path.dirname(f.ref),'classroom.png');
    const rolePath=path.join(path.dirname(f.ref),'girl-new.png');
    await sharp({create:{width:32,height:16,channels:3,background:'#789'}}).png().toFile(scenePath);
    await sharp({create:{width:16,height:24,channels:3,background:'#933'}}).png().toFile(rolePath);
    await f.call('frame.references.upload',{projectId:project.id,path:scenePath,type:'scene',name:'教室'});
    await f.call('assets.upload',{projectId:project.id,assetId:'girl',path:rolePath});
    f.setOutput(JSON.stringify({images:[{name:'教室氛围',prompt:'女孩走进教室，侧光照亮木桌。',reference_asset_ids:[]}]}));
    const planned=await f.call<Prepared>('frame.atmosphere.prepare',{projectId:project.id});
    const assetId=planned.assetIds[0],refs=planned.project.frame!.assetReferences![assetId];
    const request=JSON.parse(f.requests.at(-1)!.prompt.split('创作资料：\n')[1]);
    assert.deepEqual(request.selectable_reference_ids,['girl']);
    assert.deepEqual(refs.assetIds,['girl']);
    assert.notEqual(refs.assetRevisionIds?.girl,'girl-ref');
    assert.equal(refs.creativeReferenceIds?.length,1);
    assert.deepEqual(planned.project.shots[0].assetIds,[]);
    const task=await f.call<ProductionTask>('frame.asset.generate',{projectId:project.id,assetId});
    assert.deepEqual(task.inputAssetReferenceIds,['girl']);
    assert.deepEqual(task.inputCreativeReferenceIds,refs.creativeReferenceIds);
    assert.equal(task.frozenImageInputs?.length,2);
    const submitted=await Promise.all(task.frozenImageInputs!.map(input=>fs.readFile(input.path)));
    assert.deepEqual(submitted,[await fs.readFile(scenePath),await fs.readFile(rolePath)]);
    for(let index=0;index<100&&f.store.get<ProductionTask>('task',task.id)?.status!=='completed';index++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.equal(f.store.get<ProductionTask>('task',task.id)?.status,'completed');
    const original=f.store.get<ProductionProject>('project',project.id)!.assets.find(item=>item.id===assetId)!;
    const prompt='沿用@图片1的教室和@图片2的角色，改为夜间窗光。';
    const edited=await f.call<ProductionProject>('assets.update',{projectId:project.id,assetId,patch:{prompt},expected:{prompt:original.prompt}});
    const editedAsset=edited.assets.find(item=>item.id===assetId)!;
    assert.deepEqual(editedAsset.promptPlan?.imageBasis,original.promptPlan?.imageBasis);
    assert.deepEqual(editedAsset.revisions,original.revisions);
    const next=await f.call<ProductionTask>('assets.generate',{projectId:project.id,assetId,reviewedPrompt:prompt});
    assert.equal(next.prompt,prompt);
    assert.deepEqual(next.inputImagePaths,task.inputImagePaths);
    assert.deepEqual(next.inputRevisionIds,task.inputRevisionIds);
    assert.deepEqual(next.frozenImageInputs?.map(input=>input.hash),task.frozenImageInputs!.map(input=>input.hash));
});
test('排队和原任务重试仍使用已冻结的图片字节', async (t) => {
    const f=await fixture(t);
    const original=await fs.readFile(f.ref),replacement=await sharp({create:{width:16,height:16,channels:3,background:'#732'}}).png().toBuffer();
    f.setRun(async()=>{await fs.writeFile(f.ref,replacement);return {text:JSON.stringify({prompt:'@图片1 仅参考角色身份。'})};});
    const task=await f.call<ProductionTask>('assets.generate',{projectId:f.project.id,assetId:'girl'});
    for(let index=0;index<100&&!f.images.length;index++)await new Promise(resolve=>setTimeout(resolve,5));
    assert.deepEqual(await fs.readFile(f.images[0].references[0]),original);
    for(let index=0;index<100&&f.store.get<ProductionTask>('task',task.id)?.status!=='completed';index++)await new Promise(resolve=>setTimeout(resolve,5));
    const completed=f.store.get<ProductionTask>('task',task.id)!;
    assert.equal(completed.status,'completed');
    f.store.put('task',task.id,{...completed,status:'failed',remoteResolution:'failed'});
    const retry=await f.call<ProductionTask>('tasks.retry',{id:task.id});
    assert.deepEqual(await fs.readFile(retry.frozenImageInputs![0].path),original);
});
test('氛围图提示词提到角色时会补齐角色参考，重新设计也恢复当前相关角色', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    const boyPath = path.join(path.dirname(f.ref), 'boy.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#123' } }).png().toFile(boyPath);
    project.assets.push({ id: 'boy', kind: 'character', name: '男孩', description: '灰色外套', prompt: '男孩', adoptedRevisionId: 'boy-ref', revisions: [{ id: 'boy-ref', number: 1, imagePath: boyPath, prompt: '', changeRequest: '', createdAt: '' }] });
    project.shots[0].assetIds = ['girl', 'boy'];
    f.store.put('project', project.id, project);
    f.setOutput(JSON.stringify({ images: [{ name: '女孩和男孩', description: '', prompt: '女孩和男孩坐在教室木桌前，蓝外套与灰外套清楚可见，窗侧晨光落在桌面，电影单幅画面。', reference_asset_ids: ['boy'] }] }));
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 });
    const atmosphereId = prepared.assetIds[0];
    const refs = prepared.project.frame!.assetReferences![atmosphereId];
    assert.deepEqual(new Set(refs.assetIds), new Set(['girl', 'boy']));
    const atmospherePrompt = prepared.project.assets.find(asset => asset.id === atmosphereId)!.prompt;
    assert.match(atmospherePrompt, /@图片\d+「女孩」/);
    assert.match(atmospherePrompt, /@图片\d+「男孩」/);
    const request = JSON.parse(f.requests[0].prompt.split('创作资料：\n')[1]);
    assert.deepEqual(new Set(request.selectable_reference_ids), new Set(['girl', 'boy']));
    assert.equal(f.requests[0].images.length, 2);
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: f.project.id, assetId: atmosphereId });
    assert.equal(task.inputImagePaths?.length, 2);
    assert.deepEqual(new Set(task.inputAssetReferenceIds), new Set(['girl', 'boy']));
    for (let index = 0; index < 100 && f.store.get<ProductionTask>('task', task.id)!.status !== 'completed'; index++)
        await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.store.get<ProductionTask>('task', task.id)!.status, 'completed');
    const before = f.requests.length;
    await f.call('frame.asset.plan', { projectId: f.project.id, assetId: atmosphereId });
    assert.equal(f.requests.length, before + 1);
    const redesigned = f.store.get<ProductionProject>('project', f.project.id)!;
    assert.deepEqual(new Set(redesigned.frame!.assetReferences![atmosphereId].assetIds), new Set(['girl', 'boy']));
});
test('氛围图未固定版本的依赖默认选采用图，保存参考仍保留明确指定的历史版本', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    const original = path.join(path.dirname(f.ref), 'original.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#321' } }).png().toFile(original);
    const girl = project.assets.find(asset => asset.id === 'girl')!;
    girl.referenceRevisionId = 'original';
    girl.revisions.push({ id: 'original', number: 2, imagePath: original, prompt: '原始图', changeRequest: '', createdAt: '' });
    const assetId = 'manual-atmosphere';
    project.assets.push({ id: assetId, kind: 'scene', purpose: 'atmosphere', sourceEpisodeId: project.id, name: '氛围', description: '', prompt: '女孩坐在窗边', revisions: [] });
    project.frame!.assetReferences = { [assetId]: { assetIds: ['girl'], notes: '' } };
    f.store.put('project', project.id, project);
    const task = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId });
    assert.deepEqual(task.inputImagePaths, [f.ref]);
    for (let index = 0; index < 100 && f.store.get<ProductionTask>('task', task.id)!.status !== 'completed'; index++)
        await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.store.get<ProductionTask>('task', task.id)!.status, 'completed');
    const saved = await f.call<ProductionProject>('frame.asset.updateReferences', { projectId: project.id, assetId, referenceAssetIds: ['girl'] });
    assert.deepEqual(saved.frame!.assetReferences![assetId].assetRevisionIds, { girl: 'girl-ref' });
    const pinned = await f.call<ProductionProject>('frame.asset.updateReferences', { projectId: project.id, assetId, referenceAssetIds: ['girl'], assetRevisionIds: { girl: 'original' } });
    assert.deepEqual(pinned.frame!.assetReferences![assetId].assetRevisionIds, { girl: 'original' });
    const historical = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId });
    assert.deepEqual(historical.inputImagePaths, [original]);
});
test('氛围设计不把未采用的原始参考图片当作已采用资产', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    const girl = project.assets.find(asset => asset.id === 'girl')!;
    girl.referenceRevisionId = 'girl-ref';
    delete girl.adoptedRevisionId;
    f.store.put('project', project.id, project);
    f.setOutput(JSON.stringify({ images: [{ prompt: '窗侧光照亮空教室', reference_asset_ids: [] }] }));
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: project.id, count: 1 });
    assert.deepEqual(f.requests.at(-1)!.images, []);
    assert.deepEqual(prepared.project.frame!.assetReferences![prepared.assetIds[0]].assetIds, []);
});
test('氛围设计保留长名称、完整描述及超出请求数量的候选', async (t) => {
    const f = await fixture(t);
    const name = '完整方案名称'.repeat(30) + '名称末尾';
    const description = '完整空间与光影描述。'.repeat(1100) + '描述末尾';
    const plans = [{ name, description, prompt: '窗光落在木桌上', reference_asset_ids: ['girl'] }, { name: '另一方案', description, prompt: '完整留档的傍晚构图', reference_asset_ids: [] }];
    f.setOutput(JSON.stringify({ images: plans }));
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 });
    const asset = prepared.project.assets.find(item => item.id === prepared.assetIds[0])!;
    assert.equal(asset.name, name);
    assert.equal(asset.description, description);
    const receipt = f.store.list<{
        kind: string;
        raw: string;
        plans: Array<{
            name: string;
            description: string;
        }>;
        appliedPlanIndices: number[];
        deferredPlanIndices: number[];
    }>('frame-content-candidate').find(item => item.kind === 'atmosphere-plan')!;
    assert.equal(receipt.raw, JSON.stringify({ images: plans }));
    assert.equal(receipt.plans.length, 2);
    assert.equal(receipt.plans[1].description, description);
    assert.deepEqual(receipt.appliedPlanIndices, [0]);
    assert.deepEqual(receipt.deferredPlanIndices, [1]);
});
test('氛围规划只上传当前镜头实际使用的资产图，不把整个资产库作为图片参考', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    for (let index = 0; index < 21; index++)
        project.assets.push({ id: `prop-${index}`, kind: 'prop', purpose: 'prop', name: `道具 ${index}`, description: `完整描述 ${index}`, prompt: '道具', adoptedRevisionId: `revision-${index}`, revisions: [{ id: `revision-${index}`, number: 1, imagePath: f.ref, prompt: '', changeRequest: '', createdAt: '' }] });
    f.store.put('project', project.id, project);
    f.setOutput(JSON.stringify({ images: [{ prompt: '女孩坐在窗边，晨光与安静教室形成氛围', reference_asset_ids: ['girl'] }] }));
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: project.id, count: 1 });
    const request = JSON.parse(f.requests.at(-1)!.prompt.split('创作资料：\n')[1]);
    assert.equal(f.requests.at(-1)!.images.length, 1);
    assert.deepEqual(request.references.map((item: {
        id: string;
    }) => item.id), ['girl']);
    assert.deepEqual(request.selectable_reference_ids, ['girl']);
    assert.deepEqual(request.assets.map((item: {
        id: string;
    }) => item.id), ['girl']);
    assert.deepEqual(prepared.project.frame!.assetReferences![prepared.assetIds[0]].assetIds, ['girl']);
});
test('无关资产重新生成期间不会锁住氛围图，也不会令已完成的氛围方案失效', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    project.assets.push({ id: 'unused-prop', kind: 'prop', name: '未入镜道具', description: '只在资料库中', prompt: '旧提示词', adoptedRevisionId: 'unused-v1', revisions: [{ id: 'unused-v1', number: 1, imagePath: f.ref, prompt: '旧提示词', changeRequest: '', createdAt: '' }] });
    f.store.put('project', project.id, project);
    f.setRun(async () => {
        const current = f.store.get<ProductionProject>('project', project.id)!;
        current.shots[0].videoPath='new-video.mp4';
        current.shots[0].adoptedTaskId='new-video';
        const asset = current.assets.find(item => item.id === 'unused-prop')!;
        asset.revisions.push({ id: 'unused-v2', number: 2, imagePath: f.ref, prompt: '新候选', changeRequest: '', createdAt: '' });
        f.store.put('project', current.id, current);
        return { text: JSON.stringify({ images: [{ prompt: '女孩坐在安静教室里，晨光柔和', reference_asset_ids: ['girl'] }] }) };
    });
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: project.id, count: 1 });
    assert.equal(prepared.assetIds.length, 1);
    const request = JSON.parse(f.requests.at(-1)!.prompt.split('创作资料：\n')[1]);
    assert.deepEqual(request.references.map((item: {
        id: string;
    }) => item.id), ['girl']);
    assert.ok(!request.assets.some((item: {
        id: string;
    }) => item.id === 'unused-prop'));
});
test('氛围规划引用未知资产时保留完整候选和原项目并可重新设计', async (t) => {
    const f = await fixture(t);
    const raw = JSON.stringify({ images: [{ prompt: '保留完整候选文字', reference_asset_ids: ['missing-reference'] }] });
    f.setOutput(raw);
    await assert.rejects(f.call('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 }), /未选中的资产图片.*missing-reference/);
    assert.equal(f.store.get<ProductionProject>('project', f.project.id)!.assets.filter(asset => asset.purpose === 'atmosphere').length, 0);
    assert.ok(f.store.list<{
        raw?: string;
    }>('frame-content-candidate').some(item => item.raw === raw));
    f.setOutput(JSON.stringify({ images: [{ prompt: '重新设计的窗边画面', reference_asset_ids: ['girl'] }] }));
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 });
    assert.equal(prepared.assetIds.length, 1);
});
test('默认生成新氛围图不会把上一版氛围图当作第一构图参考', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    const previous = path.join(path.dirname(f.ref), 'old-atmosphere.png');
    await sharp({ create: { width: 16, height: 16, channels: 3, background: '#456' } }).png().toFile(previous);
    project.assets.push({ id: 'old-atmosphere', kind: 'scene', purpose: 'atmosphere', sourceEpisodeId: project.id, frameLayout: 'single', name: '旧氛围', description: '旧构图', prompt: '旧氛围画面', adoptedRevisionId: 'old-revision', revisions: [{ id: 'old-revision', number: 1, imagePath: previous, prompt: '旧氛围画面', changeRequest: '', createdAt: '' }] });
    project.frame!.assetReferences = { [`${project.id}`]: { assetIds: ['girl'], notes: '' }, 'old-atmosphere': { assetIds: ['girl'], notes: '' } };
    f.store.put('project', project.id, project);
    await f.call('settings.save', { image: { provider: 'openai', baseUrl: 'https://fixture.test/v1', model: 'fixture-image', apiKey: 'fixture-key' } });
    let images: string[] = [];
    f.setRun(undefined);
    const originalCall = f.call;
    const task = await originalCall<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: 'old-atmosphere' });
    // The fixture adapter records the actual references used by the finished task.
    for (let index = 0; index < 100 && f.store.get<ProductionTask>('task', task.id)!.status !== 'completed'; index++)
        await new Promise(resolve => setTimeout(resolve, 5));
    images = f.store.get<ProductionTask>('task', task.id)!.inputImagePaths || [];
    assert.ok(images.includes(f.ref));
    assert.ok(!images.includes(previous), '上一版氛围图只能作为显式历史版本输入');
    const edit = await f.call<ProductionTask>('frame.asset.generate', { projectId: project.id, assetId: 'old-atmosphere', revisionId: 'old-revision', changeRequest: '把炉光调得更冷' });
    assert.deepEqual(edit.inputImagePaths, [previous, f.ref], '明确修改要求仍以所选旧版和新参考共同提交');
});
test('氛围图重设计从资产选择参考，保留当前编辑稿与显式历史版本', async (t) => {
    const f = await fixture(t);
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 });
    const assetId = prepared.assetIds[0];
    const saved = f.store.get<ProductionProject>('project', f.project.id)!;
    const asset = saved.assets.find(item => item.id === assetId)!;
    const cupImage = path.join(path.dirname(f.ref), 'cup-selected.png');
    await sharp({ create: { width: 18, height: 18, channels: 3, background: '#734' } }).png().toFile(cupImage);
    saved.assets.push({ id: 'cup', kind: 'prop', name: '杯子', description: '陶杯', prompt: '杯子', adoptedRevisionId: 'cup-v1', revisions: [{ id: 'cup-v1', number: 1, imagePath: cupImage, prompt: '杯子', changeRequest: '', createdAt: '' }] });
    asset.prompt = '用户修改稿：女孩伏在窗边木桌上，右侧蓝光映出外套纹理，保留桌面斜线构图。';
    asset.revisions = [{ id: 'old', number: 1, imagePath: f.ref, prompt: '历史图的旧构图', changeRequest: '', createdAt: '' }];
    asset.adoptedRevisionId = 'old';
    f.store.put('project', saved.id, saved);
    f.setOutput(JSON.stringify({ images: [{ prompt: '保留用户修改的窗边木桌构图，以@图片1为光线和材质参考。', reference_asset_ids: ['girl'] }] }));
    const planned = await f.call<ProductionProject>('frame.asset.plan', { projectId: saved.id, assetId, notes: '保留我修改的构图' });
    const last = f.requests.at(-1)!;
    assert.equal(last.images.length, 1);
    assert.match(last.images[0], /atmosphere-planning-v1-/);
    const request = JSON.parse(last.prompt.split('创作资料：\n')[1]);
    assert.equal(request.current_design, asset.prompt);
    assert.deepEqual(request.references.map((item: {
        id: string;
        image: number;
    }) => [item.id, item.image]), [['girl', 1]]);
    assert.deepEqual(request.selectable_reference_ids, ['girl'], '单张重设计只公开本氛围版本已选择的参考资产');
    assert.ok(!request.assets.some((item: {
        id: string;
    }) => item.id === 'cup'), '未入镜且未显式选择的库内资产不进入本次方案或图片参考');
    assert.deepEqual(planned.frame!.assetReferences![assetId], { assetIds: ['girl'], assetRevisionIds: { girl: 'girl-ref' }, notes: '保留我修改的构图' });
    assert.equal(planned.assets.find(item => item.id === assetId)!.adoptedRevisionId, 'old');
    const task = await f.call<ProductionTask>('assets.generate', { projectId: saved.id, assetId });
    for (let index = 0; index < 100 && f.store.get<ProductionTask>('task', task.id)!.status !== 'completed'; index++)
        await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(f.store.get<ProductionTask>('task', task.id)!.status, 'completed');
    assert.deepEqual(f.images.at(-1)!.references, task.frozenImageInputs?.map(input=>input.path));
    assert.deepEqual(task.frozenImageInputs?.map(input=>input.hash), [await promptFileHash(f.ref)]);
    const again = await f.call<ProductionProject>('frame.asset.plan', { projectId: saved.id, assetId, revisionId: 'old' });
    assert.equal(f.requests.at(-1)!.images.length, 2);
    assert.ok(f.requests.at(-1)!.images.every(image => /atmosphere-planning-v1-/.test(image)));
    const explicit = JSON.parse(f.requests.at(-1)!.prompt.split('创作资料：\n')[1]);
    assert.deepEqual(explicit.references.map((item: {
        kind: string;
        image: number;
    }) => [item.kind, item.image]), [['asset', 1], ['previous_version', 2]]);
    assert.deepEqual(explicit.selectable_reference_ids, ['girl']);
    assert.deepEqual(again.frame!.assetReferences![assetId], { assetIds: ['girl'], assetRevisionIds: { girl: 'girl-ref' }, notes: '保留我修改的构图' });
    const batch = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: saved.id, count: 1 });
    assert.deepEqual(batch.project.frame!.assetReferences![assetId].assetIds, ['girl']);
    assert.notEqual(batch.assetIds[0], assetId);
    assert.equal(JSON.parse(f.requests.at(-1)!.prompt.split('创作资料：\n')[1]).current_designs, undefined);
    await f.call('frame.asset.updateReferences', { projectId: saved.id, assetId, referenceAssetIds: ['girl'], creativeReferenceIds: [], notes: '' });
    f.setOutput(JSON.stringify({ images: [{ prompt: '只依据剧本与资产文字重新设计窗边木桌画面。', reference_asset_ids: [] }] }));
    await f.call('frame.asset.plan', { projectId: saved.id, assetId });
    assert.equal(f.requests.at(-1)!.images.length, 1);
    assert.match(f.requests.at(-1)!.images[0], /atmosphere-planning-v1-/);
    await assert.rejects(f.call('frame.asset.plan', { projectId: saved.id, assetId, revisionId: 'missing' }), /找不到所选/);
});
test('无原图也按剧本和资产文字设计；单图重设计仅更新本图并保持参考用途', async (t) => {
    const f = await fixture(t);
    const seed = f.store.get<ProductionProject>('project', f.project.id)!;
    delete seed.assets[0].adoptedRevisionId;
    seed.frame!.creativeReferences = [];
    f.store.put('project', seed.id, seed);
    f.setOutput('窗外阴影与桌面暖光交织的单幅电影氛围画面。');
    const initial = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 });
    assert.equal(initial.assetIds.length, 1);
    assert.deepEqual(f.requests[0].images, []);
    assert.match(f.requests[0].prompt, /蓝色外套/);
    f.setOutput('{"prompt":"暴雨后的窗边，湿润反光与宁静的人物姿态。"}');
    const result = await f.call<ProductionProject>('frame.asset.plan', { projectId: f.project.id, assetId: initial.assetIds[0], notes: '突出雨后光泽' });
    assert.equal(result.assets.filter(asset => asset.purpose === 'atmosphere').length, 1);
    assert.match(result.assets.find(asset => asset.id === initial.assetIds[0])!.prompt, /暴雨后/);
    assert.equal(result.frame!.assetReferences?.[initial.assetIds[0]].notes, '突出雨后光泽');
});
test('氛围图没有关联参考资产时忽略模型误报的图片编号并继续文字设计', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    const assetId = 'manual-empty-atmosphere';
    project.assets.push({ id: assetId, kind: 'scene', purpose: 'atmosphere', sourceEpisodeId: project.id, name: '空参考氛围', description: '', prompt: '女孩站在窗边', revisions: [] });
    project.frame!.assetReferences = { [assetId]: { assetIds: [], notes: '' } };
    project.shots[0].assetIds = [];
    f.store.put('project', project.id, project);
    f.setOutput(JSON.stringify({ images: [{ prompt: '女孩站在窗边，以@图片1的构图为基础。', reference_asset_ids: ['missing-image'] }] }));
    const result = await f.call<ProductionProject>('frame.asset.plan', { projectId: project.id, assetId });
    const saved = result.assets.find(asset => asset.id === assetId)!;
    assert.deepEqual(result.frame!.assetReferences![assetId].assetIds, []);
    assert.doesNotMatch(saved.prompt, /@图片/);
    assert.match(saved.prompt, /参考资产/);
});
test('氛围联系表纳入当前角色资产后重排图片编号，无效编号保留候选且不覆盖当前方案', async (t) => {
    const f = await fixture(t);
    const project = f.store.get<ProductionProject>('project', f.project.id)!;
    const boyImage = path.join(path.dirname(f.ref), 'boy.png');
    await sharp({ create: { width: 18, height: 18, channels: 3, background: '#734' } }).png().toFile(boyImage);
    project.assets.push({ id: 'boy', kind: 'character', name: '男孩', description: '灰外套', prompt: '男孩', adoptedRevisionId: 'boy-v1', revisions: [{ id: 'boy-v1', number: 1, imagePath: boyImage, prompt: '男孩', changeRequest: '', createdAt: '' }] });
    project.shots[0].assetIds.push('boy');
    f.store.put('project', project.id, project);
    f.setOutput(JSON.stringify({ images: [{ prompt: '以@图片2中的男孩为主体，窗侧光照亮他的灰色外套。', character_asset_ids: ['boy'], reference_asset_ids: ['boy'] }] }));
    const prepared = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: project.id, count: 1 });
    assert.equal(f.requests[0].images.length, 2);
    assert.ok(f.requests[0].images.every(image => /atmosphere-planning-v1-/.test(image)));
    const asset = prepared.project.assets.find(item => item.id === prepared.assetIds[0])!;
    assert.match(asset.prompt, /分镜画面：\n以@图片1中的男孩为主体，窗侧光照亮他的灰色外套。/);
    assert.match(asset.prompt, /@图片1「男孩」/);
    assert.match(asset.prompt, /@图片2「女孩」/);
    assert.deepEqual(new Set(prepared.project.frame!.assetReferences![asset.id].assetIds), new Set(['girl', 'boy']));
    f.setOutput(JSON.stringify({ images: [{ prompt: '引用@图片9但并不存在这张图', reference_asset_ids: ['boy'] }] }));
    await assert.rejects(f.call('frame.asset.plan', { projectId: project.id, assetId: asset.id }), /未选用的图片 9.*候选已保留/);
    assert.equal(f.store.get<ProductionProject>('project', project.id)!.assets.find(item => item.id === asset.id)!.prompt, asset.prompt);
    assert.ok(f.store.list<{
        raw: string;
    }>('frame-content-candidate').some(item => item.raw.includes('@图片9')));
});
test('失败和并发变更保留资产及候选，旧未决图片仅阻止重复提交', async (t) => {
    const f = await fixture(t);
    const first = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 });
    const before = structuredClone(f.store.get<ProductionProject>('project', first.project.id)!.assets);
    f.setRun(async () => { throw Error('fixture disconnected'); });
    await assert.rejects(f.call('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 }), /fixture disconnected/);
    assert.deepEqual(f.store.get<ProductionProject>('project', f.project.id)!.assets, before);
    f.setRun(undefined);
    f.setOutput('');
    await assert.rejects(f.call('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 }), /没有返回/);
    f.setRun(async () => { const latest = f.store.get<ProductionProject>('project', f.project.id)!; latest.assets[0].description = '用户新修改'; f.store.put('project', latest.id, latest); return { text: '{"prompt":"保留候选但不覆盖编辑"}' }; });
    await assert.rejects(f.call('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 }), /设计期间/);
    assert.equal(f.store.get<ProductionProject>('project', f.project.id)!.assets[0].description, '用户新修改');
    assert.ok(f.store.list<{
        raw: string;
    }>('frame-content-candidate').some(item => item.raw.includes('保留候选')));
    f.setRun(undefined);
    f.setOutput('{"prompt":"再次设计，证明忙状态已释放"}');
    await f.call('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 });
    f.store.put('task', 'unresolved', { id: 'unresolved', projectId: f.project.id, targetId: first.assetIds[0], kind: 'image', status: 'unknown', submissionState: 'unknown' });
    const count = f.requests.length;
    f.setOutput('{"prompt":"旧任务待核对期间写的新稿"}');
    const revised=await f.call<ProductionProject>('frame.asset.plan', { projectId: f.project.id, assetId:first.assetIds[0] });
    assert.match(revised.assets.find(asset=>asset.id===first.assetIds[0])!.prompt,/旧任务待核对期间写的新稿/);
    assert.equal(f.requests.length, count+1);
    const existing=await f.call<ProductionTask>('frame.asset.generate',{projectId:f.project.id,assetId:first.assetIds[0]});
    assert.equal(existing.id,'unresolved');
    assert.equal(f.images.length,0);
});

test('不可读场景只提供文字，不登记为图片附件；保存的图片编号不会追随之后的参考编辑', async t=>{
    const f=await fixture(t);
    const project=f.store.get<ProductionProject>('project',f.project.id)!;
    const damaged=path.join(path.dirname(f.ref),'damaged-scene.png');
    await fs.writeFile(damaged,'Not a decodable image');
    project.frame!.creativeReferences=[
        {id:'missing-scene',type:'scene',name:'场景',note:'保留灰墙',scope:'project',imagePath:path.join(path.dirname(f.ref),'missing.png')},
        {id:'damaged-scene',type:'scene',name:'损坏场景图',note:'保留窗外逆光',scope:'project',imagePath:damaged},
    ];
    f.store.put('project',project.id,project);
    f.setOutput(JSON.stringify({images:[{name:'氛围',reference_asset_ids:['girl'],panels:[{number:1,description:'女孩在窗边'}],character_locks:[{asset_id:'girl',reference:'@图片1',identity_anchor:'无手掌',movement:'以细足移动',forbidden_additions:'不补画人手'}]}]}));
    const planned=await f.call<Prepared>('frame.atmosphere.prepare',{projectId:project.id,count:1});
    const assetId=planned.assetIds[0],asset=planned.project.assets.find(item=>item.id===assetId)!;
    assert.match(asset.prompt,/无手掌；表演与移动：以细足移动；结构限制：不补画人手/);
    assert.deepEqual(asset.promptPlan?.imageBasis?.inputs?.skippedSceneReferenceNames,['场景','损坏场景图']);
    assert.equal(planned.project.frame!.assetReferences![assetId].creativeReferenceIds,undefined);
    const request=JSON.parse(f.requests.at(-1)!.prompt.split('创作资料：\n')[1]);
    assert.equal(request.scene_references[0].description,'保留灰墙');
    assert.equal(request.scene_references[0].image,null);
    assert.equal(request.scene_references[1].description,'保留窗外逆光');
    assert.equal(request.scene_references[1].image,null);
    assert.equal(f.requests.at(-1)!.images.length,1);
    await f.call('frame.asset.updateReferences',{projectId:project.id,assetId,referenceAssetIds:[]});
    const task=await f.call<ProductionTask>('assets.generate',{projectId:project.id,assetId,reviewedPrompt:asset.prompt});
    assert.deepEqual(task.inputImagePaths,[f.ref]);
    assert.match(task.prompt,/@图片1/);
});

test('氛围设计指出损坏的角色图版本，恢复后可重新设计',async t=>{
    const f=await fixture(t);
    const original=await fs.readFile(f.ref);
    await fs.writeFile(f.ref,'Not a decodable role image');
    const request={projectId:f.project.id,count:1};
    await assert.rejects(f.call('frame.atmosphere.prepare',request),/角色「女孩」的参考图 V1 无法读取或处理.*另选图片版本/);
    assert.equal(f.requests.length,0);
    assert.equal(f.images.length,0);
    await fs.writeFile(f.ref,original);
    const restored=await f.call<Prepared>('frame.atmosphere.prepare',request);
    const asset=restored.project.assets.find(item=>item.id===restored.assetIds[0])!;
    assert.deepEqual(asset.promptPlan?.imageBasis?.inputs?.referenceLabels,[{kind:'role',name:'女孩',version:1,imageIndex:1}]);
    assert.equal(f.requests.length,1);
});

test('氛围规划期间替换参考图内容时保留候选且不保存错误的图片依据', async t=>{
    const f=await fixture(t);
    f.setRun(async()=>{
        await sharp({create:{width:16,height:16,channels:3,background:'#918'}}).png().toFile(f.ref);
        return {text:'{"prompt":"依据替换前的图片"}'};
    });
    await assert.rejects(f.call('frame.atmosphere.prepare',{projectId:f.project.id,count:1}),/设计期间参考图片内容已变化/);
    assert.ok(f.store.list<{raw:string}>('frame-content-candidate').some(item=>item.raw.includes('依据替换前')));
    assert.equal(f.store.get<ProductionProject>('project',f.project.id)!.assets.some(asset=>asset.purpose==='atmosphere'),false);
});
test('氛围图按本集归属创建，不复用或引用其它分集的氛围图', async (t) => {
    const f = await fixture(t);
    const first = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: f.project.id, count: 1 });
    const another = await f.call<ProductionProject>('episodes.create', { projectId: f.project.id, title: '第二集' });
    const seed = f.store.get<ProductionProject>('project', another.id)!;
    seed.script = '女孩在夜晚的走廊中停下脚步。';
    seed.shots = [{ ...f.project.shots[0], scriptSegment: seed.script }];
    f.store.put('project', seed.id, seed);
    const second = await f.call<Prepared>('frame.atmosphere.prepare', { projectId: seed.id, count: 2 });
    assert.equal(second.assetIds.length, 2);
    assert.ok(!second.assetIds.includes(first.assetIds[0]));
    assert.ok(second.assetIds.every(id => second.project.assets.find(asset => asset.id === id)!.sourceEpisodeId === seed.id));
    const request = JSON.parse(f.requests.at(-1)!.prompt.split('创作资料：\n')[1]);
    assert.equal(request.source_script, seed.script);
    assert.ok(!request.assets.some((asset: {
        id: string;
    }) => asset.id === first.assetIds[0]));
    await assert.rejects(f.call('frame.asset.plan', { projectId: seed.id, assetId: first.assetIds[0] }), /只能设计当前集/);
    await assert.rejects(f.call('frame.asset.generate', { projectId: seed.id, assetId: first.assetIds[0] }), /所属分集/);
});
