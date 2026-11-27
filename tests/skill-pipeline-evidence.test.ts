import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { selectSkillEvidence } from '../src/main/core/skill-evidence';
import { readSkillRules } from '../src/main/core/skill-rules';
import { evaluationKind, evaluationCoverage } from '../src/main/core/evaluation-routing';
test('风格检索选中相关光影证据，跳过重复与越界图片，修改后规则缓存失效', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-evidence-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(path.join(root, 'references'));
    await fs.writeFile(path.join(root, 'SKILL.md'), '# 风格\n暖光');
    const frames = [];
    for (let i = 0; i < 8; i++) {
        await sharp({ create: { width: 16, height: 16, channels: 3, background: '#abc' } }).png().toFile(path.join(root, `${i}.png`));
        frames.push({ id: `F${i}`, image: `${i}.png`, scene: `scene${i}`, tags: i === 7 ? ['厨房', '窗边', '逆光'] : ['街道', '夜景'] });
    }
    frames.push({ id: 'escape', image: '../outside.png', scene: '厨房', tags: ['厨房', '逆光'] });
    await fs.writeFile(path.join(root, 'references/library.json'), JSON.stringify({ frames }));
    const selected = await selectSkillEvidence(root, '厨房窗边逆光', 2);
    assert.equal(selected.ids[0], 'F7');
    assert.equal(selected.images.length, 2);
    assert.ok(!selected.ids.includes('escape'));
    assert.match(selected.context, /静态图片不能证明/);
    assert.match(await readSkillRules(root), /暖光/);
    await fs.writeFile(path.join(root, 'SKILL.md'), '# 风格\n冷光');
    assert.match(await readSkillRules(root), /冷光/);
    await fs.writeFile(path.join(root, 'references/new.md'), '新增构图规则');
    assert.match(await readSkillRules(root), /新增构图规则/);
    await fs.rm(path.join(root, 'references/new.md'));
    assert.ok(!(await readSkillRules(root)).includes('新增构图规则'));
});
test('边界、剧本、视频提示词分开验证，不因图片通过声称时序通过', () => {
    const tests = [{ name: '图像', prompt: '生成厨房画面' }, { name: '证据与边界', prompt: '说明尚未验证能力' }, { name: '剧本创作', prompt: '编写完整剧本' }, { name: '视频提示词', prompt: '编写视频提示词' }];
    assert.deepEqual(tests.map(evaluationKind), ['image', 'boundary', 'script', 'video-prompt']);
    const coverage = evaluationCoverage(tests, tests.map(row => ({ name: row.name, passed: true, detail: 'test' })));
    assert.equal(coverage.image, 'passed');
    assert.equal(coverage.temporal, 'unverified');
    assert.equal(evaluationCoverage(tests.slice(0, 1), [{ name: '图像', passed: true, detail: '' }]).script, 'unverified');
});
test('恢复备份不携带自动启动或自动验收状态', async () => {
    const { rebaseFrameRestore } = await import('../src/main/production/frame/storage');
    const original = { id: 'original', script: '', assets: [], shots: [], frame: { version: 1, programs: [], automation: { id: 'old', status: 'running' } } } as any;
    const restored = structuredClone(original);
    restored.id = 'restored';
    rebaseFrameRestore(original, restored, [], [], new Map());
    assert.equal(restored.frame.automation, undefined);
});
