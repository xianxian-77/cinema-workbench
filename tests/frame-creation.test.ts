import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import { createProductionService } from '../src/main/production/service';
import { Store } from '../src/main/core/store';
import { approvedSkillHost } from './helpers/approved-skill';
import type { ProductionProject } from '../src/shared/production-types';
import type { FrameCreationConfig } from '../src/shared/frame-types';
import { defaultFrameCreativeSettings } from '../src/shared/frame-screenplay';
import { frameSkillInstructions } from '../src/main/production/frame/skill-context';
import { frameDefaultPlanningReferenceIds } from '../src/shared/frame-asset-state';
import type { ProductionRuntime } from '../src/main/production/contracts';
const config = (): FrameCreationConfig => ({ settings: { count: 3, targetDurationSec: 120, density: 'brisk', pacing: { stage_weights: [6, 15, 25, 39, 15] } }, creative: defaultFrameCreativeSettings(), notes: '以一个克制的动作结束，保留窗外的环境声。' });
const original = '清晨女孩推开教室的窗户，窗外传来了自行车铃声。她放下手里的书，转过身看着刚刚进入教室的朋友。';
async function fixture() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'frame-creation-'));
    const skillRoot = path.join(directory, 'skill');
    await fs.mkdir(path.join(skillRoot, 'references'), { recursive: true });
    await fs.writeFile(path.join(skillRoot, 'SKILL.md'), '# 项目风格\n采用低反差自然光，表演见[表演规则](references/performance.md)。');
    await fs.writeFile(path.join(skillRoot, 'references/performance.md'), '# 表演\n先停顿，再看向门口；摄影见 `camera.md`。');
    await fs.writeFile(path.join(skillRoot, 'references/camera.md'), '# 摄影\n固定中景，保留人物两侧负空间。');
    const skillHost = await approvedSkillHost(directory, skillRoot);
    const calls: Array<{
        directory: string;
        prompt: string;
        images?: string[];
        schema?: any;
        options?: Record<string, unknown>;
    }> = [];
    let respond = async (_prompt: string) => { throw new Error('受控模型失败'); return ''; };
    const core = { ...skillHost.identity, call: async (action: string) => {
            if (action === 'skills.get')
                return { skill: skillHost.getSkill() };
            if (action === 'jobs.taskIndex')
                return { jobs: [], skills: [] };
            throw new Error(action);
        }, runProduction: async () => { throw new Error('应走 FRAME 执行器'); }, runFrame: async (directory: string, prompt: string, schema: unknown, input?: {
            images?: string[];
        } & Record<string, unknown>) => { calls.push({ directory, prompt, images: input?.images, schema, options: input ? { ...input } : undefined }); return { text: await respond(prompt) }; } };
    const secret = { get: async () => undefined, set: async () => undefined };
    const service = await createProductionService({ dataDir: directory, resourcesDir: path.resolve('resources'), ffmpeg: '', ffprobe: '', core, imageSecrets: secret, wechatSecrets: secret, emit() { }, createWechat: () => ({ login: async () => ({ url: '', qrCode: '', imageDataUrl: '' }), checkLogin: async () => ({ connected: false, detail: '' }), start() { }, stop() { }, status: () => ({ connected: false, detail: '' }) }) });
    const store = new Store(path.join(directory, 'production'));
    const call = <T = ProductionProject,>(action: string, payload: Record<string, unknown> = {}) => service.dispatch({ action, payload }) as Promise<T>;
    return { directory, skillRoot, store, calls, call, approveSkill: skillHost.approve, setResponse: (fn: typeof respond) => { respond = fn; }, close: async () => { service.close(); store.close(); skillHost.close(); await fs.rm(directory, { recursive: true, force: true }); } };
}
test('creation rejects invalid configuration or reference set without leaving a partial project', async () => {
    const f = await fixture();
    try {
        const image = path.join(f.directory, 'valid.png');
        await sharp({ create: { width: 8, height: 8, channels: 3, background: '#abc' } }).png().toFile(image);
        const references = [{ path: image, type: 'form', name: '构图', note: '参考空间布局' }, { path: path.join(f.directory, 'missing.png'), type: 'form', name: '无效图', note: '参考构图' }];
        await assert.rejects(f.call('projects.create', { workflow: 'frame-v1', title: '失败项目', frameConfig: { ...config(), references } }), /ENOENT/);
        await assert.rejects(f.call('projects.create', { workflow: 'frame-v1', title: '长片', frameConfig: { ...config(), settings: { ...config().settings, targetDurationSec: 7201 } } }), /1–7200/);
        assert.equal(f.store.list('project').length, 0);
        assert.deepEqual(await fs.readdir(path.join(f.directory, 'production', 'projects')), []);
    }
    finally {
        await f.close();
    }
});
test('new projects do not analyze a project framework before creation', async () => {
    const f = await fixture();
    try {
        const project = await f.call('projects.create', { workflow: 'frame-v1', title: '直接创建', brief: '女孩清晨写信。', frameConfig: config() });
        assert.equal(project.projectFramework, undefined);
        assert.equal(f.calls.length, 0);
    }
    finally {
        await f.close();
    }
});
test('new FRAME projects plan multi-view role cards without registering asset identities', async () => {
    const f = await fixture();
    try {
        const project = await f.call('projects.create', {workflow:'frame-v1',title:'直接角色卡',frameConfig:config()});
        const projectId = project.id;
        await f.call('frame.script.save', {projectId, text:original});
        f.setResponse(async () => JSON.stringify({characters:[{name:'女孩',description:'短发女孩',quote:'女孩推开教室的窗户',aliases:[]}]}));
        const extracted = await f.call('frame.asset.requirements.extract', {projectId});
        assert.equal(extracted.shots.length,0);
        assert.equal(extracted.assetLibrary,undefined);
        assert.deepEqual(extracted.assets.map(asset=>asset.name),['女孩']);
        const assetId = extracted.assets[0].id;
        const repeated = await f.call('frame.asset.requirements.extract', {projectId});
        assert.deepEqual(repeated.assets,extracted.assets);
        const example = await fs.readFile('resources/frame/content/character-assets/examples/identity-output.json','utf8');
        f.setResponse(async prompt=>{
            assert.match(prompt,/character-card-v2/);
            assert.doesNotMatch(prompt,/【方法文件 SKILL\.md】/);
            return example;
        });
        const planned = await f.call('frame.asset.plan',{projectId,assetId});
        assert.match(planned.assets[0].prompt,/三视图 TURNAROUND/);
        assert.equal(planned.assetMethodSnapshot,undefined);
        assert.deepEqual(frameDefaultPlanningReferenceIds(planned),[]);
        const file = path.join(f.directory,'character.png');
        await sharp({create:{width:8,height:8,channels:3,background:'#abc'}}).png().toFile(file);
        const uploaded = await f.call('assets.upload',{projectId,assetId,path:file});
        const revisionId = uploaded.assets[0].revisions.at(-1)!.id;
        const adopted = await f.call('assets.adopt',{projectId,assetId,revisionId,useSelectedVersion:true});
        assert.deepEqual(frameDefaultPlanningReferenceIds(adopted),[assetId]);
        assert.equal(adopted.assetLibrary,undefined);
    } finally {
        await f.close();
    }
});
test('restoring a project version preserves source constraints but requires new human content review', async () => {
    const f = await fixture();
    try {
        const project = await f.call('projects.create', { workflow: 'frame-v1', title: '待核验恢复点', frameConfig: config() });
        project.frame!.programs = [{ id: 'review', revision: 1, inputSignature: 'old', scriptText: '', notes: '', createdAt: 'old', segments: [], constraintReview: { scope: 'text_only', status: 'advisory', constraints: [], checks: [] } }];
        f.store.put('project', project.id, project);
        const snapshot = await f.call<{
            id: string;
        }>('projects.snapshot.create', { projectId: project.id, label: '旧审核' });
        const restored = await f.call('projects.snapshot.restore', { projectId: project.id, snapshotId: snapshot.id });
        assert.equal(restored.frame!.programs[0].constraintReview!.status, 'advisory');
    }
    finally {
        await f.close();
    }
});
test('import replaces the single current manuscript without creating screenplay versions', async () => {
    const f = await fixture();
    try {
        const initial = config(), project = await f.call('projects.create', { workflow: 'frame-v1', title: '原稿', brief: '创作方向', frameConfig: initial });
        const filename = path.join(f.directory, 'script.txt');
        await fs.writeFile(filename, original);
        const imported = await f.call('frame.script.import', { projectId: project.id, path: filename });
        assert.equal(imported.script, original);
        assert.equal(f.calls.length, 0);
        assert.deepEqual(imported.scriptRevisions, []);
        assert.deepEqual(imported.frame!.scriptSettings, initial.settings);
        assert.equal(imported.frame!.scriptNotes, initial.notes);
        await f.call('frame.script.settings', { projectId: project.id, scope: 'script', settings: { ...initial.settings, targetDurationSec: 90, density: 'relaxed' }, notes: '新备注', idea: '新方向' });
        const saved = f.store.get<ProductionProject>('project', project.id)!;
        assert.equal(saved.script, original);
        assert.deepEqual(saved.frame!.scriptSettings, { ...initial.settings, targetDurationSec: 90, density: 'relaxed' });
        assert.equal(saved.frame!.scriptNotes, '新备注');
        assert.equal(saved.brief, '新方向');
    }
    finally {
        await f.close();
    }
});
test('saving screenplay settings hands its duration and stage weights to the breakdown stage', async () => {
    const f = await fixture();
    try {
        const settings = { ...config().settings, targetDurationSec: 50, pacing: { stage_weights: [10, 20, 25, 35, 10] } };
        const project = await f.call('projects.create', { workflow: 'frame-v1', title: '时长继承', brief: '创作方向', frameConfig: { ...config(), settings } });
        const filename = path.join(f.directory, 'script.txt');
        await fs.writeFile(filename, original);
        await f.call('frame.script.import', { projectId: project.id, path: filename });
        await f.call('frame.script.settings', { projectId: project.id, scope: 'breakdown', settings });
        const saved = f.store.get<ProductionProject>('project', project.id)!;
        assert.equal(saved.frame!.breakdownSettings!.targetDurationSec, 50);
        assert.deepEqual(saved.frame!.breakdownSettings!.pacing.stage_weights, [10, 20, 25, 35, 10]);
    }
    finally {
        await f.close();
    }
});
test('new episodes inherit frozen initial defaults rather than subsequent edits and keep their own content', async () => {
    const f = await fixture();
    try {
        const initial = config(), owner = await f.call('projects.create', { workflow: 'frame-v1', title: '分集', brief: '首集故事', frameConfig: initial, skillId: 'style', aspectRatio: '9:16' });
        await f.call('frame.script.settings', { projectId: owner.id, scope: 'script', settings: { ...initial.settings, targetDurationSec: 90 }, notes: '后来的备注', idea: '后来的故事' });
        const second = await f.call('episodes.create', { projectId: owner.id });
        assert.deepEqual(second.frame!.scriptSettings, initial.settings);
        assert.equal(second.frame!.scriptNotes, initial.notes);
        assert.equal(second.brief, '');
        assert.equal(second.frame!.creativeReferences, undefined);
        assert.equal(second.aspectRatio, '9:16');
        assert.equal(second.skillHash, owner.skillHash);
        await f.call('frame.script.settings', { projectId: second.id, scope: 'script', settings: { ...initial.settings, count: 1 }, notes: '第二集的备注' });
        const third = await f.call('episodes.create', { projectId: second.id });
        assert.deepEqual(third.frame!.scriptSettings, initial.settings);
        assert.equal(third.frame!.scriptNotes, initial.notes);
        assert.equal(f.store.get<ProductionProject>('project', owner.id)!.frame!.scriptNotes, '后来的备注');
    }
    finally {
        await f.close();
    }
});
test('breakdown receives saved notes, actual Skill rules and aspect without production timing', async () => {
    const f = await fixture();
    try {
        const input = config(), project = await f.call('projects.create', { workflow: 'frame-v1', title: '镜头继承', brief: '创意', skillId: 'style', aspectRatio: '9:16', frameConfig: input });
        await f.call('frame.script.save', { projectId: project.id, text: original });
        await assert.rejects(f.call('frame.script.breakdown', { projectId: project.id, instructions: '强调环境关系' }), /受控模型失败/);
        const payload = JSON.parse(f.calls[0].prompt.split('## 本次拆解请求数据\n')[1]);
        assert.equal(payload.request.variant_count, 1);
        assert.equal(payload.request.target_duration_sec, undefined);
        assert.equal(payload.request.density, undefined);
        assert.equal(payload.request.pacing, undefined);
        assert.equal(payload.request.pacing_budget_sec, undefined);
        assert.equal(payload.request.notes, '强调环境关系');
        assert.equal(payload.creation_notes, input.notes);
        assert.equal(payload.aspect_ratio, '9:16');
        assert.match(payload.project_skill, /先停顿/);
    }
    finally {
        await f.close();
    }
});
test('frozen Skill Markdown references cannot escape the snapshot', async () => {
    const f = await fixture();
    try {
        const project = await f.call('projects.create', { workflow: 'frame-v1', title: '安全引用', skillId: 'style', frameConfig: config() });
        const projectRoot = path.join(f.directory, 'production', 'projects', project.id), snapshot = path.join(projectRoot, project.skillSnapshotPath!);
        await fs.writeFile(path.join(snapshot, 'SKILL.md'), '[不允许](../outside.md)');
        await assert.rejects(frameSkillInstructions({ projectRoot: () => projectRoot } as unknown as ProductionRuntime, project), /超出冻结快照/);
        await fs.writeFile(path.join(snapshot, 'SKILL.md'), '[不允许](references/link.md)');
        await fs.symlink(path.join(f.directory, 'outside.md'), path.join(snapshot, 'references/link.md'));
        await assert.rejects(frameSkillInstructions({ projectRoot: () => projectRoot } as unknown as ProductionRuntime, project), /符号链接/);
    }
    finally {
        await f.close();
    }
});
test('character planning receives complete project rules in addition to its asset method', async () => {
    const f = await fixture();
    try {
        const project = await f.call('projects.create', { workflow: 'frame-v1', title: '资产风格', skillId: 'style', frameConfig: config() });
        project.script = original;
        project.assets = [{ id: 'asset0', kind: 'character', name: '测试角色', description: '独立设计', prompt: '现有提示词', revisions: [] }];
        project.shots = [
            { id: 'shot', order: 0, title: '窗边', scriptSegment: original, prompt: '开窗', duration: 100, assetIds: project.assets.map(asset => asset.id), stale: false },
            { id: 'unrelated', order: 1, title: '无关镜头', scriptSegment: '完全无关的另一段剧情。', prompt: '无关动作', duration: 20, assetIds: [], stale: false },
        ];
        f.store.put('project', project.id, project);
        for (const asset of project.assets)
            await assert.rejects(f.call('frame.asset.plan', { projectId: project.id, assetId: asset.id }), /受控模型失败/);
        assert.equal(f.calls.length, 1);
        for (const call of f.calls) {
            const request = JSON.parse(call.prompt.split('## 本次资产请求数据\n')[1].split('\n\n## 本次资产宿主约定')[0]);
            assert.match(request.project_skill, /低反差自然光/);
            assert.match(request.project_skill, /先停顿/);
            assert.match(request.project_skill, /固定中景/);
            assert.equal(request.source_script, undefined);
            assert.equal(request.source.scope, 'relevant_shots');
            assert.equal(request.source.excerpts.length, 1);
            assert.equal(request.source.excerpts[0].source_text, original);
            assert.doesNotMatch(call.prompt, /完全无关的另一段剧情/);
        }
    }
    finally {
        await f.close();
    }
});
test('shared project rules preserve long main files and nested reference definitions without duplicate expansion', async () => {
    const f = await fixture();
    try {
        const project = await f.call('projects.create', { workflow: 'frame-v1', title: '全文规则', skillId: 'style', frameConfig: config() });
        const projectRoot = path.join(f.directory, 'production', 'projects', project.id), snapshot = path.join(projectRoot, project.skillSnapshotPath!);
        const main = '# 全文\n' + 'x'.repeat(45000) + '\n末尾规则\n[表演][acting]\n[acting]: references/performance.md#rules\n';
        await fs.writeFile(path.join(snapshot, 'SKILL.md'), main);
        await fs.appendFile(path.join(snapshot, 'references/camera.md'), '\n[回到入口](../SKILL.md)');
        const rules = await frameSkillInstructions({ projectRoot: () => projectRoot } as unknown as ProductionRuntime, project);
        assert(rules.includes(main));
        assert.match(rules, /先停顿/);
        assert.match(rules, /固定中景/);
        assert.equal(rules.split('文件：SKILL.md').length, 2);
    }
    finally {
        await f.close();
    }
});
test('complete Skill includes unlinked rule documents and analysis cards beyond the old forty-file limit', async () => {
    const f = await fixture();
    try {
        const project = await f.call('projects.create', { workflow: 'frame-v1', title: '未链接规则', skillId: 'style', frameConfig: config() });
        const projectRoot = path.join(f.directory, 'production', 'projects', project.id), snapshot = path.join(projectRoot, project.skillSnapshotPath!);
        await fs.mkdir(path.join(snapshot, 'references/cards'));
        for (let index = 0; index < 65; index++)
            await fs.writeFile(path.join(snapshot, 'references/cards', `${index}.md`), `独立规则-${index}：光影与表演分析。`);
        await fs.writeFile(path.join(snapshot, 'references/用户提示词经验.md'), '未链接的提示词经验：用具体可见动作表达。');
        const rules = await frameSkillInstructions({ projectRoot: () => projectRoot } as unknown as ProductionRuntime, project);
        assert.match(rules, /未链接的提示词经验/);
        for (let index = 0; index < 65; index++)
            assert(rules.includes(`独立规则-${index}：`));
    }
    finally {
        await f.close();
    }
});
test('long story updates retain every character and reject overflow without saving other edits', async () => {
    const f = await fixture();
    try {
        const project = await f.call('projects.create', { workflow: 'frame-v1', title: '完整长稿', brief: '原梗概' }), brief = '长'.repeat(100000);
        const updated = await f.call('projects.update', { id: project.id, patch: { brief } });
        assert.equal(updated.brief, brief);
        await assert.rejects(f.call('projects.update', { id: project.id, patch: { title: '不应保存', brief: brief + '多' } }), /最多 100000/);
        const saved = f.store.get<ProductionProject>('project', project.id)!;
        assert.equal(saved.title, project.title);
        assert.equal(saved.brief, brief);
    }
    finally {
        await f.close();
    }
});
test('first setup accepts a bounded automatic policy without a Skill or submitting work', async () => {
    const f = await fixture();
    try {
        const project = await f.call('projects.create', { workflow: 'frame-v1', title: '无额外风格', brief: '她回头。', initialSetup: 'import' });
        const policy = { mode: 'draft-auto', maxSubmissions: 3, maxRetries: 1 };
        const saved = await f.call('projects.update', { id: project.id, patch: { setupFormat: { width: 1920, height: 1080, policy } } });
        assert.equal(saved.skillSnapshotPath, undefined);
        assert.deepEqual(saved.frameProductionPolicy, policy);
        assert.equal(saved.frame!.automation, undefined);
        assert.equal(f.calls.length, 0);
    }
    finally {
        await f.close();
    }
});
test('short files support import without rewriting', async () => {
    const f = await fixture();
    try {
        const filename = path.join(f.directory, 'short.txt');
        await fs.writeFile(filename, '她回头。');
        const project = await f.call('projects.create', { workflow: 'frame-v1', title: '短稿' });
        const imported = await f.call('frame.script.import', { projectId: project.id, path: filename });
        assert.equal(imported.script, '她回头。');
    }
    finally {
        await f.close();
    }
});
