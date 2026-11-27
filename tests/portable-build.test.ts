import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { copyFile, mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const seedModule = import(pathToFileURL(path.join(repository, 'scripts/prepare-project-seed.mjs')).href);
const prepareProjectSeed = async (options: {
    sourceRoot: string;
    target: string;
    projectId?: string;
}) => (await seedModule).prepareProjectSeed(options);
const summaryModule = import(pathToFileURL(path.join(repository, 'scripts/junit-summary.mjs')).href);
const releaseModule = import(pathToFileURL(path.join(repository, 'scripts/release-config.mjs')).href);
const argumentsModule = import(pathToFileURL(path.join(repository, 'scripts/test-arguments.mjs')).href);
const run = promisify(execFile);
async function fixture() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'studio-portable-build-'));
    const sourceRoot = path.join(root, 'data'), target = path.join(root, 'project-seed');
    const production = path.join(sourceRoot, 'production');
    await mkdir(production, { recursive: true });
    const database = new DatabaseSync(path.join(production, 'studio.sqlite'));
    database.exec('PRAGMA journal_mode=WAL; CREATE TABLE records(kind TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id)); CREATE TABLE assistant_chat_messages(body TEXT)');
    const put = (kind: string, id: string, value: unknown) => database.prepare('INSERT INTO records VALUES(?,?,?)').run(kind, id, JSON.stringify(value));
    for (const [id, parent] of [['root', undefined], ['episode1', 'root'], ['episode2', 'root'], ['other', undefined]]) {
        await mkdir(path.join(production, 'projects', id!), { recursive: true });
        await writeFile(path.join(production, 'projects', id!, 'asset.txt'), id!);
        put('project', id!, { id, title: id, parentProjectId: parent, updatedAt: id === 'episode2' ? '2099' : '2000', assets: [{ imagePath: path.join(production, 'projects', id!, 'asset.txt') }] });
    }
    put('settings', 'production', { password: 'global-secret' });
    put('assistant-session', 'root-session', { projectId: 'root', text: 'private conversation' });
    put('assistant-session', 'unscoped', { text: 'unscoped private conversation' });
    database.prepare('INSERT INTO assistant_chat_messages VALUES(?)').run('unrelated chat body');
    put('task', 'finished', { projectId: 'episode2', status: 'completed', executionSettings: { apiKey: 'task-secret' }, remoteId: 'remote', filePath: path.join(production, 'projects', 'episode2', 'asset.txt') });
    put('task', 'other-running', { projectId: 'other', status: 'running' });
    put('frame-content-candidate', 'candidate', { projectId: 'episode1', sourceText: 'script' });
    put('unknown-record', 'unknown', { projectId: 'root', password: 'unknown-secret' });
    return { root, sourceRoot, target, production, database, put };
}
test('seed builds a fresh allowlisted database for the whole project group without chats or execution credentials', async () => {
    const item = await fixture();
    try {
        const projectRow = JSON.parse(String(item.database.prepare("SELECT payload FROM records WHERE kind='project' AND id='root'").get()!.payload));
        projectRow.versionSnapshots = [{ summary: {}, frame: { automation: { status: 'running' }, promptTaskId: 'old-task' } }];
        const program = { constraintReview: { scope: 'text_only', status: 'advisory', constraints: [], checks: [] } };
        projectRow.frame = { programs: [program] };
        projectRow.versionSnapshots[0].frame.programs = [program];
        item.database.prepare("UPDATE records SET payload=? WHERE kind='project' AND id='root'").run(JSON.stringify(projectRow));
        await mkdir(path.join(item.production, 'projects/root/chat-attachments'));
        await writeFile(path.join(item.production, 'projects/root/chat-attachments', 'chat.txt'), 'private attachment');
        await writeFile(path.join(item.production, 'projects/root', '.env'), 'private-key');
        const result = await prepareProjectSeed({ sourceRoot: item.sourceRoot, target: item.target, projectId: 'episode1' });
        assert.equal(result.id, 'root');
        assert.equal(result.projects, 3);
        const exported = new DatabaseSync(path.join(item.target, 'studio.seed'), { readOnly: true });
        try {
            const tables = exported.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
                name: string;
            }[];
            assert.deepEqual(tables.map(row => row.name), ['records']);
            const rows = exported.prepare('SELECT kind,id,payload FROM records ORDER BY kind,id').all() as {
                kind: string;
                id: string;
                payload: string;
            }[];
            assert.deepEqual(rows.filter(row => row.kind === 'project').map(row => row.id), ['episode1', 'episode2', 'root']);
            assert.deepEqual(new Set(rows.map(row => row.kind)), new Set(['project', 'task', 'frame-content-candidate']));
            const serialized = JSON.stringify(rows);
            const snapshot = JSON.parse(rows.find(row => row.kind === 'project' && row.id === 'root')!.payload).versionSnapshots[0];
            assert.equal(snapshot.frame.automation, undefined);
            assert.equal(snapshot.frame.promptTaskId, undefined);
            const exportedProject = JSON.parse(rows.find(row => row.kind === 'project' && row.id === 'root')!.payload);
            for (const version of [exportedProject, ...exportedProject.versionSnapshots]) {
                assert.equal(version.frame.programs[0].constraintReview.status, 'advisory');
            }
            for (const forbidden of ['global-secret', 'private conversation', 'task-secret', 'executionSettings', 'remoteId', item.sourceRoot, 'unknown-secret'])
                assert.ok(!serialized.includes(forbidden), forbidden);
            assert.ok(serialized.includes('__STUDIO_DATA_DIR__'));
        }
        finally {
            exported.close();
        }
        assert.deepEqual((await readdir(path.join(item.target, 'projects'))).sort(), ['episode1', 'episode2', 'root']);
        assert.equal(await readFile(path.join(item.target, 'projects/episode2/asset.txt'), 'utf8'), 'episode2');
        assert.deepEqual(await readdir(path.join(item.target, 'projects/root')), ['asset.txt']);
        assert.equal(item.database.prepare('SELECT COUNT(*) AS count FROM assistant_chat_messages').get()!.count, 1);
    }
    finally {
        item.database.close();
        await rm(item.root, { recursive: true, force: true });
    }
});
test('default seed selection chooses a root and includes its newer child episodes', async () => {
    const item = await fixture();
    try {
        item.database.prepare("UPDATE records SET payload=json_set(payload,'$.updatedAt','2100') WHERE id='root'").run();
        assert.equal((await prepareProjectSeed({ sourceRoot: item.sourceRoot, target: item.target })).projects, 3);
    }
    finally {
        item.database.close();
        await rm(item.root, { recursive: true, force: true });
    }
});
test('seed rejects unresolved group work and preserves the previously exported seed', async () => {
    const item = await fixture();
    try {
        await mkdir(item.target);
        await writeFile(path.join(item.target, 'previous.txt'), 'previous');
        item.put('task', 'unresolved', { projectId: 'episode1', status: 'cancelled', submissionState: 'submitted', remoteId: 'remote' });
        await assert.rejects(prepareProjectSeed({ sourceRoot: item.sourceRoot, target: item.target, projectId: 'root' }), /结果不明/);
        assert.equal(await readFile(path.join(item.target, 'previous.txt'), 'utf8'), 'previous');
    }
    finally {
        item.database.close();
        await rm(item.root, { recursive: true, force: true });
    }
});
test('seed refuses symlinked project files without replacing a prior export', async () => {
    const item = await fixture();
    try {
        await mkdir(item.target);
        await writeFile(path.join(item.target, 'previous.txt'), 'previous');
        await symlink(path.join(item.production, 'projects/other/asset.txt'), path.join(item.production, 'projects/root/leak.txt'));
        await assert.rejects(prepareProjectSeed({ sourceRoot: item.sourceRoot, target: item.target, projectId: 'root' }), /符号链接/);
        assert.equal(await readFile(path.join(item.target, 'previous.txt'), 'utf8'), 'previous');
    }
    finally {
        item.database.close();
        await rm(item.root, { recursive: true, force: true });
    }
});
test('seed detects source file changes during copying and keeps the previous export', async () => {
    const item = await fixture();
    try {
        await mkdir(item.target);
        await writeFile(path.join(item.target, 'previous.txt'), 'previous');
        const { prepareProjectSeed: prepare } = await seedModule;
        await assert.rejects(prepare({ sourceRoot: item.sourceRoot, target: item.target, projectId: 'root' }, { copy: async (source: string, destination: string) => {
                await copyFile(source, destination);
                await writeFile(source, 'changed after copying');
            } }), /文件已变化/);
        assert.equal(await readFile(path.join(item.target, 'previous.txt'), 'utf8'), 'previous');
        assert.ok(!(await readdir(item.root)).some(name => name.includes('.staging-')));
    }
    finally {
        item.database.close();
        await rm(item.root, { recursive: true, force: true });
    }
});
test('seed holds the source SQLite snapshot against concurrent database writers while media is copied', async () => {
    const item = await fixture();
    try {
        item.database.exec('PRAGMA busy_timeout=0');
        const { prepareProjectSeed: prepare } = await seedModule;
        let rejectedWrites = 0;
        await prepare({ sourceRoot: item.sourceRoot, target: item.target, projectId: 'root' }, { copy: async (source: string, destination: string) => {
                assert.throws(() => item.put('settings', 'concurrent', {}), /locked|busy/i);
                rejectedWrites++;
                await copyFile(source, destination);
            } });
        assert.equal(rejectedWrites, 3);
        item.put('settings', 'after-copy', {});
    }
    finally {
        item.database.close();
        await rm(item.root, { recursive: true, force: true });
    }
});
test('JUnit summary counts nested failure/error once, handles escaped file names and suite fallbacks', async () => {
    const { summarizeJUnit } = await summaryModule;
    const xml = '<testsuites><testsuite file="/repo/suite&amp;one.test.ts"><testcase name="ok"/><testcase name="bad"><failure message="a &gt; b">details</failure><error>more</error></testcase><testcase file="/repo/other&#46;test.ts"><skipped/></testcase></testsuite></testsuites>';
    const result = summarizeJUnit(xml, '/repo');
    assert.equal(result.total, 3);
    assert.deepEqual(result.byFile.get('suite&one.test.ts'), { total: 2, failed: 1, skipped: 0 });
    assert.deepEqual(result.byFile.get('other.test.ts'), { total: 1, failed: 0, skipped: 1 });
});
test('JUnit summary strips forbidden reporter controls without losing failure, error or skipped results', async () => {
    const { summarizeJUnit } = await summaryModule;
    const xml = '<testsuites><testsuite file="/repo/browser.test.ts"><testcase name="failure"><failure message="\u001b[31mtimeout\u001b[0m"><![CDATA[details\u0000\u000b]]></failure></testcase><testcase name="error"><error>\u001ferror\uffff</error></testcase><testcase name="skipped"><skipped message="\u001b[33munavailable"/></testcase><testcase name="passed"/></testsuite></testsuites>';
    const result = summarizeJUnit(xml, '/repo');
    assert.equal(result.total, 4);
    assert.deepEqual(result.byFile.get('browser.test.ts'), { total: 4, failed: 2, skipped: 1 });
    assert.throws(() => summarizeJUnit('<testsuite><testcase></testsuite>', '/repo'));
});
test('test options retain the explicit tests directory instead of discovering packaging scripts', async () => {
    const { resolveTestArguments } = await argumentsModule;
    assert.deepEqual(resolveTestArguments([]), ['--test-concurrency=2', 'tests/*.test.ts']);
    assert.deepEqual(resolveTestArguments(['--test-concurrency=2']), ['--test-concurrency=2', 'tests/*.test.ts']);
    assert.deepEqual(resolveTestArguments(['--test-concurrency=1']), ['--test-concurrency=1', 'tests/*.test.ts']);
    assert.deepEqual(resolveTestArguments(['tests/frame-content.test.ts', '--test-concurrency=3']), ['--test-concurrency=3', 'tests/frame-content.test.ts']);
    assert.deepEqual(resolveTestArguments(['tests/frame-content.test.ts']), ['--test-concurrency=2', 'tests/frame-content.test.ts']);
    assert.deepEqual(resolveTestArguments(['tests/frame-content.test.ts', '--test-name-pattern=dialogue']), ['--test-concurrency=2', '--test-name-pattern=dialogue', 'tests/frame-content.test.ts']);
    assert.throws(() => resolveTestArguments(['--test-reporter=spec']), /不支持的测试参数/);
    assert.throws(() => resolveTestArguments(['--test-concurrency', '2']), /不支持的测试参数/);
});
test('test entrypoint retains failing exit code and reports a failure in the file summary', async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'studio-test-report-')));
    try {
        const filename = path.join(root, 'intentional-failure.test.mjs');
        await writeFile(filename, "import test from 'node:test'; test('fails',()=>{throw new Error('intentional');});");
        const passing = path.join(root, 'success.test.mjs');
        await writeFile(passing, "import test from 'node:test'; test('passes',()=>{});");
        const environment = { ...process.env };
        delete environment.NODE_TEST_CONTEXT;
        let report = '';
        await assert.rejects(run(process.execPath, [path.join(repository, 'scripts/test.mjs'), filename, passing], { cwd: repository, env: environment }), (error: unknown) => {
            const result = error as {
                code: number;
                stdout: string;
            };
            assert.equal(result.code, 1);
            assert.match(result.stdout, /1 个用例，失败 1/);
            assert.match(result.stdout, /1 个用例，失败 0/);
            assert.match(result.stdout, /test-report-\d+-[a-f0-9-]+\.xml/);
            report = result.stdout.match(/JUnit 报告：([^\n]+)/)![1].trim();
            return true;
        });
        const { summarizeJUnit } = await summaryModule;
        const summary = summarizeJUnit(await readFile(report, 'utf8'), repository);
        assert.equal(summary.total, 2);
        assert.deepEqual(summary.byFile.get(path.relative(repository, filename)), { total: 1, failed: 1, skipped: 0 });
        assert.deepEqual(summary.byFile.get(path.relative(repository, passing)), { total: 1, failed: 0, skipped: 0 });
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
test('release configuration requires explicit credentials and version and leaves unsigned development configuration intact', async () => {
    const { releaseConfiguration } = await releaseModule;
    const metadata = { build: { mac: { identity: null, hardenedRuntime: false }, directories: { output: 'release' } } };
    assert.throws(() => releaseConfiguration(metadata, {}), /STUDIO_RELEASE_VERSION/);
    const environment = { STUDIO_RELEASE_VERSION: '1.2.3', CSC_NAME: 'Developer ID Application: Fixture (A123456789)', APPLE_TEAM_ID: 'A123456789', APPLE_ID: 'fixture@example.test', APPLE_APP_SPECIFIC_PASSWORD: 'test-only-password' };
    const config = releaseConfiguration(metadata, environment);
    assert.equal(config.forceCodeSigning, true);
    assert.equal(config.mac.hardenedRuntime, true);
    assert.equal(config.mac.notarize, true);
    assert.deepEqual(config.mac.target, ['dmg', 'zip']);
    assert.equal(config.extraMetadata.version, '1.2.3');
    assert.ok(!JSON.stringify(config).includes(environment.APPLE_APP_SPECIFIC_PASSWORD));
    assert.equal(metadata.build.mac.identity, null);
    assert.equal(metadata.build.mac.hardenedRuntime, false);
});
