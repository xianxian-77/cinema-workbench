import type {LogEntry, TrainingJob} from '../../shared/types';
import type {Store} from './store';

export class TrainingRepository {
  private initialized = new Set<string>();
  constructor(private store: Pick<Store,'execute'|'query'|'get'|'put'|'delete'|'list'|'transaction'>) {
    store.execute('CREATE TABLE IF NOT EXISTS training_logs(sequence INTEGER PRIMARY KEY AUTOINCREMENT,job_id TEXT NOT NULL,payload TEXT NOT NULL)');
    store.execute('CREATE INDEX IF NOT EXISTS training_logs_job ON training_logs(job_id,sequence)');
  }
  private migrate(id: string): void {
    if (this.initialized.has(id)) return;
    this.store.transaction(() => {
      const existing = this.store.query<{count: number}>('SELECT count(*) AS count FROM training_logs WHERE job_id=?', [id])[0].count;
      if (!existing) for (const entry of this.store.get<TrainingJob>('job', id)?.logs || []) this.insert(id, entry);
    });
    this.initialized.add(id);
  }
  private insert(id: string, entry: LogEntry): void {
    this.store.execute('INSERT INTO training_logs(job_id,payload) VALUES(?,?)', [id, JSON.stringify(entry)]);
  }
  get(id: string): TrainingJob | undefined {
    const job = this.store.get<TrainingJob>('job', id);
    if (!job) return;
    const logs = this.store.query<{payload: string}>('SELECT payload FROM (SELECT sequence,payload FROM training_logs WHERE job_id=? ORDER BY sequence DESC LIMIT 600) ORDER BY sequence', [id]);
    const entries: LogEntry[] = logs.length ? logs.map(row => JSON.parse(row.payload)) : job.logs;
    const updatedAt = entries.at(-1)?.at;
    return {...job, ...(updatedAt && updatedAt > job.updatedAt ? {updatedAt} : {}), logs: entries};
  }
  list(includeLogs = false): TrainingJob[] {const records = this.store.list<TrainingJob>('job'); return includeLogs ? records.map(job => this.get(job.id)!) : records;}
  save(job: TrainingJob): void {
    this.migrate(job.id);
    this.store.put('job', job.id, {...job, logs: []});
  }
  append(id: string, entry: LogEntry): void {
    this.migrate(id);
    this.store.transaction(() => {
      this.insert(id, entry);
      this.store.execute('DELETE FROM training_logs WHERE job_id=? AND sequence NOT IN (SELECT sequence FROM training_logs WHERE job_id=? ORDER BY sequence DESC LIMIT 600)', [id, id]);
    });
  }
  delete(id: string): void {
    this.store.transaction(() => {this.store.execute('DELETE FROM training_logs WHERE job_id=?', [id]); this.store.delete('job', id);});
    this.initialized.delete(id);
  }
}
