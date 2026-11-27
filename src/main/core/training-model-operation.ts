import {modelRateLimit, type ModelRetryReason} from '../../shared/model/backoff';

export class TransientModelFailure extends Error {
  constructor(message: string, readonly reason: ModelRetryReason, readonly delayMs: number) {super(message);}
}
export async function modelOperation<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {return await operation();}
  catch (error) {
    if (signal.aborted) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const transient = modelRateLimit(error);
    if (transient?.kind === 'temporary') throw new TransientModelFailure(message, transient.reason || 'rate-limit', transient.delayMs);
    if (error instanceof Error && (error.name === 'TimeoutError' || /operation was aborted due to timeout|fetch failed/i.test(message))) throw new TransientModelFailure(message, 'network', 0);
    throw error;
  }
}
