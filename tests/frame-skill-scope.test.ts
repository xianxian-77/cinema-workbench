import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { Store } from '../src/main/core/store';
import { createEpisodeRepository } from '../src/main/production/episodes';
import { handleFrameContentAction } from '../src/main/production/frame/content';
import { prepareFrameAtmosphere } from '../src/main/production/frame/atmosphere';
import { startFrameProgram, framePromptTask } from '../src/main/production/frame/prompts';
import { projectSkillBinding } from '../src/main/production/skill-context';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
async function fixture(t: {
    after: (fn: () => Promise<void>) => void;
}) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'creative-skill-scope-'))), store = new Store(path.join(root, 'db'));
    let tick = 0;
    const repository = createEpisodeRepository({ store, root, normalize: value => value, timestamp: () => String(++tick), emit() { } });
    const calls: Array<{
        directory: string;
        prompt: string;
    }> = [];
    let response = async (_prompt: string): Promise<string> => { throw Error('fixture model stop'); };
    const runtime = { store, root, uid: randomUUID, timestamp: () => String(++tick), busyProjects: new Set<string>(), active: new Map(), isClosed: () => false, closeStoreWhenIdle() { },
        withSubmissionLock: async (_key: string, work: () => Promise<unknown>) => work(), settings: { video: { model: 'seedance2.5', resolution: '480p' } },
        getProject: repository.get, saveProject: repository.save, projectRoot: (id: string) => path.join(root, id),
        assetOf: (project: ProductionProject, id: unknown) => { const asset = project.assets.find(item => item.id === id); assert(asset); return asset; },
        resolveAsset: async (_id: string, filename: string) => ({ root, filename: await fs.realpath(filename) }),
        options: { resourcesDir: path.resolve('resources'), emit() { }, core: { runProduction: async () => { throw Error('legacy model must not run'); },
                runFrame: async (directory: string, prompt: string) => { calls.push({ directory, prompt }); return { text: await response(prompt) }; } } },
    } as unknown as ProductionRuntime;
    for (const id of ['project-a', 'project-b']) {
        await fs.mkdir(path.join(root, id, 'style', 'references'), { recursive: true });
        await fs.writeFile(path.join(root, id, 'style', 'SKILL.md'), `${id}-完整主规则\n${'x'.repeat(45000)}\n${id}-主规则尾部`);
        await fs.writeFile(path.join(root, id, 'style', 'references', 'unlinked.md'), `${id}-未链接表演规则`);
        const image = path.join(root, id, 'identity.png');
        await sharp({ create: { width: 8, height: 8, channels: 3, background: '#abc' } }).png().toFile(image);
        const project: ProductionProject = { id, title: id, brief: `${id}的创意`, styleGoal: '自然光', script: `${id}的女孩缓缓走进清晨的教室，打开窗户，让阳光照进室内。`,
            scriptRevisions: [], assets: [{ id: 'character', kind: 'character', name: '女孩', description: '角色形象', prompt: '既有提示词', adoptedRevisionId: 'image', revisions: [{ id: 'image', number: 1, imagePath: image, prompt: '旧提示词', changeRequest: '', createdAt: '' }] }],
            shots: [], timeline: [], references: [], musicVolume: 1, createdAt: '', updatedAt: '', aspectRatio: '16:9', skillId: 'style', skillVersion: '1', skillSnapshotPath: 'style', skillHash: 'same-hash', frame: { version: 1, programs: [] } };
        project.shots = [{ id: 'shot', order: 1, title: '开窗', scriptSegment: project.script, duration: 10, prompt: '开窗', assetIds: ['character'], stale: false }];
        store.put('project', id, project);
    }
    const parent = runtime.getProject('project-a'), child = { ...structuredClone(parent), id: 'episode-a2', parentProjectId: parent.id, episodeNumber: 2, script: '第二集的女孩穿过昏暗的走廊，打开窗户，望向寂静的庭院。' };
    child.shots = [{ ...child.shots[0], scriptSegment: child.script }];
    store.put('project', child.id, child);
    // A same-named local folder in the episode is not the shared project's Skill.
    await fs.mkdir(path.join(root, child.id, 'style'), { recursive: true });
    await fs.writeFile(path.join(root, child.id, 'style', 'SKILL.md'), '错误的分集本地规则');
    t.after(async () => { store.close(); await fs.rm(root, { recursive: true, force: true }); });
    return { runtime, root, calls, respond: (fn: typeof response) => { response = fn; } };
}
const actions = ['frame.script.breakdown', 'frame.asset.plan', 'frame.atmosphere.prepare'] as const;
async function create(f: Awaited<ReturnType<typeof fixture>>, action: typeof actions[number], projectId: string) {
    const input = { projectId, prompt: '保留故事，强化光影和细微表演', assetId: 'character', count: 1, targetDurationSec: 90 };
    return action === 'frame.atmosphere.prepare' ? prepareFrameAtmosphere(f.runtime, input) : handleFrameContentAction(action, input, f.runtime);
}
test('every text creation entry reads complete rules from its project owner and its own episode script', async (t) => {
    const f = await fixture(t);
    const worldModelGuidance = await fs.readFile('resources/production/WORLD_MODEL.md', 'utf8');
    for (const projectId of ['project-a', 'episode-a2', 'project-b'])
        for (const action of actions) {
            await assert.rejects(create(f, action, projectId), /fixture model stop/);
            const call = f.calls.at(-1)!, owner = projectId === 'episode-a2' ? 'project-a' : projectId;
            assert.equal(call.directory, f.runtime.projectRoot(projectId));
            assert(call.prompt.includes(worldModelGuidance), 'the shared design method must reach screenplay, breakdown, asset and atmosphere requests');
            assert(call.prompt.includes(`${owner}-完整主规则`));
            assert(call.prompt.includes(`${owner}-主规则尾部`));
            assert(call.prompt.includes(`${owner}-未链接表演规则`));
            assert(!call.prompt.includes(owner === 'project-a' ? 'project-b-完整主规则' : 'project-a-完整主规则'));
            assert(!call.prompt.includes('错误的分集本地规则'));
            if (action === 'frame.asset.plan') {
                const request = JSON.parse(call.prompt.split('## 本次资产请求数据\n')[1].split('\n\n## 本次资产宿主约定')[0]);
                assert.equal(request.source_script, undefined);
                assert.equal(request.source.excerpts[0].source_text, f.runtime.getProject(projectId).script);
            }
            else
                assert(call.prompt.includes(f.runtime.getProject(projectId).script));
        }
});
test('video outline uses the active episode script and its shared owner Skill without another project or episode-local rules', async (t) => {
    const f = await fixture(t);
    for (const projectId of ['project-a', 'episode-a2', 'project-b']) {
        const task = await startFrameProgram(f.runtime, { projectId });
        for (let attempt = 0; attempt < 100 && framePromptTask(f.runtime, task.id)?.status === 'running'; attempt++)
            await new Promise(resolve => setTimeout(resolve, 5));
        const saved = framePromptTask(f.runtime, task.id)!;
        assert.equal(saved.status, 'failed');
        assert.match(saved.error!, /fixture model stop/);
        const call = f.calls.at(-1)!, owner = projectId === 'episode-a2' ? 'project-a' : projectId;
        assert(call.directory.startsWith(f.runtime.projectRoot(projectId) + path.sep));
        assert.match(call.prompt, /把镜头描述与内容描述分开/);
        assert.doesNotMatch(call.prompt, /^# 项目世界模型$/m);
        assert(call.prompt.includes(`${owner}-主规则尾部`));
        assert(call.prompt.includes(`${owner}-未链接表演规则`));
        assert(!call.prompt.includes(owner === 'project-a' ? 'project-b-完整主规则' : 'project-a-完整主规则'));
        assert(!call.prompt.includes('错误的分集本地规则'));
        assert(call.prompt.includes(f.runtime.getProject(projectId).script));
    }
});
test('switching or unbinding shared Skill changes every subsequent text entry without borrowing an old episode snapshot', async (t) => {
    const f = await fixture(t), owner = f.runtime.getProject('project-a');
    const before = projectSkillBinding(f.runtime.getProject('episode-a2'));
    await fs.mkdir(path.join(f.root, owner.id, 'replacement'));
    await fs.writeFile(path.join(f.root, owner.id, 'replacement', 'SKILL.md'), '新绑定规则：暖色逆光与轻松表演。');
    owner.skillSnapshotPath = 'replacement';
    owner.skillVersion = '2';
    f.runtime.saveProject(owner);
    assert.notEqual(projectSkillBinding(f.runtime.getProject('episode-a2')), before);
    for (const action of actions) {
        await assert.rejects(create(f, action, 'episode-a2'), /fixture model stop/);
        assert.match(f.calls.at(-1)!.prompt, /新绑定规则/);
        assert.doesNotMatch(f.calls.at(-1)!.prompt, /project-a-完整主规则|错误的分集本地规则/);
    }
    const unbound = f.runtime.getProject(owner.id);
    delete unbound.skillSnapshotPath;
    delete unbound.skillId;
    delete unbound.skillVersion;
    // A legacy record may retain its hash. Unbinding must still be observed.
    f.runtime.saveProject(unbound);
    for (const action of actions) {
        await assert.rejects(create(f, action, 'episode-a2'), /fixture model stop/);
        assert.doesNotMatch(f.calls.at(-1)!.prompt, /新绑定规则|project-a-完整主规则|错误的分集本地规则/);
    }
});
test('text work keeps raw responses without publishing unusable results after a style switch', async (t) => {
    for (const action of actions)
        for (const unbind of [false, true]) {
            const f = await fixture(t), original = f.runtime.getProject('project-a');
            const output = action === 'frame.asset.plan' ? await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json', 'utf8') : action === 'frame.atmosphere.prepare' ? '未来准备保存的六格氛围联系表。' : action === 'frame.script.breakdown' ? '{}' : '女孩推开教室的窗户，晨光洒在她的脸上。她静静站着，随后合上手中的笔记本。';
            f.respond(async () => {
                const changed = f.runtime.getProject('project-a');
                if (unbind)
                    delete changed.skillSnapshotPath;
                else
                    changed.skillVersion = '2';
                f.runtime.saveProject(changed);
                return output;
            });
            await assert.rejects(create(f, action, 'project-a'), action==='frame.script.breakdown'?/拆解返回格式无法保存/:/期间/);
            assert.equal(f.calls.length, 1);
            assert.equal(f.runtime.busyProjects.size, 0);
            const saved = f.runtime.getProject('project-a');
            assert.equal(saved.script, original.script);
            assert.deepEqual(saved.assets, original.assets);
            assert(!saved.frame!.breakdownCandidates?.length);
            assert.equal(f.runtime.store.list('frame-content-candidate').length, 1);
        }
});
test('asset and atmosphere planners recheck Skill after asynchronous reference preparation before calling a model', async (t) => {
    for (const action of ['frame.asset.plan', 'frame.atmosphere.prepare'] as const) {
        const f = await fixture(t), project = f.runtime.getProject('project-a');
        if (action === 'frame.asset.plan') {
            project.assets.push({ ...structuredClone(project.assets[0]), id: 'second-reference' });
            project.frame!.assetReferences = { character: { assetIds: ['second-reference'], notes: '' } };
            f.runtime.saveProject(project);
        }
        const resolve = f.runtime.resolveAsset;
        f.runtime.resolveAsset = async (...args) => { const source = await resolve(...args); const owner = f.runtime.getProject('project-a'); owner.skillVersion = 'new-version'; f.runtime.saveProject(owner); return source; };
        await assert.rejects(create(f, action, 'project-a'), /期间/);
        assert.equal(f.calls.length, 0);
        assert.equal(f.runtime.busyProjects.size, 0);
        assert.equal(f.runtime.store.list('frame-content-candidate').length, 0);
    }
});
