export interface ProductionLifecyclePort {
  pendingRemoteIds(): string[];
  closeStore(): void;
}

export interface ProductionBackgroundWork {
  tickAssistant(): Promise<void>;
  tickAutomation(): void;
  pollNotifications(): Promise<void>;
  queryTask(id: string): Promise<unknown>;
  onError(scope: string, error: unknown): void;
}

export class ProductionLifecycle {
  readonly active = new Map<string, AbortController>();
  readonly queryControllers = new Map<string, AbortController>();
  readonly busyProjects = new Set<string>();
  readonly busyScopes = new Set<string>();
  private closing = false;
  private databaseClosed = false;
  private chatPending = 0;
  private polling = false;
  private readonly querying = new Set<string>();
  private timers: Array<ReturnType<typeof setInterval>> = [];

  constructor(private persistence: ProductionLifecyclePort, private workersBusy: () => boolean) {}

  get closed(): boolean {
    return this.closing;
  }

  get storeClosed(): boolean {
    return this.databaseClosed;
  }

  beginChat(): void {
    this.chatPending++;
  }

  endChat(): void {
    this.chatPending--;
    this.closeStoreWhenIdle();
  }

  closeStoreWhenIdle = (): void => {
    if (!this.closing || this.databaseClosed || this.active.size || this.queryControllers.size ||
      this.busyProjects.size || this.busyScopes.size || this.chatPending || this.polling ||
      this.querying.size || this.workersBusy()) return;
    this.databaseClosed = true;
    this.persistence.closeStore();
  };

  async poll(work: ProductionBackgroundWork): Promise<void> {
    if (this.closing || this.databaseClosed || this.polling) return;
    this.polling = true;
    try {
      await work.tickAssistant().catch(error => work.onError('assistant.tick', error));
      if (this.closing || this.databaseClosed) return;
      for (const id of this.persistence.pendingRemoteIds()) {
        if (this.querying.has(id)) continue;
        this.querying.add(id);
        void work.queryTask(id).catch(error => work.onError('tasks.query', error)).finally(() => {
          this.querying.delete(id);
          this.closeStoreWhenIdle();
        });
      }
      await work.pollNotifications();
    } finally {
      this.polling = false;
      this.closeStoreWhenIdle();
    }
  }

  start(work: ProductionBackgroundWork): void {
    if (this.closing || this.timers.length) return;
    const poll = () => {
      void this.poll(work).catch(error => work.onError('tasks.poll', error));
    };
    const automatic = setInterval(() => {
      if (!this.closing) work.tickAutomation();
    }, 2000);
    const tasks = setInterval(poll, 10000);
    automatic.unref();
    tasks.unref();
    this.timers = [automatic, tasks];
    poll();
  }

  close(stopWorkers: () => void): void {
    if (this.closing) return;
    this.closing = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    stopWorkers();
    for (const controller of this.active.values()) controller.abort();
    for (const controller of this.queryControllers.values()) controller.abort();
    this.closeStoreWhenIdle();
  }
}
