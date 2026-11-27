import { fiveSceneFixture } from './helpers/five-scene-fixture';
import { classroomStageSheet, stationStageSheet } from './helpers/frame-stage-sheet-fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import AdmZip from 'adm-zip';
import { handleFrameContentAction, prepareFrameStageShots } from '../src/main/production/frame/content';
import { handleFrameImportAction } from '../src/main/production/frame/import';
import { handleFrameReferenceAction } from '../src/main/production/frame/reference-inputs';
import { frameSourceUnits, frameStageBudgets, normalizeFrameContentSettings, validateFrameSchema } from '../src/main/production/frame/content-validation';
import { frameScriptSignature, frameStageReady } from '../src/main/production/frame/state';
import { createFrameAssetLibrary } from '../src/main/production/frame/asset-library';
import { updateWorkspaceScript } from '../src/main/production/workspace-input';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import type { FrameBreakdownOutput } from '../src/shared/frame-types';
import { frameProductionContext } from '../src/main/production/frame/production-context';
import { frameAutomationInput } from '../src/main/production/frame/automation';
import { frameAssetDependencyRevision } from '../src/shared/frame-asset-state';
import { frameEffectiveCreativeReferenceIds } from '../src/shared/frame-references';
const script = '女孩走进教室，轻轻推开了窗户，让清晨的光线进入房间。\n女孩说：“今天从这里开始。”她将笔记本放在桌上。';
const stageRequest = (prompt: string) => JSON.parse(prompt.split('## 本次拆解请求数据\n')[1]);
async function fixture() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frame-content-'));
    const records = new Map<string, any>();
    const project: ProductionProject = { id: 'project-1', title: '测试', brief: '', styleGoal: '', script, scriptRevisions: [], assets: [], shots: [], timeline: [], references: [], musicVolume: .2, createdAt: '2026-01-01', updatedAt: '2026-01-01', projectFramework: { methodVersion: 1, version: 1, compiledAt: '', facts: [], openQuestions: [], workingAssumptions: [{ topic: '物理尺度与比例', value: '按项目尺寸表制作', basis: '项目设定', constraint: '同一画面保持比例' }], scaleAnchors: [{ name: '女孩', quantity: 1, lengthCm: 165, widthCm: 45, heightCm: 168, source: 'derived' }, { name: '教室', quantity: 1, lengthCm: 900, widthCm: 600, heightCm: 320, source: 'derived' }] }, frame: { version: 1, programs: [] } };
    records.set('project:project-1', structuredClone(project));
    const runtime = { root, uid: randomUUID, timestamp: () => new Date().toISOString(), busyProjects: new Set(), active: new Map<string, AbortController>(), isClosed: () => false, closeStoreWhenIdle: () => { },
        store: { put: (kind: string, id: string, value: unknown) => records.set(`${kind}:${id}`, structuredClone(value)), get: (kind: string, id: string) => structuredClone(records.get(`${kind}:${id}`)), list: (kind: string) => [...records].filter(([key]) => key.startsWith(kind + ':')).map(([, value]) => structuredClone(value)), transaction: (fn: () => unknown) => fn() },
        getProject: (id: unknown) => { const found = records.get(`project:${id}`); assert.ok(found); return structuredClone(found); },
        saveProject: (value: ProductionProject) => { records.set(`project:${value.id}`, structuredClone(value)); return value; },
        saveTask: (value: {
            id: string;
        }) => records.set(`task:${value.id}`, structuredClone(value)),
        projectRoot: (id: string) => path.join(root, id),
        assetOf: (value: ProductionProject, id: string) => { const asset = value.assets.find(asset => asset.id === id); assert.ok(asset); return asset; },
        options: { resourcesDir: path.resolve('resources'), emit: () => { }, core: { runProduction: async () => {
                    throw new Error('剧本生成已移除');
                } } },
    } as unknown as ProductionRuntime;
    return { runtime, records, root, project, close: () => fs.rm(root, { recursive: true, force: true }) };
}
function breakdown() { return { estimated_duration_sec: 15, characters: [{ id: 'C001', name: '女孩', description: '女孩', source_ids: ['S001', 'S002'] }], locations: [{ id: 'L001', name: '教室', description: '教室', source_ids: ['S001'] }], props: [], scenes: [{ id: 'SC001', source_ids: ['S001', 'S002'], location_id: 'L001', character_ids: ['C001'], prop_ids: [], dialogue: [{ speaker: '女孩', text: '今天从这里开始。', source_id: 'S002' }] }], shots: [{ id: 'SH001', scene_id: 'SC001', source_ids: ['S001'], duration_sec: 7, dialogue: [] }, { id: 'SH002', scene_id: 'SC001', source_ids: ['S002'], duration_sec: 8, dialogue: [{ speaker: '女孩', text: '今天从这里开始。', source_id: 'S002' }] }] }; }
function simpleRole(name:string,quote:string,aliases:string[]=[]){return {name,description:`${name}的画面描述`,quote,aliases};}
async function extractSimpleRoles(runtime:ProductionRuntime,projectId:string,characters:unknown[]){
    runtime.options.core.runProduction=async()=>({text:JSON.stringify({characters})});
    return await handleFrameContentAction('frame.asset.requirements.extract',{projectId},runtime) as ProductionProject & {
        frame:NonNullable<ProductionProject['frame']> & {characterExtractionWarnings?:string[]};
    };
}
test('simple role extraction saves supported cards and bounds warnings for skipped rows',async()=>{
    const f=await fixture();
    try {
        const project=f.runtime.getProject(f.project.id);
        project.frame!.assetWorkflow='simple';
        project.script='女孩走进教室。老师抬头看向女孩。';
        f.runtime.saveProject(project);
        const characters=[
            null,
            simpleRole('女孩','女孩走进教室'),
            {...simpleRole('教室','女孩走进教室'),kind:'scene'},
            simpleRole('女孩','女孩已经走出教室'),
            {...simpleRole('旁观者','老师抬头看向女孩'),aliases:[false]},
            {},
            simpleRole('老师','老师抬头看向女孩',['班主任']),
            [],
        ];
        const updated=await extractSimpleRoles(f.runtime,project.id,characters);
        assert.deepEqual(updated.assets.map(({name,description,prompt,aliases,purpose})=>({name,description,prompt,aliases,purpose})),[
            {name:'女孩',description:'女孩的画面描述',prompt:'女孩的画面描述',aliases:undefined,purpose:'identity'},
            {name:'老师',description:'老师的画面描述',prompt:'老师的画面描述',aliases:['班主任'],purpose:'identity'},
        ]);
        assert.equal(updated.assetLibrary,undefined);
        assert.deepEqual(updated.frame.characterExtractionWarnings,[
            '第 1 项已跳过：格式无效',
            '第 3 项已跳过：仅支持角色',
            '第 4 项已跳过：依据不在当前剧本中',
            '第 5 项已跳过：角色别名不能为空或过长',
            '另有 2 项已跳过',
        ]);
        assert.deepEqual(f.runtime.getProject(project.id).frame,updated.frame);
        assert.deepEqual(JSON.parse(f.runtime.store.list<{raw:string}>('frame-content-candidate')[0].raw),{characters});
        const rerun=await extractSimpleRoles(f.runtime,project.id,[simpleRole('女孩','女孩走进教室'),simpleRole('老师','老师抬头看向女孩')]);
        assert.deepEqual(rerun.assets,updated.assets);
        assert.equal(rerun.frame.characterExtractionWarnings,undefined);
        assert.deepEqual(f.runtime.getProject(project.id).frame,rerun.frame);
    } finally {await f.close();}
});
test('simple role extraction skips every ambiguous name or alias without changing existing cards',async()=>{
    const f=await fixture();
    try {
        const project=f.runtime.getProject(f.project.id);
        project.frame!.assetWorkflow='simple';
        project.script='Ａｌｅｘ走向门口。Alex在外面等。阿周和小郑听见铃声。班主任和小高走进教室。';
        project.assets=[{id:'retained',kind:'character',name:'周老师',aliases:['班主任'],description:'人工设定',prompt:'人工提示词',purpose:'identity',adoptedRevisionId:'image',revisions:[{id:'image',number:1,createdAt:'2026-01-01',changeRequest:'',prompt:'人工提示词',imagePath:'/original/image.png'}]}];
        f.runtime.saveProject(project);
        const updated=await extractSimpleRoles(f.runtime,project.id,[
            simpleRole('Ａｌｅｘ','Ａｌｅｘ走向门口'),simpleRole('Alex','Alex在外面等'),
            simpleRole('阿周','阿周和小郑听见铃声',['值班员']),simpleRole('小郑','阿周和小郑听见铃声',['值班员']),
            simpleRole('班主任','班主任和小高走进教室'),simpleRole('小高','班主任和小高走进教室'),
        ]);
        assert.deepEqual(updated.assets.slice(0,1),project.assets);
        assert.deepEqual(updated.assets.map(asset=>asset.name),['周老师','小高']);
        assert.equal(updated.frame.characterExtractionWarnings?.filter(warning=>warning.includes('本次提取中的')).length,4);
        assert.equal(updated.frame.characterExtractionWarnings?.at(-1),'另有 1 项已跳过');
        const onlyCollision=await extractSimpleRoles(f.runtime,project.id,[simpleRole('班主任','班主任和小高走进教室')]);
        assert.deepEqual(onlyCollision.assets,updated.assets);
        assert.match(onlyCollision.frame.characterExtractionWarnings?.[0]||'',/班主任.*已有角色卡重叠/);
        const empty=await extractSimpleRoles(f.runtime,project.id,[]);
        assert.deepEqual(empty.assets,updated.assets);
        assert.match(empty.frame.characterExtractionWarnings?.[0]||'',/没有识别到角色/);
    } finally {await f.close();}
});
test('character requirements can be extracted from the confirmed script before any breakdown', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        f.runtime.saveProject(project);
        f.runtime.options.core.runProduction = async () => ({ text: JSON.stringify({ characters: [
                    { name: '女孩', description: '短发女孩', quote: '女孩走进教室', aliases: [] },
                    { name: '老师', description: '穿灰色外套的老师', quote: '女孩说：“今天从这里开始。”', aliases: ['先生'] },
                ] }) });
        const updated = await handleFrameContentAction('frame.asset.requirements.extract', { projectId: f.project.id }, f.runtime) as ProductionProject;
        assert.equal(updated.shots.length, 0);
        assert.deepEqual(updated.assetLibrary!.requirements.map(item => item.kind), ['character', 'character']);
        assert.deepEqual(updated.assetLibrary!.requirements.map(item => item.name), ['女孩', '老师']);
        assert.ok(updated.assetLibrary!.requirements.every(item => item.evidence.sourceIds.length && item.evidence.storyId.startsWith('script:')));
        assert.ok(updated.assetLibrary!.requirements.every(item => !/庭院|道具|场景/.test(item.name)));
        const library = createFrameAssetLibrary({readProject:f.runtime.getProject, saveProject:f.runtime.saveProject,
            uid:f.runtime.uid, timestamp:f.runtime.timestamp, captureBasis:async (_project, references)=>references});
        const projectId = updated.id;
        const teacher = updated.assetLibrary!.requirements[1];
        const girl = updated.assetLibrary!.requirements[0];
        const legacy = f.runtime.getProject(projectId);
        legacy.assetLibrary!.requirements[0].evidence.storyId = `script:${frameScriptSignature(legacy).slice(0,24)}`;
        f.runtime.saveProject(legacy);
        const initial = library.read({projectId});
        assert.deepEqual(initial.requirements.map(item=>item.id), [girl.id, teacher.id]);
        const saved=library.saveSubject({projectId,expectedRevision:initial.expectedRevision,requirementId:girl.id,
            kind:'character',name:'女孩',description:'短发女孩',prompt:'角色正面设定',aliases:[]});
        assert.ok(saved.createdAssetId);
        assert.equal(saved.requirements[0].status, 'missing-media');
        f.runtime.store.query=(()=>[{id:projectId}]) as typeof f.runtime.store.query;
        await handleFrameContentAction('frame.asset.remove',{projectId,assetId:saved.createdAssetId},f.runtime);
        assert.equal(f.runtime.getProject(projectId).assetLibrary!.matches.length,0);
        const afterDeletion=library.read({projectId});
        assert.equal(afterDeletion.requirements[0].status,'pending');
        const recreated=library.saveSubject({projectId,expectedRevision:afterDeletion.expectedRevision,requirementId:girl.id,
            kind:'character',name:'女孩',description:'短发女孩',prompt:'重新绘制角色设定',aliases:[]});
        assert.notEqual(recreated.createdAssetId,saved.createdAssetId);
        const restyled=f.runtime.getProject(projectId);
        restyled.styleGoal='铅笔速写';
        restyled.shots=[{id:'legacy-shot',order:0,title:'旧镜头',scriptSegment:script,duration:5,assetIds:[recreated.createdAssetId!],prompt:'原镜头',videoPath:'/original/video.mp4',stale:false}];
        f.runtime.saveProject(restyled);
        const extractedAgain=await handleFrameContentAction('frame.asset.requirements.extract',{projectId},f.runtime) as ProductionProject;
        assert.deepEqual(extractedAgain.assets,restyled.assets);
        assert.deepEqual(extractedAgain.shots,restyled.shots);
        assert.deepEqual(extractedAgain.assetLibrary!.matches,restyled.assetLibrary!.matches);
        const current = library.read({projectId});
        assert.ok(current.requirements.some(item=>item.id===teacher.id));
        library.match({projectId,expectedRevision:current.expectedRevision,requirementId:teacher.id,subjectId:recreated.createdAssetId!,rationale:'人工核对角色身份'},'human');
        const previous=f.runtime.getProject(projectId);
        const revised=updateWorkspaceScript('frame.script.draft',{projectId,text:previous.script+'\n放学铃响。'},f.runtime);
        assert.deepEqual(revised.assets,previous.assets);
        const latest=library.read({projectId});
        assert.equal(latest.requirementTotal,0);
        assert.throws(()=>library.match({projectId,expectedRevision:latest.expectedRevision,requirementId:teacher.id,subjectId:recreated.createdAssetId!,rationale:'旧稿匹配'},'human'),/剧本正文已变化/);
        assert.throws(()=>library.saveSubject({projectId,expectedRevision:latest.expectedRevision,requirementId:girl.id,
            kind:'character',name:'旧稿角色',description:'',prompt:'',aliases:[]}),/剧本正文已变化/);
        assert.equal(f.runtime.getProject(projectId).assets.length,1);
    }
    finally {
        await f.close();
    }
});
test('adopting breakdown states retains separate acting and spatial continuity in downstream video context', async () => {
    const f = await fixture();
    try {
        const data = await originalVariants(1), project = f.runtime.getProject(f.project.id);
        const output = data.output as FrameBreakdownOutput, shot = output.shots[0];
        shot.start_state = '人物站在入口内侧，身体面向窗户。';
        shot.end_state = '人物在窗前站稳，朝向保持不变。';
        shot.continuity = '听到原稿中的动静后先停住，再转动视线；重心留在原支点，窗户位置不随反打换边。';
        project.script = data.request.source_text;
        project.frame!.breakdownSettings = data.settings;
        f.runtime.saveProject(project);
        const candidate = { id: 'legacy', title: output.title, createdAt: '', sourceText: project.script, sourceUnits: frameSourceUnits(project.script), scriptSignature: frameScriptSignature(project), settings: data.settings, output };
        project.frame!.breakdownCandidates = [candidate];
        f.runtime.saveProject(project);
        const adopted = await handleFrameContentAction('frame.script.breakdown.select', { projectId: project.id, candidateId: candidate.id }, f.runtime) as ProductionProject;
        assert.equal(adopted.shots.length, output.shots.length);
        await prepareFrameStageShots(f.runtime, { projectId: project.id });
        const actual = frameProductionContext(adopted).approved_shots[0].continuity!;
        for (const detail of [shot.start_state, shot.end_state, shot.visual, shot.continuity])
            assert.ok(actual.includes(detail));
        assert.equal(adopted.script, project.script);
        assert.equal(f.runtime.store.list('task').length, 0);
    }
    finally {
        await f.close();
    }
});
test('removing an asset during planning keeps the candidate and does not recreate the removed asset', async () => {
    const f=await fixture();
    let enter!:()=>void,release!:()=>void;
    const entered=new Promise<void>(resolve=>{enter=resolve;});
    const released=new Promise<void>(resolve=>{release=resolve;});
    let plan:Promise<unknown>|undefined;
    try {
        const p=f.runtime.getProject(f.project.id);
        p.assets=[{id:'hero',kind:'character',name:'女孩',description:'门口的女孩',prompt:'原始提示词',revisions:[]}];
        f.runtime.saveProject(p);
        const sample=await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json','utf8');
        f.runtime.store.query=(()=>[{id:p.id}]) as typeof f.runtime.store.query;
        f.runtime.busyProjects.add(p.id);
        f.runtime.options.core.runFrame=async()=>{enter();await released;return {text:sample};};
        plan=handleFrameContentAction('frame.asset.plan',{projectId:p.id,assetId:'hero'},f.runtime);
        await Promise.race([entered,plan]);
        await handleFrameContentAction('frame.asset.remove',{projectId:p.id,assetId:'hero'},f.runtime);
        release();
        await assert.rejects(plan,/生成期间当前资产/);
        assert.deepEqual(f.runtime.getProject(p.id).assets,[]);
        assert.equal(f.runtime.store.list('frame-content-candidate').length,1);
        assert.equal(f.runtime.store.list('frame-removed-asset').length,1);
        assert.equal(f.runtime.busyProjects.has(p.id),true);
    } finally {release();await plan?.catch(()=>undefined);await f.close();}
});
test('automatic asset planning reuses only the current design and invalidates on reference bytes, order, purpose and removal', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id), first = path.join(f.root, 'same.png'), second = path.join(f.root, 'second.png');
        const red = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } }).png({ compressionLevel: 0 }).toBuffer();
        const blue = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'blue' } }).png({ compressionLevel: 0 }).toBuffer();
        await fs.writeFile(first, red);
        await fs.writeFile(second, blue);
        p.assets = [{ id: 'hero', kind: 'character', name: '女孩', description: '按当前参考设计', prompt: '原始描述', revisions: [] }];
        p.shots = [{ id: 'shot', title: '入场', order: 1, scriptSegment: script, duration: 15, prompt: '入场', assetIds: ['hero'], stale: false }];
        p.frame!.creativeReferences = [{ id: 'r1', type: 'character', name: '身份', note: '只采用身份', imagePath: first }, { id: 'r2', type: 'form', name: '姿态', note: '只采用姿态', imagePath: second }];
        p.frame!.assetReferences = { hero: { assetIds: [], creativeReferenceIds: ['r1', 'r2'], notes: '本轮参考' } };
        f.runtime.saveProject(p);
        f.runtime.resolveAsset = async (_id, filename) => ({ filename, root: f.root });
        const sample = await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8');
        const calls: Array<{
            images: string[];
            prompt: string;
        }> = [];
        f.runtime.options.core.runFrame = async (_dir, prompt, _schema, options) => { calls.push({ images: options?.images || [], prompt }); return { text: sample }; };
        const plan = () => handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero' }, f.runtime, { reuseIfCurrent: true });
        await plan();
        await plan();
        assert.equal(calls.length, 1);
        const stat = await fs.stat(first);
        await fs.writeFile(first, blue);
        await fs.utimes(first, stat.atime, stat.mtime);
        await plan();
        await plan();
        assert.equal(calls.length, 2, 'same path, size and mtime with new bytes must invalidate the plan');
        let current = f.runtime.getProject(p.id);
        current.frame!.assetReferences!.hero.creativeReferenceIds = ['r2', 'r1'];
        f.runtime.saveProject(current);
        await plan();
        assert.equal(calls.length, 3);
        assert.deepEqual(calls.at(-1)!.images, [second, first]);
        current = f.runtime.getProject(p.id);
        current.frame!.creativeReferences![1].note = '只采用色彩，不采用姿态';
        f.runtime.saveProject(current);
        await plan();
        assert.equal(calls.length, 4);
        assert.match(calls.at(-1)!.prompt, /只采用色彩，不采用姿态/);
        current = f.runtime.getProject(p.id);
        current.frame!.assetReferences!.hero.creativeReferenceIds = [];
        f.runtime.saveProject(current);
        await plan();
        await plan();
        assert.equal(calls.length, 5);
        assert.deepEqual(calls.at(-1)!.images, []);
        await handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero' }, f.runtime);
        assert.equal(calls.length, 6, 'explicit rewriting must never silently reuse a plan');
        current = f.runtime.getProject(p.id);
        current.assets[0].prompt = '用户修改了身份与服装要求';
        f.runtime.saveProject(current);
        await plan();
        assert.equal(calls.length, 7);
        assert.match(calls.at(-1)!.prompt, /用户修改了身份与服装要求/);
        current = f.runtime.getProject(p.id);
        current.assets[0].description = '新的角色结构';
        f.runtime.saveProject(current);
        await plan();
        assert.equal(calls.length, 8);
        current = f.runtime.getProject(p.id);
        current.frame!.assetReferences!.hero.creativeReferenceIds = ['r1'];
        f.runtime.saveProject(current);
        await plan();
        const count = calls.length;
        await fs.unlink(first);
        await assert.rejects(plan(), { code: 'ENOENT' });
        assert.equal(calls.length, count);
        await fs.writeFile(first, red);
        await plan();
        assert.equal(calls.length, count + 1, 'restoring a missing file must permit a new current plan');
        const records = f.runtime.store.list<{
            timing: {
                active: unknown[];
                recent: Array<{
                    phase: string;
                    state: string;
                }>;
            };
        }>('frame-content-timing');
        assert.ok(records.length);
        assert.ok(records.every(record => record.timing.active.length === 0));
        assert.ok(records.some(record => record.timing.recent.some(span => span.phase === 'operation' && span.state === 'failed')));
    }
    finally {
        await f.close();
    }
});
test('ambiguous screenplay references remain available without blocking planning or binding the wrong asset', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        const photo = path.join(f.root, 'photo.png');
        await sharp({ create: { width: 20, height: 20, channels: 3, background: '#789' } }).png().toFile(photo);
        project.assets = [
            { id: 'hero', kind: 'character', name: '红虫', description: '', prompt: '', revisions: [] },
            { id: 'other', kind: 'character', name: '灰壳米虫', description: '', prompt: '', revisions: [] },
        ];
        project.frame!.creativeReferences = [{ id: 'photo', type: 'character', name: '角色参考 1', note: '参考画面构图与视觉关系，具体采用范围请补充。', imagePath: photo, contentHash: 'ambiguous-photo', scope: 'project' }];
        f.runtime.saveProject(project);
        f.runtime.resolveAsset = async (_id, filename) => ({ filename, root: f.root });
        f.runtime.options.core.runFrame = async () => ({ text: await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8') });
        const planned = await handleFrameContentAction('frame.asset.plan', { projectId: project.id, assetId: 'hero' }, f.runtime) as ProductionProject;
        assert.equal(planned.frame!.assetReferences?.hero, undefined, 'an ambiguous reference must not be guessed into the asset');
        const reviewed = await handleFrameContentAction('frame.asset.updateReferences', { projectId: project.id, assetId: 'hero', referenceAssetIds: [], creativeReferenceIds: ['photo'], notes: '保留红虫身份' }, f.runtime) as ProductionProject;
        assert.deepEqual(reviewed.frame!.assetReferences!.hero.creativeReferenceIds, ['photo']);
        assert.equal(reviewed.frame!.assetReferences!.hero.notes, '保留红虫身份');
    }
    finally {
        await f.close();
    }
});
test('a generic form reference is shared across character and prop assets instead of blocking every plan', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id), formImage = path.join(f.root, 'form.png');
        await sharp({ create: { width: 20, height: 20, channels: 3, background: '#789' } }).png().toFile(formImage);
        project.assets = [
            { id: 'hero', kind: 'character', name: '女孩', description: '角色', prompt: '角色', revisions: [] },
            { id: 'cup', kind: 'prop', name: '陶杯', description: '道具', prompt: '道具', revisions: [] },
        ];
        project.shots = [{ id: 'shot', title: '窗边', order: 1, scriptSegment: script, duration: 8, prompt: '窗边', assetIds: ['hero'], stale: false }];
        project.frame!.creativeReferences = [{ id: 'form', type: 'form', name: '整体构图', note: '只参考空间关系', imagePath: formImage, scope: 'project' }];
        f.runtime.saveProject(project);
        f.runtime.resolveAsset = async (_id, filename) => ({ filename, root: f.root });
        const sample = await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8');
        f.runtime.options.core.runFrame = async () => ({ text: sample });
        const planned = await handleFrameContentAction('frame.asset.plan', { projectId: project.id, assetId: 'hero' }, f.runtime) as ProductionProject;
        assert.deepEqual(planned.frame!.assetReferences!.hero.creativeReferenceIds, ['form']);
    }
    finally {
        await f.close();
    }
});
test('asset planning inherits screenplay uploads by type and includes the frozen film asset method Skill', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id), character = path.join(f.root, 'character.png'), scene = path.join(f.root, 'scene.png'), form = path.join(f.root, 'form.png');
        for (const [filename, color] of [[character, '#b22'], [scene, '#2b2'], [form, '#22b']] as const)
            await sharp({ create: { width: 16, height: 16, channels: 3, background: color } }).png().toFile(filename);
        p.assets = [{ id: 'hero', kind: 'character', name: '女孩', description: '红色短发角色', prompt: '按上传参考制作完整角色卡', revisions: [] }];
        p.shots = [{ id: 'shot', title: '入场', order: 1, scriptSegment: script, duration: 15, prompt: '女孩进入教室', assetIds: ['hero'], stale: false }];
        p.frame!.creativeReferences = [
            { id: 'upload-character', type: 'character', name: '角色参考', note: '采用角色身份和身体结构', imagePath: character, scope: 'project' },
            { id: 'upload-scene', type: 'scene', name: '场景参考', note: '采用空间布局', imagePath: scene, scope: 'project' },
            { id: 'upload-form', type: 'form', name: '形体参考', note: '采用身形比例', imagePath: form, scope: 'project' },
        ];
        f.runtime.saveProject(p);
        f.runtime.resolveAsset = async (_id, filename) => ({ filename, root: f.root });
        const sample = await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8');
        let prompt = '', images: string[] = [];
        f.runtime.options.core.runFrame = async (_dir, value, _schema, options) => { prompt = value; images = options?.images || []; return { text: sample }; };
        const planned = await handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero' }, f.runtime) as ProductionProject;
        assert.deepEqual(planned.frame!.assetReferences!.hero.creativeReferenceIds, ['upload-character', 'upload-form']);
        assert.deepEqual(images, [character, form]);
        assert.match(prompt, /资产制作方法 影视资产一致性/);
        assert.ok(planned.assetMethodSnapshot?.hash);
    }
    finally {
        await f.close();
    }
});
test('replacing reference bytes while asset design is pending preserves the old prompt and saves the candidate', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id), image = path.join(f.root, 'reference.png');
        await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } }).png().toFile(image);
        p.assets = [{ id: 'hero', kind: 'character', name: '女孩', description: '当前角色', prompt: '已保存提示词', adoptedRevisionId: 'r1', revisions: [{ id: 'r1', number: 1, imagePath: image, prompt: '', changeRequest: '', createdAt: '' }] }];
        p.shots = [{ id: 'shot', title: '入场', order: 1, scriptSegment: script, duration: 15, prompt: '入场', assetIds: ['hero'], stale: false }];
        f.runtime.saveProject(p);
        f.runtime.busyScopes = new Set();
        f.runtime.resolveAsset = async (_id, filename) => ({ filename, root: f.root });
        f.runtime.options.core.runFrame = async () => {
            await sharp({ create: { width: 16, height: 16, channels: 3, background: 'blue' } }).png().toFile(image);
            return { text: await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8') };
        };
        await assert.rejects(handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero' }, f.runtime), /参考图片内容已变化/);
        assert.equal(f.runtime.getProject(p.id).assets[0].prompt, '已保存提示词');
        assert.equal(f.runtime.store.list('frame-content-candidate').length, 1);
        assert.equal(f.runtime.busyScopes.size, 0);
    }
    finally {
        await f.close();
    }
});
test('UTF8 import failure preserves original, successful import replaces the current manuscript', async () => {
    const f = await fixture();
    try {
        const invalid = path.join(f.root, 'invalid.txt');
        await fs.writeFile(invalid, Buffer.from([0xff]));
        await assert.rejects(handleFrameContentAction('frame.script.import', { projectId: f.project.id, path: invalid }, f.runtime));
        assert.equal(f.runtime.getProject(f.project.id).script, script);
        const valid = path.join(f.root, 'source.txt');
        await fs.writeFile(valid, script + '\n新的结尾。');
        const result = await handleFrameContentAction('frame.script.import', { projectId: f.project.id, path: valid }, f.runtime) as ProductionProject;
        assert.match(result.script, /新的结尾/);
        assert.deepEqual(result.scriptRevisions, []);
    }
    finally {
        await f.close();
    }
});
test('role creation does not create separate appearance, expression or action assets', async () => {
    const f = await fixture();
    try {
        const p = await handleFrameContentAction('frame.asset.create', { projectId: f.project.id, kind: 'character', name: '主角', prompt: '蓝色外套' }, f.runtime) as ProductionProject;
        for (const purpose of ['look', 'expression', 'action'])
            await assert.rejects(handleFrameContentAction('frame.asset.create', { projectId: p.id, kind: 'character', name: '旧资产', purpose }, f.runtime), /资产用途无效/);
        await assert.rejects(handleFrameContentAction('frame.asset.create', {projectId:p.id,kind:'character',name:'旧分支',parentAssetId:p.assets[0].id}, f.runtime), /新增图片版本/);
        assert.equal(f.runtime.getProject(p.id).assets.length, 1);
    }
    finally {
        await f.close();
    }
});
test('breakdown refuses empty source before requesting a model', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        project.script = '';
        f.runtime.saveProject(project);
        await assert.rejects(handleFrameContentAction('frame.script.breakdown', { projectId: f.project.id }, f.runtime), /填写或导入剧本|正文不能为空/);
        assert.equal(f.runtime.store.list('frame-content-candidate').length, 0);
    }
    finally {
        await f.close();
    }
});
test('breakdown reads the current manuscript without screenplay confirmation or automation', async () => {
    const f = await fixture();
    try {
        const data = await originalVariants(1), project = f.runtime.getProject(f.project.id);
        project.script = data.request.source_text;
        project.frame!.breakdownSettings = data.settings;
        f.runtime.saveProject(project);
        f.runtime.options.core.runProduction = async () => ({ text: JSON.stringify(stationStageSheet()) });
        const result = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id }, f.runtime) as ProductionProject;
        assert.ok(result.frame!.breakdownCandidates?.length);
    }
    finally {
        await f.close();
    }
});
test('stage sheets keep project-specific settings and story beats out of other projects', async () => {
    const f = await fixture();
    try {
        const classroom = f.runtime.getProject(f.project.id);
        const station = { ...structuredClone(classroom), id: 'station', title: '最后一班车', script: (await originalVariants(1)).request.source_text, projectFramework: undefined };
        const projects = [classroom, station];
        const sheets = [classroomStageSheet(), stationStageSheet()];
        sheets[1].stages = [{ ...sheets[1].stages[0], name: '从候车室走到门口', event: sheets[1].synopsis.events, sourceIds: ['S002', 'S003', 'S005', 'S006'] }];
        const localDetails = ['女孩', '折伞'];
        for (const [index, project] of projects.entries()) {
            f.runtime.saveProject(project);
            f.runtime.options.core.runProduction = async (_root, prompt) => {
                const { request } = stageRequest(prompt);
                assert.equal(request.title, project.title);
                assert.equal(request.source_text, project.script);
                assert.ok(prompt.includes(localDetails[index]));
                assert.ok(!prompt.includes(localDetails[1 - index]));
                assert.doesNotMatch(prompt, /灰壳米虫|抢先一步|巨型化争夺/);
                return { text: JSON.stringify(sheets[index]) };
            };
            const result = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id }, f.runtime) as ProductionProject;
            const candidate = result.frame!.breakdownCandidates![0];
            assert.deepEqual(candidate.stageSheet, sheets[index]);
            assert.deepEqual(candidate.output.scenes.map(scene => scene.heading), sheets[index].stages.map(stage => stage.name));
        }
    }
    finally {
        await f.close();
    }
});
async function backupFile(root: string, missing = false) { const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer(); const backup = { format: 'frame-project-backup', version: 1, projectId: 'default', projectName: 'Fixture', images: [{ id: 'img-1', data_url: 'data:image/png;base64,' + png.toString('base64') }], missingImages: missing ? ['missing'] : [], state: { schema: 1, nodes: [{ id: 'script', type: 'script', title: 'Fixture', description: script }], canvas: { schema: 2, workflow: { sourceKey: 'import:source' }, scriptImports: [{ id: 'source', title: '原稿', source_text: script }], references: [{ id: 'ref-1', name: '参考', type: 'scene', note: '室内', imageId: 'img-1' }] } } }; const filename = path.join(root, 'backup.json'); await fs.writeFile(filename, JSON.stringify(backup)); return filename; }
test('FRAME import creates independent project and image storage, leaving current project unchanged', async () => {
    const f = await fixture();
    try {
        const filename = await backupFile(f.root);
        const result = await handleFrameImportAction('frame.import', { path: filename }, f.runtime) as {
            project: ProductionProject;
            report: {
                images: number;
                assets: number;
            };
        };
        assert.notEqual(result.project.id, f.project.id);
        assert.equal(result.project.script, script);
        assert.equal(result.report.images, 1);
        assert.equal(result.report.assets, 1);
        assert.equal(result.project.automationPolicy?.maxSubmissions, 500);
        assert.equal(f.runtime.getProject(f.project.id).assets.length, 0);
        assert.ok(await fs.stat(result.project.assets[0].revisions[0].imagePath));
        assert.ok(await fs.stat(path.join(f.root, result.project.id, 'frame-import', 'mapping.json')));
    }
    finally {
        await f.close();
    }
});
test('FRAME import preserves complete titles, long reference notes and every declared reference', async () => {
    const f = await fixture();
    try {
        const filename = await backupFile(f.root), backup = JSON.parse(await fs.readFile(filename, 'utf8'));
        const title = '完整项目与候选标题'.repeat(20) + '标题末尾', note = '原始完整参考用途。'.repeat(200) + '用途末尾';
        backup.projectName = title;
        backup.state.canvas.scriptImports[0].title = title;
        backup.state.canvas.references = Array.from({ length: 13 }, (_value, index) => ({ id: `ref-${index}`, name: title + index, type: 'scene', note, imageId: 'img-1' }));
        backup.state.nodes[0].generated = { brief: { visual_references: backup.state.canvas.references.map((reference: {
                    id: string;
                    name: string;
                }) => ({ id: reference.id, name: reference.name, type: 'scene', note })) } };
        await fs.writeFile(filename, JSON.stringify(backup));
        const result = await handleFrameImportAction('frame.import', { path: filename }, f.runtime) as {
            project: ProductionProject;
            report: {
                warnings: string[];
            };
        };
        assert.equal(result.project.title, title + '（导入）');
        assert.equal(result.project.frame!.creativeReferences!.length, 13);
        assert.equal(result.project.assets.length, 13);
        for (const [index, reference] of result.project.frame!.creativeReferences!.entries()) {
            assert.equal(reference.name, title + index);
            assert.equal(reference.note, note);
            assert.equal(reference.scope, 'project');
            assert.equal(result.project.assets[index].name, title + index);
            assert.equal(result.project.assets[index].description, note);
        }
        assert.equal(result.report.warnings.some(warning => warning.includes('全部参考及用途已导入')), false);
    }
    finally {
        await f.close();
    }
});
test('missing images and unsafe archives cannot create projects', async () => {
    const f = await fixture();
    try {
        const filename = await backupFile(f.root, true);
        await assert.rejects(handleFrameImportAction('frame.import', { path: filename }, f.runtime), /缺失图片/);
        assert.equal(f.runtime.store.list('project').length, 1);
        const zip = new AdmZip();
        zip.addFile('bad.json', Buffer.from('{}'));
        const archive = path.join(f.root, 'bad.zip');
        await fs.writeFile(archive, zip.toBuffer());
        await assert.rejects(handleFrameImportAction('frame.import', { path: archive }, f.runtime), /一份项目备份/);
        assert.equal(f.runtime.store.list('project').length, 1);
    }
    finally {
        await f.close();
    }
});
test('explicit script saves reject concurrent edits', async () => { const f = await fixture(); try {
    await assert.rejects(handleFrameContentAction('frame.script.save', { projectId: f.project.id, text: script + ' 新正文', expectedText: 'old' }, f.runtime), /其他位置更新/);
    assert.equal(f.runtime.getProject(f.project.id).script, script);
}
finally {
    await f.close();
} });
test('script input accepts long manuscripts beyond the former 24000 character limit', async () => { const f = await fixture(); try {
    const longScript = '甲'.repeat(24001);
    const saved = await handleFrameContentAction('frame.script.save', { projectId: f.project.id, text: longScript, expectedText: script }, f.runtime) as ProductionProject;
    assert.equal(saved.script, longScript);
    assert.equal(f.runtime.getProject(f.project.id).script.length, 24001);
}
finally {
    await f.close();
} });
test('script saves accept a short complete action and still reject empty text', async () => {
    const f = await fixture();
    try {
        const saved = await handleFrameContentAction('frame.script.save', { projectId: f.project.id, text: '她转身。', expectedText: script }, f.runtime) as ProductionProject;
        assert.equal(saved.script, '她转身。');
        await assert.rejects(handleFrameContentAction('frame.script.save', { projectId: f.project.id, text: '  \n ', expectedText: '她转身。' }, f.runtime), /正文/);
        assert.equal(f.runtime.getProject(f.project.id).script, '她转身。');
    }
    finally {
        await f.close();
    }
});
function legacyCompleteBreakdown() { const result = breakdown(); return { ...result, schema_version: '1.0', title: '教室', logline: '女孩开始新一天', notes: [], scenes: result.scenes.map(scene => ({ ...scene, heading: '室内 教室 清晨', action: '女孩进入教室。', sound: [] })), shots: result.shots.map(shot => ({ ...shot, stage: 1, visual: '女孩进入教室并打开窗户。', sound: [], continuity: '保持同一人物与教室空间' })) }; }
function completeBreakdown() {
    const result = breakdown(), budgets = frameStageBudgets(15, [15, 20, 25, 25, 15]);
    const actions = ['女孩走进教室。', '女孩轻轻推开窗户。', '清晨的光线进入房间。', '女孩说：“今天从这里开始。”', '女孩将笔记本放在桌上。'];
    const shots = actions.map((visual, index) => ({ id: `SH00${index + 1}`, scene_id: `SC00${index + 1}`, source_ids: [index < 3 ? 'S001' : 'S002'], duration_sec: budgets[index], stage: index + 1, visual, dialogue: index === 3 ? result.shots[1].dialogue : [], sound: [], continuity: '保持同一人物与教室空间', location_id: 'L001', character_ids: ['C001'], prop_ids: [] }));
    return { ...result, schema_version: '1.0', title: '教室', logline: '女孩开始新一天', notes: [], scenes: shots.map((shot, index) => ({ id: shot.scene_id, heading: ['建立', '推进', '变化', '高潮', '余韵'][index], action: shot.visual, sound: [], source_ids: shot.source_ids, location_id: shot.location_id, character_ids: shot.character_ids, prop_ids: shot.prop_ids, dialogue: shot.dialogue })), shots };
}
test('breakdown keeps valid alternatives when another stage sheet cites an unknown source paragraph', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        f.runtime.saveProject(project);
        const valid = classroomStageSheet(), invalid = structuredClone(valid);
        invalid.stages[0].sourceIds = ['S999'];
        const raw = JSON.stringify({ variants: [invalid, valid] });
        f.runtime.options.core.runProduction = async () => ({ text: raw });
        const generated = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id, count: 2 }, f.runtime) as ProductionProject;
        const candidates = generated.frame!.breakdownCandidates!;
        assert.deepEqual(candidates.map(candidate => candidate.stageSheet), [valid]);
        const receipt = f.runtime.store.list<{
            raw: string;
            rejected: string[];
        }>('frame-content-candidate')[0];
        assert.equal(receipt.raw, raw);
        assert.match(receipt.rejected[0], /方案 1.*不存在的原稿段落.*S999/);
        f.runtime.options.core.runProduction = async () => ({ text: JSON.stringify(invalid) });
        await assert.rejects(handleFrameContentAction('frame.script.breakdown', { projectId: project.id, count: 1 }, f.runtime), /拆解返回格式无法保存.*S999/);
        assert.equal(f.runtime.getProject(project.id).frame!.breakdownCandidates![0].id, candidates[0].id);
    }
    finally {
        await f.close();
    }
});
test('breakdown saves the current model result without independent creative review', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id);
        f.runtime.saveProject(p);
        let requests = 0;
        const sheet = classroomStageSheet();
        sheet.stages[0].event = '女孩先开窗，再走进教室。';
        f.runtime.options.core.runProduction = async () => { requests++; return { text: JSON.stringify(sheet) }; };
        const generated = await handleFrameContentAction('frame.script.breakdown', { projectId: p.id, targetDurationSec: 15, pacing: { stage_weights: [15, 20, 25, 25, 15] } }, f.runtime) as ProductionProject;
        assert.equal(generated.shots.length, 0);
        assert.equal(generated.assets.length, 0);
        const result = await handleFrameContentAction('frame.script.breakdown.select', { projectId: p.id, candidateId: generated.frame!.breakdownCandidates![0].id }, f.runtime) as ProductionProject;
        assert.equal(requests, 1);
        assert.deepEqual(result.shots, []);
        assert.deepEqual(result.assets, []);
        assert.equal(result.script, script);
        assert.equal('confirmations' in result.frame!, false);
        assert.equal(f.runtime.store.list('frame-content-candidate').length, 1);
        assert.deepEqual(result.frame!.breakdownCandidates![0].stageSheet, sheet);
    }
    finally {
        await f.close();
    }
});
test('failed breakdown preserves production content and a new request can proceed to an adopted stage sheet', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id);
        f.runtime.saveProject(p);
        let requests = 0;
        f.runtime.options.core.runProduction = async () => { requests++; return { text: '{}' }; };
        await assert.rejects(handleFrameContentAction('frame.script.breakdown', { projectId: p.id }, f.runtime), /返回格式无法保存.*重试/);
        assert.equal(requests, 1);
        assert.equal(f.runtime.getProject(p.id).script, script);
        assert.deepEqual(f.runtime.getProject(p.id).shots, []);
        assert.equal(f.runtime.busyProjects.size, 0);
        f.runtime.options.core.runProduction = async () => { requests++; return { text: JSON.stringify(classroomStageSheet()) }; };
        const generated = await handleFrameContentAction('frame.script.breakdown', { projectId: p.id, targetDurationSec: 15, pacing: { stage_weights: [15, 20, 25, 25, 15] } }, f.runtime) as ProductionProject;
        const selected = await handleFrameContentAction('frame.script.breakdown.select', { projectId: p.id, candidateId: generated.frame!.breakdownCandidates![0].id }, f.runtime) as ProductionProject;
        assert.equal(frameStageReady(selected, 'shots'), true);
        assert.deepEqual(selected.shots, []);
        assert.equal(requests, 2);
        assert.equal(f.runtime.busyProjects.size, 0);
        const receipts = f.runtime.store.list<{
            kind?: string;
        }>('frame-content-candidate');
        assert.equal(receipts.filter(item => item.kind === 'breakdown').length, 2);
        assert.equal(receipts.filter(item => item.kind === 'breakdown-semantic-recovery').length, 0, 'changed breakdown settings must not recover the prior failed response');
    }
    finally {
        await f.close();
    }
});
test('two invalid asset responses leave no poisoned receipt or lock and the next valid request can finish', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id);
        p.assets = [{ id: 'hero', kind: 'character', name: '女孩', description: '原始身份', prompt: '已保存提示词', revisions: [] }];
        p.shots = [{ id: 'shot', title: '入场', order: 1, scriptSegment: script, duration: 15, prompt: '入场', assetIds: ['hero'], stale: false }];
        f.runtime.saveProject(p);
        f.runtime.busyScopes = new Set();
        let calls = 0;
        f.runtime.options.core.runProduction = async () => { calls++; return { text: '{}' }; };
        const plan = () => handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero' }, f.runtime, { reuseIfCurrent: true });
        await assert.rejects(plan(), /资产方案校验未通过/);
        assert.equal(calls, 2);
        assert.equal(f.runtime.busyScopes.size, 0);
        assert.equal(f.runtime.getProject(p.id).assets[0].prompt, '已保存提示词');
        assert.equal(f.runtime.getProject(p.id).assets[0].promptPlan, undefined);
        const sample = await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8');
        f.runtime.options.core.runProduction = async () => { calls++; return { text: sample }; };
        const completed = await plan() as ProductionProject;
        assert.ok(completed.assets[0].promptPlan);
        assert.equal(calls, 3);
        assert.equal(f.runtime.busyScopes.size, 0);
        await plan();
        assert.equal(calls, 3);
        assert.equal(f.runtime.store.list('frame-content-candidate').length, 3);
    }
    finally {
        await f.close();
    }
});
test('a modern project records unresolved story requirements without creating or binding subjects by names', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id), output = legacyCompleteBreakdown() as FrameBreakdownOutput;
        project.assets = [{ id: 'existing', kind: 'character', name: '女孩', aliases: ['同学'], description: '人工角色设计', prompt: '人工采用形象', revisions: [] }];
        project.assetLibrary = { schemaVersion: 1, requirements: [], matches: [], operations: [] };
        const signature = frameScriptSignature(project);
        project.frame!.breakdownCandidates = [{ id: 'reviewed', title: '待采用拆解', createdAt: '', sourceText: project.script, sourceUnits: frameSourceUnits(project.script), scriptSignature: signature, settings: normalizeFrameContentSettings({}, 'breakdown'), output }];
        f.runtime.saveProject(project);
        const saved = await handleFrameContentAction('frame.script.breakdown.select', { projectId: project.id, candidateId: 'reviewed' }, f.runtime) as ProductionProject;
        assert.deepEqual(saved.assets, project.assets);
        assert.ok(saved.shots.every(shot => shot.assetIds.length === 0));
        const story = saved.frame!.storyVersions![0];
        assert.equal(saved.assetLibrary!.requirements.length, 1);
        const requirement = saved.assetLibrary!.requirements.find(item => item.kind === 'character')!;
        assert.equal(requirement.status, 'pending');
        assert.deepEqual(requirement.candidateSubjectIds, ['existing']);
        assert.equal(saved.assetLibrary!.matches.length, 0);
        assert.equal(requirement.evidence.storyId, story.id);
        assert.ok(story.scriptText.includes(requirement.evidence.quote));
        assert.deepEqual(requirement.traits, {});
    }
    finally {
        await f.close();
    }
});
test('second-script breakdown keeps red worm and gray weevil images attached to the named identities even when model IDs swap', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id), redRevision = { id: 'red-image', number: 1, imagePath: '/fixture/red.png', prompt: '红色蠕虫', changeRequest: '', createdAt: '' }, grayRevision = { id: 'gray-image', number: 1, imagePath: '/fixture/gray.png', prompt: '灰色米虫', changeRequest: '', createdAt: '' };
        p.assets = [
            { id: 'red', kind: 'character', name: '红虫', purpose: 'identity', sourceKey: 'frame:character:C001', description: '红色蠕虫', breakdownDescription: '红色蠕虫', prompt: '红色蠕虫', adoptedRevisionId: redRevision.id, revisions: [redRevision] },
            { id: 'gray', kind: 'character', name: '灰壳米虫', purpose: 'identity', sourceKey: 'frame:character:C002', description: '灰色米虫', breakdownDescription: '灰色米虫', prompt: '灰色米虫', adoptedRevisionId: grayRevision.id, revisions: [grayRevision] },
        ];
        const output = completeBreakdown();
        output.characters = [{ id: 'C001', name: '灰壳米虫', description: '灰色米虫', source_ids: ['S001'] }, { id: 'C002', name: '红虫', description: '红色蠕虫', source_ids: ['S002'] }];
        output.shots[0].character_ids = ['C001'];
        output.shots[1].character_ids = ['C002'];
        const signature = frameScriptSignature(p);
        p.frame!.breakdownCandidates = [{ id: 'second', title: '第二版拆解', createdAt: '', sourceText: p.script, sourceUnits: frameSourceUnits(p.script), scriptSignature: signature, settings: normalizeFrameContentSettings({}, 'breakdown'), output: output as FrameBreakdownOutput }];
        f.runtime.saveProject(p);
        const result = await handleFrameContentAction('frame.script.breakdown.select', { projectId: p.id, candidateId: 'second' }, f.runtime) as ProductionProject;
        const characterIds = (index: number) => result.shots[index].assetIds.filter(id => result.assets.find(asset => asset.id === id)?.kind === 'character');
        assert.deepEqual(characterIds(0), ['gray']);
        assert.deepEqual(characterIds(1), ['red']);
        assert.equal(result.assets.find(asset => asset.id === 'red')?.adoptedRevisionId, 'red-image');
        assert.equal(result.assets.find(asset => asset.id === 'gray')?.adoptedRevisionId, 'gray-image');
        assert.equal(frameAssetDependencyRevision(result.assets.find(asset => asset.id === 'red')!)?.imagePath, '/fixture/red.png');
        assert.equal(frameAssetDependencyRevision(result.assets.find(asset => asset.id === 'gray')!)?.imagePath, '/fixture/gray.png');
    }
    finally {
        await f.close();
    }
});
test('a failed import rolls back files and never registers a project', async () => {
    const f = await fixture();
    try {
        const filename = await backupFile(f.root);
        const data = JSON.parse(await fs.readFile(filename, 'utf8'));
        data.images[0].data_url = 'data:image/png;base64,AAAA';
        await fs.writeFile(filename, JSON.stringify(data));
        await assert.rejects(handleFrameImportAction('frame.import', { path: filename }, f.runtime));
        assert.equal(f.runtime.store.list('project').length, 1);
        assert.deepEqual((await fs.readdir(f.root)).sort(), ['backup.json']);
    }
    finally {
        await f.close();
    }
});
test('asset plan compiles the original character fixture prompt without losing fields', async () => { const f = await fixture(); try {
    const p = f.runtime.getProject(f.project.id);
    p.shots = [{ id: 'shot-1', title: '入场', order: 1, scriptSegment: script, duration: 15, prompt: '入场', assetIds: [], stale: false }];
    f.runtime.saveProject(p);
    const created = await handleFrameContentAction('frame.asset.create', { projectId: p.id, kind: 'character', name: '女孩', prompt: '原有提示词' }, f.runtime) as ProductionProject;
    const sampleData = JSON.parse(await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8'));
    f.runtime.options.core.runProduction = async () => ({ text: JSON.stringify(sampleData) });
    const result = await handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: created.assets[0].id }, f.runtime) as ProductionProject;
    const expected = sampleData.prompt || sampleData.image_prompt;
    assert.ok(result.assets[0].prompt.startsWith(expected));
    assert.equal('negativePrompt' in result.assets[0], false);
    assert.doesNotMatch(result.assets[0].prompt, /禁止项：/);
    assert.match(result.assets[0].prompt, /当前资产物理尺度锁定/);
    assert.match(result.assets[0].prompt, /女孩/);
    assert.equal(result.assets[0].revisions.length, 0);
    assert.equal(f.runtime.store.list('task').length, 0);
}
finally {
    await f.close();
} });
test('character-card-v2 example carries the reference-style bilingual headings and visible sublabels', async () => {
    const output = JSON.parse(await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8'));
    const schema = JSON.parse(await fs.readFile('resources/frame/content/character-assets/assets/output.schema.json', 'utf8'));
    const skill = await fs.readFile('resources/frame/content/character-assets/SKILL.md', 'utf8');
    const assetStage = await fs.readFile('resources/frame/content/asset-stage/SKILL.md', 'utf8');
    validateFrameSchema(output, schema);
    assert.match(skill, /至少包含 15 个信息区/);
    assert.match(skill, /角色英文名与 `CHARACTER CARD` 小标题/);
    assert.match(skill, /项目风格必须落实为可见画面语言/);
    assert.match(assetStage, /媒介与成像/);
    assert.match(assetStage, /“写实风格”“电影感”或 Skill 名称不能替代这些具体内容/);
    assert.equal(output.card_standard_version, 'character-card-v2');
    assert.equal(output.image_text_policy, 'controlled_character_card_labels');
    assert.equal(output.frames.length, 15);
    assert.equal(output.post_text.items.length, 15);
    assert.deepEqual(output.card_sections.map((section: any) => section.id), ['main', 'turnaround', 'expressions', 'actions', 'details']);
    assert.equal(output.card_sections.find((section: any) => section.id === 'turnaround').frame_numbers.length, 3);
    assert.equal(output.card_sections.find((section: any) => section.id === 'expressions').frame_numbers.length, 4);
    assert.equal(output.card_sections.find((section: any) => section.id === 'actions').frame_numbers.length, 4);
    assert.equal(output.card_sections.find((section: any) => section.id === 'details').frame_numbers.length, 3);
    assert.match(output.character_profile.dimensions, /3 cm/);
    assert.match(output.prompt, /CHARACTER CARD/);
    assert.match(output.prompt, /三视图 TURNAROUND/);
    assert.match(output.prompt, /表情展示 EXPRESSIONS/);
    assert.match(output.prompt, /动作参考 ACTIONS/);
    assert.match(output.prompt, /细节特写 DETAILS/);
    assert.match(output.prompt, /正视图、侧视图、后视图/);
    assert.doesNotMatch(output.prompt, /比例尺/);
    assert.doesNotMatch(output.character_profile.dimensions, /1\.2 cm/);
});
test('character asset planning accepts concise supporting fields and keeps the adopted image', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        const revision = { id: 'adopted', number: 1, imagePath: 'old.png', prompt: '原图提示词', changeRequest: '', createdAt: '' };
        project.assets = [{ id: 'hero', kind: 'character', name: '红色蠕虫', description: '带暗红斑纹的蠕虫', prompt: '已保存提示词', revisions: [revision], adoptedRevisionId: revision.id }];
        project.shots = [{ id: 'shot', title: '入场', order: 1, scriptSegment: script, duration: 15, prompt: '入场', assetIds: ['hero'], stale: false }];
        f.runtime.saveProject(project);
        const output = JSON.parse(await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8'));
        assert.equal(output.frames[3].number, 4);
        output.visual_setting = '左侧柔光';
        output.character_setting = '红色分节身体';
        output.scene_setting = '纯灰摄影棚';
        output.frames[3].description = '背部贴地';
        output.frames[3].visual_focus = '尾节与斑纹';
        output.frames[3].prompt = '镜头从后方看红虫，露出尾节和背部斑纹。';
        output.poster_prompt = '16:9 角色卡，左侧放主形象与资料，右上放三视图，中部放表情，底部放动作和细节，配中文标签。';
        const raw = JSON.stringify(output);
        let calls = 0, modelSchema: unknown;
        f.runtime.options.core.runProduction = async (_directory, _prompt, schema) => { calls++; modelSchema = schema; return { text: raw }; };
        const saved = await handleFrameContentAction('frame.asset.plan', { projectId: project.id, assetId: 'hero', useRevisionAsBase: false }, f.runtime) as ProductionProject;
        assert.equal(calls, 1);
        assert.ok(saved.assets[0].prompt.startsWith(output.prompt));
        assert.equal(saved.assets[0].adoptedRevisionId, revision.id);
        assert.deepEqual(saved.assets[0].revisions, [revision]);
        assert.equal(f.runtime.store.list<{
            raw: string;
        }>('frame-content-candidate')[0].raw, raw);
        validateFrameSchema({ ...output, reference_application: [{ reference_id: 'ref', frame_numbers: [4], note: '保留斑纹' }] }, modelSchema);
        assert.throws(() => validateFrameSchema({ ...output, prompt: '主提示词太短' }, modelSchema), /\/prompt must NOT have fewer than 120 characters/);
        output.frames[3].prompt = '   ';
        assert.throws(() => validateFrameSchema(output, modelSchema), /\/frames\/3\/prompt must match pattern/);
    }
    finally {
        await f.close();
    }
});
test('asset planning sends the current uploaded identity image to the built-in Codex', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id), image = path.join(f.root, 'uploaded-character.png');
        await sharp({ create: { width: 16, height: 16, channels: 3, background: '#d44' } }).png().toFile(image);
        p.assets = [{ id: 'hero', kind: 'character', name: '女孩', description: '红发女孩，圆眼和宽嘴', prompt: '按上传图保留角色身份；保持无文字单图状态', revisions: [{ id: 'upload', number: 1, imagePath: image, prompt: '按上传图保留角色身份', changeRequest: '用户上传参考图', createdAt: '' }], adoptedRevisionId: 'upload' }];
        p.shots = [{ id: 'shot-1', title: '入场', order: 1, scriptSegment: script, duration: 15, prompt: '入场', assetIds: ['hero'], stale: false }];
        f.runtime.saveProject(p);
        f.runtime.resolveAsset = async (_id, filename) => ({ filename, root: f.root });
        const sampleData = JSON.parse(await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8'));
        sampleData.frames.push({ number: 16, name: '额外结构细节', description: '补充同一角色真实结构细节，保持身份和材质连续。', visual_focus: '身体连接和材质清楚。', prompt: '补充同一角色真实结构细节，保持身份、比例和材质连续，不改变原本眼口、轮廓和连接方式，并清楚展示接触支撑。' });
        sampleData.post_text.items.push({ number: 16, name: '额外结构细节', caption: '补充身体结构与材质。' });
        let capturedPrompt = '', capturedImages: string[] = [];
        f.runtime.options.core.runFrame = async (_directory, prompt, _schema, options) => { capturedPrompt = prompt; capturedImages = options?.images || []; return { text: JSON.stringify(sampleData) }; };
        await handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero' }, f.runtime);
        assert.deepEqual(capturedImages, [image]);
        assert.match(capturedPrompt, /无文字单图状态/, '当前保存稿必须传给 Codex，并由 Skill 决定最终版式');
        assert.match(capturedPrompt, /当前资产已上传或已采用的身份参考/);
        assert.match(capturedPrompt, /先读取实际图片，再看文字中的尺寸、用途和当前要求/);
        assert.match(capturedPrompt, /只编写当前 .*角色设定卡/);
        const host = capturedPrompt.split('## 本次资产宿主约定')[1];
        assert.doesNotMatch(host, /至少15区|character-card-v2|双语角色标题|固定为主形象1区/, '角色卡内容规则应来自 Skill，不能在 TypeScript 宿主里重复硬编码');
        assert.doesNotMatch(host, /图内不生成说明文字、编号、标题、比例尺、箭头或资产排版/, '角色卡不能同时收到默认标注和全局禁字两条冲突指令');
    }
    finally {
        await f.close();
    }
});
test('asset planning only tracks the source images and shots used by that request', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        const first = path.join(f.root, 'first.png'), second = path.join(f.root, 'second.png');
        await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toFile(first);
        await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toFile(second);
        const revision = { id: 'first', number: 1, imagePath: first, prompt: '原图提示词', changeRequest: '', createdAt: '' };
        project.assets = [{ id: 'hero', kind: 'character', name: '女孩', description: '蓝色外套', prompt: '旧提示词', revisions: [revision], adoptedRevisionId: 'first', referenceRevisionId: 'first' }];
        project.shots = [
            { id: 'related', title: '入场', order: 1, scriptSegment: script, duration: 5, prompt: '女孩进门', assetIds: ['hero'], stale: false },
            { id: 'unrelated', title: '空镜', order: 2, scriptSegment: '窗外', duration: 5, prompt: '云', assetIds: [], stale: false },
        ];
        f.runtime.saveProject(project);
        f.runtime.resolveAsset = async (_id, filename) => ({ filename, root: f.root });
        const raw = await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8');
        const input = { projectId: project.id, assetId: 'hero' };
        f.runtime.options.core.runFrame = async (_dir, _prompt, _schema, options) => {
            assert.deepEqual(options?.images, []);
            const latest = f.runtime.getProject(project.id);
            latest.shots[0].stale = true;
            latest.shots[1].prompt = '暮云';
            const asset = latest.assets[0];
            asset.revisions.push({ ...revision, id: 'second', number: 2, imagePath: second });
            asset.adoptedRevisionId = asset.referenceRevisionId = 'second';
            f.runtime.saveProject(latest);
            return { text: raw };
        };
        const saved = await handleFrameContentAction('frame.asset.plan', { ...input, useRevisionAsBase: false }, f.runtime) as ProductionProject;
        assert.ok(saved.assets[0].prompt.startsWith(JSON.parse(raw).prompt));
        assert.equal(saved.assets[0].adoptedRevisionId, 'second');
        assert.equal(saved.assets[0].revisions.length, 2);
        assert.equal(saved.shots[1].prompt, '暮云');
        f.runtime.options.core.runFrame = async (_dir, _prompt, _schema, options) => {
            assert.deepEqual(options?.images, [first]);
            const latest = f.runtime.getProject(project.id);
            latest.assets[0].revisions[0].imagePath = second;
            f.runtime.saveProject(latest);
            return { text: raw };
        };
        await assert.rejects(handleFrameContentAction('frame.asset.plan', { ...input, revisionId: 'first', useRevisionAsBase: true }, f.runtime), /生成期间.*候选/);
        f.runtime.options.core.runFrame = async (_dir, _prompt, _schema, options) => {
            assert.deepEqual(options?.images, []);
            const latest = f.runtime.getProject(project.id);
            latest.frame!.creativeReferences = [{ id: 'new-reference', type: 'character', name: '女孩', note: '保留蓝色外套', scope: 'project', imagePath: second }];
            f.runtime.saveProject(latest);
            return { text: raw };
        };
        await assert.rejects(handleFrameContentAction('frame.asset.plan', { ...input, useRevisionAsBase: false }, f.runtime), /生成期间.*候选/);
        assert.equal(f.runtime.getProject(project.id).assets[0].prompt, saved.assets[0].prompt);
        assert.equal(f.runtime.store.list('frame-content-candidate').length, 3);
    }
    finally {
        await f.close();
    }
});
test('automation input detects formal references independently of adopted image changes', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        project.assets = [{ id: 'character', kind: 'character', name: '角色', description: '', prompt: '', adoptedRevisionId: 'r1', referenceRevisionId: 'r1', revisions: [] }];
        const beforeReference = frameAutomationInput(project);
        project.assets[0].referenceRevisionId = 'r2';
        assert.notEqual(frameAutomationInput(project), beforeReference);
    }
    finally {
        await f.close();
    }
});
test('saving an extra asset reference defaults to its adopted revision and preserves an explicitly pinned historical revision', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id);
        p.assets = [{ id: 'target', kind: 'character', name: '角色', description: '', prompt: '', revisions: [] }, { id: 'source', kind: 'prop', name: '道具', description: '', prompt: '', adoptedRevisionId: 'old', referenceRevisionId: 'formal', revisions: ['old', 'formal'].map(id => ({ id, number: 1, imagePath: `/${id}.png`, prompt: '', changeRequest: '', createdAt: '' })) }];
        f.runtime.saveProject(p);
        const saved = await handleFrameContentAction('frame.asset.updateReferences', { projectId: p.id, assetId: 'target', referenceAssetIds: ['source'] }, f.runtime) as ProductionProject;
        assert.equal(saved.frame!.assetReferences!.target.assetRevisionIds!.source, 'old');
        const pinned = await handleFrameContentAction('frame.asset.updateReferences', { projectId: p.id, assetId: 'target', referenceAssetIds: ['source'], assetRevisionIds: { source: 'formal' } }, f.runtime) as ProductionProject;
        assert.equal(pinned.frame!.assetReferences!.target.assetRevisionIds!.source, 'formal');
        const retained = await handleFrameContentAction('frame.asset.updateReferences', { projectId: p.id, assetId: 'target', referenceAssetIds: ['source'], notes: '保留所选版本' }, f.runtime) as ProductionProject;
        assert.equal(retained.frame!.assetReferences!.target.assetRevisionIds!.source, 'formal');
    }
    finally {
        await f.close();
    }
});
test('identical image files retain separate per-asset reference purposes and repeated uploads remain idempotent', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id), source = path.join(f.root, 'shared-reference.png');
        await sharp({ create: { width: 24, height: 24, channels: 3, background: '#456' } }).png().toFile(source);
        p.assets = ['hero', 'room'].map((id, index) => ({ id, kind: index ? 'scene' : 'character', name: id, description: '', prompt: '', revisions: [] }));
        f.runtime.saveProject(p);
        const upload = (assetId: string, note: string) => handleFrameReferenceAction('frame.asset.reference.upload', { projectId: p.id, assetId, path: source, name: assetId, note }, f.runtime) as Promise<{
            project: ProductionProject;
            referenceId: string;
        }>;
        const first = await upload('hero', '只参考人物身份'), second = await upload('room', '只参考空间光线');
        assert.notEqual(first.referenceId, second.referenceId);
        assert.equal(second.project.frame!.creativeReferences!.find(item => item.id === first.referenceId)!.note, '只参考人物身份');
        assert.equal(second.project.frame!.creativeReferences!.find(item => item.id === second.referenceId)!.note, '只参考空间光线');
        const repeated = await upload('room', '只参考空间光线');
        assert.equal(repeated.referenceId, second.referenceId);
        assert.equal(repeated.project.frame!.creativeReferences!.length, 2);
    }
    finally {
        await f.close();
    }
});
test('attaching a duplicate project reference keeps the explicit asset selection', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id), source = path.join(f.root, 'project-scene.png');
        await sharp({ create: { width: 24, height: 24, channels: 3, background: '#456' } }).png().toFile(source);
        project.assets = [{ id: 'room', kind: 'scene', name: '房间', description: '', prompt: '', revisions: [] }];
        f.runtime.saveProject(project);
        const uploaded = await handleFrameReferenceAction('frame.references.upload', { projectId: project.id, path: source, type: 'scene', name: '房间参考', note: '共享空间' }, f.runtime) as ProductionProject;
        const referenceId = uploaded.frame!.creativeReferences![0].id;
        const attached = await handleFrameReferenceAction('frame.asset.reference.upload', { projectId: project.id, assetId: 'room', path: source, name: '房间参考', note: '共享空间' }, f.runtime) as {
            project: ProductionProject;
            referenceId: string;
        };
        assert.equal(attached.referenceId, referenceId);
        assert.deepEqual(frameEffectiveCreativeReferenceIds(attached.project, attached.project.assets[0]), [referenceId]);
    }
    finally {
        await f.close();
    }
});
test('a separately uploaded reference image joins only the current asset plan without replacing its adopted image', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id), own = path.join(f.root, 'owned-character.png'), reference = path.join(f.root, 'new-reference.png');
        await sharp({ create: { width: 16, height: 16, channels: 3, background: '#d44' } }).png().toFile(own);
        await sharp({ create: { width: 24, height: 24, channels: 3, background: '#4a6' } }).png().toFile(reference);
        p.assets = [{ id: 'hero', kind: 'character', name: '红虫', description: '用户原图中的红虫', prompt: '按用户原图保留身份', revisions: [{ id: 'upload', number: 1, imagePath: own, prompt: '按用户原图保留身份', changeRequest: '用户上传参考图', createdAt: '' }], adoptedRevisionId: 'upload' }];
        p.shots = [{ id: 'shot-1', title: '靠近蛋糕', order: 1, scriptSegment: script, duration: 15, prompt: '红虫靠近蛋糕', assetIds: ['hero'], stale: false }];
        f.runtime.saveProject(p);
        const uploaded = await handleFrameReferenceAction('frame.asset.reference.upload', { projectId: p.id, assetId: 'hero', path: reference, name: '动作参考', note: '只参考弯曲和支撑，不改变红虫身份' }, f.runtime) as {
            project: ProductionProject;
            referenceId: string;
        };
        assert.deepEqual(uploaded.project.assets[0].revisions.map(revision => revision.id), ['upload']);
        assert.equal(uploaded.project.assets[0].adoptedRevisionId, 'upload');
        assert.deepEqual(uploaded.project.frame!.assetReferences!.hero.creativeReferenceIds, [uploaded.referenceId]);
        assert.equal(uploaded.project.frame!.creativeReferences![0].name, '动作参考');
        f.runtime.resolveAsset = async (_id, filename) => ({ filename, root: f.root });
        const sample = JSON.parse(await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8'));
        let images: string[] = [], prompt = '';
        f.runtime.options.core.runFrame = async (_directory, value, _schema, options) => { prompt = value; images = options?.images || []; return { text: JSON.stringify(sample) }; };
        const planned = await handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero' }, f.runtime) as ProductionProject;
        assert.match(images[0].split(path.sep).join('/'), /frame\/references\/[^/]+\.png$/);
        assert.deepEqual(await fs.readFile(images[0]), await fs.readFile(reference));
        assert.equal(images[1], own);
        const payload = JSON.parse(prompt.split('## 本次资产请求数据\n')[1].split('\n\n## 本次资产宿主约定')[0]);
        assert.deepEqual(payload.references.map((item: {
            id: string;
        }) => item.id), [uploaded.referenceId, 'hero']);
        assert.match(prompt, /当前资产专用上传参考图/);
        assert.match(prompt, /只参考弯曲和支撑/);
        assert.equal(planned.assets[0].adoptedRevisionId, 'upload');
        assert.deepEqual(planned.assets[0].revisions.map(revision => revision.id), ['upload']);
    }
    finally {
        await f.close();
    }
});
test('import preserves single-image library history, current selection, legacy prop kind and style', async () => { const f = await fixture(); try {
    const filename = await backupFile(f.root);
    const backup = JSON.parse(await fs.readFile(filename, 'utf8'));
    const canvas = backup.state.canvas;
    canvas.projectStyle = { visual_style: '手绘', palette: '青色', materials: '纸纹', era: '现代', notes: '柔和' };
    canvas.references = [1, 2, 3].map(n => ({ id: 'ref-' + n, name: '道具 ' + n, type: 'form', note: '用途 ' + n, imageId: 'img-1' }));
    canvas.assetLibrary = { version: 1, items: [{ id: 'library-1', group: 'prop', title: '道具', note: '当前用途', sourceKey: 'source:prop', referenceId: 'ref-2', versions: [1, 2, 3].map(n => ({ id: 'ref-' + n, imageId: 'img-1' })) }] };
    await fs.writeFile(filename, JSON.stringify(backup));
    const { project } = await handleFrameImportAction('frame.import', { path: filename }, f.runtime) as {
        project: ProductionProject;
    };
    assert.equal(project.assets.length, 1);
    const asset = project.assets[0];
    assert.equal(asset.kind, 'prop');
    assert.equal(asset.revisions.length, 3);
    assert.equal(asset.adoptedRevisionId, asset.revisions[1].id);
    assert.deepEqual(asset.revisions.map(v => v.number), [1, 2, 3]);
    assert.equal(project.styleGoal, '手绘\n青色\n纸纹\n现代\n柔和');
    const map = JSON.parse(await fs.readFile(path.join(f.root, project.id, 'frame-import/mapping.json'), 'utf8'));
    assert.equal(new Set(Object.values(map.references)).size, 1);
}
finally {
    await f.close();
} });
async function originalVariants(count = 2) {
    const request = JSON.parse(await fs.readFile('resources/frame/content/script-breakdown/examples/variants-request.json', 'utf8'));
    const output = fiveSceneFixture(JSON.parse(await fs.readFile('resources/frame/content/script-breakdown/examples/variants-output.json', 'utf8')));
    if (count === 3) {
        const third = structuredClone(output.variants[0]);
        third.shots[4].duration_sec = 3;
        third.shots[5].duration_sec = 7;
        output.variants.push(third);
    }
    return { request, output: count === 1 ? output.variants[0] : output, settings: normalizeFrameContentSettings({ ...request, variant_count: count }, 'breakdown') };
}
test('five-stage budgets preserve every second, collapsed stages, and reject invalid persisted settings', () => {
    assert.deepEqual(frameStageBudgets(17, [20, 20, 20, 20, 20]), [4, 4, 3, 3, 3]);
    assert.deepEqual(frameStageBudgets(17, [0, 100, 0, 0, 0]), [0, 17, 0, 0, 0]);
    assert.deepEqual(frameStageBudgets(2, [20, 20, 20, 20, 20]), [1, 1, 0, 0, 0]);
    assert.equal(normalizeFrameContentSettings({ density: 'dense' }, 'breakdown').density, 'brisk');
    assert.throws(() => normalizeFrameContentSettings({ pacing: { stage_weights: [20, 20, 20, 20, 19] } }, 'breakdown'), /总和/);
    assert.throws(() => normalizeFrameContentSettings({ targetDurationSec: 7201 }, 'breakdown'), /1–7200/);
});
test('adopting a direct candidate uses that breakdown version settings without a confirmation gate', async () => {
    const f = await fixture();
    try {
        const data = await originalVariants(1), project = f.runtime.getProject(f.project.id);
        project.script = data.request.source_text;
        project.frame!.breakdownSettings = data.settings;
        f.runtime.saveProject(project);
        f.runtime.options.core.runProduction = async () => ({ text: JSON.stringify(stationStageSheet()) });
        const generated = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id }, f.runtime) as ProductionProject;
        const candidate = generated.frame!.breakdownCandidates![0];
        const changed = { ...data.settings, targetDurationSec: 60 };
        await handleFrameContentAction('frame.script.settings', { projectId: project.id, scope: 'breakdown', settings: changed }, f.runtime);
        const adopted = await handleFrameContentAction('frame.script.breakdown.select', { projectId: project.id, candidateId: candidate.id }, f.runtime) as ProductionProject;
        assert.deepEqual(adopted.frame!.breakdownSettings, candidate.settings);
        assert.deepEqual(adopted.shots, []);
        assert.equal(frameStageReady(adopted, 'shots'), true);
    }
    finally {
        await f.close();
    }
});
for (const count of [1, 2, 3] as const)
    test(`${count} breakdown candidates persist before explicit selection and preserve the original manuscript`, async () => {
        const f = await fixture();
        try {
            const data = await originalVariants(count), project = f.runtime.getProject(f.project.id);
            project.script = data.request.source_text;
            project.frame!.breakdownSettings = data.settings;
            f.runtime.saveProject(project);
            const saved = await handleFrameContentAction('frame.script.settings', { projectId: project.id, scope: 'breakdown', settings: data.settings }, f.runtime) as ProductionProject;
            assert.equal(saved.script, project.script);
            const variants = Array.from({ length: count }, (_, index) => {
                const sheet = stationStageSheet();
                sheet.stages[0].visual = ['折伞横放在座面。', '灯光照亮伞柄。', '长椅旁留有空位。'][index];
                return sheet;
            });
            let sent: ReturnType<typeof stageRequest>;
            f.runtime.options.core.runProduction = async (_directory, prompt) => { sent = stageRequest(prompt); return { text: JSON.stringify(count === 1 ? variants[0] : { variants }) }; };
            const generated = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id }, f.runtime) as ProductionProject;
            assert.equal(sent.request.variant_count, count);
            for (const productionField of ['target_duration_sec', 'density', 'pacing', 'pacing_budget_sec'])
                assert.equal(Object.hasOwn(sent.request, productionField), false);
            assert.equal(generated.frame!.breakdownCandidates!.length, count);
            assert.deepEqual(generated.frame!.breakdownCandidates!.map(candidate => candidate.stageSheet), variants);
            assert.ok(generated.frame!.breakdownCandidates!.every(candidate => candidate.output.shots.length === 0));
            assert.equal(generated.shots.length, 0);
            assert.equal(generated.assets.length, 0);
            assert.equal(generated.script, project.script);
            const candidate = generated.frame!.breakdownCandidates!.at(-1)!;
            assert.deepEqual(candidate.sourceUnits, frameSourceUnits(project.script));
            const adopted = await handleFrameContentAction('frame.script.breakdown.select', { projectId: project.id, candidateId: candidate.id }, f.runtime) as ProductionProject;
            assert.equal(adopted.script, project.script);
            assert.equal(adopted.frame!.selectedBreakdownId, candidate.id);
            assert.deepEqual(adopted.shots, []);
            assert.deepEqual(adopted.assets, []);
            assert.deepEqual(candidate.settings, data.settings);
            adopted.script += '\n新事件发生。';
            f.runtime.saveProject(adopted);
            const reused = await handleFrameContentAction('frame.script.breakdown.select', { projectId: project.id, candidateId: candidate.id }, f.runtime) as ProductionProject;
            assert.equal(reused.frame!.selectedBreakdownId, candidate.id);
            assert.deepEqual(reused.shots, []);
        }
        finally {
            await f.close();
        }
    });
