import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { installBundledProject } from '../src/main/project-seed';
test('bundled project is installed once and absolute project paths are rebased', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'studio-project-seed-'));
    const resources = path.join(root, 'resources');
    const seedRoot = path.join(resources, 'project-seed');
    const dataDir = path.join(root, 'data');
    try {
        await mkdir(path.join(seedRoot, 'projects', 'latest'), { recursive: true });
        await writeFile(path.join(seedRoot, 'projects', 'latest', 'asset.txt'), 'asset');
        const seed = new DatabaseSync(path.join(seedRoot, 'studio.seed'));
        seed.exec('CREATE TABLE records(kind TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id))');
        seed.prepare('INSERT INTO records VALUES(?,?,?)').run('project', 'latest', JSON.stringify({ id: 'latest', title: '随包项目', frame: { automation: { status: 'running' } }, assets: [{ revisions: [{ imagePath: '__STUDIO_DATA_DIR__/production/projects/latest/asset.txt' }] }] }));
        seed.prepare("UPDATE records SET payload=json_set(payload,'$.versionSnapshots',json(?)) WHERE kind='project'").run(JSON.stringify([{ summary: {}, draftCheckpoints: { script: {} }, frame: { automation: { status: 'running' }, promptTaskId: 'old' } }]));
        const program = { constraintReview: { scope: 'text_only', status: 'advisory', constraints: [], checks: [] } };
        seed.prepare("UPDATE records SET payload=json_set(payload,'$.frame.programs',json(?),'$.versionSnapshots[0].frame.programs',json(?)) WHERE kind='project'").run(JSON.stringify([program]), JSON.stringify([program]));
        seed.close();
        assert.equal(await installBundledProject(dataDir, resources), true);
        const installed = new DatabaseSync(path.join(dataDir, 'production', 'studio.sqlite'), { readOnly: true });
        const row = installed.prepare('SELECT payload FROM records WHERE kind=? AND id=?').get('project', 'latest') as {
            payload: string;
        };
        const payload = JSON.parse(row.payload);
        installed.close();
        assert.equal(payload.assets[0].revisions[0].imagePath, path.join(dataDir, 'production', 'projects', 'latest', 'asset.txt'));
        assert.equal(payload.frame.automation, undefined);
        for (const field of ['automation', 'automaticChecks', 'promptTaskId'])
            assert.equal(payload.versionSnapshots[0].frame[field], undefined);
        assert.equal(payload.versionSnapshots[0].draftCheckpoints, undefined);
        for (const version of [payload, ...payload.versionSnapshots]) {
            assert.equal(version.frame.programs[0].constraintReview.status, 'advisory');
        }
        assert.equal(await readFile(path.join(dataDir, 'production', 'projects', 'latest', 'asset.txt'), 'utf8'), 'asset');
        assert.equal(await installBundledProject(dataDir, resources), false);
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
