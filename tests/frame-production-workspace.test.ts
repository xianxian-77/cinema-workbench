import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { Store } from '../src/main/core/store';
import {frameScriptReferenceAssetId,frameScriptReferenceRevisionId} from '../src/shared/frame-references';
import type { ProductionProject, ProductionTask } from '../src/shared/production-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
import { createFrameProgramDraft, saveAtmosphereCrops, saveFrameSegment, readFrameProgramWorkspace, reorderFrameSegments, removeFrameSegment } from '../src/main/production/frame/workspace';
import { frameSegmentSignature, frameSegmentSubmissionReady, getFrameProgram, newFrameState } from '../src/main/production/frame/state';
import { captureFrameStory } from '../src/main/production/frame/story-versions';
import { readFrameState } from '../src/main/production/handlers/frame';
import { handleFrameContentAction } from '../src/main/production/frame/content';
import { buildFrameVideoTask, executeFrameVideoTask, generateFrameVideo, prepareFrameVideoTask } from '../src/main/production/frame/video';
import { createProductionAdapters } from '../src/main/production/adapters';
import type { MediaExecutionPort } from '../src/main/production/media-execution-port';
import { renderFrameVideoPromptDocument, type FrameVideoPromptDocument } from '../src/shared/frame-video-prompt-document';
async function fixture(t: TestContext) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frame-workspace-')), store = new Store(path.join(root, 'db'));
    const image = path.join(root, 'one.png'), secondImage = path.join(root, 'two.png');
    await fs.writeFile(image, 'first image');
    await fs.writeFile(secondImage, 'second image');
    let project: ProductionProject = { id: 'p', title: '门口', brief: '', script: '女孩走到门口。男孩回头。', styleGoal: '', aspectRatio: '16:9', scriptRevisions: [], references: [], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '',
        assets: [{ id: 'a', kind: 'character', name: '女孩', description: '女孩', prompt: '女孩', adoptedRevisionId: 'r1', revisions: [{ id: 'r1', number: 1, imagePath: image, prompt: '女孩', changeRequest: '', createdAt: '' }, { id: 'r2', number: 2, imagePath: secondImage, prompt: '女孩', changeRequest: '', createdAt: '' }] }],
        shots: [{ id: 's1', order: 0, title: '门口', duration: 5, scriptSegment: '女孩走到门口。', assetIds: ['a'], prompt: '女孩走到门口。', stale: false }, { id: 's2', order: 1, title: '回头', duration: 5, scriptSegment: '男孩回头。', assetIds: [], prompt: '男孩回头。', stale: false }], frame: newFrameState() };
    const runtime = { store, options: { resourcesDir: path.resolve('resources') }, settings: { video: { model: 'seedance2.0_vip' } }, busyProjects: new Set<string>(), isClosed: () => false, uid: randomUUID, timestamp: () => new Date().toISOString(), getProject: () => structuredClone(project), saveProject: (value: ProductionProject) => { project = structuredClone(value); return value; }, resolveAsset: async (_id: string, filename: string) => ({ filename, root }) } as unknown as ProductionRuntime;
    t.after(async () => { store.close(); await fs.rm(root, { recursive: true, force: true }); });
    const input = () => { const program = getFrameProgram(project)!; return { projectId: 'p', programId: program.id, expectedRevision: program.revision }; };
    const add = async (prompt = '女孩走向门口。') => { await saveFrameSegment(runtime, { ...input(), patch: { prompt, duration: 5, sourceShotIds: ['s1'], referenceAssetIds: ['a'] } }); return getFrameProgram(project)!.segments.at(-1)!; };
    return { runtime, image, project: () => project, input, add, edit: (change: (value: ProductionProject) => void) => change(project) };
}
test('segment autosave merges concurrent independent edits but never overwrites the same segment',async t=>{
    const f=await fixture(t);
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const first=await f.add(),second=await f.add('另一段原稿');
    const snapshot=f.input(),signatures=readFrameState(f.runtime,f.project()).segmentEditSignatures!;
    const save=(segmentId:string,prompt:string)=>saveFrameSegment(f.runtime,{...snapshot,segmentId,
        expectedSegmentEditSignature:signatures[segmentId],patch:{prompt}});
    const firstSave=save(first.id,'第一段新稿');
    const secondSave=save(second.id,'第二段新稿');
    await Promise.all([firstSave,secondSave]);
    assert.deepEqual(getFrameProgram(f.project())!.segments.map(segment=>segment.prompt),['第一段新稿','第二段新稿']);
    await assert.rejects(save(first.id,'过时窗口的稿子'),/本段.*更新.*草稿未覆盖/);
    assert.equal(getFrameProgram(f.project())!.segments[0].prompt,'第一段新稿');
    await assert.rejects(saveFrameSegment(f.runtime,{...snapshot,patch:{}}),/制作方案已变化/);
});

test('a reference save preserves a sibling edit made during file reading',async t=>{
    const f=await fixture(t);
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const first=await f.add(),second=await f.add();
    const snapshot=f.input(),resolve=f.runtime.resolveAsset;
    f.runtime.resolveAsset=async (...args)=>{
        f.runtime.resolveAsset=resolve;
        await saveFrameSegment(f.runtime,{...snapshot,segmentId:second.id,patch:{prompt:'并行保存的提示词'}});
        return resolve(...args);
    };
    const result=await saveFrameSegment(f.runtime,{...snapshot,segmentId:first.id,patch:{},referenceRevisionIds:{a:'r2'}});
    const [references,unrelated]=getFrameProgram(result)!.segments;
    assert.equal(references.referenceBindings?.[0].revisionId,'r2');
    assert.equal(unrelated.prompt,'并行保存的提示词');
});

test('24 independent editors can pin a new image and save without losing siblings',async t=>{
    const f=await fixture(t);
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    for(let index=0;index<24;index++)await f.add(`Original segment ${index}`);
    const snapshot=f.input(),signatures=readFrameState(f.runtime,f.project()).segmentEditSignatures!;
    const segments=getFrameProgram(f.project())!.segments;
    await Promise.all(segments.map((segment,index)=>saveFrameSegment(f.runtime,{...snapshot,segmentId:segment.id,
        expectedSegmentEditSignature:signatures[segment.id],patch:{prompt:`Edited segment ${index}`},referenceRevisionIds:{a:'r2'}})));
    assert.deepEqual(getFrameProgram(f.project())!.segments.map(segment=>[segment.prompt,segment.referenceBindings?.[0]?.revisionId]),
        segments.map((_segment,index)=>[`Edited segment ${index}`,'r2']));
});