test('FRAME import restores creative and breakdown settings, alternatives, stage assignments and the chosen plan', async () => {
    const f = await fixture();
    try {
        const filename = await backupFile(f.root), backup = JSON.parse(await fs.readFile(filename, 'utf8')), data = await originalVariants();
        Object.assign(backup.state.nodes[0], { duration: 120, candidateCount: 3, pacing: { density: 'brisk', stage_weights: [0, 20, 30, 30, 20] }, genre: '冒险、温情', themes: ['互助'], tolerance: 5, limits: { characters: 4, props: 6 }, creativePreferences: { dialogue_mode: 'none', emotion: 'restrained', narrative_order: 'linear' } });
        backup.state.canvas.breakdownRuns = data.output.variants.map((output: any, index: number) => ({ id: `plan${index + 1}`, request: data.request, output, createdAt: '2026-01-01' }));
        backup.state.canvas.workflow.sourceKey = 'breakdown:plan2';
        await fs.writeFile(filename, JSON.stringify(backup));
        const { project } = await handleFrameImportAction('frame.import', { path: filename }, f.runtime) as {
            project: ProductionProject;
        };
        assert.deepEqual(project.frame!.scriptSettings, { count: 3, targetDurationSec: 120, density: 'brisk', pacing: { stage_weights: [0, 20, 30, 30, 20] } });
        assert.equal(project.frame!.creativeSettings!.durationToleranceSec, 5);
        assert.equal(project.frame!.creativeSettings!.dialogueMode, 'none');
        assert.deepEqual(project.frame!.breakdownSettings, data.settings);
        assert.equal(project.frame!.breakdownCandidates!.length, 2);
        const chosen = project.frame!.breakdownCandidates!.find(candidate => candidate.id === project.frame!.selectedBreakdownId)!;
        assert.equal(chosen.output.shots[4].duration_sec, 4);
        assert.equal(chosen.output.shots[4].stage, 5);
        assert.equal(project.shots[4].duration, 4);
        assert.equal(project.script, data.request.source_text);
    }
    finally {
        await f.close();
    }
});
test('breakdown rejects a different screenplay before changing settings or starting the model', async t => {
    const f = await fixture();
    t.after(f.close);
    let calls=0;
    f.runtime.options.core.runProduction=async()=>{calls++;throw Error('unexpected model call');};
    await assert.rejects(handleFrameContentAction('frame.script.breakdown',{projectId:f.project.id,expectedText:'旧原稿',targetDurationSec:24},f.runtime),/未启动分场生成/);
    assert.equal(calls,0);
    assert.equal(f.runtime.getProject(f.project.id).frame!.breakdownSettings,undefined);
});
test('a running breakdown saves its starting manuscript and pacing without replacing concurrent edits', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id);
        p.frame!.scriptSettings={count:1,targetDurationSec:16,density:'brisk',pacing:{stage_weights:[0,100]}};
        p.frame!.breakdownSettings={count:1,targetDurationSec:90,density:'balanced',pacing:{stage_weights:[100]}};
        f.runtime.saveProject(p);
        let calls = 0;
        const latestText=p.script+'\n新增事件。';
        f.runtime.options.core.runProduction = async (_root,prompt) => {
            calls++;
            const {request}=stageRequest(prompt);
            assert.equal(request.source_text,p.script);
            assert.equal(Object.hasOwn(request, 'pacing_budget_sec'), false);
            const changed=f.runtime.getProject(p.id);
            changed.script=latestText;
            changed.frame!.scriptSettings!.targetDurationSec=22;
            f.runtime.saveProject(changed);
            return {text:JSON.stringify(classroomStageSheet())};
        };
        const result=await handleFrameContentAction('frame.script.breakdown',{projectId:p.id},f.runtime) as ProductionProject;
        assert.equal(calls, 1);
        assert.equal(f.runtime.store.list('frame-content-candidate').length, 1);
        assert.equal(result.script,latestText);
        assert.equal(result.frame!.scriptSettings!.targetDurationSec,22);
        const candidate=result.frame!.breakdownCandidates![0];
        assert.equal(candidate.sourceText,p.script);
        assert.equal(candidate.settings.targetDurationSec,16);
        assert.deepEqual(candidate.settings.pacing, { stage_weights: [0, 100] });
        const guarded=await handleFrameContentAction('frame.script.breakdown.select',{projectId:p.id,candidateId:candidate.id,expectedBreakdownId:null},f.runtime) as ProductionProject;
        assert.equal(guarded.frame!.selectedBreakdownId,undefined);
        const updated=f.runtime.getProject(p.id);
        updated.script=p.script;
        updated.frame!.selectedBreakdownId='other-candidate';
        f.runtime.saveProject(updated);
        const concurrent=await handleFrameContentAction('frame.script.breakdown.select',{projectId:p.id,candidateId:candidate.id,expectedBreakdownId:null},f.runtime) as ProductionProject;
        assert.equal(concurrent.frame!.selectedBreakdownId,'other-candidate');
        const adopted=await handleFrameContentAction('frame.script.breakdown.select',{projectId:p.id,candidateId:candidate.id},f.runtime) as ProductionProject;
        assert.equal(adopted.frame!.selectedBreakdownId,candidate.id);
    }
    finally {
        await f.close();
    }
});
test('breakdown merges concurrent asset adoption and program edits into the latest project', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        project.assets = [{ id: 'hero', kind: 'character', name: '女孩', description: '', prompt: '', revisions: [], adoptedRevisionId: 'old' }];
        f.runtime.saveProject(project);
        let calls = 0;
        f.runtime.options.core.runProduction = async () => {
            calls++;
            const latest = f.runtime.getProject(project.id);
            latest.assets[0].adoptedRevisionId = 'new';
            latest.assets[0].prompt = '人工修改的资产提示词';
            latest.frame!.selectedProgramId = 'concurrent-program';
            latest.shots = [{ id: 'edited-shot', title: '人工镜头', order: 1, scriptSegment: script, duration: 15, prompt: '人工改动', assetIds: ['hero'], stale: false }];
            f.runtime.saveProject(latest);
            return { text: JSON.stringify(classroomStageSheet()) };
        };
        const result = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id }, f.runtime) as ProductionProject;
        assert.equal(calls, 1);
        assert.equal(result.frame!.breakdownCandidates!.length, 1);
        assert.equal(result.assets[0].adoptedRevisionId, 'new');
        assert.equal(result.assets[0].prompt, '人工修改的资产提示词');
        assert.equal(result.frame!.selectedProgramId, 'concurrent-program');
        assert.equal(result.shots[0].id, 'edited-shot');
    }
    finally {
        await f.close();
    }
});
test('production prepares shots only for the adopted stage sheet and preserves its stages across retries', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        f.runtime.saveProject(project);
        const sheet = classroomStageSheet();
        const pacing = { stage_weights: [15, 20, 25, 25, 15] };
        const calls: string[] = [];
        f.runtime.options.core.runFrame = async (_root, prompt, _schema, options) => {
            calls.push(options!.stage!);
            assert.equal(stageRequest(prompt).request.source_text, script);
            return { text: JSON.stringify(sheet) };
        };
        const generated = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id, targetDurationSec: 15, density: 'brisk', pacing }, f.runtime) as ProductionProject;
        assert.deepEqual(generated.shots, []);
        assert.equal(frameStageReady(generated, 'shots'), false);
        const candidate = generated.frame!.breakdownCandidates![0];
        assert.deepEqual(candidate.stageSheet, sheet);
        assert.deepEqual(candidate.output.shots, []);
        await prepareFrameStageShots(f.runtime, { projectId: project.id });
        const adopted = await handleFrameContentAction('frame.script.breakdown.select', { projectId: project.id, candidateId: candidate.id }, f.runtime) as ProductionProject;
        assert.deepEqual(calls, ['故事分场']);
        assert.deepEqual(adopted.shots, []);
        assert.equal(frameStageReady(adopted, 'shots'), true);
        const fixedScenes = candidate.output.scenes.map(({ id, heading, source_ids, action }) => ({ id, heading, source_ids, action }));
        assert.deepEqual(fixedScenes.map(scene => scene.heading), ['推开窗户', '放下笔记本']);

        const legacy = legacyCompleteBreakdown();
        const output = {
            ...legacy,
            estimated_duration_sec: 14,
            scenes: fixedScenes.map(scene => ({ ...legacy.scenes[0], id: scene.id, heading: scene.heading, source_ids: ['S002'], action: '模型改写的场内描述。' })),
            shots: legacy.shots.map((shot, index) => ({ ...shot, scene_id: fixedScenes[index].id, duration_sec: index ? 8 : 6, stage: index ? 4 : 2 })),
        };
        let response = output;
        const notes = '保留安静的表演';
        f.runtime.options.core.runFrame = async (_root, prompt, _schema, options) => {
            calls.push(options!.stage!);
            const request = JSON.parse(prompt.split('## 本次制作使用的原稿与设置\n')[1].split('\n\n')[0]).request;
            assert.equal(request.source_text, script);
            assert.equal(request.target_duration_sec, 15);
            assert.equal(request.density, 'brisk');
            assert.deepEqual(request.pacing_budget_sec, [2, 3, 4, 4, 2]);
            assert.match(prompt, /阶段秒数只作节奏参考/);
            assert.match(prompt, /场标、时空转换和完整事件/);
            const durationContract=JSON.stringify(_schema);
            assert.match(durationContract,/全片镜头合计为实际总时长/);
            assert.doesNotMatch(prompt+durationContract,/须等于本阶段预算|独立满足[^。]*各阶段预算/);
            assert.equal(request.notes, notes);
            const fixed = JSON.parse(prompt.split('## 已采用阶段（固定顺序）\n')[1].split('\n\n')[0]);
            assert.deepEqual(fixed, { sheet, scenes: fixedScenes.map(({ id, heading, source_ids }) => ({ id, heading, source_ids })) });
            return { text: JSON.stringify(response) };
        };
        for (const [invalid, reason] of [
            [{ ...output, scenes: [...output.scenes].reverse() }, /未按顺序使用全部已采用阶段/],
            [{ ...output, shots: [...output.shots].reverse() }, /没有按已采用阶段顺序排列/],
            [{ ...output, shots: output.shots.slice(0, 1) }, /遗漏已采用阶段/],
        ] as const) {
            response = invalid;
            await assert.rejects(prepareFrameStageShots(f.runtime, { projectId: project.id, notes }), reason);
            const unchanged = f.runtime.getProject(project.id);
            assert.deepEqual(unchanged.frame!.breakdownCandidates, adopted.frame!.breakdownCandidates);
            assert.equal(unchanged.frame!.selectedBreakdownId, candidate.id);
            assert.deepEqual(unchanged.shots, []);
            assert.equal(f.runtime.busyProjects.size, 0);
            const receipt = f.runtime.store.list<{ kind: string; raw: string; error: string }>('frame-content-candidate').at(-1)!;
            assert.equal(receipt.kind, 'stage-shots');
            assert.equal(receipt.raw, JSON.stringify(invalid));
            assert.match(receipt.error, reason);
        }

        response = output;
        await prepareFrameStageShots(f.runtime, { projectId: project.id, notes });
        const prepared = f.runtime.getProject(project.id);
        assert.equal(prepared.frame!.selectedBreakdownId, candidate.id);
        const saved = prepared.frame!.breakdownCandidates![0];
        assert.deepEqual(saved.stageSheet, sheet);
        assert.deepEqual(saved.output.scenes.map(({ id, heading, source_ids, action }) => ({ id, heading, source_ids, action })), fixedScenes);
        assert.deepEqual(prepared.shots.map(shot => shot.duration), [6, 8]);
        const productionContext = frameProductionContext(prepared);
        assert.equal(productionContext.target_duration_sec, 15);
        assert.equal(productionContext.suggested_shots_duration_sec, 14);
        assert.equal(productionContext.creative_target_duration_sec, 15);
        assert.deepEqual(productionContext.narrative_scenes!.map(scene => scene.label), fixedScenes.map(scene => scene.heading));
        assert.deepEqual(productionContext.narrative_scenes!.flatMap(scene => scene.shot_ids), prepared.shots.map(shot => shot.id));
        const changedSource = structuredClone(prepared);
        changedSource.script += '\n女孩离开教室。';
        assert.deepEqual(frameProductionContext(changedSource), productionContext, 'a revised manuscript does not replace the adopted breakdown source in video planning');
        await prepareFrameStageShots(f.runtime, { projectId: project.id, notes });
        assert.deepEqual(calls, ['故事分场', ...Array(4).fill('制作方案分镜')]);
        assert.deepEqual(f.runtime.getProject(project.id).shots, prepared.shots);
    }
    finally {
        await f.close();
    }
});
for (const invalid of ['json', 'references', 'duplicate', 'empty'] as const)
    test(`unusable ${invalid} response gives a normal retry error and retains the original receipt`, async () => {
        const f = await fixture();
        try {
            const project = f.runtime.getProject(f.project.id);
            f.runtime.saveProject(project);
            const output = classroomStageSheet();
            if (invalid === 'references')
                output.stages[0].sourceIds = ['S999'];
            if (invalid === 'duplicate')
                output.stages[0].sourceIds = ['S001', 'S001'];
            const raw = invalid === 'json' ? 'not-json' : invalid === 'empty' ? JSON.stringify({ variants: [] }) : JSON.stringify(output);
            let calls = 0;
            f.runtime.options.core.runProduction = async () => { calls++; return { text: raw }; };
            await assert.rejects(handleFrameContentAction('frame.script.breakdown', { projectId: project.id }, f.runtime), /返回格式无法保存.*重试/);
            assert.equal(calls, 1);
            assert.equal(f.runtime.getProject(project.id).frame!.breakdownCandidates, undefined);
            assert.equal(f.runtime.store.list<any>('frame-content-candidate')[0].raw, raw);
            f.runtime.options.core.runProduction = async (_root, prompt) => { calls++; assert.doesNotMatch(prompt, /失败候选：|只修正失败/); return { text: JSON.stringify(classroomStageSheet()) }; };
            const next = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id }, f.runtime) as ProductionProject;
            assert.equal(calls, 2);
            assert.equal(next.frame!.breakdownCandidates!.length, 1);
        }
        finally {
            await f.close();
        }
    });
