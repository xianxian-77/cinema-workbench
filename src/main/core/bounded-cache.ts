export class BoundedCache<Key, Value> {
  private entries = new Map<Key, {value: Value; accessedAt: number}>();
  constructor(private maximum: number, private ttlMs = Infinity, private now = Date.now) {
    if (!Number.isInteger(maximum) || maximum < 1) throw new Error('Cache capacity must be positive');
  }
  get size(): number {this.prune(); return this.entries.size;}
  get(key: Key): Value | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() - entry.accessedAt >= this.ttlMs) {this.entries.delete(key); return undefined;}
    this.entries.delete(key);
    this.entries.set(key, {...entry, accessedAt: this.now()});
    return entry.value;
  }
  has(key: Key): boolean {return this.get(key) !== undefined;}
  set(key: Key, value: Value): this {
    this.entries.delete(key);
    this.entries.set(key, {value, accessedAt: this.now()});
    this.prune();
    return this;
  }
  delete(key: Key): boolean {return this.entries.delete(key);}
  clear(): void {this.entries.clear();}
  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) if (now - entry.accessedAt >= this.ttlMs) this.entries.delete(key);
    while (this.entries.size > this.maximum) this.entries.delete(this.entries.keys().next().value!);
  }
}
