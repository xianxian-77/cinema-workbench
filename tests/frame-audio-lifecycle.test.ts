import { frameProgramInputSignature } from '../src/main/production/frame/state';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../src/main/core/store';
import { createEpisodeRepository } from '../src/main/production/episodes';
import { enrichFrameProgramAudio } from '../src/main/production/frame/previs';
import { getFrameProgram, newFrameState } from '../src/main/production/frame/state';
import { frameProgramDependencySignature } from '../src/main/production/frame/dependencies';
import { freezeFrameProgramReferences } from '../src/main/production/frame/reference-bindings';
import type { ProductionProject } from '../src/shared/production-types';
import type { ProductionRuntime } from '../src/main/production/contracts';
import { renderFrameVideoPromptDocument, type FrameVideoPromptDocument } from '../src/shared/frame-video-prompt-document';
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(accept => { resolve = accept; });
    return { promise, resolve };
}
async function fixture(t: TestContext) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'frame-audio-life-'))), store = new Store(path.join(root, 'db'));
    const projectRoot = path.join(root, 'p');
    await fs.mkdir(projectRoot);
    const image = path.join(projectRoot, 'image.png');
    await fs.writeFile(image, 'local reference fixture');
    const project: ProductionProject = { id: 'p', title: 'Original title', brief: '', script: '女孩走向门口，停下。', styleGoal: '自然光', aspectRatio: '16:9', scriptRevisions: [], references: [], timeline: [], musicVolume: 1, createdAt: '', updatedAt: '',
        assets: [{ id: 'a', kind: 'character', name: '女孩', description: '女孩', prompt: '女孩', adoptedRevisionId: 'r', revisions: [{ id: 'r', number: 1, imagePath: image, prompt: '女孩', changeRequest: '', createdAt: '' }] }],
        shots: [{ id: 'shot', order: 0, title: '门口', duration: 12, scriptSegment: '女孩走向门口，停下。', assetIds: ['a'], prompt: '女孩走向门口，停下。', stale: false }], frame: newFrameState() };
    project.frame!.productionRoute = 'direct';
    project.frame!.programs = [{ id: 'program', revision: 1, route: 'direct', inputSignature: frameProgramInputSignature(project), scriptText: project.script, notes: '保留停顿', createdAt: '', segments: [1, 0].map(order => ({ id: 'segment-' + order, title: '第' + order + '段', order, duration: 6, prompt: '画面：第' + order + '段女孩推门。\n音效：旧声音\n结束：停稳。', route: 'direct', referenceAssetIds: ['a'], sourceShotIds: ['shot'] })) }];
    project.frame!.selectedProgramId = 'program';
    store.put('project', 'p', project);
    const repository = createEpisodeRepository({ store, root, normalize: value => value, timestamp: () => new Date().toISOString(), emit() { } });
    const started = deferred<void>(), response = deferred<{
        text: string;
    }>();
    const controls = { closed: false, modelCalls: 0, closedChecks: 0, signal: undefined as AbortSignal | undefined };
    const runtime = { store, root, active: new Map(), busyProjects: new Set(), options: { resourcesDir: path.resolve('resources'), emit() { }, core: { runFrame: async (_directory: string, _prompt: string, _schema: unknown, options: {
                    signal?: AbortSignal;
                }) => {
                    controls.modelCalls++;
                    controls.signal = options.signal;
                    started.resolve();
                    return response.promise;
                } } }, getProject: repository.get, saveProject: repository.save, projectRoot: () => projectRoot, resolveAsset: async (_projectId: string, filename: string) => ({ filename: await fs.realpath(filename), root: projectRoot }), uid: randomUUID, timestamp: () => new Date().toISOString(), isClosed: () => controls.closed, closeStoreWhenIdle() { controls.closedChecks++; },
        withSubmissionLock: async (_key: string, work: () => Promise<unknown>) => work(),
    } as unknown as ProductionRuntime;
    t.after(async () => { store.close(); await fs.rm(root, { recursive: true, force: true }); });
    const reply = () => response.resolve({ text: JSON.stringify({ tracks: [0, 1].map(order => ({ index: order + 1, sound_effects: '第' + order + '段脚步声', music: '无' })) }) });
    const edit = (change: (value: ProductionProject) => void) => { const value = repository.get('p'); change(value); return repository.save(value); };
    const bindRules = async () => {
        await fs.mkdir(path.join(projectRoot, 'style'));
        await fs.writeFile(path.join(projectRoot, 'style/SKILL.md'), '# Rules\nKeep the pause.');
        edit(value => { value.skillSnapshotPath = 'style'; value.skillHash = 'style-one'; });
        edit(value => { getFrameProgram(value)!.inputSignature = frameProgramInputSignature(value); });
    };
    return { runtime, store, root, projectRoot, image, controls, started, reply, edit, bindRules, project: () => repository.get('p'), begin: (programId = 'program') => enrichFrameProgramAudio(runtime, { projectId: 'p', programId }) };
}
test('audio completion keeps the saved program source when the current manuscript is edited', async (t) => {
    const f = await fixture(t), pending = f.begin();
    await f.started.promise;
    f.edit(value => { value.script = '用户刚保存的新正文。'; });
    f.reply();
    await pending;
    assert.equal(f.project().script, '用户刚保存的新正文。');
    assert.equal(f.project().frame!.programs.length, 1);
    assert.notEqual(f.project().frame!.programs[0].scriptText,f.project().script);
    const directories = await fs.readdir(path.join(f.projectRoot, 'frame/audio'));
    assert.match(await fs.readFile(path.join(f.projectRoot, 'frame/audio', directories[0], 'response.json'), 'utf8'), /tracks/);
    assert.equal(f.runtime.active.size, 0);
    assert.equal(f.runtime.busyProjects.size, 0);
    assert.equal(f.controls.closedChecks, 1);
});
test('audio completion keeps concurrent title and history updates, maps chronological indexes and leaves visual lines unchanged', async (t) => {
    const f = await fixture(t), before = getFrameProgram(f.project())!, pending = f.begin();
    await f.started.promise;
    assert.equal(f.runtime.active.size, 1);
    assert(f.runtime.busyProjects.has('p'));
    assert(f.controls.signal);
    f.edit(value => { value.title = 'New title'; value.frame!.programs.push({ ...structuredClone(before), id: 'other-history' }); });
    f.reply();
    await pending;
    const project = f.project(), after = getFrameProgram(project)!;
    assert.equal(project.frame!.selectedProgramId, before.id);
    assert.equal(project.title, 'New title');
    assert.equal(project.frame!.programs.length, 2);
    assert.equal(after.revision, 3);
    assert.equal(after.versionNumber,before.versionNumber??before.revision);
    assert.deepEqual(project.frame!.programs.find(item => item.id === 'other-history'), {...before,id:'other-history'});
    const visual = (prompt: string) => prompt.split('\n').filter(line => !/^音效：|^配乐：/.test(line));
    for (const segment of after.segments) {
        assert.match(segment.prompt, new RegExp('音效：第' + segment.order + '段脚步声'));
        assert.deepEqual(visual(segment.prompt), visual(before.segments.find(item => item.id === segment.id)!.prompt));
    }
    assert.equal(f.runtime.active.size, 0);
    assert.equal(f.runtime.busyProjects.size, 0);
    assert.equal(f.controls.closedChecks, 1);
});
test('structured audio stays outside the shots and preserves audio-like dialogue lines', async t=>{
    const f=await fixture(t);
    const header='分场一｜门口\n分场描述：女孩推开门。\n@图片1 固定女孩外形。\n';
    const shots='镜头1｜中景｜3秒｜女孩推门。原对白：女孩：「照着纸条念。\n音效：这是纸条上的一行字。\n念完了。」\n镜头2｜近景｜3秒｜她停下。';
    f.edit(project=>{getFrameProgram(project)!.segments.find(segment=>segment.order===0)!.prompt=header+'全段音效：旧录音\n\n'+shots;});
    const pending=f.begin();await f.started.promise;f.reply();await pending;
    const prompt=getFrameProgram(f.project())!.segments.find(segment=>segment.order===0)!.prompt;
    assert.equal(prompt,header+'全段音效：第0段脚步声\n全段配乐：无\n\n'+shots);
});
test('audio updates matching document notes and clears only a stale document', async t=>{
    const f=await fixture(t);
    const document:FrameVideoPromptDocument={version:1,sceneTitle:'门口',styleConcept:'实景自然光',overview:'女孩推开门。',references:['@图片1 固定女孩外形。'],
        notes:['保留停顿。','全段音效：旧录音；旧回声'],shots:[{number:1,camera:'中景',duration:6,action:'女孩推门后停稳。音效：旧脚步声；旧门响；配乐：旧弦乐；旧尾奏；女孩：「配乐：这是原话。」；画面文字：营业中。\n音效：旧雨声'}]};
    const text=renderFrameVideoPromptDocument(document);
    f.edit(project=>{
        for(const segment of getFrameProgram(project)!.segments){
            segment.promptDocument=structuredClone(document);
            segment.prompt=segment.order===0?text:text.replace('推门后停稳','推门后回望');
        }
    });
    const pending=f.begin();await f.started.promise;f.reply();await pending;
    const [synced,stale]=getFrameProgram(f.project())!.segments.slice().sort((left,right)=>left.order-right.order);
    assert.deepEqual(synced.promptDocument,{...document,notes:['保留停顿。','全段音效：第0段脚步声','全段配乐：无'],
        shots:[{...document.shots[0],action:'女孩推门后停稳。女孩：「配乐：这是原话。」；画面文字：营业中。'}]});
    assert.equal(synced.prompt,renderFrameVideoPromptDocument(synced.promptDocument!));
    assert.equal(stale.promptDocument,undefined);
    assert.match(stale.prompt,/推门后回望/u);
    assert.match(stale.prompt,/全段音效：第1段脚步声/u);
    assert.doesNotMatch(stale.prompt,/旧脚步声|旧弦乐|旧门响|旧尾奏|旧雨声|旧回声/u);
});
test('audio completion rejects a stale requested program before calling the model', async (t) => {
    const f = await fixture(t), pending = f.begin('another-program');
    f.reply();
    await assert.rejects(pending, /方案版本/);
    assert.equal(f.controls.modelCalls, 0);
    assert.equal(f.runtime.active.size, 0);
});
test('audio candidate retains pinned image versions after a new asset adoption without requiring all asset approvals', async (t) => {
    const f = await fixture(t), project = f.project(), program = getFrameProgram(project)!;
    await freezeFrameProgramReferences(f.runtime, project, program);
    program.dependencySignature = frameProgramDependencySignature(project, program);
    f.runtime.saveProject(project);
    const pending = f.begin();
    await f.started.promise;
    f.edit(value => { value.assets[0].revisions.push({ id: 'new-image', number: 2, imagePath: 'new.png', prompt: 'new', changeRequest: '', createdAt: '' }); value.assets[0].adoptedRevisionId = 'new-image'; });
    f.reply();
    await pending;
    const result = f.project();
    assert.equal(result.frame!.selectedProgramId, 'program');
    assert.equal(result.frame!.programs.at(-1)!.segments[0].referenceBindings![0].revisionId, 'r');
});
for (const mutation of ['selection', 'archive', 'cancel', 'shutdown', 'asset-file', 'rules'] as const)
    test('audio completion preserves state after ' + mutation, async (t) => {
        const f = await fixture(t);
        if (mutation === 'rules')
            await f.bindRules();
        const pending = f.begin();
        await f.started.promise;
        if (mutation === 'selection')
            f.edit(value => { value.frame!.programs.push({ ...structuredClone(getFrameProgram(value)!), id: 'new-selection' }); value.frame!.selectedProgramId = 'new-selection'; });
        if (mutation === 'archive') {
            const archived = f.project();
            archived.archivedAt = '2026-11-01';
            f.store.put('project', archived.id, archived);
        }
        if (mutation === 'asset-file')
            await fs.writeFile(f.image, 'changed reference');
        if (mutation === 'rules')
            await fs.writeFile(path.join(f.projectRoot, 'style/SKILL.md'), '# Rules\nChanged rules and pause.');
        if (mutation === 'shutdown')
            f.controls.closed = true;
        if (mutation === 'cancel' || mutation === 'shutdown')
            for (const controller of f.runtime.active.values())
                controller.abort(new Error('stopped'));
        f.reply();
        await assert.rejects(pending, /变化|归档|关闭|stopped/);
        assert.equal(f.project().frame!.programs.length, mutation === 'selection' ? 2 : 1);
        if (mutation === 'selection')
            assert.equal(f.project().frame!.selectedProgramId, 'new-selection');
        if (mutation === 'archive')
            assert(f.project().archivedAt);
        assert.equal(f.runtime.active.size, 0);
        assert.equal(f.runtime.busyProjects.size, 0);
        assert.equal(f.controls.closedChecks, 1);
    });