test('breakdown sends actual selected reference images and records their per-candidate basis', async () => {
    const f = await fixture();
    try {
        const data = await originalVariants(1), p = f.runtime.getProject(f.project.id);
        p.frame!.assetWorkflow='simple';
        p.script = data.request.source_text;
        const image = path.join(f.root, 'creative.png');
        await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toFile(image);
        p.frame!.creativeReferences = [{ id: 'missing', type:'scene',name:'旧候车室',note:'',imagePath:path.join(f.root,'missing.png') },{ id: 'reference1', type: 'scene', name: '候车室', note: '只参考光线', imagePath: image }];
        f.runtime.saveProject(p);
        f.runtime.resolveAsset = async (_id, filename) => ({ filename, root: f.root });
        let seen: any, images: string[] | undefined;
        f.runtime.options.core.runFrame = async (_directory, prompt, _schema, options) => { seen = stageRequest(prompt); images = options?.images; return { text: JSON.stringify(stationStageSheet()) }; };
        const result = await handleFrameContentAction('frame.script.breakdown', { projectId: p.id, ...data.settings }, f.runtime) as ProductionProject;
        assert.deepEqual(images, [image]);
        assert.deepEqual(seen.request.visual_references, [{ id: 'reference1', type: 'scene', name: '候车室', note: '只参考光线' }]);
        assert.deepEqual(result.frame!.breakdownCandidates![0].creativeReferenceBasis?.map(reference => reference.id), ['reference1']);
        assert.match(result.frame!.breakdownCandidates![0].output.notes?.join('\n')||'',/旧候车室.*无法读取/);
        assert.equal(result.frame!.creativeReferences?.length,2);
    }
    finally {
        await f.close();
    }
});
test('import ignores obsolete expression and action references', async () => {
    const f = await fixture();
    try {
        const filename = await backupFile(f.root), backup = JSON.parse(await fs.readFile(filename, 'utf8')), sourceKey = 'character:hero';
        const ref = (id: string, mode: string, extra: Record<string, unknown> = {}) => ({ id, name: id, type: 'character', note: '角色', imageId: 'img-1', generated: { sourceKey, mode, ...extra } });
        backup.state.canvas.references = [ref('mother-old', 'identity'), ref('mother-new', 'identity'), ref('child-known', 'expression'), ref('child-legacy', 'action')];
        backup.state.canvas.characterAssets = { [sourceKey]: { currentResults: { identity: 'mother-old', expression: 'child-known', action: 'child-legacy' } } };
        await fs.writeFile(filename, JSON.stringify(backup));
        const { project } = await handleFrameImportAction('frame.import', { path: filename }, f.runtime) as {
            project: ProductionProject;
        };
        const map = JSON.parse(await fs.readFile(path.join(f.root, project.id, 'frame-import/mapping.json'), 'utf8'));
        assert.equal(project.assets.length, 1);
        assert.equal(project.assets[0].revisions.length, 2);
        assert.equal(map.references['child-known'], undefined);
        assert.equal(map.references['child-legacy'], undefined);
        for (const asset of project.assets)
            for (const revision of asset.revisions)
                await fs.access(revision.imagePath);
    }
    finally {
        await f.close();
    }
});
test('new breakdown sends metadata separately without renumbering old source IDs or changing the script', async () => {
    const f = await fixture();
    try {
        const { request, settings } = await originalVariants();
        const project = f.runtime.getProject(f.project.id);
        project.script = `微波炉倒计时：抢先一步\n第 1 场 厨房台面 NIGHT\n${request.source_text}`;
        f.runtime.saveProject(project);
        const response = stationStageSheet();
        response.stages[0].sourceIds = ['S004', 'S005'];
        response.stages[1].sourceIds = ['S007', 'S008'];
        let sent: any;
        f.runtime.options.core.runProduction = async (_directory, prompt) => { sent = stageRequest(prompt); return { text: JSON.stringify(response) }; };
        const updated = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id, ...settings, count: 1 }, f.runtime) as ProductionProject;
        assert.equal(sent.request.source_text, project.script);
        assert.match(sent.request.scale_lock, /女孩 × 1：长度 165 cm/);
        assert.match(sent.request.scale_lock, /教室 × 1：长度 900 cm/);
        assert.deepEqual(sent.source_metadata.map((unit: any) => [unit.id, unit.kind]), [['S001', 'title'], ['S002', 'scene-heading']]);
        assert.equal(sent.source_metadata[1].text, '第 1 场 厨房台面 NIGHT');
        assert.equal(sent.source_segments[0].id, 'S003');
        assert.equal(sent.source_segments[0].text, frameSourceUnits(request.source_text)[0].text);
        const candidate = updated.frame!.breakdownCandidates![0];
        assert.deepEqual(candidate.sourceUnits, frameSourceUnits(project.script));
        assert.equal(updated.script, project.script);
        assert.equal(updated.shots.length, 0);
        const adopted = await handleFrameContentAction('frame.script.breakdown.select', { projectId: project.id, candidateId: candidate.id }, f.runtime) as ProductionProject;
        assert.deepEqual(adopted.shots, []);
        assert.deepEqual(candidate.output.scenes.map(scene => scene.source_ids), [['S004', 'S005'], ['S007', 'S008']]);
        assert.equal(candidate.sourceUnits.find(unit => unit.id === 'S004')?.text, frameSourceUnits(request.source_text)[1].text);
    }
    finally {
        await f.close();
    }
});
test('breakdown stage instructions follow the complete project rules while prose-length targets remain nonblocking', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id), snapshot = path.join(f.root, project.id, 'frozen-skill');
        await fs.mkdir(snapshot, { recursive: true });
        const rules = '项目自定义规则。'.repeat(1500) + 'PROJECT_RULES_END';
        await fs.writeFile(path.join(snapshot, 'SKILL.md'), rules);
        project.skillSnapshotPath = 'frozen-skill';
        f.runtime.saveProject(project);
        const response = classroomStageSheet();
        response.synopsis.events = '梗'.repeat(241);
        let captured = '';
        f.runtime.options.core.runProduction = async (_directory, prompt) => { captured = prompt; return { text: JSON.stringify(response) }; };
        const result = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id, targetDurationSec: 15, pacing: { stage_weights: [15, 20, 25, 25, 15] } }, f.runtime) as ProductionProject;
        const payload = stageRequest(captured);
        assert.ok(payload.project_skill.endsWith(rules));
        assert.equal(payload.request.source_text, script);
        assert.match(captured, /不要把阶段拆成镜头/);
        const contract = await fs.readFile('resources/frame/content/script-breakdown/references/stage-sheet.md', 'utf8');
        assert.ok(captured.includes(contract));
        assert.deepEqual(result.frame!.breakdownCandidates![0].stageSheet?.synopsis, response.synopsis);
        assert.equal(result.script, script);
        assert.equal(f.runtime.store.list('frame-content-candidate').length, 1);
    }
    finally {
        await f.close();
    }
});
test('重新拆解采用明确旧方案与修改要求，新候选不覆盖旧方案和采用状态', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        f.runtime.saveProject(project);
        f.runtime.options.core.runProduction = async () => ({ text: JSON.stringify(classroomStageSheet()) });
        const first = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id, targetDurationSec: 15, pacing: { stage_weights: [15, 20, 25, 25, 15] } }, f.runtime) as ProductionProject;
        let base = first.frame!.breakdownCandidates![0];
        const adopted = await handleFrameContentAction('frame.script.breakdown.select', { projectId: project.id, candidateId: base.id }, f.runtime) as ProductionProject;
        base = adopted.frame!.breakdownCandidates![0];
        let captured = '';
        const edited = classroomStageSheet();
        edited.stages[1].performance = '她先扶稳桌沿，再松开笔记本。';
        f.runtime.options.core.runProduction = async (_directory, prompt) => { captured = prompt; return { text: JSON.stringify(edited) }; };
        const instructions = '保留开窗阶段，增加笔记本的落桌反应。';
        const updated = await handleFrameContentAction('frame.script.breakdown', { projectId: project.id, baseCandidateId: base.id, instructions }, f.runtime) as ProductionProject;
        const payload = stageRequest(captured);
        assert.equal(payload.request.notes, instructions);
        assert.deepEqual(payload.request.base_breakdown, base.stageSheet);
        assert.equal(updated.frame!.selectedBreakdownId, base.id);
        assert.deepEqual(updated.frame!.breakdownCandidates![0], base);
        const next = updated.frame!.breakdownCandidates![1];
        assert.notEqual(next.id, base.id);
        assert.deepEqual(next.stageSheet, edited);
        await assert.rejects(handleFrameContentAction('frame.script.breakdown', { projectId: project.id, baseCandidateId: 'missing', instructions }, f.runtime), /找不到.*拆解方案/);
    }
    finally {
        await f.close();
    }
});
test('prompt planning respects an explicit historical image or uploaded base and never silently falls back', async () => {
    const f = await fixture();
    try {
        const p = f.runtime.getProject(f.project.id);
        const paths = ['first', 'second', 'latest', 'reference'].map(n => path.join(f.root, n + '.png'));
        for (const image of paths)
            await sharp({ create: { width: 16, height: 16, channels: 3, background: '#d44' } }).png().toFile(image);
        p.assets = [{ id: 'hero', kind: 'character', name: '红虫', description: '红虫', prompt: '人物', adoptedRevisionId: 'v1', revisions: paths.slice(0, 3).map((imagePath, i) => ({ id: `v${i + 1}`, number: i + 1, imagePath, prompt: '人物', changeRequest: '', createdAt: '' })) }];
        p.shots = [{ id: 'shot-1', title: '入场', order: 1, scriptSegment: script, duration: 15, prompt: '入场', assetIds: ['hero'], stale: false }];
        p.frame!.creativeReferences = [{ id: 'ref', name: '上传基图', imagePath: paths[3], type: 'character', note: '只用这张' }];
        p.frame!.assetReferences = { hero: { assetIds: [], notes: '', creativeReferenceIds: ['ref'] } };
        f.runtime.saveProject(p);
        f.runtime.resolveAsset = async (_id, filename) => ({ filename, root: f.root });
        const sample = JSON.parse(await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8'));
        let images: string[] = [], prompt = '';
        f.runtime.options.core.runFrame = async (_directory, value, _schema, options) => { images = options?.images || []; prompt = value; return { text: JSON.stringify(sample) }; };
        p.assets[0].description = '旧说明错误写有四肢';
        p.assets[0].prompt = '旧提示词仍写有四肢';
        f.runtime.saveProject(p);
        await handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero', revisionId: 'v2', useRevisionAsBase: true }, f.runtime);
        assert.deepEqual(images, [paths[1], paths[3]]);
        assert.match(prompt, /明确选定的图片版本 2/);
        const request = JSON.parse(prompt.split('## 本次资产请求数据\n')[1].split('\n\n## 本次资产宿主约定')[0]);
        assert.deepEqual(request.identity_authority, { kind: 'revision', id: 'hero', revisionId: 'v2', revisionNumber: 2, policy: 'selected_base_visible_structure_is_authoritative' });
        assert.equal(request.asset.current_prompt, undefined);
        assert.equal(request.asset.previous_prompt_not_authoritative, undefined);
        assert.match(request.visual.primary_frame_policy, /显式选中的基图是身份与可见结构的首要依据/);
        assert.match(request.visual.primary_frame_policy, /不能重新加入基图中不存在的肢体/);
        await handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero', baseCreativeReferenceId: 'ref' }, f.runtime);
        assert.deepEqual(images, [paths[3]]);
        await handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero', useRevisionAsBase: false }, f.runtime);
        assert.deepEqual(images, [paths[3]], '全新生成不得擅自拿旧产出作基线，关联参考仍保留');
        await assert.rejects(handleFrameContentAction('frame.asset.plan', { projectId: p.id, assetId: 'hero', revisionId: 'missing', useRevisionAsBase: true }, f.runtime), /所选图片版本已不存在/);
        assert.equal(f.runtime.getProject(p.id).assets[0].adoptedRevisionId, 'v1');
        assert.equal(f.runtime.getProject(p.id).assets[0].revisions.length, 3);
    }
    finally {
        await f.close();
    }
});
test('asset planning can prepare a standalone design before screenplay and shot approvals', async () => {
    const f = await fixture();
    try {
        const project = f.runtime.getProject(f.project.id);
        project.script = '';
        project.shots = [];
        project.assets = [{ id: 'hero', name: '女孩', kind: 'character', description: '短发，蓝色外套', prompt: '按角色说明设计', revisions: [] }];
        f.runtime.saveProject(project);
        const sample = await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8');
        let requested = '';
        f.runtime.options.core.runProduction = async (_directory, prompt) => { requested = prompt; return { text: sample }; };
        const planned = await handleFrameContentAction('frame.asset.plan', { projectId: project.id, assetId: 'hero' }, f.runtime) as ProductionProject;
        assert.ok(planned.assets[0].prompt);
        assert.match(requested, /短发，蓝色外套/);
        assert.equal(f.runtime.store.list('task').length, 0);
    }
    finally {
        await f.close();
    }
});
