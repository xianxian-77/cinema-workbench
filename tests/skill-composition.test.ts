import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { Store } from '../src/main/core/store';
import { createEpisodeRepository } from '../src/main/production/episodes';
import { bindProjectSkills, type SkillBindingRuntime } from '../src/main/production/skill-composition';
import { projectSkillInstructions, projectSkillBinding, projectSkillApplicationInstructions } from '../src/main/production/skill-context';
import { captureSkillContent } from '../src/main/core/skill-approval';
import { handleTrainingAction } from '../src/main/production/handlers/training';
import { frameStageReady, newFrameState } from '../src/main/production/frame/state';
import { selectSkillEvidence } from '../src/main/core/skill-evidence';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
import type { SkillRecord } from '../src/shared/types';
import { SkillLifecycle, type SkillReadIdentity } from '../src/main/core/skill-lifecycle';
async function fixture(t: {
    after: (fn: () => Promise<void>) => void;
}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-composition-')), root = path.join(dir, 'projects'), store = new Store(dir);
    await fs.mkdir(path.join(root, 'owner'), { recursive: true });
    t.after(async () => { store.close(); await fs.rm(dir, { recursive: true, force: true }); });
    const records: SkillRecord[] = [];
    for (const [index, id] of ['kitchen', 'insect', 'assets'].entries()) {
        const folder = path.join(dir, id);
        await fs.mkdir(path.join(folder, 'references'), { recursive: true });
        await fs.writeFile(path.join(folder, 'SKILL.md'), `---\nname: ${id}\ndescription: ${id} rules\n---\n完整规则 ${id} [详细规则](references/detail.md)`);
        await fs.writeFile(path.join(folder, 'references/detail.md'), `UNIQUE_${id}_FULL_RULES`);
        if (index < 2) {
            await sharp({ create: { width: 16, height: 16, channels: 3, background: index ? '#ffffff' : '#000000' } }).png().toFile(path.join(folder, 'image.png'));
            await fs.writeFile(path.join(folder, 'references/library.json'), JSON.stringify({ frames: [{ id: 'S001-F0001', source_id: 'S001', seconds: index * 30, image: 'image.png', card: 'references/detail.md', scene: id }] }));
        }
        records.push({ id, title: id, slug: id, version: index ? '0.1.0' : '0.1.5', root: folder, template: 'film', description: '', quality: { human: 'pending', structure: 'passed', behavior: index ? 'passed' : 'failed', coverage: 'partial' }, createdAt: 'now', updatedAt: 'now' });
    }
    const project: ProductionProject = { id: 'owner', title: 'project', script: '保留剧本', brief: '', styleGoal: '写实', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: 1, createdAt: 'now', updatedAt: 'now' };
    store.put('project', project.id, project);
    store.put('project', 'episode', { ...project, id: 'episode', parentProjectId: 'owner', episodeNumber: 2, script: '分集原文' });
    const repository = createEpisodeRepository({ store, root, normalize: row => row, timestamp: () => 'now', emit() { } });
    let sequence = 0;
    const identityPort = {
        captureSkillIdentity: (skill: SkillRecord) => ({ id: skill.id, revision: 0, record: JSON.stringify(skill) }),
        assertSkillIdentity: (expected: readonly SkillReadIdentity[]) => { for (const identity of expected)
            assert.equal(JSON.stringify(records.find(row => row.id === identity.id)), identity.record, 'Skill 在绑定期间已有更新或复核已撤回'); },
    };
    const runtime = { store, root, getProject: repository.get, saveProject: repository.save, projectRoot: (id: string) => path.join(root, id), timestamp: () => 'now', uid: () => String(++sequence), resetStages() { }, withSubmissionLock: async (_key: string, fn: () => Promise<unknown>) => fn(), getSkill: async (id: string) => records.find(row => row.id === id)!, ...identityPort, options: { core: { ...identityPort, call: async (_action: string, input: {
                    id: string;
                }) => ({ skill: records.find(row => row.id === input.id)! }) } } } as unknown as ProductionRuntime & SkillBindingRuntime;
    const input = { projectId: 'episode', skills: records.map((skill, index) => ({ id: skill.id, version: skill.version, role: ['project-style', 'visual-reference', 'asset-method'][index] })), allowUnreviewed: true };
    return { runtime, records, input, root, repository };
}
test('组合三个完整 Skill，保留验证状态、分集共享、证据 ID 隔离与幂等绑定', async (t) => {
    const f = await fixture(t);
    await assert.rejects(bindProjectSkills(f.runtime, { ...f.input, allowUnreviewed: false }), /待人工复核/);
    const applied = await bindProjectSkills(f.runtime, f.input);
    assert.equal(applied.skillVersion, '0.1.5');
    assert.equal(applied.skillBindings?.length, 3);
    assert.equal(applied.script, '分集原文');
    assert.equal(f.repository.get('owner').skillHash, applied.skillHash);
    assert.ok(f.records.every(row => row.quality.human === 'pending'));
    assert.equal(applied.skillBindings![0].quality.behavior, 'failed');
    const rules = await projectSkillInstructions(f.runtime, applied);
    for (const id of ['kitchen', 'insect', 'assets'])
        assert.ok(rules.includes(`UNIQUE_${id}_FULL_RULES`));
    const evidence = await selectSkillEvidence(path.join(f.root, 'owner', applied.skillSnapshotPath!), '', 4);
    assert.equal(evidence.images.length, 2);
    assert.equal(new Set(evidence.ids).size, 2);
    const again = await bindProjectSkills(f.runtime, f.input);
    assert.equal(again.skillSnapshotPath, applied.skillSnapshotPath);
    f.records[1].version = '0.1.1';
    await assert.rejects(bindProjectSkills(f.runtime, f.input), /版本已变化/);
    assert.equal(projectSkillBinding(f.repository.get('episode')), projectSkillBinding(applied));
});
test('继续创作可选历史无指纹的 Skill、沿用冻结版本并清空选择，原稿和冻结文件保留', async (t) => {
    const f = await fixture(t), main = f.records[0];
    main.quality.human = 'approved';
    main.review = { version: main.version, at: 'legacy', behavior: 'failed', acceptedBehaviorFailures: true };
    const first = { ...f.input, skills: f.input.skills.slice(0, 2) };
    await assert.rejects(bindProjectSkills(f.runtime, { ...first, allowUnreviewed: false }), /未记录内容指纹/);
    const applied = await bindProjectSkills(f.runtime, { ...first, editSelection: true });
    assert.equal(applied.skillBindings?.[0].quality.human, 'pending');
    assert.equal(main.quality.human, 'approved');
    f.records[1].version = '0.2.0';
    await fs.writeFile(path.join(f.records[1].root, 'references/detail.md'), 'NEW_UNSELECTED_RULES');
    const revised = await bindProjectSkills(f.runtime, { ...f.input, editSelection: true });
    const rules = await projectSkillApplicationInstructions(f.runtime, revised, 'script');
    assert.ok(rules.includes('UNIQUE_insect_FULL_RULES'));
    assert.ok(rules.includes('UNIQUE_assets_FULL_RULES'));
    assert.ok(!rules.includes('NEW_UNSELECTED_RULES'));
    assert.equal(revised.skillBindings?.[1].version, '0.1.0');
    assert.equal(revised.script, '分集原文');
    await assert.rejects(bindProjectSkills(f.runtime, { ...f.input, skills: [] }), /请选择 1–8 个 Skill/);
    const cleared = await bindProjectSkills(f.runtime, { ...f.input, skills: [], editSelection: true });
    assert.equal(cleared.skillSnapshotPath, undefined);
    assert.equal(f.repository.get('owner').skillBindings, undefined);
    assert.equal(cleared.script, '分集原文');
    assert.ok((await fs.stat(path.join(f.root, 'owner', revised.skillSnapshotPath!))).isDirectory());
});
test('切换和移除共享 Skill 保留各集当前剧本', async (t) => {
    const f = await fixture(t);
    const ids = ['owner', 'episode'];
    for (const id of ids) {
        const project = f.repository.get(id);
        project.frame = newFrameState();
        project.shots = [{ id: `${id}-shot`, title: '旧镜头', order: 1, scriptSegment: project.script, prompt: '保留原画面', duration: 4, assetIds: [], stale: false, videoPath: 'old.mp4' }];
        f.repository.save(project);
    }
    const before = ids.map(id => f.repository.get(id));
    const keepSkills = [...f.input.skills];
    for (const selectedSkills of [keepSkills, []]) {
        await bindProjectSkills(f.runtime, { ...f.input, skills: selectedSkills, editSelection: true });
        for (const previous of before) {
            const current = f.repository.get(previous.id);
            assert.ok(frameStageReady(current, 'script'), `${previous.id} 当前剧本仍可驱动后续生成`);
            assert.equal(current.script, previous.script);
            assert.equal(current.shots[0].videoPath, 'old.mp4');
            assert.equal(current.shots[0].stale, true);
        }
    }
});
test('共享 Skill 与结构更新不改变各集的当前正文或可用性', async (t) => {
    const f = await fixture(t);
    const pending = f.repository.get('owner');
    pending.frame = newFrameState();
    f.repository.save(pending);
    const edited = f.repository.get('episode');
    edited.frame = newFrameState();
    edited.script = '另一处更新了正文';
    f.repository.save(edited);
    await bindProjectSkills(f.runtime, { ...f.input, editSelection: true });
    assert.equal(frameStageReady(f.repository.get('owner'), 'script'), true);
    assert.equal(frameStageReady(f.repository.get('episode'), 'script'), true);
    assert.equal(f.repository.get('owner').script, pending.script);
    const changed = f.repository.get('episode');
    changed.projectFramework = { methodVersion: 1, version: 1, compiledAt: 'now', facts: [{ topic: '角色', value: '主角改为双人', source: 'user' }], openQuestions: [] };
    changed.skillHash = 'new-style-hash';
    f.repository.save(changed);
    assert.equal(f.repository.get('episode').script, edited.script);
    assert.equal(frameStageReady(f.repository.get('episode'), 'script'), true);
});
test('多主风格、重复 Skill 和未知职责在写入前拒绝', async (t) => {
    const f = await fixture(t);
    await assert.rejects(bindProjectSkills(f.runtime, { ...f.input, skills: f.input.skills.map(row => ({ ...row, role: 'project-style' })) }), /一个项目主风格/);
    await assert.rejects(bindProjectSkills(f.runtime, { ...f.input, skills: [f.input.skills[0], f.input.skills[0]] }), /重复/);
    await assert.rejects(bindProjectSkills(f.runtime, { ...f.input, skills: [{ ...f.input.skills[0], role: '__proto__' }] }), /职责无效/);
    assert.equal(f.repository.get('owner').skillSnapshotPath, undefined);
});
test('composition preserves explicit video-only documents and rejects undeclared additions', async (t) => {
    const f = await fixture(t), source = f.records[0];
    await fs.writeFile(path.join(source.root, 'references/video.md'), 'ONLY_VIDEO_COMPOSITION_RULE');
    await fs.writeFile(path.join(source.root, 'application-manifest.json'), JSON.stringify({ schemaVersion: 1, documents: [
            { path: 'references/detail.md', scopes: ['character'] }, { path: 'references/video.md', scopes: ['video'] },
        ] }));
    const applied = await bindProjectSkills(f.runtime, f.input);
    const character = await projectSkillApplicationInstructions(f.runtime, applied, 'character');
    const video = await projectSkillApplicationInstructions(f.runtime, applied, 'video');
    assert.ok(character.includes('UNIQUE_kitchen_FULL_RULES'));
    assert.ok(!character.includes('ONLY_VIDEO_COMPOSITION_RULE'));
    assert.ok(video.includes('ONLY_VIDEO_COMPOSITION_RULE'));
    assert.ok(!video.includes('UNIQUE_kitchen_FULL_RULES'));
    assert.ok(video.includes('UNIQUE_insect_FULL_RULES'), 'legacy layers retain their original application compatibility');
    await fs.writeFile(path.join(source.root, 'references/undeclared.md'), 'ADDED_WITHOUT_DECLARATION');
    await assert.rejects(bindProjectSkills(f.runtime, f.input), /尚未声明/);
});
async function approve(skill: SkillRecord) {
    skill.quality.human = 'approved';
    skill.review = { version: skill.version, at: 'now', behavior: skill.quality.behavior, acceptedBehaviorFailures: true, contentHash: (await captureSkillContent(skill)).hash };
}
for (const composition of [false, true])
    test(`${composition ? 'composed' : 'single'} binding rejects an edit after approval validation and before snapshot hashing`, async (t) => {
        const f = await fixture(t), skill = f.records[0];
        await approve(skill);
        const filename = path.join(skill.root, 'SKILL.md'), read = fs.readFile;
        let changed = false;
        t.mock.method(fs, 'readFile', (async (...args: Parameters<typeof fs.readFile>) => {
            if (String(args[0]).endsWith('/kitchen/SKILL.md') && !changed) {
                changed = true;
                await fs.appendFile(filename, '\nUNREVIEWED_EDIT_AFTER_APPROVAL_CHECK');
            }
            return read(...args);
        }) as typeof fs.readFile);
        const operation = composition
            ? bindProjectSkills(f.runtime, { projectId: 'episode', skills: [f.input.skills[0]] })
            : handleTrainingAction('skills.bind', { projectId: 'episode', skillId: skill.id }, f.runtime);
        await assert.rejects(operation, /复制内容|复核内容|核对的内容|内容已变化/);
        assert.equal(changed, true, 'mutation is scheduled at snapshotHash, after canonical approval capture');
        assert.equal(f.repository.get('episode').skillSnapshotPath, undefined);
        assert.equal(f.repository.get('owner').skillSnapshotPath, undefined);
    });