for (const boundary of ['initial-rules-read', 'response-write', 'final-rules-path', 'final-reference-read'] as const)
    test('audio completion rechecks the project after ' + boundary, async (t) => {
        const f = await fixture(t);
        await f.bindRules();
        let changed = false;
        const change = () => { if (changed)
            return; changed = true; f.edit(value => { getFrameProgram(value)!.segments[0].prompt = '异步核验期间保存的新提示词。'; }); };
        const originalRead = fs.readFile, originalWrite = fs.writeFile, originalRealpath = fs.realpath;
        if (boundary === 'initial-rules-read' || boundary === 'final-reference-read')
            t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
                const value = await originalRead(...args);
                if (boundary === 'initial-rules-read' && String(args[0]).endsWith('/style/SKILL.md') && !f.controls.modelCalls)
                    change();
                if (boundary === 'final-reference-read' && String(args[0]) === f.image && f.controls.modelCalls)
                    change();
                return value;
            });
        if (boundary === 'response-write')
            t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof fs.writeFile>) => {
                const value = await originalWrite(...args);
                if (String(args[0]).endsWith('/response.json'))
                    change();
                return value;
            });
        if (boundary === 'final-rules-path')
            t.mock.method(fs, 'realpath', async (...args: Parameters<typeof fs.realpath>) => {
                const value = await originalRealpath(...args);
                if (String(args[0]).endsWith('/style') && f.controls.modelCalls)
                    change();
                return value;
            });
        const pending = f.begin();
        f.reply();
        await assert.rejects(pending, /变化|重新/);
        assert(changed);
        assert.equal(getFrameProgram(f.project())!.segments[0].prompt, '异步核验期间保存的新提示词。');
        assert.equal(f.project().frame!.programs.length, 1);
        if (boundary === 'initial-rules-read')
            assert.equal(f.controls.modelCalls, 0);
        assert.equal(f.runtime.active.size, 0);
        assert.equal(f.runtime.busyProjects.size, 0);
        assert.equal(f.controls.closedChecks, 1);
    });
