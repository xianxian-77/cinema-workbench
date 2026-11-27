import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface ConversationBudget {
  turns: number;
  submittedCharacters: number;
  inputTokens: number;
}
export interface ConversationCheckpoint extends Partial<ConversationBudget> { version: 1; identity: string; threadId: string; updatedAt: string; }
export const conversationLimits = {turns: 16, submittedCharacters: 96000, inputTokens: 32000} as const;
const activeConversations = new Map<string, Promise<unknown>>();

export function conversationIdentity(endpoint: string, model: string, directory: string, contextVersion = 'workbench-v1') {
  return createHash('sha256').update(JSON.stringify([endpoint, model, path.resolve(directory), contextVersion])).digest('hex');
}

export function conversationFile(configDirectory: string, identity: string) {
  return path.join(configDirectory, 'workbench-conversations', `${identity}.json`);
}

export async function readConversationCheckpoint(filename: string, identity: string): Promise<ConversationCheckpoint | undefined> {
  try {
    const checkpoint = JSON.parse(await fs.readFile(filename, 'utf8')) as ConversationCheckpoint;
    if (!checkpoint || typeof checkpoint !== 'object') return undefined;
    if (checkpoint.version !== 1 || checkpoint.identity !== identity || typeof checkpoint.threadId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(checkpoint.threadId)) return undefined;
    for (const field of ['turns', 'submittedCharacters', 'inputTokens'] as const) {
      const value = checkpoint[field];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) return undefined;
    }
    return checkpoint;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export function conversationNeedsRefresh(checkpoint: ConversationCheckpoint): boolean {
  return (checkpoint.turns || 0) >= conversationLimits.turns ||
    (checkpoint.submittedCharacters || 0) >= conversationLimits.submittedCharacters ||
    (checkpoint.inputTokens || 0) >= conversationLimits.inputTokens;
}

export async function writeConversation(filename: string, identity: string, threadId: string, budget: Partial<ConversationBudget> = {}) {
  await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify({ version: 1, identity, threadId, updatedAt: new Date().toISOString(), ...budget } satisfies ConversationCheckpoint), { mode: 0o600 });
    await fs.rename(temporary, filename);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function withConversation<T>(key: string, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  const previous = activeConversations.get(key);
  const running = (async () => {
    if (previous) await previous.catch(() => undefined);
    signal?.throwIfAborted();
    return work();
  })();
  activeConversations.set(key, running);
  try { return await running; }
  finally { if (activeConversations.get(key) === running) activeConversations.delete(key); }
}

export function missingConversation(error: unknown) {
  return /(?:no (?:saved )?(?:session|thread|rollout) (?:found|exists)|(?:session|thread|rollout)(?: with (?:id )?[^\s:]+)? (?:was )?not found|failed to (?:find|locate) (?:session|thread|rollout))/i.test(error instanceof Error ? error.message : String(error));
}
