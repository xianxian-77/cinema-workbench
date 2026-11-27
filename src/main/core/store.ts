import {DatabaseSync, type SQLInputValue, type SQLOutputValue} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {installRecordProjections} from './record-projections';

export class Store {
  private database: DatabaseSync;
  private readonly filename: string;
  private depth = 0;
  private functions = new Set<string>();
  private reader?: Worker;
  private closed = false;
  private readerSequence = 0;
  private readerRequests = new Map<number,{resolve:(value:unknown)=>void;reject:(error:Error)=>void}>();
  constructor(directory: string) {
    mkdirSync(directory, {recursive: true, mode: 0o700});
    this.filename = path.join(directory, 'studio.sqlite');
    this.database = new DatabaseSync(this.filename);
    this.database.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS records(kind TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id));');
    this.transaction(() => {
      for (const [name, field] of [['records_project', 'projectId'], ['records_task_status', 'status'], ['records_parent_project', 'parentProjectId']] as const) {
        const sql = `CREATE INDEX ${name} ON records(kind,CASE WHEN json_valid(payload) THEN json_extract(payload,'$.${field}') END)`;
        const existing = this.database.prepare('SELECT sql FROM sqlite_master WHERE type=\'index\' AND name=?').get(name) as {sql: string} | undefined;
        if (existing?.sql === sql) continue;
        this.database.exec(`DROP INDEX IF EXISTS ${name}`);
        this.database.exec(sql);
      }
      const taskUpdated = "CREATE INDEX records_task_updated ON records(kind,CASE WHEN json_valid(payload) THEN json_extract(payload,'$.updatedAt') END DESC,id DESC) WHERE kind='task'";
      const existingUpdated = this.database.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='records_task_updated'").get() as {sql: string} | undefined;
      if (existingUpdated?.sql !== taskUpdated) {
        this.database.exec('DROP INDEX IF EXISTS records_task_updated');
        this.database.exec(taskUpdated);
      }
      installRecordProjections(this.database);
    });
  }
  /** Register a connection-local projection once; closing SQLite releases its callback. */
  registerFunction(name: string, callback: (...args: SQLOutputValue[]) => SQLInputValue): void {
    if (this.functions.has(name)) return;
    this.database.function(name, {deterministic: true, directOnly: true, varargs: true}, callback);
    this.functions.add(name);
  }
  get<T>(kind: string, id: string): T | undefined {
    const result = this.database.prepare('SELECT payload FROM records WHERE kind=? AND id=?').get(kind, id) as {payload: string} | undefined;
    return result ? JSON.parse(result.payload) as T : undefined;
  }
  getAsync<T>(kind: string, id: string): Promise<T | undefined> {
    return this.readerRequest<T|undefined>({operation:'get',kind,rowId:id});
  }
  list<T>(kind: string): T[] {
    return (this.database.prepare('SELECT payload FROM records WHERE kind=? ORDER BY rowid DESC').all(kind) as {payload: string}[]).map(row => JSON.parse(row.payload) as T);
  }
  entries<T>(kind: string): Array<{id: string; value: T}> {
    return (this.database.prepare('SELECT id,payload FROM records WHERE kind=?').all(kind) as {id: string; payload: string}[]).map(row => ({id: row.id, value: JSON.parse(row.payload) as T}));
  }
  query<T>(sql: string, params: Array<string | number | null> = []): T[] {
    return this.database.prepare(sql).all(...params) as T[];
  }
  queryAsync<T>(sql:string,params:Array<string|number|null>=[]):Promise<T[]>{
    return this.readerRequest<T[]>({operation:'query',sql,params});
  }
  execute(sql: string, params: Array<string | number | null> = []): void {
    this.database.prepare(sql).run(...params);
  }
  put<T>(kind: string, id: string, value: T): void {
    this.database.prepare('INSERT INTO records(kind,id,payload) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET payload=excluded.payload').run(kind, id, JSON.stringify(value));
  }
  delete(kind: string, id: string): void {
    this.database.prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, id);
  }
  /**
   * 事务边界。支持嵌套：内层用 SAVEPOINT，回滚只撤销内层写入，
   * 避免出现 "cannot start a transaction within a transaction" 导致整条调用链失败。
   */
  transaction<T>(operation: () => T): T {
    const nested = this.depth > 0;
    const name = `sp_${this.depth}`;
    if (nested) this.database.exec(`SAVEPOINT ${name}`);
    else this.database.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const value = operation();
      if (nested) this.database.exec(`RELEASE ${name}`);
      else this.database.exec('COMMIT');
      return value;
    } catch (error) {
      try {
        if (nested) this.database.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
        else this.database.exec('ROLLBACK');
      } catch {}
      throw error;
    } finally {
      this.depth--;
    }
  }
  private readerRequest<T>(message:Record<string,unknown>):Promise<T>{
    if(this.closed)return Promise.reject(new Error('数据库已关闭'));
    const worker=this.ensureReader(),id=++this.readerSequence;
    return new Promise<T>((resolve,reject)=>{
      this.readerRequests.set(id,{resolve:value=>resolve(value as T),reject});
      worker.postMessage({...message,id});
    });
  }
  private ensureReader():Worker{
    if(this.closed)throw new Error('数据库已关闭');
    if(this.reader)return this.reader;
    const worker=new Worker(path.join(__dirname,'database-reader.mjs'),{workerData:{filename:this.filename}});
    worker.on('message',(message:{id:number;result?:unknown;error?:string})=>{
      const pending=this.readerRequests.get(message.id);
      if(!pending)return;
      this.readerRequests.delete(message.id);
      if(message.error)pending.reject(new Error(message.error));
      else pending.resolve(message.result);
    });
    const fail=(error:Error)=>{
      for(const pending of this.readerRequests.values())pending.reject(error);
      this.readerRequests.clear();
      this.reader=undefined;
    };
    worker.on('error',fail);
    worker.on('exit',code=>{if(code!==0)fail(new Error(`数据库读取线程已退出（${code}）`));});
    this.reader=worker;
    return worker;
  }
  close(): void {
    if(this.closed||this.depth!==0)return;
    this.closed=true;
    if(this.reader){
      this.reader.terminate();
      this.reader=undefined;
    }
    for(const pending of this.readerRequests.values())pending.reject(new Error('数据库已关闭'));
    this.readerRequests.clear();
    this.database.close();
    this.functions.clear();
  }
}
