import type {Store} from '../core/store';
import {ensure} from '../core/files';
import type {AssistantChat, AssistantChatListPage, AssistantChatMessage} from '../../shared/assistant-conversations';
import {assistantChatListWindowLimit} from '../../shared/assistant-conversations';

const initialized = new WeakSet<object>();
export function initializeChatStorage(store: Pick<Store,'execute'>): void {
  if (initialized.has(store)) return;
  store.execute('CREATE TABLE IF NOT EXISTS assistant_chat_messages(conversation_id TEXT NOT NULL,id TEXT NOT NULL,sequence INTEGER NOT NULL,role TEXT NOT NULL,request_id TEXT,body TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(conversation_id,id),UNIQUE(conversation_id,sequence))');
  store.execute('CREATE INDEX IF NOT EXISTS assistant_chat_message_request ON assistant_chat_messages(conversation_id,request_id,role)');
  store.execute("CREATE INDEX IF NOT EXISTS assistant_chat_scope ON records(kind,json_extract(payload,'$.projectId'),json_extract(payload,'$.archivedAt'),json_extract(payload,'$.updatedAt') DESC,id DESC) WHERE kind='assistant-chat'");
  initialized.add(store);
}

type ChatMessageIndexPort = Pick<Store,'execute'|'get'|'put'|'transaction'>;
type ChatMessageQueryPort = ChatMessageIndexPort & Pick<Store,'query'>;

export function ensureChatMessages(store: ChatMessageIndexPort, id: string): void {
  initializeChatStorage(store);
  if (store.get('assistant-chat-message-index', id)) return;
  const legacy = store.get<{messages: AssistantChatMessage[]}>('assistant-chat-messages', id)?.messages || [];
  store.transaction(() => {
    legacy.forEach((message, sequence) => insertChatMessage(store, id, sequence + 1, message));
    store.put('assistant-chat-message-index', id, {version: 1});
  });
}

export function insertChatMessage(store: Pick<Store,'execute'>, id: string, sequence: number, message: AssistantChatMessage): void {
  store.execute('INSERT INTO assistant_chat_messages(conversation_id,id,sequence,role,request_id,body,payload) VALUES(?,?,?,?,?,?,?)', [id, message.id, sequence, message.role, message.requestId || null, message.text, JSON.stringify(message)]);
}

export function updateChatMessage(store: Pick<Store,'execute'|'get'|'put'>, id: string, message: AssistantChatMessage): void {
  store.execute('UPDATE assistant_chat_messages SET body=?,payload=? WHERE conversation_id=? AND id=?', [message.text, JSON.stringify(message), id, message.id]);
  const conversation = store.get<AssistantChat>('assistant-chat', id);
  if (conversation) store.put('assistant-chat', id, {...conversation, messageRevision: (conversation.messageRevision || 0) + 1});
}

export function findChatMessage(store: ChatMessageQueryPort, id: string, role: 'user' | 'assistant', requestId?: string, body?: string): AssistantChatMessage | undefined {
  ensureChatMessages(store, id);
  const row = store.query<{payload: string}>('SELECT payload FROM assistant_chat_messages WHERE conversation_id=? AND role=?' + (requestId ? ' AND request_id=?' : '') + (body !== undefined ? ' AND body=?' : '') + ' ORDER BY sequence DESC LIMIT 1', [id, role, ...(requestId ? [requestId] : []), ...(body !== undefined ? [body] : [])])[0];
  return row ? JSON.parse(row.payload) as AssistantChatMessage : undefined;
}

export function precedingVideoDiscussion(store: ChatMessageQueryPort, conversationId: string, currentRequestId: string, taskId: string) {
  ensureChatMessages(store, conversationId);
  // Only the immediately preceding user turn can supply context for “按刚才说的改”.
  const previous = store.query<{requestId: string; user: string; taskId: string; kind: string}>(`
    SELECT request_id AS requestId, substr(body,1,1500) AS user, json_extract(payload,'$.reference.revisionId') AS taskId,
           json_extract(payload,'$.reference.kind') AS kind FROM assistant_chat_messages
    WHERE conversation_id=? AND role='user' AND sequence<(
      SELECT sequence FROM assistant_chat_messages WHERE conversation_id=? AND role='user' AND request_id=? LIMIT 1
    ) ORDER BY sequence DESC LIMIT 1`, [conversationId, conversationId, currentRequestId])[0];
  if (previous?.kind !== 'video' || previous.taskId !== taskId) return undefined;
  const reply = store.query<{assistant: string}>(`SELECT substr(body,1,1500) AS assistant FROM assistant_chat_messages
    WHERE conversation_id=? AND request_id=? AND role='assistant' ORDER BY sequence DESC LIMIT 1`, [conversationId, previous.requestId])[0];
  return {user: previous.user.split('\n\n〔引用产出〕', 1)[0], assistant: reply?.assistant};
}

export function readChatMessagePage(store: ChatMessageQueryPort, id: string, before?: string): {messages: AssistantChatMessage[]; before?: string} {
  ensureChatMessages(store, id);
  const sequence = before ? store.query<{sequence: number}>('SELECT sequence FROM assistant_chat_messages WHERE conversation_id=? AND id=?', [id, before])[0]?.sequence : undefined;
  ensure(!before || sequence !== undefined, '历史位置已失效，请重新打开对话');
  const rows = store.query<{payload: string; sequence: number}>('SELECT payload,sequence FROM assistant_chat_messages WHERE conversation_id=?' + (sequence !== undefined ? ' AND sequence<?' : '') + ' ORDER BY sequence DESC LIMIT 61', [id, ...(sequence !== undefined ? [sequence] : [])]);
  const hasOlder = rows.length > 60;
  const messages = rows.slice(0, 60).reverse().map(row => ({...JSON.parse(row.payload) as AssistantChatMessage, sequence: row.sequence}));
  return {messages, before: hasOlder ? messages[0].id : undefined};
}