test('allowUnreviewed cannot preserve an approved label for modified content', async (t) => {
    const f = await fixture(t), skill = f.records[0];
    await approve(skill);
    await fs.appendFile(path.join(skill.root, 'SKILL.md'), '\nDRAFT_CONTENT');
    const applied = await bindProjectSkills(f.runtime, { projectId: 'episode', skills: [f.input.skills[0]], allowUnreviewed: true });
    assert.equal(applied.skillBindings?.[0].quality.human, 'pending');
    assert.equal(skill.quality.human, 'approved', 'source record remains untouched');
});
test('binding capability exposes only Skill reads and cannot submit generation or training', () => {
    const verify = (runtime: SkillBindingRuntime) => {
        void runtime.getSkill('existing-skill');
        // @ts-expect-error Binding cannot execute arbitrary core actions or model calls.
        void runtime.options.core;
        // @ts-expect-error Binding cannot submit media.
        void runtime.adapters;
        // @ts-expect-error Binding cannot schedule tasks.
        void runtime.queue;
    };
    assert.equal(typeof verify, 'function');
});
for (const composition of [false, true])
    for (const restore of [false, true])
        test(`${composition ? 'composed' : 'single'} binding rejects ${restore ? 'revoke and identical reapprove' : 'revocation'} during evidence import`, async (t) => {
            const f = await fixture(t), skill = f.records[0];
            await approve(skill);
            const lifecycle = new SkillLifecycle(f.runtime.store, () => { }, () => false);
            for (const record of f.records)
                lifecycle.save(record);
            const identityPort = { captureSkillIdentity: lifecycle.captureIdentity.bind(lifecycle), assertSkillIdentity: lifecycle.assertIdentity.bind(lifecycle) };
            Object.assign(f.runtime, identityPort, { getSkill: async (id: string) => lifecycle.get(id) });
            Object.assign(f.runtime.options.core, identityPort, { call: async (_action: string, input: {
                    id: string;
                }) => ({ skill: lifecycle.get(input.id) }) });
            const copy = fs.copyFile;
            let changed = false;
            t.mock.method(fs, 'copyFile', (async (...args: Parameters<typeof fs.copyFile>) => {
                await copy(...args);
                if (!changed && String(args[1]).includes(`${path.sep}evidence${path.sep}`)) {
                    changed = true;
                    lifecycle.save({ ...skill, quality: { ...skill.quality, human: 'pending' }, review: undefined });
                    if (restore)
                        lifecycle.save(structuredClone(skill));
                }
            }) as typeof fs.copyFile);
            const operation = composition ? bindProjectSkills(f.runtime, { projectId: 'episode', skills: [f.input.skills[0]] }) : handleTrainingAction('skills.bind', { projectId: 'episode', skillId: skill.id }, f.runtime);
            await assert.rejects(operation, /绑定期间已有更新|复核已撤回/);
            assert.equal(changed, true, 'the source revision changes after frozen-byte validation, during actual evidence copying');
            assert.equal(f.repository.get('owner').skillSnapshotPath, undefined);
        });
