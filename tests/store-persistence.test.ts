import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import { Store } from '../src/main/core/store';

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-store-'));
  const store = new Store(directory);
  return {
    directory, store,
    close: async () => {
      try {store.close();} catch {}
      await fs.rm(directory, {recursive: true, force: true});
    },
  };
}

test('存储写入后可以按种类和标识读回同样的值', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'p1', {id: 'p1', title: '测试'});
    assert.deepEqual(f.store.get('project', 'p1'), {id: 'p1', title: '测试'});
  } finally { await f.close(); }
});

test('存储读取不存在的标识时返回 undefined 而不是抛错', async () => {
  const f = await fixture();
  try {
    assert.equal(f.store.get('project', 'missing'), undefined);
  } finally { await f.close(); }
});

test('存储对同一标识重复写入会覆盖旧值', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'p1', {title: '旧标题'});
    f.store.put('project', 'p1', {title: '新标题'});
    assert.deepEqual(f.store.get('project', 'p1'), {title: '新标题'});
  } finally { await f.close(); }
});

test('存储按种类隔离，同样的标识在不同种类下互不覆盖', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'shared', {kind: '项目'});
    f.store.put('task', 'shared', {kind: '任务'});
    assert.deepEqual(f.store.get('project', 'shared'), {kind: '项目'});
    assert.deepEqual(f.store.get('task', 'shared'), {kind: '任务'});
  } finally { await f.close(); }
});

test('存储列出同一种类的全部记录', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'p1', {id: 'p1'});
    f.store.put('project', 'p2', {id: 'p2'});
    f.store.put('task', 't1', {id: 't1'});
    assert.equal(f.store.list('project').length, 2);
    assert.equal(f.store.list('task').length, 1);
  } finally { await f.close(); }
});

test('存储条目列表同时返回标识与值', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'p1', {id: 'p1'});
    const entries = f.store.entries('project');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, 'p1');
    assert.deepEqual(entries[0].value, {id: 'p1'});
  } finally { await f.close(); }
});

test('存储删除记录后不再返回该记录', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'p1', {id: 'p1'});
    f.store.delete('project', 'p1');
    assert.equal(f.store.get('project', 'p1'), undefined);
  } finally { await f.close(); }
});

test('存储删除不存在的记录不会抛错', async () => {
  const f = await fixture();
  try {
    f.store.delete('project', 'missing');
    assert.equal(f.store.get('project', 'missing'), undefined);
  } finally { await f.close(); }
});

test('存储事务成功时提交全部写入', async () => {
  const f = await fixture();
  try {
    const result = f.store.transaction(() => {
      f.store.put('project', 'p1', {id: 'p1'});
      f.store.put('task', 't1', {id: 't1'});
      return 'done';
    });
    assert.equal(result, 'done');
    assert.equal(f.store.get<{ id: string }>('project', 'p1')?.id, 'p1');
    assert.equal(f.store.get<{ id: string }>('task', 't1')?.id, 't1');
  } finally { await f.close(); }
});

test('存储事务在操作抛错时回滚全部写入', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'kept', {id: 'kept'});
    assert.throws(() => f.store.transaction(() => {
      f.store.put('project', 'rolled-back', {id: 'rolled-back'});
      throw new Error('中途失败');
    }), /中途失败/);
    assert.equal(f.store.get('project', 'rolled-back'), undefined);
    assert.equal(f.store.get<{ id: string }>('project', 'kept')?.id, 'kept');
  } finally { await f.close(); }
});

test('nested transactions recover from an inner operation failure and commit the outer work', async () => {
  const f = await fixture();
  const failure = new Error('inner operation failed');
  try {
    const result = f.store.transaction(() => {
      f.store.put('project', 'outer', {kept: true});
      assert.throws(() => f.store.transaction(() => {
        f.store.put('project', 'inner-failed', {kept: false});
        throw failure;
      }), error => error === failure);
      assert.equal(f.store.get('project', 'inner-failed'), undefined);
      assert.equal(f.store.transaction(() => {
        f.store.put('project', 'inner-recovered', {kept: true});
        return 'inner result';
      }), 'inner result');
      f.store.close();
      assert.deepEqual(f.store.get('project', 'outer'), {kept: true});
      return 'outer result';
    });
    assert.equal(result, 'outer result');
    assert.deepEqual(f.store.get('project', 'inner-recovered'), {kept: true});
    f.store.close();
    assert.throws(() => f.store.get('project', 'outer'), /not open|closed/i);
  } finally { await f.close(); }
});