export function queryChatList(store: Pick<Store,'execute'|'query'>, input: {projectId?: string; archived?: boolean; query?: string; cursor?: string; limit?: number; retainedIds?: string[]}): AssistantChatListPage {
  initializeChatStorage(store);
  const limit = Math.max(1, Math.min(40, Math.floor(input.limit || 30)));
  const clauses = ["c.kind='assistant-chat'", input.archived ? "json_extract(c.payload,'$.archivedAt') IS NOT NULL" : "json_extract(c.payload,'$.archivedAt') IS NULL"];
  const params: Array<string | number | null> = [];
  if (input.projectId) {clauses.push("json_extract(c.payload,'$.projectId')=?"); params.push(input.projectId);}
  const search = input.query?.trim().toLocaleLowerCase();
  if (search) {
    clauses.push("(instr(lower(json_extract(c.payload,'$.title') || char(10) || json_extract(c.payload,'$.preview')),?)>0 OR EXISTS(SELECT 1 FROM assistant_chat_messages m WHERE m.conversation_id=c.id AND instr(lower(m.body),?)>0) OR (NOT EXISTS(SELECT 1 FROM records i WHERE i.kind='assistant-chat-message-index' AND i.id=c.id) AND EXISTS(SELECT 1 FROM records legacy,json_each(legacy.payload,'$.messages') item WHERE legacy.kind='assistant-chat-messages' AND legacy.id=c.id AND instr(lower(json_extract(item.value,'$.text')),?)>0)))");
    params.push(search, search, search);
  }
  if (input.cursor) {
    let cursor: {at?: unknown; id?: unknown};
    try {cursor = JSON.parse(input.cursor);} catch {throw new Error('对话分页位置无效，请刷新列表');}
    ensure(typeof cursor.at === 'string' && typeof cursor.id === 'string', '对话分页位置无效，请刷新列表');
    clauses.push("(json_extract(c.payload,'$.updatedAt')<? OR (json_extract(c.payload,'$.updatedAt')=? AND c.id<?))");
    params.push(cursor.at, cursor.at, cursor.id);
  }
  const rows = store.query<{payload: string}>('SELECT c.payload FROM records c WHERE ' + clauses.join(' AND ') + " ORDER BY json_extract(c.payload,'$.updatedAt') DESC,c.id DESC LIMIT ?", [...params, limit + 1]);
  const conversations = rows.slice(0, limit).map(row => JSON.parse(row.payload) as AssistantChat);
  const retainedIds = !input.cursor && input.retainedIds?.length ? [...new Set(input.retainedIds.filter(id => typeof id === 'string' && id.length > 0 && id.length <= 100))].slice(0, assistantChatListWindowLimit) : [];
  if (retainedIds.length) {
    const retained = store.query<{payload: string}>('SELECT c.payload FROM records c WHERE ' + clauses.join(' AND ') + ' AND c.id IN(SELECT value FROM json_each(?))', [...params, JSON.stringify(retainedIds)]).map(row => JSON.parse(row.payload) as AssistantChat);
    const merged = [...new Map([...retained, ...conversations].map(chat => [chat.id, chat])).values()].sort((first, second) => second.updatedAt.localeCompare(first.updatedAt) || second.id.localeCompare(first.id)).slice(0, assistantChatListWindowLimit);
    const tail = merged.at(-1);
    if (tail) {
      const scope = clauses.join(' AND ');
      const probes = store.query<{gap: number; older: number}>("SELECT EXISTS(SELECT 1 FROM records c WHERE " + scope + " AND (json_extract(c.payload,'$.updatedAt')>? OR (json_extract(c.payload,'$.updatedAt')=? AND c.id>=?)) AND c.id NOT IN(SELECT value FROM json_each(?))) AS gap, EXISTS(SELECT 1 FROM records c WHERE " + scope + " AND (json_extract(c.payload,'$.updatedAt')<? OR (json_extract(c.payload,'$.updatedAt')=? AND c.id<?))) AS older", [...params, tail.updatedAt, tail.updatedAt, tail.id, JSON.stringify(merged.map(chat => chat.id)), ...params, tail.updatedAt, tail.updatedAt, tail.id])[0];
      if (!probes.gap) return {conversations: merged, next: probes.older ? JSON.stringify({at: tail.updatedAt, id: tail.id}) : undefined};
      const last = conversations.at(-1);
      return {conversations, next: rows.length > limit && last ? JSON.stringify({at: last.updatedAt, id: last.id}) : undefined, windowReset: true};
    }
  }
  const last = conversations.at(-1);
  return {conversations, next: rows.length > limit && last ? JSON.stringify({at: last.updatedAt, id: last.id}) : undefined};
}

export function deleteChatMessages(store: Pick<Store,'delete'|'execute'>, id: string): void {
  initializeChatStorage(store);
  store.execute('DELETE FROM assistant_chat_messages WHERE conversation_id=?', [id]);
  store.delete('assistant-chat-message-index', id);
}
