import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { handleFrameImportAction } from '../src/main/production/frame/import';
import type { ProductionRuntime } from '../src/main/production/contracts';
import type { ProductionProject } from '../src/shared/production-types';
const synopsis = '雨水淹没了回家的路，两位旧友放下争执，决定共撑一把伞。';
const narrative = '雨像一张帘子，隔开了门内和门外。小林攥着仅剩的伞，看到旧友冻得发白的指尖，原本缩回的手又伸了出去。\n\n“一起走吧。”他说。对方愣了片刻，侧过身，把门让开。';
const candidate = { id: 'C001', title: '同行', synopsis, locations: [{ id: 'L001', name: '门口' }], scenes: [{ location_id: 'L001', time_of_day: '夜', narrative, beats: [{ action: '只用于制作的节拍速记' }] }] };
const body = `同行\n\n第 1 场 门口 夜\n\n${narrative}`;
async function fixture() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'frame-narrative-'));
    const records = new Map<string, unknown>();
    const project: ProductionProject = { id: 'project-1', title: '故事测试', brief: '雨夜旧友重逢', styleGoal: '', script: '已有原稿正文继续保留，不自动替换。', scriptRevisions: [], references: [], assets: [], shots: [], timeline: [], musicVolume: .2, createdAt: '2026-01-01', updatedAt: '2026-01-01', frame: { version: 1, programs: [] } };
    records.set('project:' + project.id, structuredClone(project));
    const runtime = { root, uid: randomUUID, timestamp: () => new Date().toISOString(), busyProjects: new Set(), isClosed: () => false, closeStoreWhenIdle: () => { },
        store: { put: (kind: string, id: string, value: unknown) => records.set(`${kind}:${id}`, structuredClone(value)), get: (kind: string, id: string) => structuredClone(records.get(`${kind}:${id}`)), list: (kind: string) => [...records].filter(([key]) => key.startsWith(kind + ':')).map(([, value]) => structuredClone(value)), transaction: (fn: () => unknown) => fn() },
        getProject: (id: string) => structuredClone(records.get('project:' + id)), saveProject: (value: ProductionProject) => { records.set('project:' + value.id, structuredClone(value)); return value; }, projectRoot: (id: string) => path.join(root, id),
        options: { resourcesDir: path.resolve('resources'), emit: () => { }, core: { runProduction: async () => ({ text: JSON.stringify({ candidates: [candidate] }) }) } },
    } as unknown as ProductionRuntime;
    return { root, project, runtime, close: () => fs.rm(root, { recursive: true, force: true }) };
}
test('FRAME backup imports keep the complete narrative as the single current script', async () => {
    const f = await fixture();
    try {
        const filename = path.join(f.root, 'backup.json');
        await fs.writeFile(filename, JSON.stringify({ format: 'frame-project-backup', version: 1, projectId: 'source', projectName: '同行', images: [], state: { schema: 1, nodes: [{ id: 'script', type: 'script', title: '同行' }], canvas: { schema: 2, workflow: { sourceKey: 'candidate:C001' } }, results: [{ output: { candidates: [candidate] } }] } }));
        const { project } = await handleFrameImportAction('frame.import', { path: filename }, f.runtime) as {
            project: ProductionProject;
        };
        assert.equal(project.script, body);
        assert.deepEqual(project.scriptRevisions, []);
    }
    finally {
        await f.close();
    }
});
