export class MediaUrlResource {
  private urls = new Map<string, string>();
  private pending = new Map<string, Promise<string>>();

  constructor(private readonly loader: (projectId: string, path: string) => Promise<string>, private readonly capacity = 300) {}

  private key(projectId: string, path: string) { return JSON.stringify([projectId, path]); }

  peek(projectId: string, path: string) { return this.urls.get(this.key(projectId, path)); }

  acquire(projectId: string, path: string): Promise<string> {
    const key = this.key(projectId, path);
    const cached = this.urls.get(key);
    if (cached) return Promise.resolve(cached);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const operation = this.loader(projectId, path).then(url => {
      this.urls.delete(key);
      this.urls.set(key, url);
      while (this.urls.size > this.capacity) this.urls.delete(this.urls.keys().next().value!);
      return url;
    }).finally(() => {
      if (this.pending.get(key) === operation) this.pending.delete(key);
    });
    this.pending.set(key, operation);
    return operation;
  }

  reacquire(projectId: string, path: string, failedUrl: string) {
    const key = this.key(projectId, path);
    if (this.urls.get(key) === failedUrl) this.urls.delete(key);
    return this.acquire(projectId, path);
  }
}