test('project screenplay originals become pinned video inputs only for the segment that selected them',async t=>{
    const f=await fixture(t),root=path.dirname(f.image),source=path.join(root,'剧本原图.png');
    f.runtime.projectRoot=()=>root;
    const original=await sharp({create:{width:8,height:6,channels:3,background:'#405060'}}).png().toBuffer();
    await fs.writeFile(source,original);
    const hash=createHash('sha256').update(original).digest('hex');
    const car=frameScriptReferenceAssetId('p','author:car'),revision=frameScriptReferenceRevisionId(hash);
    f.edit(project=>{
        project.frame!.creativeReferences=[
            {id:'author:car',name:'银灰轿车',note:'车身和车灯',type:'prop',imagePath:source,scope:'project',contentHash:hash},
            {id:'unused',name:'未选街道',note:'',type:'scene',imagePath:source,scope:'project'},
            {id:'private',name:'其他资产的参考图',note:'',type:'form',imagePath:source,scope:'asset',ownerAssetId:'a'}
        ];
    });
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const first=await f.add('@图片1 女孩在门口。'),sibling=await f.add('@图片1 女孩转身。');
    await readFrameProgramWorkspace(f.runtime,{...f.input()});
    const task=async(segmentId=first.id)=>buildFrameVideoTask(f.runtime,{...f.input(),segmentId});
    assert.deepEqual((await task()).inputAssetReferenceIds,['a']);
    const save=async(ref:string,revisionId?:string)=>saveFrameSegment(f.runtime,{...f.input(),segmentId:first.id,
        patch:{referenceAssetIds:['a',ref],prompt:'@图片1 女孩走到 @图片2 银灰轿车旁。'},...(revisionId?{referenceRevisionIds:{[ref]:revisionId}}:{})});
    const before=f.input();
    await assert.rejects(save(frameScriptReferenceAssetId('other','author:car')),/参考资产不属于当前项目/);
    await assert.rejects(save(frameScriptReferenceAssetId('p','private')),/参考资产不属于当前项目/);
    await assert.rejects(save(car,'script-image:wrong'),/版本已变化/);
    assert.deepEqual(f.input(),before);
    assert.equal(await fs.stat(path.join(root,'frame/video-script-references')).then(()=>true,()=>false),false);
    const saved=await save(car,revision);
    const binding=getFrameProgram(saved)!.segments[0].referenceBindings!.find(item=>item.assetId===car)!;
    assert.deepEqual([binding.revisionId,binding.imageHash,binding.selectionMode,binding.creativeReference],[revision,hash,'fixed',{id:'author:car',type:'prop'}]);
    assert.notEqual(binding.imagePath,source);
    assert.deepEqual(saved.assets.map(asset=>asset.id),['a']);
    const prepared=await task();
    assert.deepEqual(prepared.inputAssetReferenceIds,['a',car]);
    assert.deepEqual(await fs.readFile(prepared.inputImagePaths![1]),original);
    assert.ok(prepared.inputRevisionIds.includes(revision));
    const submitted:string[]=[];
    const submit:MediaExecutionPort['submitVideo']=async input=>{
        assert.match(input.prompt,/@图片2 银灰轿车/);
        for(const image of input.images)submitted.push(createHash('sha256').update(await fs.readFile(image)).digest('hex'));
        return {remoteId:'mock-car',status:'pending'};
    };
    let savedTask=structuredClone(prepared);
    const port={getProject:f.runtime.getProject,projectRoot:f.runtime.projectRoot,resolveAsset:f.runtime.resolveAsset,
        getTask:()=>savedTask,saveTask:(task:ProductionTask)=>savedTask=task,reserveSubmission(){},recordTaskEvent(){},submitVideo:submit} as unknown as MediaExecutionPort;
    await executeFrameVideoTask(port,prepared,new AbortController().signal);
    assert.deepEqual(submitted,[createHash('sha256').update('first image').digest('hex'),hash]);
    assert.equal(savedTask.remoteId,'mock-car');
    assert.deepEqual((await task(sibling.id)).inputAssetReferenceIds,['a']);
    const legacy=frameScriptReferenceAssetId('p','unused');
    const withLegacy=await saveFrameSegment(f.runtime,{...f.input(),segmentId:sibling.id,patch:{referenceAssetIds:[legacy],prompt:'@图片1 为街道参考。'}});
    assert.equal(getFrameProgram(withLegacy)!.segments[1].referenceBindings![0].revisionId,revision);
    assert.deepEqual((await task(sibling.id)).inputAssetReferenceIds,[legacy]);
    await fs.writeFile(source,'overwritten');
    f.edit(project=>{project.frame!.creativeReferences=[];});
    await save(car,revision);
    assert.deepEqual(await fs.readFile((await task()).inputImagePaths![1]),original);
    await assert.rejects(saveFrameSegment(f.runtime,{...f.input(),segmentId:sibling.id,patch:{referenceAssetIds:['a',car]}}),/参考资产不属于当前项目/);
    await saveFrameSegment(f.runtime,{...f.input(),segmentId:first.id,patch:{prompt:'@图片1 女孩转身。'}});
    assert.deepEqual((await task()).inputAssetReferenceIds,['a']);
    await saveFrameSegment(f.runtime,{...f.input(),segmentId:first.id,patch:{referenceAssetIds:['a']}});
    assert.deepEqual(getFrameProgram(f.project())!.segments[0].referenceBindings!.map(item=>item.assetId),['a']);
});
test('selected atmosphere cells become ordered, independently cropped video inputs',async t=>{
    const f=await fixture(t),sheet=path.join(path.dirname(f.image),'sheet.png');
    f.runtime.projectRoot=()=>path.dirname(f.image);
    const pixels=Buffer.alloc(12*6*3);
    for(let y=0;y<6;y++)for(let x=0;x<12;x++)pixels[(y*12+x)*3]=(Math.floor(y/2)*3+Math.floor(x/4)+1)*20;
    await sharp(pixels,{raw:{width:12,height:6,channels:3}}).png().toFile(sheet);
    f.edit(project=>project.assets.push({id:'sheet',kind:'scene',purpose:'atmosphere',sourceEpisodeId:'p',name:'氛围',description:'',prompt:'',adoptedRevisionId:'sheet-v1',revisions:[{id:'sheet-v1',number:1,imagePath:sheet,prompt:'',changeRequest:'',createdAt:''}]}));
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const original=await saveFrameSegment(f.runtime,{...f.input(),patch:{prompt:'【镜头描述】\n@图片1 参考光线，@图片2 固定身份。',duration:5,sourceShotIds:['s1'],referenceAssetIds:['sheet','a']}});
    const segmentId=getFrameProgram(original)!.segments[0].id;
    await assert.rejects(buildFrameVideoTask(f.runtime,{...f.input(),segmentId}),/整张氛围联系表不能用于视频/);
    const allCells=Array.from({length:9},(_,index)=>({assetId:'sheet',revisionId:'sheet-v1',rect:{left:index%3*4,top:Math.floor(index/3)*2,width:4,height:2}}));
    const gallery=await saveAtmosphereCrops(f.runtime,{projectId:'p',panels:allCells});
    assert.equal(gallery.length,9);
    assert.deepEqual((await saveAtmosphereCrops(f.runtime,{projectId:'p',panels:allCells})).map(asset=>asset.id),gallery.map(asset=>asset.id));
    assert.deepEqual(f.project().assets.filter(asset=>asset.atmospherePanel).map(asset=>asset.id),gallery.map(asset=>asset.id));
    assert.deepEqual(getFrameProgram(f.project())!.segments[0].referenceAssetIds,['sheet','a']);
    const rectangles:Record<number,{left:number;top:number;width:number;height:number}>={9:{left:9,top:4,width:2,height:1},2:{left:5,top:0,width:3,height:2}};
    const apply=async(cells:number[])=>getFrameProgram(await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{},atmospherePanels:cells.map(cell=>({assetId:'sheet',revisionId:'sheet-v1',rect:rectangles[cell]}))}))!.segments[0];
    const chosen=await apply([9,2]);
    assert.equal(chosen.referenceAssetIds[0],'a');
    assert(!chosen.referenceAssetIds.includes('sheet'));
    assert.match(chosen.prompt,/本段场景氛围 参考光线，@图片1 固定身份/);
    for(const [index,cell] of [9,2].entries()){
        const id=chosen.referenceAssetIds[index+1],binding=chosen.referenceBindings!.find(item=>item.assetId===id)!;
        const data=await sharp(binding.imagePath).raw().toBuffer({resolveWithObject:true});
        assert.deepEqual([data.info.width,data.info.height,data.data[0]],[rectangles[cell].width,rectangles[cell].height,cell*20]);
    }
    const reordered=await apply([2,9]);
    assert.deepEqual(reordered.referenceAssetIds,['a',chosen.referenceAssetIds[2],chosen.referenceAssetIds[1]]);
    assert.match(reordered.prompt,/本段场景氛围 参考光线，@图片1 固定身份/);
    assert.equal(reordered.prompt.match(/【氛围参考】/g)?.length,1);
    const task=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId});
    assert.deepEqual(task.inputAssetReferenceIds,reordered.referenceAssetIds);
    const submittedColors=await Promise.all(task.inputImagePaths!.slice(1).map(async imagePath=>(await sharp(imagePath).raw().toBuffer())[0]));
    assert.deepEqual(submittedColors,[40,180]);
    const editedCropId=reordered.referenceAssetIds[1],editedImage=path.join(path.dirname(sheet),'edited-crop.png');
    await sharp({create:{width:3,height:2,channels:3,background:{r:99,g:0,b:0}}}).png().toFile(editedImage);
    f.edit(project=>{
        const crop=project.assets.find(asset=>asset.id===editedCropId)!;
        crop.revisions.push({...crop.revisions[0],id:'edited-crop',number:2,imagePath:editedImage});
    });
    const beforeApply=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId});
    assert.equal((await sharp(beforeApply.inputImagePaths![1]).raw().toBuffer())[0],40);
    await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{},referenceRevisionIds:{[editedCropId]:'edited-crop'},
        atmospherePanels:[2,9].map(cell=>({assetId:'sheet',revisionId:'sheet-v1',rect:rectangles[cell]}))});
    const afterApply=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId});
    assert.equal((await sharp(afterApply.inputImagePaths![1]).raw().toBuffer())[0],99);
    assert.equal(f.project().assets.find(asset=>asset.id===editedCropId)?.adoptedRevisionId,reordered.referenceBindings!.find(binding=>binding.assetId===editedCropId)?.revisionId);
    await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{prompt:'@图片2 保留暖色侧光。\n故事内容：女孩走到门口。\n0-2s 暖色侧光参考 @图片2；2-5s 冷色逆光参考 @图片3，@图片1 保持身份。'}});
    const coldOnly=await apply([9]);
    assert.match(coldOnly.prompt,/暖色侧光参考 本段场景氛围；2-5s 冷色逆光参考 @图片2，@图片1 保持身份/);
    assert.match(coldOnly.prompt,/^本段场景氛围 保留暖色侧光。/);
    assert.deepEqual(coldOnly.referenceAssetIds,['a',reordered.referenceAssetIds[2]]);
    const cleared=await apply([]);
    assert.deepEqual(cleared.referenceAssetIds,['a']);
    assert.doesNotMatch(cleared.prompt,/@图片[23]|【氛围参考】/);
    assert.deepEqual(getFrameProgram(original)!.segments[0].referenceAssetIds,['sheet','a']);
    const unavailableCrop=f.project().assets.find(asset=>asset.id===editedCropId)!;
    const cropPath=unavailableCrop.revisions[0].imagePath!;
    const cropBytes=await fs.readFile(cropPath);
    await fs.rm(cropPath);
    const originalSegment=structuredClone(getFrameProgram(f.project())!.segments[0]);
    await assert.rejects(apply([2]),/氛围裁图.*图片不可用/);
    await fs.writeFile(cropPath,'not a picture');
    await assert.rejects(apply([2]),/氛围裁图.*图片不可用/);
    assert.deepEqual(getFrameProgram(f.project())!.segments[0],originalSegment);
    assert.deepEqual((await buildFrameVideoTask(f.runtime,{...f.input(),segmentId})).inputAssetReferenceIds,['a']);
    await fs.writeFile(cropPath,cropBytes);
    await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{prompt:'故事内容：女孩走到门口。\n0-5s 沿用 ＠图２ 的暖光。'}});
    const orphanAlias=await apply([2]);
    assert.match(orphanAlias.prompt,/沿用 未绑定的参考图 的暖光/);
    assert.match(orphanAlias.prompt,/@图片2作为视频氛围参考/);
    await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{prompt:'女孩走到门口。'}});
    const implicit=await apply([2]);
    const withImplicit=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId});
    assert.deepEqual(withImplicit.inputAssetReferenceIds,implicit.referenceAssetIds);
    assert.equal(await fs.readFile(withImplicit.inputImagePaths![0],'utf8'),'first image');
    const timeline='故事内容：女孩走到门口。\n0-5s 贴地跟拍，女孩到门口停下。';
    await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{prompt:`@图片1 为女孩参考。\n${timeline}`}});
    const withNewFormat=await apply([2]);
    assert.match(withNewFormat.prompt,/^@图片1 为女孩参考。\n@图片2作为视频氛围参考/);
    assert.ok(withNewFormat.prompt.endsWith(timeline));
    assert.equal((await apply([])).prompt,`@图片1 为女孩参考。\n${timeline}`);
    await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{prompt:`【素材绑定】\n@图1：角色参考。\n【氛围参考】\n${timeline.replace('贴地跟拍','贴地跟拍 @图1')}`}});
    const mixed=await apply([2]);
    assert.match(mixed.prompt,/故事内容：女孩走到门口。\n0-5s 贴地跟拍 @图片1/);
    assert.deepEqual((await buildFrameVideoTask(f.runtime,{...f.input(),segmentId})).inputAssetReferenceIds,mixed.referenceAssetIds);
    await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{prompt:`@图片1 为女孩参考。\n@图片2 作为视频氛围参考。\n${timeline}`}});
    assert.equal((await apply([2])).prompt.match(/作为视频氛围参考/gu)?.length,1);
    assert.equal((await apply([])).prompt,`@图片1 为女孩参考。\n${timeline}`);
    const legacyDialogue='女孩说：「打开 ＠图２。」';
    await apply([2]);
    await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{prompt:`@图片1 为女孩参考。\n${timeline}\n${legacyDialogue}`}});
    assert.ok((await apply([9])).prompt.includes(legacyDialogue));
    const action='女孩指向 @图片2 的光线，说：「打开 @图片2。」';
    const promptDocument:FrameVideoPromptDocument={version:1,sceneTitle:'门口',styleConcept:'纸雕。',overview:'女孩停下。',
        references:['@图片1 固定女孩的外形。','@图片2作为视频氛围参考，仅取光影、色彩与环境质感。'],notes:['门外传来雨声。'],
        shots:[{number:7,camera:'平视｜定机',duration:5,action}]};
    await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{promptDocument}});
    const updated=await apply([2]);
    assert.deepEqual(updated.promptDocument,{...promptDocument,shots:[{...promptDocument.shots[0],action:'女孩指向 本段场景氛围 的光线，说：「打开 @图片2。」'}]});
    assert.equal(updated.prompt,renderFrameVideoPromptDocument(updated.promptDocument!));
    assert.deepEqual((await buildFrameVideoTask(f.runtime,{...f.input(),segmentId})).inputAssetReferenceIds,updated.referenceAssetIds);
    const noPanel=await apply([]);
    assert.deepEqual(noPanel.promptDocument?.references,[promptDocument.references[0]]);
    assert.equal(noPanel.promptDocument?.shots[0].action,updated.promptDocument?.shots[0].action);
});
test('reordering or removing reference slots does not reinterpret existing aliases',async t=>{
    const f=await fixture(t);
    f.runtime.projectRoot=()=>path.dirname(f.image);
    const second=path.join(path.dirname(f.image),'two.png');
    f.edit(project=>project.assets.push({...project.assets[0],id:'b',name:'男孩',adoptedRevisionId:'b-v1',revisions:[{...project.assets[0].revisions[0],id:'b-v1',imagePath:second}]}));
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const initial=await saveFrameSegment(f.runtime,{...f.input(),patch:{prompt:'@图1 为女孩参考，＠图片２为男孩参考。',referenceAssetIds:['a','b']}});
    const segmentId=getFrameProgram(initial)!.segments[0].id;
    const reordered=await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{referenceAssetIds:['b','a']}});
    assert.equal(getFrameProgram(reordered)!.segments[0].prompt,'@图片2 为女孩参考，@图片1为男孩参考。');
    const submitted=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId});
    assert.deepEqual(submitted.inputAssetReferenceIds,['b','a']);
    assert.deepEqual(await Promise.all(submitted.inputImagePaths!.map(file=>fs.readFile(file,'utf8'))),['second image','first image']);
    const reduced=await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{referenceAssetIds:['a']}});
    assert.equal(getFrameProgram(reduced)!.segments[0].prompt,'@图片1 为女孩参考，已移除的参考图为男孩参考。');
    await assert.rejects(saveFrameSegment(f.runtime,{...f.input(),segmentId,expectedPrompt:'过期提示词',patch:{prompt:'不得覆盖'}}),/草稿未覆盖/);
    assert.equal(getFrameProgram(f.project())!.segments[0].prompt,getFrameProgram(reduced)!.segments[0].prompt);
    const document:FrameVideoPromptDocument={version:1,sceneTitle:'门口',styleConcept:'纸雕。',overview:'两人在门边。',references:['@图片1 女孩。','@图片2 男孩。'],notes:[],
        shots:[{number:1,camera:'平视',duration:5,action:'@图片1 走向 @图片2，女孩说：「看 @图片2。」'}]};
    await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{promptDocument:document,referenceAssetIds:['a','b']}});
    const swapped=await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{referenceAssetIds:['b','a']}});
    assert.equal(getFrameProgram(swapped)!.segments[0].promptDocument?.shots[0].action,'@图片2 走向 @图片1，女孩说：「看 @图片2。」');
    f.edit(project=>{getFrameProgram(project)!.planningSettings={notes:'保持',referenceAssetIds:['a','b']};});
    f.runtime.store.put('project','p',f.project());
    Object.assign(f.runtime,{assetOf:(project:ProductionProject,id:string)=>project.assets.find(asset=>asset.id===id),options:{...f.runtime.options,emit(){}}});
    await handleFrameContentAction('frame.asset.remove',{projectId:'p',assetId:'a'},f.runtime);
    const afterRemoval=getFrameProgram(f.project())!;
    assert.deepEqual(afterRemoval.planningSettings?.referenceAssetIds,['b']);
    assert.deepEqual(afterRemoval.segments[0].referenceBindings?.map(binding=>binding.revisionId),['b-v1']);
    assert.deepEqual(afterRemoval.segments[0].promptDocument?.references,['已移除的参考图 女孩。','@图片1 男孩。']);
    assert.equal(afterRemoval.segments[0].promptDocument?.shots[0].action,'已移除的参考图 走向 @图片1，女孩说：「看 @图片2。」');
    assert.equal(afterRemoval.segments[0].prompt,renderFrameVideoPromptDocument(afterRemoval.segments[0].promptDocument!));
});
test('unused missing reference does not block the workspace or the actual submission input',async t=>{
    const f=await fixture(t);
    f.runtime.projectRoot=()=>path.dirname(f.image);
    f.edit(project=>project.assets.push({...project.assets[0],id:'unused',adoptedRevisionId:'missing',revisions:[{...project.assets[0].revisions[0],id:'missing',imagePath:path.join(path.dirname(f.image),'missing.png')}]}));
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const sheet=path.join(path.dirname(f.image),'mood.png');
    await sharp({create:{width:4,height:2,channels:3,background:'#678f80'}}).png().toFile(sheet);
    f.edit(project=>project.assets.push({id:'mood',kind:'scene',purpose:'atmosphere',sourceEpisodeId:'p',name:'氛围',description:'',prompt:'',adoptedRevisionId:'mood-v1',revisions:[{id:'mood-v1',number:1,imagePath:sheet,prompt:'',changeRequest:'',createdAt:''}]}));
    const atmospherePanels=[{assetId:'mood',revisionId:'mood-v1',rect:{left:0,top:0,width:2,height:2}}];
    for(const prompt of [
        '@图片1 女孩走到门口。',
        '【素材绑定】\n@图1：女孩。\n@图2：男孩。\n故事内容：女孩走到门口。\n0-5s 跟随 @图1。',
        '【素材绑定】\n@图1：女孩。\n@图2：男孩。\n【氛围参考】\n跟随 @图1 走到门口。',
    ]){
        const saved=await saveFrameSegment(f.runtime,{...f.input(),patch:{prompt,referenceAssetIds:['a','unused']}});
        const segment=getFrameProgram(saved)!.segments.at(-1)!;
        assert.ok(readFrameState(f.runtime,saved).readySegmentPlanIds?.includes(segment.id));
        assert.equal((await readFrameProgramWorkspace(f.runtime,{projectId:'p'})).segments.at(-1)?.ready,true);
        assert.deepEqual((await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id})).inputAssetReferenceIds,['a']);
        const applied=await saveFrameSegment(f.runtime,{...f.input(),segmentId:segment.id,patch:{},atmospherePanels});
        const next=getFrameProgram(applied)!.segments.at(-1)!;
        assert.deepEqual(next.referenceAssetIds.slice(0,2),['a','unused']);
        const submitted=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id});
        assert.deepEqual(submitted.inputAssetReferenceIds,['a',next.referenceAssetIds[2]]);
        assert.doesNotMatch(submitted.prompt,/男孩/);
        await saveFrameSegment(f.runtime,{...f.input(),segmentId:segment.id,patch:{},atmospherePanels:[]});
        assert.deepEqual((await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id})).inputAssetReferenceIds,['a']);
    }
});
test('adding an atmosphere tile keeps the character pictures actually used in the submitted request',async t=>{
    const f=await fixture(t),directory=path.dirname(f.image),sheet=path.join(directory,'sheet.png');
    f.runtime.projectRoot=()=>directory;
    await sharp({create:{width:12,height:6,channels:3,background:'#678f80'}}).png().toFile(sheet);
    f.edit(project=>project.assets.push(
        {...project.assets[0],id:'b',name:'男孩',adoptedRevisionId:'b-v1',revisions:[{...project.assets[0].revisions[0],id:'b-v1',imagePath:path.join(directory,'two.png')}]},
        {id:'sheet',kind:'scene',purpose:'atmosphere',sourceEpisodeId:'p',name:'氛围',description:'',prompt:'',adoptedRevisionId:'sheet-v1',revisions:[{id:'sheet-v1',number:1,imagePath:sheet,prompt:'',changeRequest:'',createdAt:''}]},
    ));
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    for(const prompt of ['@图1 为女孩参考。\n@图2 为男孩参考。\n故事内容：女孩和男孩走到门口。\n0-5s 贴地跟拍。','【素材绑定】\n@图1：女孩。\n@图2：男孩。\n0-5s 贴地跟拍 @图1 和 @图2。']){
        const initial=await saveFrameSegment(f.runtime,{...f.input(),patch:{prompt,referenceAssetIds:['a','b']}});
        const segmentId=getFrameProgram(initial)!.segments.at(-1)!.id;
        const cropped=await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{},atmospherePanels:[{assetId:'sheet',revisionId:'sheet-v1',rect:{left:0,top:0,width:4,height:2}}]});
        const segment=getFrameProgram(cropped)!.segments.at(-1)!;
        const submitted=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId});
        assert.deepEqual(submitted.inputAssetReferenceIds,segment.referenceAssetIds);
        assert.deepEqual(await Promise.all(submitted.inputImagePaths!.slice(0,2).map(file=>fs.readFile(file,'utf8'))),['first image','second image']);
        assert.equal(submitted.inputImagePaths!.length,3);
    }
    const prompt='【素材绑定】\n@图1：女孩。\n@图2：男孩。\n故事内容：两人前进。\n0-5s 跟随 @图1。';
    const original=await saveFrameSegment(f.runtime,{...f.input(),patch:{prompt,referenceAssetIds:['a','b']}});
    const before=getFrameProgram(original)!;
    const unchanged=await saveFrameSegment(f.runtime,{...f.input(),segmentId:before.segments.at(-1)!.id,patch:{},atmospherePanels:[]});
    assert.deepEqual(getFrameProgram(unchanged),before);
});
test('empty image-free draft uses the current script and adopted breakdown without review gates', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, { projectId: 'p' });
    f.edit(() => { });
    createFrameProgramDraft(f.runtime, { projectId: 'p' });
    f.edit(project => { project.assets = []; });
    createFrameProgramDraft(f.runtime, { projectId: 'p' });
    assert.equal(getFrameProgram(f.project())!.segments.length, 0);
    await saveFrameSegment(f.runtime, { ...f.input(), patch: { sourceShotIds: ['s1'] } });
    const status = await readFrameProgramWorkspace(f.runtime, { projectId: 'p' });
    assert(status.segments[0].blockers.some(issue => issue.code === 'prompt-empty'));
    assert(status.segments[0].blockers.some(issue => issue.code === 'references-empty'));
});
test('the workspace blocks a reference count that the selected video model cannot submit',async t=>{
    const f=await fixture(t);
    f.runtime.projectRoot=()=>path.dirname(f.image);
    const ids=['a',...Array.from({length:9},(_,index)=>`extra-${index}`)];
    f.edit(project=>project.assets.push(...ids.slice(1).map((id,index)=>({...project.assets[0],id,name:`参考${index+1}`,adoptedRevisionId:`${id}-v1`,revisions:[{...project.assets[0].revisions[0],id:`${id}-v1`}]}))));
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const prompt=ids.map((_,index)=>`@图片${index+1}`).join(' ');
    await saveFrameSegment(f.runtime,{...f.input(),patch:{prompt,referenceAssetIds:ids}});
    const workspace=await readFrameProgramWorkspace(f.runtime,{projectId:'p'});
    assert.equal(workspace.segments[0].ready,false);
    assert.match(workspace.segments[0].blockers.map(blocker=>blocker.message).join('；'),/最多9张/);
    const nine=ids.slice(0,9);
    const saved=await saveFrameSegment(f.runtime,{...f.input(),patch:{prompt:nine.map((_,index)=>`@图片${index+1}`).join(' '),referenceAssetIds:nine,continuityMode:'previous'}});
    const tailSegment=getFrameProgram(saved)!.segments.at(-1)!;
    assert.equal((await readFrameProgramWorkspace(f.runtime,{projectId:'p'})).segments.at(-1)!.ready,false);
    assert.ok(!readFrameState(f.runtime,saved).readySegmentPlanIds?.includes(tailSegment.id));
    await assert.rejects(buildFrameVideoTask(f.runtime,{...f.input(),segmentId:tailSegment.id}),/参考图和尾帧合计最多9张/);
    const eight=nine.slice(0,8);
    await saveFrameSegment(f.runtime,{...f.input(),segmentId:tailSegment.id,patch:{prompt:eight.map((_,index)=>`@图片${index+1}`).join(' '),referenceAssetIds:eight}});
    assert.ok(!(await readFrameProgramWorkspace(f.runtime,{projectId:'p'})).segments.at(-1)!.blockers.some(item=>item.code==='references-limit'));
    await saveFrameSegment(f.runtime,{...f.input(),segmentId:tailSegment.id,patch:{prompt:nine.map((_,index)=>`@图片${index+1}`).join(' '),referenceAssetIds:nine,continuityMode:'independent'}});
    assert.equal((await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:tailSegment.id})).inputImagePaths?.length,9);
});
test('an empty plan with available inputs is not ready',async (t)=>{
    const f=await fixture(t),project=createFrameProgramDraft(f.runtime,{projectId:'p'});
    assert.equal(readFrameState(f.runtime,project).ready?.prompts,false);
});
test('binding missing pictures makes a legacy incomplete draft usable', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, {projectId:'p'});
    const incomplete = await saveFrameSegment(f.runtime, {...f.input(), patch:{prompt:'@图片1 女孩走到门口。',sourceShotIds:['s1']}});
    const segment = getFrameProgram(incomplete)!.segments[0];
    f.edit(project => Object.assign(getFrameProgram(project)!.segments[0], {unresolvedRequirementIds:['old-requirement']}));
    assert.equal((await readFrameProgramWorkspace(f.runtime, {projectId:'p'})).segments[0].ready, false);
    assert.equal(frameSegmentSubmissionReady(incomplete,segment),false);
    const saved = await saveFrameSegment(f.runtime, {...f.input(),segmentId:segment.id,patch:{referenceAssetIds:['a']}});
    assert.equal((await readFrameProgramWorkspace(f.runtime, {projectId:'p'})).segments[0].ready, true);
    assert.equal(frameSegmentSubmissionReady(saved,getFrameProgram(saved)!.segments[0]),true);
});
test('state lists a completed video with matching inputs for a legacy plan', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, {projectId:'p'});
    const segment = await f.add(), project = f.project(), program = getFrameProgram(project)!;
    delete program.dependencySignature;
    f.runtime.store.put('task','video',{id:'video',kind:'video',projectId:project.id,targetType:'segment',targetId:segment.id,status:'completed',filePath:'/fixture.mp4',frame:{inputSignature:frameSegmentSignature(project,program,segment)}});
    const state = readFrameState(f.runtime,project);
    assert.deepEqual(state.readySegmentPlanIds,[segment.id]);
    assert.deepEqual(state.adoptableVideoTaskIds,['video']);
    project.assets.push({...structuredClone(project.assets[0]),id:'unused'});
    assert.equal((await readFrameProgramWorkspace(f.runtime,{projectId:'p'})).segments[0].ready,true);
    assert.equal(frameSegmentSubmissionReady(project,program.segments[0]),true);
    assert.deepEqual(readFrameState(f.runtime,project).adoptableVideoTaskIds,['video']);
});
test('workspace and video preparation reject the same model duration limit',async (t)=>{
    const f=await fixture(t);
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const segment=await f.add();
    f.edit(project=>{getFrameProgram(project)!.segments[0].duration=2;});
    const status=(await readFrameProgramWorkspace(f.runtime,{projectId:'p'})).segments[0];
    assert.deepEqual(status.blockers.map(blocker=>blocker.code),['duration']);
    assert.deepEqual(readFrameState(f.runtime,f.project()).readySegmentPlanIds,[]);
    await assert.rejects(buildFrameVideoTask(f.runtime,{projectId:'p',segmentId:segment.id}),{message:status.blockers[0].message});
    assert.equal(readFrameState(f.runtime,f.project()).maxSegmentDurationSec,15);
    f.runtime.settings.video.model='seedance2.5';
    assert.equal(readFrameState(f.runtime,f.project()).maxSegmentDurationSec,30);
});
test('structured shot durations follow text saves and mismatched input cannot submit',async t=>{
    const f=await fixture(t);
    f.runtime.projectRoot=()=>path.dirname(f.image);
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const segment=await f.add();
    const edited='分场一｜门口\n分场描述：女孩走到门口。\n@图片1 固定女孩的外形。\n镜头1｜固定近景｜2.5秒｜女孩走到门口。\n镜头2｜侧面中景｜3.5秒｜她停下。';
    for(const broken of [edited.replace('3.5秒','三秒'),edited.replace('3.5秒','0秒')]){
        await assert.rejects(saveFrameSegment(f.runtime,{...f.input(),segmentId:segment.id,patch:{prompt:broken}}),/核对提示词的逐镜时长/);
    }
    await assert.rejects(saveFrameSegment(f.runtime,{...f.input(),segmentId:segment.id,patch:{prompt:edited,duration:8}}),/逐镜时长不一致/);
    const saved=await saveFrameSegment(f.runtime,{...f.input(),segmentId:segment.id,patch:{prompt:edited}});
    assert.equal(getFrameProgram(saved)!.segments[0].duration,6);
    const task=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id});
    assert.equal(task.sourceDuration,6);
    assert.equal(task.prompt,edited);
    f.edit(project=>{getFrameProgram(project)!.segments[0].duration=8;});
    const workspace=await readFrameProgramWorkspace(f.runtime,{projectId:'p'});
    assert.equal(workspace.segments[0].ready,false);
    assert.equal(workspace.segments[0].blockers[0].code,'prompt-duration');
    await assert.rejects(buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id}),/逐镜时长与片段时长不一致/);
});
test('saving structured prompt fields preserves the style prefix in the frozen video input',async t=>{
    const f=await fixture(t);
    f.runtime.projectRoot=()=>path.dirname(f.image);
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const segment=await f.add();
    const promptDocument:FrameVideoPromptDocument={version:1,styleConcept:'低饱和纸雕。',sceneTitle:'门口',overview:'女孩在门口停下。',
        references:['@图片1 固定女孩的外形。'],notes:[],shots:[{number:1,camera:'平视固定',duration:6,action:'女孩走到门口站定。门上贴着告示：\n镜头2｜门外固定｜2秒｜营业结束。'}]};
    await assert.rejects(saveFrameSegment(f.runtime,{...f.input(),segmentId:segment.id,patch:{promptDocument,duration:7}}),/逐镜时长不一致/);
    const saved=await saveFrameSegment(f.runtime,{...f.input(),segmentId:segment.id,patch:{promptDocument}});
    const updated=getFrameProgram(saved)!.segments[0];
    assert.deepEqual(updated.promptDocument,promptDocument);
    assert.equal(updated.duration,6);
    assert.equal((await readFrameProgramWorkspace(f.runtime,{projectId:'p'})).segments[0].ready,true);
    const task=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id});
    assert.equal(task.prompt.split('\n')[0],'风格＋概念：低饱和纸雕。');
    assert.equal(task.frame?.directInputs?.prompt,updated.prompt);
});
test('changing only the total retimes structured shots and clears only the active duration blocker',async t=>{
    const f=await fixture(t);
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const document:FrameVideoPromptDocument={version:1,sceneTitle:'门口',overview:'女孩走到门口。',references:['@图片1 固定女孩的外形。'],notes:[],shots:[
        {number:1,camera:'平视',duration:12,action:'女孩走到门口，说：「我回来了。」'},
        {number:2,camera:'固定',duration:8,action:'她停在门边。'},
    ]};
    const initial=await saveFrameSegment(f.runtime,{...f.input(),patch:{promptDocument:document,referenceAssetIds:['a']}});
    const segmentId=getFrameProgram(initial)!.segments[0].id;
    const sibling=await f.add('@图片1 女孩回头。');
    assert.ok(readFrameState(f.runtime,f.project()).segmentPlanBlockers?.find(item=>item.segmentId===segmentId)?.blockers.some(item=>item.code==='duration'));
    const changed=await saveFrameSegment(f.runtime,{...f.input(),segmentId,patch:{duration:10}});
    const [updated,unchanged]=getFrameProgram(changed)!.segments;
    assert.deepEqual(updated.promptDocument?.shots,document.shots.map((shot,index)=>({...shot,duration:index===0?6:4})));
    assert.equal(updated.duration,10);
    assert.deepEqual(unchanged,sibling);
    assert.ok(!readFrameState(f.runtime,changed).segmentPlanBlockers?.some(item=>item.segmentId===segmentId));
});
test('manual structured edits keep deliberately entered fractional shot durations',async t=>{
    const f=await fixture(t);
    f.runtime.projectRoot=()=>path.dirname(f.image);
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const segment=await f.add();
    const document:FrameVideoPromptDocument={version:1,sceneTitle:'门口',overview:'女孩在门口停下。',references:['@图片1 固定女孩外形。'],notes:[],
        shots:[{number:1,camera:'固定',duration:2,action:'女孩走到门口。'},{number:2,camera:'侧面固定',duration:3,action:'她停下。'}]};
    const fractional={...document,shots:document.shots.map((shot,index)=>({...shot,duration:index===0?1.5:3.5}))};
    const save=(patch:object)=>saveFrameSegment(f.runtime,{...f.input(),segmentId:segment.id,patch});
    await save({promptDocument:document});
    const updated=getFrameProgram(await save({promptDocument:fractional}))!.segments[0];
    assert.deepEqual(updated.promptDocument,fractional);
    assert.equal(updated.duration,5);
    const task=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id});
    assert.equal(task.prompt,renderFrameVideoPromptDocument(fractional));
});
test('editing a segment with a pending remote request updates the same plan without changing the request', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, {projectId:'p'});
    const segment = await f.add(), previous = structuredClone(getFrameProgram(f.project())!);
    const task = {id:'remote',projectId:'p',kind:'video',targetType:'segment',targetId:segment.id,status:'unknown',submissionState:'unknown',frame:{programId:previous.id}};
    f.runtime.store.put('task',task.id,task);
    const saved = await saveFrameSegment(f.runtime, {...f.input(),segmentId:segment.id,coalesce:true,patch:{prompt:'保存下一版提示词。'}});
    assert.equal(getFrameProgram(saved)!.id,previous.id);
    assert.equal(getFrameProgram(saved)!.versionNumber,previous.versionNumber);
    assert.equal(saved.frame!.programs.length,1);
    assert.equal(getFrameProgram(saved)!.segments[0].prompt,'保存下一版提示词。');
    assert.deepEqual(f.runtime.store.get('task',task.id),task);
    f.runtime.withSubmissionLock=async (_key,work)=>work();
    await assert.rejects(generateFrameVideo(f.runtime,{projectId:'p',programId:previous.id,expectedRevision:previous.revision,segmentId:segment.id}),/当前制作方案已变化/);
    await assert.rejects(generateFrameVideo(f.runtime,{projectId:'p',segmentId:segment.id}),/另一版视频任务尚未结束/);
    assert.deepEqual(f.runtime.store.get('task',task.id),task);
    const removed=removeFrameSegment(f.runtime,{...f.input(),segmentId:segment.id});
    assert.deepEqual(getFrameProgram(removed)!.segments,[]);
    assert.equal(removed.frame!.programs.length,1);
    assert.deepEqual(f.runtime.store.get('task',task.id),task);
});
test('a video request rechecks its own inputs after copying reference files', async t => {
    for(const editOwnSegment of [true,false])await t.test(editOwnSegment?'changed prompt is not queued':'independent segment edit does not interrupt submission',async t=>{
        const f=await fixture(t);
        f.runtime.projectRoot=()=>path.dirname(f.image);
        f.runtime.withSubmissionLock=async (_key,work)=>work();
        let queued=0;
        Object.assign(f.runtime,{saveTask:(task:ProductionTask)=>{f.runtime.store.put('task',task.id,task);return task;},
            getTask:(id:string)=>f.runtime.store.get('task',id),queue:{refresh(){queued++;}}});
        createFrameProgramDraft(f.runtime,{projectId:'p'});
        const segment=await f.add('@图片1 女孩走向门口。'),sibling=await f.add();
        const resolve=f.runtime.resolveAsset;
        let changeApplied=false;
        f.runtime.resolveAsset=async (...args)=>{
            if(!changeApplied){
                changeApplied=true;
                f.edit(project=>{
                    const program=getFrameProgram(project)!;
                    program.segments.find(item=>item.id===(editOwnSegment?segment.id:sibling.id))!.prompt='@图片1 女孩转身。';
                    program.revision++;
                });
            }
            return resolve(...args);
        };
        const request=generateFrameVideo(f.runtime,{...f.input(),segmentId:segment.id});
        if(editOwnSegment)await assert.rejects(request,/本段输入已变化.*未提交/);
        else {
            const task=await request;
            assert.equal(task.prompt,segment.prompt);
            assert.equal(task.submissionState,'not-submitted');
        }
        assert.equal(changeApplied,true);
        assert.equal(queued,editOwnSegment?0:1);
    });
});
test('a queued video keeps its original scheme when another version is selected and only exact requests reuse it', async (t) => {
    const f=await fixture(t);
    f.runtime.projectRoot=()=>path.dirname(f.image);
    f.runtime.withSubmissionLock=async (_key,work)=>work();
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const segment=await f.add('@图片1 女孩走向门口。');
    const original=getFrameProgram(f.project())!;
    const task=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id});
    f.runtime.store.put('task',task.id,task);
    assert.equal((await generateFrameVideo(f.runtime,{...f.input(),segmentId:segment.id})).id,task.id);
    f.runtime.settings.video.resolution='1080p';
    await assert.rejects(generateFrameVideo(f.runtime,{...f.input(),segmentId:segment.id}),/另一版视频任务尚未结束/);
    f.runtime.settings.video.resolution=task.executionSettings!.video.resolution;
    const other=structuredClone(original);
    other.id='other';other.revision++;
    f.edit(project=>{project.frame!.programs.push(other);project.frame!.selectedProgramId=other.id;});
    Object.assign(f.runtime,{saveTask:(value:ProductionTask)=>{f.runtime.store.put('task',value.id,value);return value;},getTask:(id:string)=>f.runtime.store.get('task',id),queue:{refresh(){}}});
    const submitted=await generateFrameVideo(f.runtime,{...f.input(),segmentId:segment.id});
    assert.notEqual(submitted.id,task.id);
    assert.equal(submitted.frame!.programId,other.id);
    assert.equal((await generateFrameVideo(f.runtime,{...f.input(),segmentId:segment.id})).id,submitted.id);
    Reflect.deleteProperty(task.frame!,'inputSignature');
    f.edit(project=>{project.frame!.programs.find(program=>program.id===original.id)!.segments[0].sourceShotIds=['missing-legacy-shot'];});
    const port={getProject:f.runtime.getProject,resolveAsset:f.runtime.resolveAsset,projectRoot:f.runtime.projectRoot,projectTasks:()=>[],saveTask:(value:typeof task)=>value} as unknown as MediaExecutionPort;
    await prepareFrameVideoTask(port,task,new AbortController().signal,{compilePrompt:false});
    assert.equal(task.prompt,'@图片1 女孩走向门口。');
    assert.equal(task.frame!.programId,original.id);
    assert.equal(getFrameProgram(f.project())!.id,other.id);
    f.edit(project=>{project.frame!.programs.find(program=>program.id===original.id)!.segments[0].prompt+=' 另一拍。';});
    await prepareFrameVideoTask(port,task,new AbortController().signal,{compilePrompt:false});
    assert.equal(task.prompt,'@图片1 女孩走向门口。');
    const legacy=structuredClone(task);
    delete legacy.frame!.directInputs;
    await assert.rejects(prepareFrameVideoTask(port,legacy,new AbortController().signal,{compilePrompt:false}),/当前片段的提示词已变化/);
});
test('a queued video uses its verified image copy even when the original reference disappears', async t=>{
    const f=await fixture(t);
    f.runtime.projectRoot=()=>path.dirname(f.image);
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const segment=await f.add('@图片1 女孩走向门口。');
    const task=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id});
    task.frozenImageInputs![0].path=path.relative(f.runtime.projectRoot('p'),task.frozenImageInputs![0].path);
    await fs.unlink(f.image);
    const port={getProject:f.runtime.getProject,resolveAsset:f.runtime.resolveAsset,projectRoot:f.runtime.projectRoot,projectTasks:()=>[],saveTask:(value:typeof task)=>value} as unknown as MediaExecutionPort;
    await prepareFrameVideoTask(port,task,new AbortController().signal,{compilePrompt:false});
    assert.equal(await fs.readFile(task.inputImagePaths![0],'utf8'),'first image');
    await fs.writeFile(task.inputImagePaths![0],'different bytes');
    await assert.rejects(prepareFrameVideoTask(port,task,new AbortController().signal,{compilePrompt:false}),/冻结的参考图内容已变化/);
});
test('saving one independent segment preserves another segment review and adopted media', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, { projectId: 'p' });
    const first = await f.add(), second = await f.add('');
    f.edit(project => { getFrameProgram(project)!.segments[0].adoptedTaskId = 'keep-video'; });
    await saveFrameSegment(f.runtime, { ...f.input(), segmentId: second.id, patch: { prompt: '女孩停在门口。' } });
    const current = getFrameProgram(f.project())!, workspace = await readFrameProgramWorkspace(f.runtime, { projectId: 'p' });
    assert.equal(current.segments[0].adoptedTaskId, 'keep-video');
    assert.equal(workspace.segments[0].ready, true);
    assert.equal(workspace.segments[1].ready, true);
    const before = current.id;
    await saveFrameSegment(f.runtime, { ...f.input(), segmentId: first.id, patch: {} });
    assert.equal(getFrameProgram(f.project())!.id, before);
    assert.equal(getFrameProgram(f.project())!.segments[0].adoptedTaskId, 'keep-video');
});
test('single-segment editor revisions update the current plan without adding another whole-plan snapshot', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, { projectId: 'p' });
    const segment = await f.add();
    const before = f.project(), program = getFrameProgram(before)!, programCount = before.frame!.programs.length, previousRevision = program.revision;
    const saved = await saveFrameSegment(f.runtime, { ...f.input(), segmentId: segment.id, patch: { prompt: '女孩在门口停住并回头。' } });
    const current = getFrameProgram(saved)!;
    assert.equal(saved.frame!.programs.length, programCount);
    assert.equal(current.id, program.id);
    assert.equal(current.versionNumber,program.versionNumber);
    assert.equal(current.revision, previousRevision + 1);
    assert.equal(current.segments[0].prompt, '女孩在门口停住并回头。');
    const revisions = f.runtime.store.list<{
        programId: string;
        segmentId: string;
        previous: {
            prompt: string;
        };
    }>('frame-segment-revision');
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0].programId, program.id);
    assert.equal(revisions[0].segmentId, segment.id);
    assert.equal(revisions[0].previous.prompt, segment.prompt);
});
test('a local queued video keeps its submitted inputs when its plan is edited or removed',async t=>{
    const f=await fixture(t);
    f.runtime.projectRoot=()=>path.dirname(f.image);
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const segment=await f.add('@图片1 女孩走向门口。');
    const task=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id});
    f.runtime.store.put('task',task.id,task);
    const result=await saveFrameSegment(f.runtime,{...f.input(),segmentId:segment.id,patch:{prompt:'@图片1 女孩停在门口。',duration:7}});
    assert.equal(result.frame!.programs.length,1);
    assert.equal(f.runtime.store.get('frame-video-source',task.id),undefined);
    const port={getProject:f.runtime.getProject,resolveAsset:f.runtime.resolveAsset,projectRoot:f.runtime.projectRoot,saveTask:(value:typeof task)=>value} as unknown as MediaExecutionPort;
    await prepareFrameVideoTask(port,task,new AbortController().signal,{compilePrompt:false});
    assert.equal(task.prompt,segment.prompt);
    assert.equal(getFrameProgram(f.project())!.segments[0].prompt,'@图片1 女孩停在门口。');
    const next=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id});
    assert.equal(next.prompt,'@图片1 女孩停在门口。');
    assert.equal(next.sourceDuration,7);
    f.edit(project=>{project.frame!.programs=[];delete project.frame!.selectedProgramId;});
    await prepareFrameVideoTask(port,task,new AbortController().signal,{compilePrompt:false});
    assert.equal(task.prompt,segment.prompt);
    assert.equal(task.sourceDuration,5);
});
test('edited shot timing, authored content and selected pictures reach the video CLI',async t=>{
    const f=await fixture(t),root=path.dirname(f.image),cli=path.join(root,'fixture-cli'),log=path.join(root,'args.json');
    await fs.writeFile(cli,`#!/usr/bin/env node
const args=process.argv.slice(2);
if(args.includes('-h'))console.log('multimodal2video seedance2.5 --image --duration');
else{
  require('node:fs').writeFileSync(${JSON.stringify(log)},JSON.stringify(args));
  console.log(JSON.stringify({submit_id:'mock-video',gen_status:'querying'}));
}
`,{mode:0o700});
    Object.assign(f.runtime.settings.video,{cliPath:cli,model:'seedance2.5',resolution:'720p'});
    f.runtime.projectRoot=()=>root;
    f.runtime.withSubmissionLock=async (_key,work)=>work();
    f.runtime.getTask=id=>f.runtime.store.get<ProductionTask>('task',String(id))!;
    f.runtime.saveTask=task=>{f.runtime.store.put('task',task.id,task);return task;};
    Object.assign(f.runtime,{queue:{refresh(){}}});
    f.edit(project=>{
        const asset=project.assets[0],revision=asset.revisions[1];
        project.assets.push({...asset,id:'door',name:'门口',adoptedRevisionId:revision.id,revisions:[revision]});
    });
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const segment=await f.add('@图片1 为女孩参考。\n0-5s 女孩站在门口。');
    const shots=structuredClone(f.project().shots);
    const sourceRanges=[{unitId:'doorway',start:0,end:5}];
    f.edit(project=>{getFrameProgram(project)!.segments[0].sourceRanges=sourceRanges;});
    const edited='@图片2 为门口参考。\n0-3s 门口近景，女孩停下。\n3-8s 缓推特写，女孩伸手按向门铃。';
    await saveFrameSegment(f.runtime,{...f.input(),segmentId:segment.id,patch:{prompt:edited,duration:8,referenceAssetIds:['a','door']}});
    const current=getFrameProgram(f.project())!.segments[0];
    assert.deepEqual(f.project().shots,shots);
    assert.deepEqual(current.sourceShotIds,segment.sourceShotIds);
    assert.deepEqual(current.sourceRanges,sourceRanges);
    const queued=await generateFrameVideo(f.runtime,{...f.input(),segmentId:segment.id});
    assert.deepEqual(queued.inputAssetReferenceIds,['door']);
    const adapter=createProductionAdapters({dataDir:root,getSettings:()=>f.runtime.settings,getImageKey:async()=>undefined});
    const port={getTask:f.runtime.getTask,saveTask:f.runtime.saveTask,getProject:f.runtime.getProject,projectRoot:f.runtime.projectRoot,
        resolveAsset:f.runtime.resolveAsset,reserveSubmission(){},recordTaskEvent(){},submitVideo:adapter.videoSubmit} as unknown as MediaExecutionPort;
    await executeFrameVideoTask(port,queued,new AbortController().signal);
    const args:string[]=JSON.parse(await fs.readFile(log,'utf8'));
    assert.deepEqual(args,['multimodal2video','--prompt',edited.replace('@图片2','@图片1'),'--duration','8','--model_version','seedance2.5',
        '--video_resolution','720p','--ratio','16:9','--poll','0','--image',queued.inputImagePaths![0]]);
    assert.equal(await fs.readFile(queued.inputImagePaths![0],'utf8'),'second image');
    assert.equal(f.runtime.getTask(queued.id).remoteId,'mock-video');
});
test('fixed references survive asset adoption until this segment explicitly refreshes them', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, { projectId: 'p' });
    const segment = await f.add();
    assert.equal(segment.referenceBindings![0].revisionId, 'r1');
    f.edit(project => { project.assets[0].adoptedRevisionId = 'r2'; });
    await saveFrameSegment(f.runtime, { ...f.input(), segmentId: segment.id, patch: { prompt: '女孩在门口停步。' } });
    assert.equal(getFrameProgram(f.project())!.segments[0].referenceBindings![0].revisionId, 'r1');
    await saveFrameSegment(f.runtime, { ...f.input(), segmentId: segment.id, patch: {}, refreshReferences: true });
    assert.equal(getFrameProgram(f.project())!.segments[0].referenceBindings![0].revisionId, 'r2');
});
test('direct video binds a readable adopted character picture without revalidating its former source',async t=>{
    const f=await fixture(t);
    f.runtime.projectRoot=()=>path.dirname(f.image);
    f.edit(project=>{
        project.assets[0].revisions[0].sourceRevisionIds=['former-source'];
        project.frame!.assetReferences={a:{assetIds:['unavailable-source'],notes:''}};
    });
    createFrameProgramDraft(f.runtime,{projectId:'p'});
    const segment=await f.add('@图片1 女孩走向门口。');
    assert.equal(segment.referenceBindings?.[0]?.revisionId,'r1');
    assert.equal((await readFrameProgramWorkspace(f.runtime,{projectId:'p'})).segments[0].ready,true);
    const task=await buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id});
    assert.equal(await fs.readFile(task.inputImagePaths![0],'utf8'),'first image');
    await fs.writeFile(f.image,'replaced image');
    const message=/参考图 @图片1「女孩」 V1的固定图片内容已变化/;
    assert.match((await readFrameProgramWorkspace(f.runtime,{projectId:'p',segmentId:segment.id})).segments[0].blockers[0].message,message);
    await assert.rejects(buildFrameVideoTask(f.runtime,{...f.input(),segmentId:segment.id}),message);
});
test('a workspace read reuses shared image bytes while checking each binding and rereading on the next request', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, { projectId: 'p' });
    await f.add();
    await f.add();
    f.edit(project => { getFrameProgram(project)!.segments[1].referenceBindings![0].imageHash = 'older image'; });
    const resolve = f.runtime.resolveAsset;
    let reads = 0;
    f.runtime.resolveAsset = (...args) => { reads++; return resolve(...args); };
    const failures = async () => (await readFrameProgramWorkspace(f.runtime, { projectId: 'p' })).segments.map(segment => segment.blockers.some(issue => issue.code === 'reference-file'));
    assert.deepEqual(await failures(), [false, true]);
    assert.equal(reads, 1);
    await fs.writeFile(f.image, 'changed image');
    assert.deepEqual(await failures(), [true, true]);
    assert.equal(reads, 2);
});
test('saving a prompt to a frozen story ignores concurrent changes to the active manuscript', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, { projectId: 'p' });
    const segment = await f.add();
    f.edit(project => {
        getFrameProgram(project)!.storySnapshot = captureFrameStory(project, { id: 'frozen', createdAt: 'original' });
    });
    const resolve = f.runtime.resolveAsset, before = getFrameProgram(f.project())!;
    f.runtime.resolveAsset = async (...args) => {
        f.edit(project => { project.script = '新版剧本。'; project.shots[0].prompt = '新版镜头。'; });
        return resolve(...args);
    };
    const saved = await saveFrameSegment(f.runtime, { ...f.input(), segmentId: segment.id, patch: { prompt: '修改旧方案的画面。' }, referenceRevisionIds: { a: 'r2' } });
    const updated = getFrameProgram(saved)!;
    assert.equal(saved.script, '新版剧本。');
    assert.equal(saved.shots[0].prompt, '新版镜头。');
    assert.deepEqual(updated.storySnapshot, before.storySnapshot);
    assert.equal(updated.segments[0].prompt, '修改旧方案的画面。');
    assert.equal(updated.segments[0].referenceBindings?.[0].revisionId, 'r2');
});
test('edits reject stale revisions and clear inherited source coordinates when source shots change', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, { projectId: 'p' });
    const segment = await f.add(), stale = f.input();
    f.edit(project => Object.assign(getFrameProgram(project)!.segments[0], { sourceUnitIds: ['u1'], sourceRanges: [{ unitId: 'u1', start: 0, end: 1 }], sourceOrigins: [{ unitId: 'u1', start: 0, end: 1 }], sourceAbsoluteRanges: [{ unitId: 'u1', start: 0, end: 1 }], sourceCoordinateSystem: { version: 1, sourceHash: 'old', offsetUnit: 'utf16', interval: 'half-open' }, sourceDialogue: [{ speaker: '女孩', text: '旧对白' }], textReview: { old: true }, executionPlan: { old: true } }));
    await saveFrameSegment(f.runtime, { ...f.input(), segmentId: segment.id, patch: { sourceShotIds: ['s2'] } });
    const current = getFrameProgram(f.project())!.segments[0];
    for (const field of ['sourceUnitIds', 'sourceRanges', 'sourceOrigins', 'sourceAbsoluteRanges', 'sourceCoordinateSystem', 'sourceDialogue', 'textReview', 'executionPlan'])
        assert.equal(current[field as keyof typeof current], undefined, field);
    await assert.rejects(saveFrameSegment(f.runtime, { ...stale, segmentId: segment.id, patch: { prompt: 'old' } }), /方案已变化/);
});
test('long programs can reorder more than 48 segments', async (t) => {
    const f = await fixture(t);
    createFrameProgramDraft(f.runtime, { projectId: 'p' });
    const segment = await f.add();
    f.edit(project => { getFrameProgram(project)!.segments = Array.from({ length: 60 }, (_, order) => ({ ...structuredClone(segment), id: 'segment-' + order, order })); });
    const order = getFrameProgram(f.project())!.segments.map(item => item.id).reverse();
    reorderFrameSegments(f.runtime, { ...f.input(), segmentIds: order });
    assert.deepEqual(getFrameProgram(f.project())!.segments.map(item => item.id), order);
});