test('an outer operation failure rolls back successful nested writes and permits a new transaction', async () => {
  const f = await fixture();
  const failure = new Error('outer operation failed');
  try {
    assert.throws(() => f.store.transaction(() => {
      f.store.put('project', 'outer-failed', {kept: false});
      f.store.transaction(() => f.store.put('project', 'inner-success', {kept: false}));
      throw failure;
    }), error => error === failure);
    assert.equal(f.store.get('project', 'outer-failed'), undefined);
    assert.equal(f.store.get('project', 'inner-success'), undefined);
    f.store.transaction(() => f.store.transaction(() => f.store.put('project', 'recovered', {kept: true})));
    assert.deepEqual(f.store.get('project', 'recovered'), {kept: true});
  } finally { await f.close(); }
});

test('a real SQLite COMMIT failure rolls back writes and preserves nested transactions and close', async () => {
  const f = await fixture();
  try {
    f.store.execute('PRAGMA foreign_keys=ON');
    f.store.execute('CREATE TABLE transaction_parent(id INTEGER PRIMARY KEY)');
    f.store.execute('CREATE TABLE transaction_child(parent_id INTEGER REFERENCES transaction_parent(id) DEFERRABLE INITIALLY DEFERRED)');
    f.store.put('project', 'previous', {kept: true});
    let operationCompleted = false;
    assert.throws(() => f.store.transaction(() => {
      f.store.put('project', 'rolled-back', {kept: false});
      f.store.execute('INSERT INTO transaction_child VALUES(99)');
      operationCompleted = true;
    }), /FOREIGN KEY constraint failed/);
    assert.equal(operationCompleted, true);
    assert.equal(f.store.get('project', 'rolled-back'), undefined);
    assert.deepEqual(f.store.query('SELECT * FROM transaction_child'), []);
    assert.deepEqual(f.store.get('project', 'previous'), {kept: true});
    f.store.transaction(() => f.store.transaction(() => f.store.put('project', 'recovered', {kept: true})));
    assert.deepEqual(f.store.get('project', 'recovered'), {kept: true});
    f.store.close();
    assert.throws(() => f.store.get('project', 'recovered'), /not open|closed/i);
    const reopened = new Store(f.directory);
    try {
      assert.deepEqual(reopened.get('project', 'recovered'), {kept: true});
      assert.equal(reopened.get('project', 'rolled-back'), undefined);
    } finally { reopened.close(); }
  } finally { await f.close(); }
});

test('a failed SAVEPOINT RELEASE preserves the original error and permits outer recovery', async t => {
  const f = await fixture();
  const failure = new Error('release failed');
  const originalExec = DatabaseSync.prototype.exec;
  let releasePending = true;
  t.mock.method(DatabaseSync.prototype, 'exec', function(this: DatabaseSync, sql: string) {
    if (releasePending && sql === 'RELEASE sp_1') {
      releasePending = false;
      throw failure;
    }
    return originalExec.call(this, sql);
  });
  try {
    f.store.transaction(() => {
      f.store.put('project', 'outer', {kept: true});
      assert.throws(() => f.store.transaction(() => {
        f.store.put('project', 'inner-failed', {kept: false});
      }), error => error === failure);
      assert.equal(releasePending, false);
      assert.equal(f.store.get('project', 'inner-failed'), undefined);
      f.store.transaction(() => f.store.put('project', 'inner-recovered', {kept: true}));
    });
    assert.deepEqual(f.store.get('project', 'outer'), {kept: true});
    assert.deepEqual(f.store.get('project', 'inner-recovered'), {kept: true});
    f.store.close();
    assert.throws(() => f.store.get('project', 'outer'), /not open|closed/i);
  } finally { await f.close(); }
});

test('存储重新打开同一目录后能读回之前写入的值', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'p1', {id: 'p1', title: '持久化'});
    f.store.close();
    const reopened = new Store(f.directory);
    assert.deepEqual(reopened.get('project', 'p1'), {id: 'p1', title: '持久化'});
    reopened.close();
  } finally { await f.close(); }
});
test('存储记录内容损坏为非法 JSON 时读取会抛出明确错误', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'p1', {id: 'p1'});
    // 直接篡改记录载荷，模拟写入过程中断导致的半条记录。
    f.store.execute('UPDATE records SET payload=? WHERE kind=? AND id=?', ['not-json', 'project', 'p1']);
    assert.throws(() => f.store.get('project', 'p1'), SyntaxError);
  } finally { await f.close(); }
});

test('存储列出记录时遇到损坏载荷会抛出明确错误', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'p1', {id: 'p1'});
    f.store.execute('UPDATE records SET payload=? WHERE kind=? AND id=?', ['not-json', 'project', 'p1']);
    assert.throws(() => f.store.list('project'), SyntaxError);
  } finally { await f.close(); }
});