test('audio completion rejects rule bytes changed during the final reference read', async (t) => {
    const f = await fixture(t);
    await f.bindRules();
    const originalRead = fs.readFile;
    let changed = false;
    t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
        const value = await originalRead(...args);
        if (String(args[0]) === f.image && f.controls.modelCalls && !changed) {
            changed = true;
            await fs.writeFile(path.join(f.projectRoot, 'style/SKILL.md'), '# Changed during final image read');
        }
        return value;
    });
    const pending = f.begin();
    f.reply();
    await assert.rejects(pending, /规则.*变化|变化.*规则/);
    assert(changed);
    assert.equal(f.project().frame!.programs.length, 1);
    assert.equal(f.runtime.active.size, 0);
    assert.equal(f.runtime.busyProjects.size, 0);
});
for (const boundary of ['reference-read', 'rules-read'] as const)
    test('audio completion rejects same-size same-mtime image replacement during final ' + boundary, async (t) => {
        const f = await fixture(t);
        await f.bindRules();
        const fixedTime = new Date('2020-01-01T00:00:00Z');
        await fs.utimes(f.image, fixedTime, fixedTime);
        const initial = await fs.stat(f.image, { bigint: true }), originalRead = fs.readFile, originalRealpath = fs.realpath;
        let changed = false;
        const change = async () => {
            if (changed)
                return;
            changed = true;
            await fs.writeFile(f.image, Buffer.alloc(Number(initial.size), 120));
            await fs.utimes(f.image, fixedTime, fixedTime);
            const after = await fs.stat(f.image, { bigint: true });
            assert.equal(after.size, initial.size);
            assert.equal(after.mtimeNs, initial.mtimeNs);
        };
        if (boundary === 'reference-read')
            t.mock.method(fs, 'readFile', async (...args: Parameters<typeof fs.readFile>) => {
                const value = await originalRead(...args);
                if (String(args[0]) === f.image && f.controls.modelCalls)
                    await change();
                return value;
            });
        if (boundary === 'rules-read')
            t.mock.method(fs, 'realpath', async (...args: Parameters<typeof fs.realpath>) => {
                const value = await originalRealpath(...args);
                if (String(args[0]).endsWith('/style') && f.controls.modelCalls)
                    await change();
                return value;
            });
        const pending = f.begin();
        f.reply();
        await assert.rejects(pending, /图片内容.*变化/);
        assert(changed);
        assert.equal(f.project().frame!.programs.length, 1);
        assert.equal(f.runtime.active.size, 0);
        assert.equal(f.runtime.busyProjects.size, 0);
    });
