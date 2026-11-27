import { frameProgramInputSignature } from '../src/main/production/frame/state';
import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { Library } from "../src/main/core/library";
import { Store } from "../src/main/core/store";
import { createProductionService } from "../src/main/production/service";
import type { ProductionProject, ProductionState, ProductionTask } from "../src/shared/production-types";
import type { ProjectBackupInfo, ProjectStorageCheck } from "../src/shared/storage-types";
import type { Settings } from "../src/shared/types";
import { newFrameState } from '../src/main/production/frame/state';
import { ensureFrameStory } from '../src/main/production/frame/story-versions';
import { frameStoryValid } from '../src/main/production/frame/story-source';
import { retainFrameCompletedReferenceBasis } from '../src/shared/frame-reference-basis';
import { frameCreativeReferenceSnapshots, frameScriptReferenceAssetId, frameScriptReferenceRevisionId } from '../src/shared/frame-references';
import {resolveFrameSegmentReference} from '../src/main/production/frame/reference-bindings';
import { frameAssetAdoptedUsable } from '../src/shared/frame-asset-state';
async function fixture() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-storage-"));
    const nas = path.join(directory, "nas");
    await fs.mkdir(nas);
    let settings: Settings = { author: "", workspacePath: directory, provider: { baseUrl: "", model: "", hasKey: false }, nasPath: "", nasId: "", movieSearchUrl: "", keyStorage: "none" };
    const library = new Library({ settings: () => settings, saveSettings: next => { settings = next; }, secret: async () => undefined });
    assert.equal((await library.test(nas)).passed, true);
    let reads = 0;
    let disconnectAt = Infinity;
    const decisions: Array<{
        text: string;
    }> = [];
    const prompts: string[] = [];
    const nativeTools: Array<{
        name: string;
        input: unknown;
    }> = [];
    const create = (dataDir: string) => createProductionService({ dataDir, ffmpeg: "/unused", ffprobe: "/unused", imageSecrets: { get: async () => "never-included-image-secret", set: async () => undefined }, wechatSecrets: { get: async () => undefined, set: async () => undefined }, core: {
            call: async (action) => {
                if (action === "bootstrap") {
                    reads++;
                    if (reads === disconnectAt)
                        await fs.rename(nas, nas + "-disconnected");
                    return { settings, jobs: [], skills: [], releases: [], dependencies: [], version: "test" };
                }
                throw new Error("unexpected " + action);
            },
            runProduction: async () => { throw new Error("no model calls"); },
            runConversation: async (_directory, prompt, _schema, options) => {
                prompts.push(prompt);
                nativeTools.push(...((options as any)?.workbenchTools || []));
                const decision = decisions.shift();
                assert.ok(decision, "unexpected conversation call");
                return decision;
            },
        }, emit() { } });
    const dataDir = path.join(directory, "data");
    let service = await create(dataDir);
    let project = await service.dispatch({ action: "projects.create", payload: { title: "备份项目", brief: "电影短片", aspectRatio: "9:16" } }) as ProductionProject;
    await service.dispatch({ action: "scripts.save", payload: { projectId: project.id, text: "女孩走进雨中。" } });
    service.close();
    const projectRoot = path.join(dataDir, "production", "projects", project.id);
    await fs.mkdir(path.join(projectRoot, "assets"));
    const image = path.join(projectRoot, "assets", "hero.png");
    const video = path.join(projectRoot, "video.mp4");
    const skill = path.join(projectRoot, "skills", "frozen");
    await fs.mkdir(skill, { recursive: true });
    await fs.writeFile(image, "image fixture");
    await fs.writeFile(video, "video fixture");
    await fs.writeFile(path.join(skill, "SKILL.md"), "电影资产方法；快照资料不包含凭据。\n");
    const external = path.join(directory, "reference-film.mp4");
    await fs.writeFile(external, "external film must never be copied");
    const store = new Store(path.join(dataDir, "production"));
    project = store.get<ProductionProject>("project", project.id)!;
    project.assets = [{ id: "hero", name: "女孩", kind: "character", description: "", prompt: "自然光", adoptedRevisionId: "revision", revisions: [{ id: "revision", number: 1, imagePath: image, prompt: "自然光", changeRequest: "", createdAt: project.createdAt }] }];
    project.shots = [{ id: "shot", order: 1, title: "入雨", scriptSegment: "女孩走进雨中", prompt: "雨幕", duration: 4, assetIds: ["hero"], stale: false, videoPath: video, adoptedTaskId: "task" }];
    project.timeline = [{ id: "clip", shotId: "shot", videoPath: video, inSeconds: 0, outSeconds: 4, volume: 1 }];
    project.references = [{ id: "reference", name: "对标影片", kind: "file", value: external, confirmed: true, startSeconds: 0 }];
    project.skillSnapshotPath = path.relative(projectRoot, skill);
    const task: ProductionTask = { id: "task", projectId: project.id, targetId: "shot", kind: "video", status: "completed", remoteId: "old-provider-job", filePath: video, inputImagePaths: [image], prompt: "雨幕", inputRevisionIds: ["revision"], createdAt: project.createdAt, updatedAt: project.updatedAt, submissionState: "submitted" };
    store.put("project", project.id, project);
    store.put("task", task.id, task);
    store.close();
    service = await create(dataDir);
    return { directory, nas, dataDir, projectRoot, project, image, video, skill, service, create, decisions, prompts, nativeTools, disconnectAfter: (amount: number) => { disconnectAt = reads + amount; }, resetDisconnect: () => { disconnectAt = Infinity; }, cleanup: async () => { service.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
const decision = (kind: "tool" | "reply", action: string, input: Record<string, unknown>, message = "") => ({ text: JSON.stringify({ kind, action, input: JSON.stringify(input), message, attachments: "auto" }) });
async function rewriteGroupBackup(backup: ProjectBackupInfo, change: (group: {
    projects: ProductionProject[];
    tasks: ProductionTask[];
    records: Array<{
        kind: string;
        id: string;
        value: Record<string, unknown>;
    }>;
}) => void) {
    const filename = path.join(backup.path, 'group.json');
    const group = JSON.parse(await fs.readFile(filename, 'utf8'));
    change(group);
    const bytes = Buffer.from(JSON.stringify(group));
    await fs.writeFile(filename, bytes);
    const manifestFile = path.join(backup.path, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
    Object.assign(manifest.files.find((file: {
        path: string;
    }) => file.path === 'group.json'), { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    await fs.writeFile(manifestFile, manifestBytes);
    await fs.writeFile(path.join(backup.path, 'READY'), createHash('sha256').update(manifestBytes).digest('hex'));
}
for(const grouped of [false,true])test(`${grouped?'group':'single'} restore keeps the frozen screenplay image scoped to the restored episode after the upload is removed`,async t=>{
    const f=await fixture();
    t.after(f.cleanup);
    const store=new Store(path.join(f.dataDir,'production'));
    const project=store.get<ProductionProject>('project',f.project.id)!;
    const hash=createHash('sha256').update(await fs.readFile(f.image)).digest('hex');
    const id=frameScriptReferenceAssetId(project.id,'car:upload'),revisionId=frameScriptReferenceRevisionId(hash);
    project.frame=newFrameState();
    project.frame.selectedProgramId='plan';
    project.frame.programs=[{id:'plan',revision:1,route:'direct',inputSignature:frameProgramInputSignature(project),scriptText:project.script,createdAt:project.createdAt,notes:'',segments:[
        {id:'part',order:0,title:'入雨',duration:4,prompt:'@图片1 雨中的车',continuityMode:'independent',sourceShotIds:['shot'],referenceAssetIds:[id],
        referenceBindings:[{assetId:id,revisionId,imageHash:hash,imagePath:f.image,name:'车',description:'',prompt:'',selectionMode:'fixed',creativeReference:{id:'car:upload',type:'prop'}}]}
    ]}];
    store.put('project',project.id,project);
    store.close();
    if(grouped)await f.service.dispatch({action:'episodes.create',payload:{projectId:project.id}});
    const backup=await f.service.dispatch({action:'storage.backup',payload:{projectId:project.id}}) as ProjectBackupInfo;
    const fresh=await f.create(path.join(f.directory,'restored'));
    t.after(()=>fresh.close());
    const restored=await fresh.dispatch({action:'storage.restore',payload:{projectId:project.id,backupId:backup.id}}) as ProductionProject;
    const segment=restored.frame!.programs[0].segments[0],binding=segment.referenceBindings![0];
    const newId=frameScriptReferenceAssetId(restored.id,binding.creativeReference!.id);
    assert.notEqual(newId,id);
    assert.deepEqual(segment.referenceAssetIds,[newId]);
    assert.equal(binding.assetId,newId);
    assert.equal(binding.revisionId,revisionId);
    const input=resolveFrameSegmentReference(restored,segment,newId)!;
    assert.equal(createHash('sha256').update(await fs.readFile(input.revision.imagePath!)).digest('hex'),hash);
    assert.equal(resolveFrameSegmentReference(project,segment,newId),undefined);
});
for (const grouped of [false, true])
    test(`local ${grouped ? 'group' : 'single'} backup and import keep frozen stories valid after project IDs and image paths change`, async () => {
        const f = await fixture();
        try {
            f.service.close();
            const store = new Store(path.join(f.dataDir, 'production'));
            const project = store.get<ProductionProject>('project', f.project.id)!;
            project.frame = newFrameState();
            project.frame.creativeReferences = [{ id: 'creative-image', type: 'character', name: '参考形象', note: '固定角色外观', imagePath: f.image, scope: 'project' }];
            project.frame.assetReferences = { hero: { assetIds: [], notes: '', creativeReferenceIds: ['creative-image'] } };
            Object.assign(project.assets[0].revisions[0], { sourceAssetReferenceIds: [], sourceCreativeReferencePoolIds: ['creative-image'], sourceCreativeReferenceSnapshots: frameCreativeReferenceSnapshots(project, ['creative-image']) });
            const story = ensureFrameStory({ uid: () => 'frozen-story', timestamp: () => '2026-01-01' }, project);
            retainFrameCompletedReferenceBasis(project);
            project.frame.creativeReferences[0].note = '下一轮设计用途';
            project.frame.programs = [{ id: 'frozen-program', revision: 1, inputSignature: '', scriptText: project.script, notes: '', createdAt: '', segments: [], storySnapshot: structuredClone(story) }];
            project.frame.selectedProgramId = 'frozen-program';
            store.put('project', project.id, project);
            store.close();
            f.service = await f.create(f.dataDir);
            if (grouped)
                await f.service.dispatch({ action: 'episodes.create', payload: { projectId: project.id } });
            const backup = await f.service.dispatch({ action: 'storage.backup', payload: { projectId: project.id } }) as ProjectBackupInfo;
            const restored = await f.service.dispatch({ action: 'storage.restore', payload: { projectId: project.id, backupId: backup.id } }) as ProductionProject;
            const importedStory = restored.frame!.storyVersions![0], snapshot = restored.frame!.programs[0].storySnapshot!;
            assert.notEqual(restored.id, project.id);
            assert.ok(frameStoryValid(importedStory, restored.id));
            assert.ok(frameStoryValid(snapshot, restored.id));
            assert.equal(snapshot.scriptText, story.scriptText);
            assert.notEqual(snapshot.creative.creativeReferences![0].imagePath, f.image);
            assert.equal(await fs.readFile(snapshot.creative.creativeReferences![0].imagePath!, 'utf8'), 'image fixture');
            const storyReference = snapshot.creative.scriptReferenceBasis![0];
            assert.equal(storyReference.id, restored.frame!.completedReferenceBasis!.scriptReferences[0].id);
            if (grouped)
                assert.notEqual(storyReference.id, 'creative-image');
            else
                assert.equal(storyReference.id, 'creative-image');
            assert.notEqual(storyReference.imagePath, f.image);
            assert.equal(storyReference.note, '固定角色外观');
            assert.equal(await fs.readFile(storyReference.imagePath, 'utf8'), 'image fixture');
            assert.deepEqual(importedStory.creative.scriptReferenceBasis, snapshot.creative.scriptReferenceBasis);
            const basis = restored.frame!.completedReferenceBasis!;
            assert.equal(basis.projectId, restored.id);
            assert.equal(basis.scriptReferences[0].note, '固定角色外观');
            assert.equal(basis.assets[restored.assets[0].id].revisionId, restored.assets[0].adoptedRevisionId);
            assert.equal(await fs.readFile(basis.assets[restored.assets[0].id].references[0].imagePath, 'utf8'), 'image fixture');
            assert.equal(frameAssetAdoptedUsable(restored, restored.assets[0]), true);
        }
        finally {
            f.service.close();
            await f.cleanup();
        }
    });
for (const grouped of [false, true])
    test(`local ${grouped ? 'group' : 'single'} backup keeps an adopted image when a removed project source reference file is gone`, async () => {
        const f = await fixture();
        try {
            f.service.close();
            const store = new Store(path.join(f.dataDir, 'production'));
            const project = store.get<ProductionProject>('project', f.project.id)!;
            project.frame = newFrameState();
            const source = path.join(path.dirname(f.image), 'old-project-reference.png');
            await fs.writeFile(source, 'old source fixture');
            project.frame.creativeReferences = [{ id: 'removed-reference', type: 'form', name: '原参考', note: '旧用途', scope: 'project', imagePath: source }];
            project.frame.assetReferences = { hero: { assetIds: [], notes: '', creativeReferenceIds: ['removed-reference'] } };
            Object.assign(project.assets[0].revisions[0], { sourceAssetReferenceIds: [], sourceCreativeReferencePoolIds: ['removed-reference'], sourceCreativeReferenceSnapshots: frameCreativeReferenceSnapshots(project, ['removed-reference']) });
            retainFrameCompletedReferenceBasis(project);
            project.frame.creativeReferences = [];
            project.frame.assetReferences.hero.creativeReferenceIds = [];
            await fs.unlink(source);
            assert.equal(frameAssetAdoptedUsable(project, project.assets[0]), true);
            const story = ensureFrameStory({ uid: () => 'removed-source-story', timestamp: () => '2026-01-01' }, project);
            assert.equal(story.creative.scriptReferenceBasis![0].note, '旧用途');
            project.frame.programs = [{ id: 'removed-source-program', revision: 1, inputSignature: '', scriptText: project.script, notes: '', createdAt: '', segments: [], storySnapshot: structuredClone(story) }];
            store.put('project', project.id, project);
            store.close();
            f.service = await f.create(f.dataDir);
            if (grouped)
                await f.service.dispatch({ action: 'episodes.create', payload: { projectId: project.id } });
            const backup = await f.service.dispatch({ action: 'storage.backup', payload: { projectId: project.id } }) as ProjectBackupInfo;
            const restored = await f.service.dispatch({ action: 'storage.restore', payload: { projectId: project.id, backupId: backup.id } }) as ProductionProject;
            assert.equal(restored.frame!.completedReferenceBasis!.projectId, restored.id);
            assert.equal(frameAssetAdoptedUsable(restored, restored.assets[0]), true);
            assert.equal(await fs.readFile(restored.assets[0].revisions[0].imagePath, 'utf8'), 'image fixture');
            assert.deepEqual(restored.frame!.creativeReferences, []);
            const restoredStory = restored.frame!.storyVersions![0], restoredSnapshot = restored.frame!.programs[0].storySnapshot!;
            assert.equal(frameStoryValid(restoredStory, restored.id), true);
            assert.equal(frameStoryValid(restoredSnapshot, restored.id), true);
            assert.equal(restoredStory.creative.scriptReferenceBasis![0].note, '旧用途');
            if (grouped)
                assert.equal(restoredStory.creative.scriptReferenceBasis![0].imagePath, '');
            else {
                const missingPath = restoredStory.creative.scriptReferenceBasis![0].imagePath;
                assert.notEqual(missingPath, source);
                assert.equal(missingPath, path.join(path.dirname(restored.assets[0].revisions[0].imagePath), 'old-project-reference.png'));
                await assert.rejects(fs.access(missingPath));
            }
            assert.deepEqual(restoredSnapshot.creative.scriptReferenceBasis, restoredStory.creative.scriptReferenceBasis);
        }
        finally {
            f.service.close();
            await f.cleanup();
        }
    });
test('整组核验共享文件只统计一次，恢复快照清除审批且保留不可改写的来源', async () => {
    const { newFrameState } = await import('../src/main/production/frame/state');
    const f = await fixture();
    try {
        const episode = await f.service.dispatch({ action: 'episodes.create', payload: { projectId: f.project.id } }) as ProductionProject;
        const checks = await f.service.dispatch({ action: 'storage.verify', payload: { projectId: episode.id } }) as ProjectStorageCheck;
        assert.equal(checks.files.filter(file => file.path === f.image).length, 1);
        assert.equal(checks.files.filter(file => file.path === path.join(f.skill, 'SKILL.md')).length, 1);
        assert.ok(!checks.files.some(file => file.state === 'external' && file.path.startsWith(f.projectRoot)));
        const backup = await f.service.dispatch({ action: 'storage.backup', payload: { projectId: episode.id } }) as ProjectBackupInfo;
        await rewriteGroupBackup(backup, group => {
            const project = group.projects[0];
            project.frame = newFrameState();
            project.frame.assetReferences = { hero: { assetIds: ['hero'], assetRevisionIds: { hero: 'revision' }, notes: '保留参考链' } };
            project.frame.automation = { status: 'running' } as any;
            project.frame.programs = [{ id: 'review-program', revision: 1, inputSignature: 'old', scriptText: project.script, notes: '', createdAt: 'old', segments: [], constraintReview: { scope: 'text_only', status: 'advisory', constraints: [], checks: [] } }];
            project.assets[0].referenceRevisionId = 'missing';
            project.assets[0].draftRevisionId = 'missing';
            project.assets[0].revisions.push({ ...project.assets[0].revisions[0], id: 'missing', imagePath: `studio-project-file:${project.id}/missing.png` });
            const snapshot = { ...structuredClone(project), id: 'old-snapshot', projectId: project.id, label: '恢复点', reason: 'fixture', timelineSignature: 'old', summary: { assets: 1, shots: 1, clips: 1 } };
            project.versionSnapshots = [snapshot as any];
            group.records.push({ kind: 'frame-prompt-task', id: 'old-prompt', value: { id: 'old-prompt', projectId: project.id, status: 'running', images: [{ path: `studio-project-file:${project.id}/missing.png` }] } });
        });
        const restored = await f.service.dispatch({ action: 'storage.restore', payload: { projectId: f.project.id, backupId: backup.id } }) as ProductionProject;
        assert.deepEqual(restored.storageOrigin, { channel: 'backup', versionId: backup.id, sourceProjectId: f.project.id, sourceGroupId: f.project.id, importedAt: restored.createdAt });
        for (const version of [restored, ...restored.versionSnapshots!]) {
            assert.equal(version.frame!.automation, undefined);
            assert.equal(version.frame!.programs[0].constraintReview!.status, 'advisory');
            assert.equal(version.assets[0].referenceRevisionId, undefined);
            assert.equal(version.assets[0].draftRevisionId, undefined);
            assert.equal(version.assets[0].revisions.length, 1);
            assert.equal(version.shots[0].stale, true);
            assert.deepEqual(Object.keys(version.frame!.assetReferences!), [version.assets[0].id]);
            assert.deepEqual(version.frame!.assetReferences![version.assets[0].id].assetRevisionIds, { [version.assets[0].id]: version.assets[0].revisions[0].id });
        }
        const store = new Store(path.join(f.dataDir, 'production'));
        try {
            const recovered = store.list<any>('frame-prompt-task').find(row => row.projectId === restored.id);
            assert.equal(recovered.status, 'interrupted');
            assert.equal(recovered.images[0].path, '');
        }
        finally {
            store.close();
        }
    }
    finally {
        await f.cleanup();
    }
});
test('有效校验和不能掩盖整组重复任务、重复历史或未转换路径，失败不留下项目', async () => {
    const f = await fixture();
    try {
        await f.service.dispatch({ action: 'episodes.create', payload: { projectId: f.project.id } });
        const before = (await f.service.dispatch({ action: 'state' }) as ProductionState).projects.map(project => project.id);
        for (const kind of ['task', 'history', 'relative-path', 'absolute-path'] as const) {
            const backup = await f.service.dispatch({ action: 'storage.backup', payload: { projectId: f.project.id } }) as ProjectBackupInfo;
            await rewriteGroupBackup(backup, group => {
                if (kind === 'task')
                    group.tasks.push(structuredClone(group.tasks[0]));
                else if (kind === 'history') {
                    const row = { kind: 'frame-import', id: 'same', value: { projectId: group.projects[0].id } };
                    group.records.push(row, row);
                }
                else
                    group.projects[0].skillSnapshotPath = kind === 'relative-path' ? '../../external' : '/tmp/external';
            });
            await assert.rejects(f.service.dispatch({ action: 'storage.restore', payload: { projectId: f.project.id, backupId: backup.id } }), /重复|未转换/);
            assert.deepEqual((await f.service.dispatch({ action: 'state' }) as ProductionState).projects.map(project => project.id), before);
            assert.ok(!(await fs.readdir(path.join(f.dataDir, 'production', 'projects'))).some(name => name.startsWith('.restore-group')));
        }
    }
    finally {
        await f.cleanup();
    }
});
test('多集备份从任一分集保存整部作品，恢复重映射共享资产、任务和全部分集且不继续执行', async () => {
    const f = await fixture();
    let restoredService: Awaited<ReturnType<typeof f.create>> | undefined;
    try {
        const episode = await f.service.dispatch({ action: 'episodes.create', payload: { projectId: f.project.id, title: '第二集' } }) as ProductionProject;
        await f.service.dispatch({ action: 'scripts.save', payload: { projectId: episode.id, text: '第二集：女孩走出雨幕。' } });
        const backup = await f.service.dispatch({ action: 'storage.backup', payload: { projectId: episode.id } }) as ProjectBackupInfo;
        assert.equal(backup.episodeCount, 2);
        assert.equal(backup.projectId, f.project.id);
        assert.equal((await f.service.dispatch({ action: 'storage.backups', payload: { projectId: episode.id } }) as ProjectBackupInfo[]).length, 1);
        const freshData = path.join(f.directory, 'group-new-machine');
        restoredService = await f.create(freshData);
        const restored = await restoredService.dispatch({ action: 'storage.restore', payload: { projectId: backup.projectId, backupId: backup.id } }) as ProductionProject;
        const group = await restoredService.dispatch({ action: 'episodes.list', payload: { projectId: restored.id } }) as {
            episodes: Array<{
                id: string;
                title: string;
            }>;
        };
        assert.equal(group.episodes.length, 2);
        const second = (await restoredService.dispatch({ action: 'state' }) as ProductionState).projects.find(project => project.id === group.episodes[1].id)!;
        assert.equal(second.parentProjectId, restored.id);
        assert.equal(second.script, '第二集：女孩走出雨幕。');
        assert.equal(second.assets[0].id, restored.assets[0].id);
        assert.notEqual(restored.assets[0].id, 'hero');
        assert.equal(restored.shots[0].assetIds[0], restored.assets[0].id);
        assert.equal(await fs.readFile(restored.assets[0].revisions[0].imagePath, 'utf8'), 'image fixture');
        assert.equal(await fs.readFile(path.join(freshData, 'production', 'projects', restored.id, restored.skillSnapshotPath!, 'SKILL.md'), 'utf8'), '电影资产方法；快照资料不包含凭据。\n');
        const state = await restoredService.dispatch({ action: 'state' }) as ProductionState;
        assert.equal(state.tasks.length, 1);
        assert.equal(state.tasks[0].id, restored.shots[0].adoptedTaskId);
        assert.equal(state.tasks[0].projectId, restored.id);
        assert.equal(state.tasks[0].queuePaused, true);
        assert.equal(state.tasks[0].remoteId, undefined);
        assert.equal(f.prompts.length, 0);
    }
    finally {
        restoredService?.close();
        await f.cleanup();
    }
});
test('项目组复制重绑有效FRAME来源和剪辑正文/恢复点，保留过期视频且不继承确认', async () => {
    const { newFrameState, frameProgramDependencySignature, frameSegmentSignature, frameProgramCurrent, frameSegmentVideo, getFrameProgram } = await import('../src/main/production/frame/state');
    const f = await fixture();
    let fresh: Awaited<ReturnType<typeof f.create>> | undefined;
    try {
        await f.service.dispatch({ action: 'episodes.create', payload: { projectId: f.project.id } });
        const store = new Store(path.join(f.dataDir, 'production')), project = store.get<ProductionProject>('project', f.project.id)!;
        project.references = [];
        project.timeline = [];
        project.frame = newFrameState();
        const hash = createHash('sha256').update(await fs.readFile(f.video)).digest('hex');
        const segment = { id: 'current-segment', title: '当前片段', order: 0, duration: 4, prompt: '女孩走进雨中', sourceShotIds: ['shot'], referenceAssetIds: ['hero'], adoptedTaskId: 'task', adoptedPlayback: { inSeconds: 0, outSeconds: 4, mediaHash: hash } };
        const program = { id: 'current-program', revision: 1, inputSignature: frameProgramInputSignature(project), dependencySignature: '', scriptText: project.script, notes: '', createdAt: '', segments: [segment] };
        project.frame.programs = [program];
        project.frame.selectedProgramId = program.id;
        program.dependencySignature = frameProgramDependencySignature(project, program);
        const task = store.get<ProductionTask>('task', 'task')!;
        task.targetType = 'segment';
        task.targetId = segment.id;
        task.frame = { programId: program.id, segmentId: segment.id, inputSignature: frameSegmentSignature(project, program, segment) };
        task.mediaValidation = { version: 1, hash, videoDuration: 4, width: 90, height: 160, hasAudio: false, decoded: true, playback: { inSeconds: 0, outSeconds: 4 } };
        const stale = structuredClone(program);
        stale.id = 'stale-program';
        stale.segments[0].id = 'stale-segment';
        stale.segments[0].adoptedTaskId = 'stale-task';
        const staleTask = { ...structuredClone(task), id: 'stale-task', targetId: 'stale-segment', frame: { programId: stale.id, segmentId: 'stale-segment', inputSignature: frameSegmentSignature(project, stale, stale.segments[0]) } };
        stale.segments[0].prompt += ' 后改动作';
        project.frame.programs.push(stale);
        const map = { schema: 1, projectId: project.id, aspectRatio: '9:16', dependencyHash: '', clips: [{ id: 'editor-clip', sourceType: 'segment', sourceId: segment.id, sourceTaskId: task.id, sourceShotIds: ['shot'], sourcePath: f.video, sourceHash: `sha256:${hash}` }] };
        const film = `<!doctype html><html><body><div id="editor-clip" data-segment-id="${segment.id}"></div></body></html>`;
        const edit = path.join(f.projectRoot, 'edit/openfilm');
        await fs.mkdir(path.join(edit, 'scenes'), { recursive: true });
        await fs.writeFile(path.join(edit, 'film.html'), film);
        await fs.writeFile(path.join(edit, 'project-map.json'), JSON.stringify(map));
        const page = '<h1>旧标题页</h1>', resourceHash = createHash('sha256').update(page).digest('hex'), snapshotPath = `edit/openfilm-snapshots/blobs/${resourceHash}`;
        await fs.writeFile(path.join(edit, 'scenes/title.html'), page);
        await fs.mkdir(path.dirname(path.join(f.projectRoot, snapshotPath)), { recursive: true });
        await fs.writeFile(path.join(f.projectRoot, snapshotPath), page);
        project.openFilm = { projectPath: 'edit/openfilm', filmPath: 'edit/openfilm/film.html', hash: 'old', aspectRatio: '9:16', updatedAt: '' };
        project.versionSnapshots = [{ ...structuredClone(project), id: 'saved-version', projectId: project.id, label: '镜头恢复点', reason: 'fixture', openFilmDocument: { film, map: JSON.stringify(map), resources: [{ relativePath: 'scenes/title.html', hash: `sha256:${resourceHash}`, snapshotPath }] }, timelineSignature: 'old', summary: { assets: 1, shots: 1, clips: 1 } }];
        store.put('project', project.id, project);
        store.put('task', task.id, task);
        store.put('task', staleTask.id, staleTask);
        store.close();
        const backup = await f.service.dispatch({ action: 'storage.backup', payload: { projectId: project.id } }) as ProjectBackupInfo;
        fresh = await f.create(path.join(f.directory, 'portable-frame'));
        const restored = await fresh.dispatch({ action: 'storage.restore', payload: { projectId: project.id, backupId: backup.id } }) as ProductionProject;
        const state = await fresh.dispatch({ action: 'state' }) as ProductionState, current = getFrameProgram(restored)!;
        assert(frameProgramCurrent(restored, current));
        assert(frameSegmentVideo(restored, current.segments[0], state.tasks));
        const staleRestored = restored.frame!.programs.find(row => row.id !== current.id)!;
        const historical = { ...restored, frame: { ...restored.frame!, selectedProgramId: staleRestored.id } };
        assert.equal(frameSegmentVideo(historical, staleRestored.segments[0], state.tasks), undefined);
        const root = path.join(f.directory, 'portable-frame/production/projects', restored.id), restoredMap = JSON.parse(await fs.readFile(path.join(root, 'edit/openfilm/project-map.json'), 'utf8'));
        assert.equal(restoredMap.projectId, restored.id);
        assert.equal(restoredMap.clips[0].sourceId, current.segments[0].id);
        assert.equal(restoredMap.clips[0].sourceTaskId, current.segments[0].adoptedTaskId);
        assert.equal(restoredMap.clips[0].sourcePath, state.tasks.find(task => task.id === current.segments[0].adoptedTaskId)!.filePath);
        assert.match(await fs.readFile(path.join(root, 'edit/openfilm/film.html'), 'utf8'), new RegExp(`data-segment-id="${current.segments[0].id}"`));
        const savedVersion = restored.versionSnapshots![0], savedMap = JSON.parse(savedVersion.openFilmDocument!.map);
        assert.equal(savedMap.projectId, restored.id);
        assert.equal(savedMap.clips[0].sourceId, current.segments[0].id);
        assert.match(savedVersion.openFilmDocument!.film, new RegExp(current.segments[0].id));
        assert.equal(await fs.readFile(path.join(root, savedVersion.openFilmDocument!.resources![0].snapshotPath), 'utf8'), page);
        assert.equal(frameProgramCurrent({ ...restored, ...savedVersion, id: restored.id }, savedVersion.frame!.programs.find(row => row.id === current.id)!), true);
    }
    finally {
        fresh?.close();
        await f.cleanup();
    }
});
test('恢复项目版本不把同任务ID下已变化的媒体验收当作旧视频确认', async () => {
    const { newFrameState, frameSegmentSignature } = await import('../src/main/production/frame/state');
    const f = await fixture();
    try {
        const store = new Store(path.join(f.dataDir, 'production')), project = store.get<ProductionProject>('project', f.project.id)!;
        project.frame = newFrameState();
        const segment = { id: 'segment', title: '片段', order: 0, duration: 4, prompt: '原动作', sourceShotIds: ['shot'], referenceAssetIds: ['hero'], adoptedTaskId: 'task', adoptedPlayback: { inSeconds: 0, outSeconds: 4, mediaHash: 'old-hash' } };
        const program = { id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: '', segments: [segment] };
        project.frame.programs = [program];
        project.frame.selectedProgramId = program.id;
        const task = store.get<ProductionTask>('task', 'task')!;
        task.targetType = 'segment';
        task.targetId = segment.id;
        task.frame = { programId: program.id, segmentId: segment.id, inputSignature: frameSegmentSignature(project, program, segment) };
        task.mediaValidation = { version: 1, hash: 'old-hash', videoDuration: 4, width: 90, height: 160, hasAudio: false, decoded: true, playback: { inSeconds: 0, outSeconds: 4 } };
        store.put('project', project.id, project);
        store.put('task', task.id, task);
        store.close();
        const version = await f.service.dispatch({ action: 'projects.snapshot.create', payload: { projectId: project.id } }) as {
            id: string;
        };
        const changed = new Store(path.join(f.dataDir, 'production'));
        task.mediaValidation.hash = 'new-hash';
        changed.put('task', task.id, task);
        changed.close();
        await f.service.dispatch({ action: 'projects.snapshot.restore', payload: { projectId: project.id, snapshotId: version.id } });
    }
    finally {
        await f.cleanup();
    }
});
test('固定版本与备份分开，拒绝遗漏依赖，重复发布创建独立版本且导入不覆盖原作品', async () => {
    const f = await fixture();
    try {
        await assert.rejects(f.service.dispatch({ action: 'storage.publish', payload: { projectId: f.project.id, versionLabel: '1.0' } }), /依赖完整/);
        f.service.close();
        const store = new Store(path.join(f.dataDir, 'production'));
        const project = store.get<ProductionProject>('project', f.project.id)!;
        project.references = [];
        store.put('project', project.id, project);
        store.close();
        const service = await f.create(f.dataDir);
        try {
            const first = await service.dispatch({ action: 'storage.publish', payload: { projectId: project.id, versionLabel: '1.0' } }) as ProjectBackupInfo;
            const firstBytes = await fs.readFile(path.join(first.path, 'manifest.json'), 'utf8');
            const second = await service.dispatch({ action: 'storage.publish', payload: { projectId: project.id, versionLabel: '1.1' } }) as ProjectBackupInfo;
            assert.notEqual(first.id, second.id);
            assert.equal(await fs.readFile(path.join(first.path, 'manifest.json'), 'utf8'), firstBytes);
            assert.equal((await service.dispatch({ action: 'storage.catalog', payload: {} }) as ProjectBackupInfo[]).length, 0);
            const releases = await service.dispatch({ action: 'storage.releases', payload: {} }) as ProjectBackupInfo[];
            assert.equal(releases.length, 2);
            assert.equal(releases[0].channel, 'release');
            await assert.rejects(service.dispatch({ action: 'storage.restore', payload: { projectId: project.id, backupId: first.id } }));
            const imported = await service.dispatch({ action: 'storage.import', payload: { projectId: project.id, releaseId: first.id } }) as ProductionProject;
            assert.notEqual(imported.id, project.id);
            assert.equal((await service.dispatch({ action: 'state' }) as ProductionState).projects.find(row => row.id === project.id)!.title, project.title);
            assert.equal(await fs.readFile(imported.assets[0].revisions[0].imagePath, 'utf8'), 'image fixture');
        }
        finally {
            service.close();
        }
    }
    finally {
        await f.cleanup();
    }
});
for (const grouped of [false, true])
    for (const corruption of ['missing', 'invalid'] as const)
        test(`${grouped ? 'group' : 'single'} backup preserves unavailable editor map evidence without blocking valid fixed releases (${corruption})`, async () => {
            const f = await fixture();
            let service: Awaited<ReturnType<typeof f.create>> | undefined;
            try {
                if (grouped)
                    await f.service.dispatch({ action: 'episodes.create', payload: { projectId: f.project.id } });
                f.service.close();
                const store = new Store(path.join(f.dataDir, 'production')), project = store.get<ProductionProject>('project', f.project.id)!;
                project.references = [];
                const resource = 'frozen evidence', hash = createHash('sha256').update(resource).digest('hex'), snapshotPath = `edit/openfilm-snapshots/blobs/${hash}`;
                await fs.mkdir(path.dirname(path.join(f.projectRoot, snapshotPath)), { recursive: true });
                await fs.writeFile(path.join(f.projectRoot, snapshotPath), resource);
                const film = `<video data-project-id="${project.id}"></video>`, map = corruption === 'missing' ? '' : '{"broken":';
                project.versionSnapshots = [{ ...structuredClone(project), id: 'forensic-version', projectId: project.id, label: '损坏工程证据', reason: 'fixture', timelineSignature: 'old', summary: { assets: 1, shots: 1, clips: 1 }, openFilmDocument: { film, map, mapUnavailable: corruption, resources: [{ relativePath: 'evidence.txt', hash: `sha256:${hash}`, snapshotPath }] } }];
                store.put('project', project.id, project);
                store.close();
                service = await f.create(f.dataDir);
                const backup = await service.dispatch({ action: 'storage.backup', payload: { projectId: project.id } }) as ProjectBackupInfo;
                const restored = await service.dispatch({ action: 'storage.restore', payload: { projectId: project.id, backupId: backup.id } }) as ProductionProject;
                const check = (value: ProductionProject) => {
                    const document = value.versionSnapshots!.find(version => version.openFilmDocument?.mapUnavailable === corruption)!.openFilmDocument!;
                    assert.equal(document.mapUnavailable, corruption);
                    assert.equal(document.map, map);
                    assert.equal(document.film, film);
                    return document;
                };
                const document = check(restored);
                assert.equal(await fs.readFile(path.join(f.dataDir, 'production/projects', restored.id, document.resources![0].snapshotPath), 'utf8'), resource);
                const release = await service.dispatch({ action: 'storage.publish', payload: { projectId: project.id, versionLabel: '1.0' } }) as ProjectBackupInfo;
                const imported = await service.dispatch({ action: 'storage.import', payload: { projectId: project.id, releaseId: release.id } }) as ProductionProject;
                check(imported);
                const version = imported.versionSnapshots!.find(item => item.openFilmDocument?.mapUnavailable === corruption)!;
                await assert.rejects(service.dispatch({ action: 'projects.snapshot.restore', payload: { projectId: imported.id, snapshotId: version.id } }), /损坏工程证据/);
            }
            finally {
                service?.close();
                await f.cleanup();
            }
        });
test('多集任一分集的未决任务阻止整部备份，损坏版本不能留下半恢复项目', async () => {
    const f = await fixture();
    try {
        const episode = await f.service.dispatch({ action: 'episodes.create', payload: { projectId: f.project.id, title: '第二集' } }) as ProductionProject;
        f.service.close();
        const store = new Store(path.join(f.dataDir, 'production'));
        const task: ProductionTask = { id: 'unknown-child', projectId: episode.id, targetId: 'shot', kind: 'video', status: 'unknown', prompt: '', inputRevisionIds: [], createdAt: episode.createdAt, updatedAt: episode.updatedAt };
        store.put('task', task.id, task);
        store.close();
        const service = await f.create(f.dataDir);
        try {
            await assert.rejects(service.dispatch({ action: 'storage.backup', payload: { projectId: f.project.id } }), /进行中|结果不明/);
        }
        finally {
            service.close();
        }
        const clean = new Store(path.join(f.dataDir, 'production'));
        clean.delete('task', task.id);
        clean.close();
        const current = await f.create(f.dataDir);
        try {
            const backup = await current.dispatch({ action: 'storage.backup', payload: { projectId: f.project.id } }) as ProjectBackupInfo;
            const manifest = JSON.parse(await fs.readFile(path.join(backup.path, 'manifest.json'), 'utf8'));
            const media = manifest.files.find((file: {
                path: string;
            }) => file.path.startsWith('files/'));
            await fs.writeFile(path.join(backup.path, media.path), 'corrupted');
            const before = (await current.dispatch({ action: 'state' }) as ProductionState).projects.map(project => project.id);
            await assert.rejects(current.dispatch({ action: 'storage.restore', payload: { projectId: f.project.id, backupId: backup.id } }), /损坏/);
            assert.deepEqual((await current.dispatch({ action: 'state' }) as ProductionState).projects.map(project => project.id), before);
            assert.ok(!(await fs.readdir(path.join(f.dataDir, 'production', 'projects'))).some(name => name.startsWith('.restore-group')));
        }
        finally {
            current.close();
        }
    }
    finally {
        await f.cleanup();
    }
});
test("Codex实际工具链可备份并在新电脑恢复NAS项目，保留原项目且不隐式切换会话或重提视频", async () => {
    const f = await fixture();
    let freshService: Awaited<ReturnType<typeof f.create>> | undefined;
    try {
        f.decisions.push(decision("tool", "projects.select", { projectId: f.project.id }), decision("tool", "storage.verify", {}), decision("tool", "storage.backup", {}), decision("reply", "", {}, "项目备份已完成；原始参考影片未复制，已列入遗漏项。"));
        const reply = await f.service.onMessage({ senderId: "owner", text: "检查备份项目的文件，备份到已连接NAS并报告遗漏项" });
        assert.match(reply.text, /备份已完成/);
        const backups = await f.service.dispatch({ action: "storage.backups", payload: { projectId: f.project.id } }) as ProjectBackupInfo[];
        assert.equal(backups.length, 1);
        assert.ok(backups[0].omitted > 0);
        const original = await f.service.dispatch({ action: "state" }) as ProductionState;
        const newData = path.join(f.directory, "assistant-new-machine");
        freshService = await f.create(newData);
        f.decisions.push(decision("tool", "storage.catalog", {}), decision("tool", "storage.backups", { projectId: f.project.id }), decision("tool", "storage.restore", { sourceProjectId: f.project.id, backupId: backups[0].id }), decision("reply", "", {}, "已恢复为备份项目（恢复），原工程仍保留。尚未切换或继续生成。"));
        const restoredReply = await freshService.onMessage({ senderId: "owner", text: "从NAS找出刚保存的项目备份，恢复为独立新项目，先不继续制作" });
        assert.match(restoredReply.text, /已恢复/);
        const state = await freshService.dispatch({ action: "state" }) as ProductionState;
        assert.equal(state.projects.length, 1);
        const restored = state.projects[0];
        assert.notEqual(restored.id, f.project.id);
        assert.equal(restored.script, f.project.script);
        assert.equal(await fs.readFile(restored.assets[0].revisions[0].imagePath, "utf8"), "image fixture");
        assert.equal(freshService.assistant.status("owner")?.projectId, undefined);
        assert.equal(state.tasks.length, 1);
        assert.equal(state.tasks[0].queuePaused, true);
        assert.equal(state.tasks[0].remoteId, undefined);
        assert.deepEqual((await f.service.dispatch({ action: "state" }) as ProductionState).projects, original.projects);
        const assistantRoot = path.join(newData, 'production', 'assistant');
        const guideFiles = (await fs.readdir(assistantRoot, { recursive: true }))
            .filter(filename => path.basename(filename) === 'AGENTS.md')
            .map(filename => path.join(assistantRoot, filename));
        const guides = await Promise.all(guideFiles.map(filename => fs.readFile(filename, 'utf8')));
        // 工具的完整参数结构由模型接口的原生函数定义承载，工作手册里只留索引。
        const restoreSchema = f.nativeTools.find(tool => tool.name === 'storage.restore')?.input as {
            properties?: Record<string, unknown>;
        } | undefined;
        assert.ok(restoreSchema?.properties && 'sourceProjectId' in restoreSchema.properties, 'storage.restore 的 sourceProjectId 必须通过原生函数定义下发');
        assert.ok(guides.some(guide => guide.includes('storage.restore')), '工作手册索引里仍应列出 storage.restore');
        assert.ok(!guides.some(guide => guide.includes('"sourceProjectId"')), '工作手册不应重复整份参数契约');
        assert.ok(!f.prompts.some(prompt => prompt.includes("never-included-image-secret") || prompt.includes(f.nas)));
        assert.ok(!guides.some(guide => guide.includes("never-included-image-secret") || guide.includes(f.nas)));
        f.decisions.push(decision("tool", "projects.select", { projectId: restored.id }), decision("reply", "", {}, "已切换到恢复项目，等待新的制作要求。"));
        await freshService.onMessage({ senderId: "owner", text: "切换到刚恢复的新项目，先等待" });
        assert.equal(freshService.assistant.status("owner")?.projectId, restored.id);
        assert.equal(f.decisions.length, 0);
    }
    finally {
        freshService?.close();
        await f.cleanup();
    }
});
test("项目文件核验只读显示实际位置和摘要，重启后仍从真实文件核验，不伪称已上传NAS", async () => {
    const f = await fixture();
    try {
        const check = await f.service.dispatch({ action: "storage.verify", payload: { projectId: f.project.id } }) as ProjectStorageCheck;
        assert.equal(check.projectRoot, f.projectRoot);
        assert.equal(check.metadataPath, path.join(f.dataDir, "production", "studio.sqlite"));
        assert.equal(check.nas.connected, true);
        assert.equal(check.backups.length, 0);
        assert.match(check.nas.detail, /尚未备份/);
        const verifiedImage = check.files.find(file => file.path === f.image)!;
        assert.equal(verifiedImage.state, "verified");
        assert.equal(verifiedImage.sha256, createHash("sha256").update("image fixture").digest("hex"));
        assert.ok(check.files.some(file => file.label === "Skill 快照"));
        assert.ok(check.files.some(file => file.label.includes("参考影片") && file.state === "external"));
        assert.deepEqual(await fs.readdir(path.join(f.nas, ".skill-studio")), ["library.json"]);
        f.service.close();
        const restarted = await f.create(f.dataDir);
        try {
            await fs.unlink(f.image);
            const missing = await restarted.dispatch({ action: "storage.verify", payload: { projectId: f.project.id } }) as ProjectStorageCheck;
            assert.equal(missing.files.find(file => file.path === f.image)?.state, "missing");
            assert.equal(missing.backups.length, 0);
        }
        finally {
            restarted.close();
        }
    }
    finally {
        await f.cleanup();
    }
});
test("显式项目备份保留元数据/资产/快照/视频，以READY校验清单发布，恢复新项目不覆盖旧项目", async () => {
    const f = await fixture();
    try {
        const backup = await f.service.dispatch({ action: "storage.backup", payload: { projectId: f.project.id } }) as ProjectBackupInfo;
        const manifestText = await fs.readFile(path.join(backup.path, "manifest.json"), "utf8");
        const manifest = JSON.parse(manifestText);
        assert.equal((await fs.readFile(path.join(backup.path, "READY"), "utf8")).trim(), createHash("sha256").update(manifestText).digest("hex"));
        assert.equal(manifest.files.length, 5);
        assert.ok(manifest.omitted.some((item: any) => item.label.includes("参考影片")));
        assert.ok(!manifest.files.some((file: any) => file.path.includes("reference-film")));
        assert.ok(!JSON.stringify(manifest).includes("never-included-image-secret"));
        const projectJSON = JSON.parse(await fs.readFile(path.join(backup.path, "project.json"), "utf8"));
        assert.equal(projectJSON.assets[0].revisions[0].imagePath, "assets/hero.png");
        assert.equal(projectJSON.references[0].value, "");
        const original = (await f.service.dispatch({ action: "state" }) as ProductionState).projects[0];
        const restored = await f.service.dispatch({ action: "storage.restore", payload: { projectId: f.project.id, backupId: backup.id } }) as ProductionProject;
        assert.notEqual(restored.id, f.project.id);
        assert.equal(restored.script, original.script);
        assert.equal(restored.aspectRatio, "9:16");
        assert.equal(restored.assets[0].adoptedRevisionId, "revision");
        assert.match(restored.assets[0].revisions[0].imagePath, new RegExp(restored.id));
        assert.equal(await fs.readFile(restored.assets[0].revisions[0].imagePath, "utf8"), "image fixture");
        assert.equal(await fs.readFile(restored.shots[0].videoPath!, "utf8"), "video fixture");
        assert.notEqual(restored.shots[0].adoptedTaskId, "task");
        const state = await f.service.dispatch({ action: "state" }) as ProductionState;
        assert.deepEqual(state.projects.find(project => project.id === original.id), original);
        const restoredTask = state.tasks.find(task => task.projectId === restored.id)!;
        assert.equal(restoredTask.remoteId, undefined);
        assert.equal(restoredTask.submissionState, "confirmed-not-submitted");
        assert.equal(restoredTask.queuePaused, true);
        assert.deepEqual(restoredTask.pauseSources, ['recovery']);
        assert.equal(restoredTask.id, restored.shots[0].adoptedTaskId);
        const freshService = await f.create(path.join(f.directory, "new-machine"));
        try {
            const catalog = await freshService.dispatch({ action: "storage.catalog", payload: {} }) as ProjectBackupInfo[];
            assert.equal(catalog.length, 1);
            assert.equal(catalog[0].projectId, f.project.id);
            assert.equal(catalog[0].id, backup.id);
            const imported = await freshService.dispatch({ action: "storage.restore", payload: { projectId: f.project.id, backupId: backup.id } }) as ProductionProject;
            assert.equal(imported.script, original.script);
            assert.equal(await fs.readFile(imported.assets[0].revisions[0].imagePath, "utf8"), "image fixture");
        }
        finally {
            freshService.close();
        }
    }
    finally {
        await f.cleanup();
    }
});
test('备份发布前新建分集会拒绝遗漏分集的单集备份，保留本机全部内容', async () => {
    const f = await fixture();
    const originalRename = fs.rename;
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const blocked = new Promise<void>(resolve => { release = resolve; });
    fs.rename = async (source, target) => {
        if (String(source).includes(`${path.sep}.upload-`)) {
            entered();
            await blocked;
        }
        return originalRename(source, target);
    };
    try {
        const backup = f.service.dispatch({ action: 'storage.backup', payload: { projectId: f.project.id } });
        await Promise.race([started, backup.then(() => { throw new Error('Backup published before publication barrier'); })]);
        const episode = await f.service.dispatch({ action: 'episodes.create', payload: { projectId: f.project.id, title: 'Created during NAS publication' } }) as ProductionProject;
        release();
        await assert.rejects(backup, /分集.*变化|多集项目/);
        assert.deepEqual(await f.service.dispatch({ action: 'storage.backups', payload: { projectId: f.project.id } }), []);
        const current = await f.service.dispatch({ action: 'state' }) as ProductionState;
        assert.ok(current.projects.some(project => project.id === f.project.id));
        assert.ok(current.projects.some(project => project.id === episode.id));
        assert.equal(await fs.readFile(f.image, 'utf8'), 'image fixture');
    }
    finally {
        release();
        fs.rename = originalRename;
        await f.cleanup();
    }
});
test("全NAS备份目录只读校验READY和清单，隐藏半成品、伪造元数据与错误项目归属", async () => {
    const f = await fixture();
    try {
        const backup = await f.service.dispatch({ action: "storage.backup", payload: { projectId: f.project.id } }) as ProjectBackupInfo;
        const parent = path.dirname(backup.path);
        await fs.mkdir(path.join(parent, "half-upload"));
        await fs.writeFile(path.join(parent, "half-upload", "manifest.json"), "{}");
        const catalog = await f.service.dispatch({ action: "storage.catalog", payload: {} }) as ProjectBackupInfo[];
        assert.equal(catalog.length, 1);
        const file = path.join(backup.path, "manifest.json");
        const manifest = JSON.parse(await fs.readFile(file, "utf8"));
        manifest.title = "forged title";
        await fs.writeFile(file, JSON.stringify(manifest));
        assert.deepEqual(await f.service.dispatch({ action: "storage.catalog", payload: {} }), []);
        await fs.writeFile(path.join(backup.path, "READY"), createHash("sha256").update(JSON.stringify(manifest)).digest("hex"));
        assert.equal((await f.service.dispatch({ action: "storage.catalog", payload: {} }) as ProjectBackupInfo[]).length, 1);
        manifest.projectId = "wrong-project";
        const mismatch = JSON.stringify(manifest);
        await fs.writeFile(file, mismatch);
        await fs.writeFile(path.join(backup.path, "READY"), createHash("sha256").update(mismatch).digest("hex"));
        assert.deepEqual(await f.service.dispatch({ action: "storage.catalog", payload: {} }), []);
    }
    finally {
        await f.cleanup();
    }
});
test("损坏的备份和没有READY的半成品不会恢复；缺失媒体诚实记录且恢复后移除无效采用", async () => {
    const f = await fixture();
    try {
        await fs.unlink(f.image);
        const backup = await f.service.dispatch({ action: "storage.backup", payload: { projectId: f.project.id } }) as ProjectBackupInfo;
        assert.ok(backup.omitted > 0);
        const restored = await f.service.dispatch({ action: "storage.restore", payload: { projectId: f.project.id, backupId: backup.id } }) as ProductionProject;
        assert.equal(restored.assets[0].revisions.length, 0);
        assert.equal(restored.assets[0].adoptedRevisionId, undefined);
        await fs.writeFile(path.join(backup.path, "files", "video.mp4"), "corrupt");
        await assert.rejects(f.service.dispatch({ action: "storage.restore", payload: { projectId: f.project.id, backupId: backup.id } }), /损坏/);
        await fs.unlink(path.join(backup.path, "READY"));
        assert.deepEqual(await f.service.dispatch({ action: "storage.backups", payload: { projectId: f.project.id } }), []);
        await assert.rejects(f.service.dispatch({ action: "storage.restore", payload: { projectId: f.project.id, backupId: backup.id } }));
    }
    finally {
        await f.cleanup();
    }
});
test("NAS中断时不建立同名本地替代目录，不发布READY；符号链接和凭据文件被拒绝", async () => {
    const f = await fixture();
    try {
        f.disconnectAfter(5);
        await assert.rejects(f.service.dispatch({ action: "storage.backup", payload: { projectId: f.project.id } }));
        assert.equal(await fs.stat(f.nas).then(() => true).catch(() => false), false);
        f.resetDisconnect();
        await fs.rename(f.nas + "-disconnected", f.nas);
        assert.deepEqual(await f.service.dispatch({ action: "storage.backups", payload: { projectId: f.project.id } }), []);
        await fs.unlink(f.image);
        await fs.symlink(path.join(f.directory, "reference-film.mp4"), f.image);
        const unsafe = await f.service.dispatch({ action: "storage.verify", payload: { projectId: f.project.id } }) as ProjectStorageCheck;
        assert.equal(unsafe.files.find(file => file.path === f.image)?.state, "unsafe");
        await assert.rejects(f.service.dispatch({ action: "storage.backup", payload: { projectId: f.project.id } }), /不安全/);
        await fs.unlink(f.image);
        await fs.writeFile(f.image, "restored fixture");
        await fs.writeFile(path.join(f.skill, "SKILL.md"), "api_key = 'this-must-not-leave-the-computer'\n");
        await assert.rejects(f.service.dispatch({ action: "storage.backup", payload: { projectId: f.project.id } }), /凭据/);
        const backups = await f.service.dispatch({ action: "storage.backups", payload: { projectId: f.project.id } });
        assert.deepEqual(backups, []);
    }
    finally {
        await f.cleanup();
    }
});
test('FRAME NAS restore remaps segment provenance and preserves partial records without resuming tasks', async () => {
    const { newFrameState, frameSegmentSignature, frameStageReady, frameSegmentVideo, getFrameProgram } = await import('../src/main/production/frame/state');
    const f = await fixture();
    let fresh: Awaited<ReturnType<typeof f.create>> | undefined;
    try {
        const store = new Store(path.join(f.dataDir, 'production'));
        const project = store.get<ProductionProject>('project', f.project.id)!;
        project.frame = newFrameState();
        project.frame.promptTaskId = 'prompt-old';
        project.assets.push({ id: 'atmosphere', name: '暮色氛围', kind: 'scene', purpose: 'atmosphere', sourceEpisodeId: project.id, frameLayout: 'single', description: '本集氛围', prompt: '单幅暮色', revisions: [] });
        for (const snapshot of project.versionSnapshots || [])
            snapshot.assets.push(structuredClone(project.assets.at(-1)!));
        const segmentIds = ['segment-1', 'segment-2'], taskIds = ['task', 'task-2'];
        const program = { id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: 'now', segments: segmentIds.map((id, index) => ({ id, title: `片段${index + 1}`, order: index, duration: 10, prompt: '@图片1 完成剧本动作', sourceShotIds: ['shot'], referenceAssetIds: ['hero'], adoptedTaskId: taskIds[index] })) };
        project.frame.programs = [program];
        project.frame.selectedProgramId = program.id;
        for (const [index, id] of taskIds.entries()) {
            const task = { ...store.get<ProductionTask>('task', 'task')!, id, targetType: 'segment' as const, targetId: segmentIds[index], frame: { programId: program.id, segmentId: segmentIds[index], inputSignature: frameSegmentSignature(project, program, program.segments[index]), previousTaskId: index ? 'task' : undefined } };
            store.put('task', id, task);
        }
        store.put('project', project.id, project);
        const editorMap = { schema: 1, projectId: project.id, clips: [{ id: 'editor-clip', sourceTaskId: 'task', sourcePath: f.video }] };
        const resource = '<h1>Frozen title</h1>', resourceHash = createHash('sha256').update(resource).digest('hex');
        const snapshotPath = `edit/openfilm-snapshots/blobs/${resourceHash}`;
        await fs.mkdir(path.dirname(path.join(f.projectRoot, snapshotPath)), { recursive: true });
        await fs.writeFile(path.join(f.projectRoot, snapshotPath), resource);
        project.versionSnapshots = [{ ...structuredClone(project), id: 'editor-version', projectId: project.id, label: '剪辑恢复点', reason: 'fixture', timelineSignature: 'old', summary: { assets: 1, shots: 1, clips: 1 }, openFilmDocument: { film: `<video data-source-task-id="task" data-project-id="${project.id}"></video>`, map: JSON.stringify(editorMap), resources: [{ relativePath: 'scenes/title.html', hash: `sha256:${resourceHash}`, snapshotPath }] } }];
        store.put('project', project.id, project);
        const partialImage = path.join(f.projectRoot, 'frame', 'prompts', 'prompt-old', '0.jpg');
        await fs.mkdir(path.dirname(partialImage), { recursive: true });
        await fs.copyFile(f.image, partialImage);
        store.put('frame-prompt-task', 'prompt-old', { id: 'prompt-old', projectId: project.id, status: 'failed', inputSignature: program.inputSignature, images: [{ id: 'hero', path: partialImage, hash: 'fixture' }], segments: [{ id: 'S01', output: { prompt: '已完成片段' } }], request: { source_script: { text: project.script } } });
        store.put('frame-content-candidate', 'candidate', { projectId: project.id, raw: '保留未采用候选' });
        store.close();
        const backup = await f.service.dispatch({ action: 'storage.backup', payload: { projectId: project.id } }) as ProjectBackupInfo;
        const target = path.join(f.directory, 'frame-restored');
        fresh = await f.create(target);
        const restored = await fresh.dispatch({ action: 'storage.restore', payload: { projectId: project.id, backupId: backup.id } }) as ProductionProject;
        const snapshot = await fresh.dispatch({ action: 'state' }) as ProductionState;
        const tasks = snapshot.tasks.filter(task => task.projectId === restored.id);
        assert.equal(restored.assets.find(asset => asset.id === 'atmosphere')?.sourceEpisodeId, restored.id);
        for (const version of restored.versionSnapshots || [])
            assert.equal(version.assets.find(asset => asset.id === 'atmosphere')?.sourceEpisodeId, restored.id);
        assert.equal(restored.frame!.promptTaskId, undefined);
        assert.equal(frameStageReady(restored, 'video'), true, 'restored adopted videos stay usable without resuming the old partial task');
        for (const segment of getFrameProgram(restored)!.segments) {
            const task = frameSegmentVideo(restored, segment, tasks);
            assert(task?.filePath);
            assert.notEqual(task.id, taskIds[segment.order]);
            assert(task.filePath.startsWith(target));
        }
        const task2 = tasks.find(task => task.targetId === 'segment-2')!;
        assert.equal(task2.frame?.previousTaskId, getFrameProgram(restored)!.segments[0].adoptedTaskId);
        const editorDocument = restored.versionSnapshots!.find(version => version.id === 'editor-version')!.openFilmDocument!;
        const restoredMap = JSON.parse(editorDocument.map), restoredTask = tasks.find(task => task.targetId === 'segment-1')!;
        assert.equal(restoredMap.projectId, restored.id);
        assert.equal(restoredMap.clips[0].sourceTaskId, restoredTask.id);
        assert.equal(restoredMap.clips[0].sourcePath, restoredTask.filePath);
        assert.ok(editorDocument.film.includes(`data-project-id="${restored.id}"`));
        assert.ok(editorDocument.film.includes(`data-source-task-id="${restoredTask.id}"`));
        assert.equal(editorDocument.resources![0].snapshotPath, snapshotPath);
        assert.equal(editorDocument.resources![0].hash, `sha256:${resourceHash}`);
        assert.equal(await fs.readFile(path.join(target, 'production/projects', restored.id, snapshotPath), 'utf8'), resource);
        const restoredStore = new Store(path.join(target, 'production'));
        const records = restoredStore.list<any>('frame-prompt-task');
        assert.equal(records.length, 1);
        assert.equal(records[0].projectId, restored.id);
        assert.notEqual(records[0].id, 'prompt-old');
        assert.equal(records[0].status, 'failed');
        assert.equal(records[0].segments[0].output.prompt, '已完成片段');
        await fs.access(records[0].images[0].path);
        assert.equal(restoredStore.list('frame-content-candidate').length, 1);
        restoredStore.close();
    }
    finally {
        fresh?.close();
        await f.cleanup();
    }
});
test('FRAME restore never promotes already stale videos or missing assets to ready', async () => {
    const { newFrameState, frameSegmentSignature, frameSegmentVideo, getFrameProgram } = await import('../src/main/production/frame/state');
    const f = await fixture();
    let fresh: Awaited<ReturnType<typeof f.create>> | undefined;
    try {
        const store = new Store(path.join(f.dataDir, 'production'));
        const project = store.get<ProductionProject>('project', f.project.id)!;
        project.frame = newFrameState();
        const segment = { id: 'segment', title: '片段', order: 0, duration: 10, prompt: '@图片1 原提示词', sourceShotIds: ['shot'], referenceAssetIds: ['hero'], adoptedTaskId: 'task' };
        const program = { id: 'program', revision: 1, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: 'now', segments: [segment] };
        project.frame.programs = [program];
        project.frame.selectedProgramId = 'program';
        const task = store.get<ProductionTask>('task', 'task')!;
        task.targetType = 'segment';
        task.targetId = 'segment';
        task.frame = { programId: 'program', segmentId: 'segment', inputSignature: frameSegmentSignature(project, program, segment) };
        segment.prompt += ' 修改后的动作';
        store.put('project', project.id, project);
        store.put('task', 'task', task);
        store.close();
        const backup = await f.service.dispatch({ action: 'storage.backup', payload: { projectId: project.id } }) as ProjectBackupInfo;
        fresh = await f.create(path.join(f.directory, 'stale-restored'));
        const restored = await fresh.dispatch({ action: 'storage.restore', payload: { projectId: project.id, backupId: backup.id } }) as ProductionProject;
        const state = await fresh.dispatch({ action: 'state' }) as ProductionState;
        assert.equal(frameSegmentVideo(restored, getFrameProgram(restored)!.segments[0], state.tasks), undefined);
    }
    finally {
        fresh?.close();
        await f.cleanup();
    }
});
test('NAS preserves actual previs input and review artifacts, remaps task IDs and interrupts render recovery', async () => {
    const { newFrameState } = await import('../src/main/production/frame/state');
    const f = await fixture();
    let fresh: Awaited<ReturnType<typeof f.create>> | undefined;
    try {
        const store = new Store(path.join(f.dataDir, 'production')), project = store.get<ProductionProject>('project', f.project.id)!;
        const directory = path.join(f.projectRoot, 'frame', 'previs', 'previs-old');
        await fs.mkdir(directory, { recursive: true });
        const videoPath = path.join(directory, 'motion.mp4'), blendPath = path.join(directory, 'scene.blend'), previewPath = path.join(directory, 'preview.png');
        await fs.writeFile(videoPath, 'motion reference');
        await fs.writeFile(blendPath, 'blend fixture');
        await fs.copyFile(f.image, previewPath);
        project.frame = newFrameState();
        project.frame.programs = [{ id: 'plan', revision: 1, inputSignature: 'old', scriptText: project.script, notes: '', createdAt: '', segments: [{ id: 's', title: '白模', order: 0, duration: 6, prompt: '原提示词', sourceShotIds: [], referenceAssetIds: [], previs: { taskId: 'previs-old', revision: 1, videoPath, blendPath, videoHash: 'fixture', fps: 24, duration: 6, frameStart: 1, frameEnd: 144, promptHash: 'old', originalPrompt: '原提示词', sourceSignature: 'old', purpose: 'motion-camera' } }] }];
        store.put('project', project.id, project);
        const task = store.get<ProductionTask>('task', 'task')!;
        task.inputVideos = [{ path: videoPath, hash: 'fixture', duration: 6, fps: 24, frameStart: 1, frameEnd: 144, purpose: 'motion-camera', taskId: 'previs-old', revision: 1 }];
        store.put('task', task.id, task);
        store.put('frame-previs-task', 'previs-old', { id: 'previs-old', projectId: project.id, status: 'rendering', videoPath, blendPath, previewPaths: [previewPath] });
        store.close();
        const backup = await f.service.dispatch({ action: 'storage.backup', payload: { projectId: project.id } }) as ProjectBackupInfo;
        const target = path.join(f.directory, 'previs-restored');
        fresh = await f.create(target);
        const restored = await fresh.dispatch({ action: 'storage.restore', payload: { projectId: project.id, backupId: backup.id } }) as ProductionProject;
        const recovered = new Store(path.join(target, 'production'));
        try {
            const records = recovered.list<any>('frame-previs-task');
            assert.equal(records.length, 1);
            assert.equal(records[0].status, 'interrupted');
            assert.notEqual(records[0].id, 'previs-old');
            assert.equal(records[0].projectId, restored.id);
            const binding = restored.frame!.programs[0].segments[0].previs!;
            assert.equal(binding.taskId, records[0].id);
            assert(binding.videoPath.startsWith(target));
            assert(binding.blendPath.startsWith(target));
            await fs.access(binding.videoPath);
            await fs.access(binding.blendPath);
            await fs.access(records[0].previewPaths[0]);
            const video = recovered.list<ProductionTask>('task').find(row => row.projectId === restored.id)!.inputVideos![0];
            assert.equal(video.taskId, records[0].id);
            assert(video.path.startsWith(target));
            await fs.access(video.path);
        }
        finally {
            recovered.close();
        }
    }
    finally {
        fresh?.close();
        await f.cleanup();
    }
});
for (const grouped of [false, true])
    test(`${grouped ? 'group' : 'single'} restore rebases only proven previs candidates and checkpoints, including snapshot IDs and frozen image paths`, async () => {
        const { newFrameState, frameHash } = await import('../src/main/production/frame/state');
        const { framePrevisSourceSignature, framePrevisBindingCurrent } = await import('../src/main/production/frame/previs-state');
        const { projectSkillInstructions, projectSkillBinding } = await import('../src/main/production/skill-context');
        const { promptHash } = await import('../src/main/production/prompt-compilation');
        const f = await fixture();
        let fresh: Awaited<ReturnType<typeof f.create>> | undefined;
        try {
            const store = new Store(path.join(f.dataDir, 'production')), project = store.get<ProductionProject>('project', f.project.id)!;
            project.frame = newFrameState();
            project.shots = project.shots.map(shot => ({ ...shot, sourceFrameIds: shot.sourceFrameIds || [], reviewState: shot.reviewState || 'pending' }));
            const program = { id: 'previs-program', revision: 1, route: 'previs' as const, inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '', createdAt: 'now', segments: [{ id: 's', title: '入雨', order: 0, duration: 6, prompt: '', sourceShotIds: ['shot'], referenceAssetIds: ['hero'], route: 'previs' as const }] };
            project.frame.programs = [program];
            project.frame.selectedProgramId = program.id;
            const signature = framePrevisSourceSignature(project, program, program.segments[0]);
            const source = { project_id: project.id, episode_id: project.id, program_id: program.id, program_revision: 1, program_content_hash: frameHash(program.segments), input_signature: program.inputSignature, segment_ids: ['s'], asset_revision_ids: ['revision'], style_binding_hash: promptHash(projectSkillBinding(project)) };
            const directory = path.join(f.projectRoot, 'frame', 'previs', 'review-old');
            await fs.mkdir(directory, { recursive: true });
            const input = path.join(directory, 'frozen.jpg'), video = path.join(directory, 'preview.mp4'), blend = path.join(directory, 'scene.blend');
            await fs.copyFile(f.image, input);
            await fs.writeFile(video, 'video fixture');
            await fs.writeFile(blend, 'blend fixture');
            const rules = await projectSkillInstructions({ projectRoot: () => f.projectRoot }, project), imageHash = promptHash(await fs.readFile(f.image)), videoHash = promptHash(await fs.readFile(video));
            // The previous renderer froze the .blend digest in the original report rather than in the task.
            const report = path.join(directory, 'report.json'), blendHash = promptHash(await fs.readFile(blend));
            await fs.writeFile(report, JSON.stringify({ videoHash, blendHash }));
            const record = { id: 'review-old', projectId: project.id, programId: program.id, segmentId: 's', revision: 1, status: 'review', sourceSignature: signature, notes: '', request: { context: { source, segments: [structuredClone(program.segments[0])] } }, rules, ruleHash: promptHash(rules), images: [{ id: 'hero', revisionId: 'revision', path: input, sourcePath: f.image, hash: imageHash, sourceHash: imageHash }], plan: { source }, rendered: { videoPath: video, blendPath: blend, videoHash, reportPath: report, duration: 6, fps: 24, frameStart: 1, frameEnd: 144, previewPaths: [input] }, prompt: '@图片1 人物走向雨中。@视频1 仅提供空间动作与摄影。', videoPath: video, blendPath: blend, previewPaths: [input] };
            store.put('frame-previs-task', 'review-old', record);
            const baselineScene = { version: '1.0', objects: [{ id: 'model-root' }] }, baselineDirectory = path.join(f.projectRoot, 'frame', 'previs', 'interrupted-old');
            await fs.mkdir(baselineDirectory, { recursive: true });
            await fs.writeFile(path.join(baselineDirectory, 'baseline-scene.json'), JSON.stringify(baselineScene));
            const checkpoint = { ...record, id: 'interrupted-old', revision: 2, status: grouped ? 'interrupted' : 'rendering', scene: { version: '1.0' }, rendered: undefined, prompt: undefined,
                revisionBaseline: { taskId: record.id, revision: record.revision, sceneHash: frameHash(baselineScene) } };
            store.put('frame-previs-task', checkpoint.id, checkpoint);
            store.put('frame-previs-task', 'stale-source', { ...record, id: 'stale-source', revision: 3, sourceSignature: 'outdated' });
            store.put('frame-previs-task', 'stale-image', { ...record, id: 'stale-image', revision: 4, images: [{ ...record.images[0], sourceHash: 'wrong' }] });
            const cut = 'cut-local', obs = { shotId: cut, frames: [9], action: 'visible', specialCamera: 'not_requested', observation: '可见手臂抬起' };
            const shotReview = { videoHash, shots: [obs] }, plate = path.join(directory, 'set-only.png');
            await fs.copyFile(input, plate);
            const evidence = { ...record, id: 'review-evidence', revision: 7, shotReview, blindReview: { videoHash, shots: [{ id: cut, frames: [9], observation: '抬起手臂' }] },
                scene: { shots: [{ id: cut }], objects: [{ id: 'model-root' }] }, cameraRevision: { baseTaskId: record.id, shotId: cut },
                rendered: { ...record.rendered, blendHash, setOnlyFrames: [{ shot: cut, frame: 9, filePath: plate, hash: imageHash }] } };
            store.put('frame-previs-task', evidence.id, evidence);
            store.put('frame-previs-task', 'stale-blend', { ...evidence, id: 'stale-blend', revision: 5, rendered: { ...evidence.rendered, blendHash: '0'.repeat(64) } });
            store.put('frame-previs-task', 'stale-observation', { ...evidence, id: 'stale-observation', revision: 6, shotReview: { ...shotReview, videoHash: '0'.repeat(64) } });
            store.put('frame-previs-task', 'stale-plate', { ...evidence, id: 'stale-plate', revision: 8, rendered: { ...evidence.rendered, setOnlyFrames: [{ ...evidence.rendered.setOnlyFrames[0], hash: '0'.repeat(64) }] } });
            store.put('frame-previs-task', 'no-blend-evidence', { ...record, id: 'no-blend-evidence', revision: 9, rendered: { ...record.rendered, reportPath: undefined } });
            // Frozen by the 0541a36 main renderer before the v2 story fields existed.
            const oldSignature = frameHash({ script: project.script, programScript: program.scriptText, input: program.inputSignature, previous: null,
                style: projectSkillBinding(project), shots: project.shots, notes: program.notes,
                segment: { id: 's', duration: 6, sourceShotIds: ['shot'], sourceUnitIds: undefined, prompt: '', plan: undefined },
                references: [['hero', 'revision', project.assets[0].description, project.assets[0].prompt, f.image, project.frame.assetReferences?.hero]] });
            store.put('frame-previs-task', 'legacy-main', { ...record, id: 'legacy-main', revision: 10, sourceSignature: oldSignature });
            store.put('frame-previs-task', 'legacy-stale', { ...record, id: 'legacy-stale', revision: 11, sourceSignature: oldSignature,
                request: { context: { source, segments: [{ ...program.segments[0], startState: '旧剧情' }] } } });
            store.put('frame-previs-task', 'missing-baseline', { ...checkpoint, id: 'missing-baseline', revision: 12, status: 'interrupted' });
            // Snapshot bindings must follow restored previs IDs even when retained as stale history.
            const snapshot = { ...structuredClone(project), id: 'snapshot', projectId: project.id, label: '白模恢复点', reason: 'fixture', timelineSignature: 'fixture', summary: { assets: project.assets.length, shots: project.shots.length, clips: project.timeline.length } };
            project.versionSnapshots = [snapshot];
            snapshot.frame = structuredClone(project.frame);
            snapshot.frame.programs[0].segments[0].prompt = record.prompt;
            snapshot.frame.programs[0].segments[0].textReview = { previsCameraTask: record.id, previsCameraShots: [{ id: cut, duration_sec: 6 }], previsVisualReview: shotReview };
            snapshot.frame.programs[0].segments[0].previs = { taskId: 'review-old', revision: 1, videoPath: video, blendPath: blend, videoHash, duration: 6, fps: 24, frameStart: 1, frameEnd: 144, originalPrompt: '', promptHash: promptHash(record.prompt), sourceSignature: signature, purpose: 'motion-camera' };
            Object.assign(snapshot.frame.programs[0].segments[0], { routeSnapshots: { previs: { prompt: record.prompt, previs: structuredClone(snapshot.frame.programs[0].segments[0].previs) } } });
            store.put('project', project.id, project);
            store.close();
            if (grouped)
                await f.service.dispatch({ action: 'episodes.create', payload: { projectId: project.id } });
            const backup = await f.service.dispatch({ action: 'storage.backup', payload: { projectId: project.id } }) as ProjectBackupInfo;
            const target = path.join(f.directory, 'previs-checkpoint-restored');
            fresh = await f.create(target);
            const restored = await fresh.dispatch({ action: 'storage.restore', payload: { projectId: project.id, backupId: backup.id } }) as ProductionProject;
            const recovered = new Store(path.join(target, 'production'));
            let reviewId = '';
            try {
                const records = recovered.list<any>('frame-previs-task'), review = records.find(row => row.revision === 1), interrupted = records.find(row => row.revision === 2), restoredEvidence = records.find(row => row.revision === 7), legacy = records.find(row => row.revision === 10), stale = records.filter(row => row.revision > 2 && row.revision !== 7 && row.revision !== 10);
                reviewId = review.id;
                assert.equal(restored.versionSnapshots![0].frame!.programs[0].segments[0].previs!.taskId, review.id);
                const version = restored.versionSnapshots![0], snapshotProject = { ...restored, ...version, id: restored.id }, snapshotProgram = version.frame!.programs[0];
                assert.equal(snapshotProgram.segments[0].textReview?.previsCameraTask, review.id);
                assert.deepEqual(snapshotProgram.segments[0].textReview?.previsVisualReview, shotReview);
                assert.deepEqual(snapshotProgram.segments[0].textReview?.previsCameraShots, [{ id: cut, duration_sec: 6 }]);
                assert.deepEqual((snapshotProgram.segments[0] as any).routeSnapshots.previs.previs, snapshotProgram.segments[0].previs);
                assert(framePrevisBindingCurrent(snapshotProject, snapshotProgram, snapshotProgram.segments[0]));
                const nextProgram = restored.frame!.programs[0], nextSignature = framePrevisSourceSignature(restored, nextProgram, nextProgram.segments[0]);
                for (const record of [review, interrupted, legacy]) {
                    assert.equal(record.sourceSignature, nextSignature);
                    assert.equal(record.request.context.source.project_id, restored.id);
                    assert.equal(record.request.context.source.episode_id, restored.id);
                    assert.equal(record.request.context.source.input_signature, nextProgram.inputSignature);
                    assert.equal(record.request.context.source.style_binding_hash, promptHash(projectSkillBinding(restored)));
                    assert.deepEqual(record.plan.source, record.request.context.source);
                    assert(path.isAbsolute(record.images[0].path));
                    assert(record.images[0].path.startsWith(target));
                    await fs.access(record.images[0].path);
                    await fs.access(record.images[0].sourcePath);
                }
                assert.equal(restoredEvidence.sourceSignature, nextSignature);
                assert.equal(restoredEvidence.cameraRevision.baseTaskId, review.id);
                assert.equal(restoredEvidence.cameraRevision.shotId, cut);
                assert.deepEqual(restoredEvidence.scene, evidence.scene);
                assert.deepEqual(restoredEvidence.shotReview, shotReview);
                assert.deepEqual(restoredEvidence.blindReview, evidence.blindReview);
                const restoredPlate = restoredEvidence.rendered.setOnlyFrames[0];
                assert.equal(restoredPlate.shot, cut);
                assert.equal(await fs.readFile(restoredPlate.filePath).then(promptHash), restoredPlate.hash);
                assert.equal(review.shotReview, undefined);
                assert.equal(review.blindReview, undefined);
                assert.equal(review.rendered.blendHash, undefined);
                assert.equal(legacy.rendered.blendHash, undefined);
                assert.equal(legacy.shotReview, undefined);
                assert.equal(interrupted.revisionBaseline.taskId, review.id);
                assert(interrupted.revisionBaseline.filePath.startsWith(target + path.sep));
                assert.deepEqual(JSON.parse(await fs.readFile(interrupted.revisionBaseline.filePath, 'utf8')), baselineScene);
                assert.equal(review.status, 'review');
                assert.equal(interrupted.status, 'interrupted');
                assert.notEqual(interrupted.id, 'interrupted-old');
                for (const record of stale) {
                    assert.notEqual(record.sourceSignature, nextSignature);
                    assert.match(record.error, /保留为历史/);
                    assert(record.warnings.some((line: string) => line.includes('制作新版')));
                }
            }
            finally {
                recovered.close();
            }
            const state = await fresh.dispatch({ action: 'frame.state', payload: { projectId: restored.id } }) as import('../src/shared/frame-types').FrameState;
            assert.equal(state.previsTasks!.find(row => row.id === reviewId)!.current, true);
            const adopted = await fresh.dispatch({ action: 'frame.previs.adopt', payload: { projectId: restored.id, id: reviewId } }) as import('../src/shared/frame-types').FrameState;
            assert.equal(adopted.program!.segments[0].previs!.taskId, reviewId);
        }
        finally {
            fresh?.close();
            await f.cleanup();
        }
    });