test('存储数据库文件损坏时重新打开会明确报错而不是静默丢数据', async () => {
  const f = await fixture();
  try {
    f.store.put('project', 'p1', {id: 'p1'});
    f.store.close();
    await fs.writeFile(path.join(f.directory, 'studio.sqlite'), 'this is not a sqlite database');
    assert.throws(() => new Store(f.directory), /malformed|not a database/i);
  } finally { await f.close(); }
});

test('存储的自定义查询按传入参数执行', async () => {
  const f = await fixture();
  try {
    f.store.put('task', 't1', {id: 't1', status: 'completed'});
    f.store.put('task', 't2', {id: 't2', status: 'failed'});
    const rows = f.store.query<{id: string}>('SELECT id FROM records WHERE kind=? AND payload LIKE ?', ['task', '%failed%']);
    assert.deepEqual(rows.map(row => row.id), ['t2']);
  } finally { await f.close(); }
});

test('存储的自定义写入语句可以新增表与列', async () => {
  const f = await fixture();
  try {
    f.store.execute('CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, body TEXT)');
    f.store.execute('INSERT OR REPLACE INTO notes(id, body) VALUES(?, ?)', ['n1', '内容']);
    const rows = f.store.query<{body: string}>('SELECT body FROM notes WHERE id=?', ['n1']);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].body, '内容');
  } finally { await f.close(); }
});

test('存储在目录不存在时自动创建目录与数据库', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-store-nested-'));
  const nested = path.join(directory, 'a', 'b', 'c');
  try {
    const store = new Store(nested);
    store.put('project', 'p1', {id: 'p1'});
    assert.deepEqual(store.get('project', 'p1'), {id: 'p1'});
    store.close();
    assert.equal((await fs.stat(path.join(nested, 'studio.sqlite'))).isFile(), true);
  } finally { await fs.rm(directory, {recursive: true, force: true}); }
});

test('历史坏 JSON 不阻止安全索引迁移，重复启动不重建现有正确索引或丢记录', async () => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-store-legacy-'));
  const legacy=new DatabaseSync(path.join(directory,'studio.sqlite'));
  legacy.exec('CREATE TABLE records(kind TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id))');
  legacy.prepare('INSERT INTO records VALUES(?,?,?)').run('project','broken','not-json');
  legacy.prepare('INSERT INTO records VALUES(?,?,?)').run('task','kept',JSON.stringify({projectId:'root',status:'pending'}));
  legacy.close();
  let store:Store|undefined;
  try {
    store=new Store(directory);
    const indexes=store.query<{name:string;sql:string}>("SELECT name,sql FROM sqlite_master WHERE type='index' AND name LIKE 'records_%' ORDER BY name");
    assert.equal(indexes.length,4);
    assert.ok(indexes.every(index=>index.sql.includes('CASE WHEN json_valid(payload)')));
    assert.throws(()=>store!.get('project','broken'),SyntaxError);
    const version=store.query<{schema_version:number}>('PRAGMA schema_version')[0].schema_version;
    store.close();store=new Store(directory);
    assert.equal(store.query<{schema_version:number}>('PRAGMA schema_version')[0].schema_version,version);
    assert.deepEqual(store.get('task','kept'),{projectId:'root',status:'pending'});
    assert.throws(()=>store!.get('project','broken'),SyntaxError);
    const plan=store.query<{detail:string}>("EXPLAIN QUERY PLAN SELECT id FROM records WHERE kind='task' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.projectId') END=?",['root']);
    assert.ok(plan.some(row=>row.detail.includes('records_project')&&row.detail.includes('<expr>=?')));
  } finally {store?.close();await fs.rm(directory,{recursive:true,force:true});}
});

test('迁移替换同名旧 JSON 索引，后续损坏载荷仍可被明确读取报错', async () => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'studio-store-index-upgrade-'));
  const legacy=new DatabaseSync(path.join(directory,'studio.sqlite'));
  legacy.exec("CREATE TABLE records(kind TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id)); CREATE INDEX records_project ON records(kind,json_extract(payload,'$.projectId'));");
  legacy.prepare('INSERT INTO records VALUES(?,?,?)').run('task','kept',JSON.stringify({projectId:'root'}));legacy.close();
  const store=new Store(directory);
  try {
    assert.match(store.query<{sql:string}>("SELECT sql FROM sqlite_master WHERE name='records_project'")[0].sql,/CASE WHEN json_valid/);
    store.execute("UPDATE records SET payload='not-json' WHERE kind='task' AND id='kept'");
    assert.throws(()=>store.get('task','kept'),SyntaxError);
  } finally {store.close();await fs.rm(directory,{recursive:true,force:true});}
});
