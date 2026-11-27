import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/main/core/store';
import { createEpisodeRepository } from '../src/main/production/episodes';
import { snapshotHash } from '../src/main/production/evidence';
import { handleTrainingAction } from '../src/main/production/handlers/training';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import type { SkillRecord } from '../src/shared/types';
import { SkillLifecycle } from '../src/main/core/skill-lifecycle';
import { captureSkillContent } from '../src/main/core/skill-approval';
const stamp = '2026-10-31T00:00:00.000Z';
const project = (id: string): ProductionProject => ({ id, title: 'Series', brief: '', styleGoal: '', script: `${id} original script`, assets: [], shots: [], references: [], timeline: [], musicVolume: 1, scriptRevisions: [], createdAt: stamp, updatedAt: stamp });
const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
};
async function fixture(episode = false, named = false) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-skill-name-'));
    const root = path.join(directory, 'projects');
    const source = path.join(directory, 'source');
    const frozen = path.join(root, 'owner', 'skills', 'frozen');
    for (const target of [source, frozen]) {
        await fs.mkdir(target, { recursive: true });
        await fs.writeFile(path.join(target, 'SKILL.md'), '# Original movie style\nPreserve the warm light.');
    }
    const skill: SkillRecord = { id: 'style', title: 'Original movie style', slug: 'style', version: '1.0.0', template: 'film', description: '', root: source, quality: { human: 'approved', structure: 'passed', behavior: 'passed', coverage: 'declared' }, createdAt: stamp, updatedAt: stamp };
    const store = new Store(directory);
    skill.review = { version: skill.version, at: stamp, behavior: 'passed', acceptedBehaviorFailures: false, contentHash: (await captureSkillContent(skill)).hash };
    const lifecycle = new SkillLifecycle(store, () => { }, () => false);
    lifecycle.save(skill);
    const owner: ProductionProject = { ...project('owner'), skillId: skill.id, skillVersion: skill.version, skillHash: await snapshotHash(source), skillSnapshotPath: 'skills/frozen', ...(named ? { skillName: skill.title } : {}) };
    store.put('project', owner.id, owner);
    if (episode)
        store.put('project', 'episode-2', { ...project('episode-2'), parentProjectId: owner.id, episodeNumber: 2 });
    let tick = 0;
    const repository = createEpisodeRepository({ store, root, normalize: value => value, timestamp: () => `${stamp}-${++tick}`, emit() { } });
    const requested = deferred();
    const release = deferred();
    const runtime = { root, store, getProject: repository.get, saveProject: repository.save, options: { core: { captureSkillIdentity: lifecycle.captureIdentity.bind(lifecycle), assertSkillIdentity: lifecycle.assertIdentity.bind(lifecycle), call: async (action: string) => {
                    assert.equal(action, 'skills.get');
                    requested.resolve();
                    await release.promise;
                    return { skill };
                } } } } as unknown as ProductionRuntime;
    const id = episode ? 'episode-2' : owner.id;
    return { store, repository, skill, id, requested: requested.promise, release: release.resolve, bind: () => handleTrainingAction('skills.bind', { projectId: id, skillId: skill.id }, runtime) as Promise<ProductionProject>, close: async () => { release.resolve(); store.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
for (const episode of [false, true])
    test(`同 Skill 补名保留核验期间保存的${episode ? '分集' : '主项目'}剧本`, async (t) => {
        const f = await fixture(episode);
        t.after(f.close);
        const binding = f.bind();
        await f.requested;
        const edited = f.repository.get(f.id);
        edited.script = 'User edited this script during Skill verification';
        edited.scriptRevisions.push({ id: 'new-script', text: edited.script, createdAt: stamp });
        f.repository.save(edited);
        f.release();
        const result = await binding;
        assert.equal(result.script, edited.script);
        assert.deepEqual(result.scriptRevisions, edited.scriptRevisions);
        assert.equal(result.skillName, f.skill.title);
        assert.equal(f.repository.get(f.id).script, edited.script);
        assert.equal(f.repository.get('owner').skillName, f.skill.title);
        assert.equal(result.skillSnapshotPath, 'skills/frozen');
        if (episode)
            assert.equal(f.repository.get('owner').script, 'owner original script');
    });
for (const change of ['switch', 'unbind'] as const)
    test(`同 Skill 补名不覆盖核验期间${change === 'switch' ? '切换到的新绑定' : '解除的绑定'}`, async (t) => {
        const f = await fixture(true);
        t.after(f.close);
        const binding = f.bind();
        await f.requested;
        const changed = f.repository.get('owner');
        Object.assign(changed, change === 'switch'
            ? { skillId: 'new-style', skillName: 'New movie style', skillVersion: '2.0.0', skillSnapshotPath: 'skills/new', skillHash: 'new-hash' }
            : { skillId: undefined, skillName: undefined, skillVersion: undefined, skillSnapshotPath: undefined, skillHash: undefined });
        f.repository.save(changed);
        const before = f.store.list<ProductionProject>('project');
        f.release();
        await assert.rejects(binding, /项目风格已切换/);
        assert.deepEqual(f.store.list<ProductionProject>('project'), before);
    });
test('同 Skill 已有显示名时返回核验后的最新项目，不写回旧内容', async (t) => {
    const f = await fixture(false, true);
    t.after(f.close);
    const binding = f.bind();
    await f.requested;
    const edited = f.repository.get(f.id);
    edited.script = 'Latest script';
    f.repository.save(edited);
    f.release();
    const result = await binding;
    assert.equal(result.script, edited.script);
    assert.equal(result.updatedAt, edited.updatedAt);
});
