import {createSessionRepository} from './repositories';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {realpathSync} from 'node:fs';
import type { Store } from '../core/store';
import { ensure } from '../core/files';
import type { AssistantChat, AssistantChatAttachment, AssistantChatMessage, AssistantChatPage, AssistantChatReference } from '../../shared/assistant-conversations';
import type { AssistantInput, Session } from './assistant-types';
import type { ProductionProject, ProductionTask, WechatReply } from '../../shared/production-types';
import {ensureChatMessages, findChatMessage, insertChatMessage, queryChatList, readChatMessagePage, updateChatMessage} from './assistant-chat-store';

const chatKind = 'assistant-chat';
type ChatMessageStore = Pick<Store,'execute'|'get'|'put'|'query'|'transaction'>;
type ChatSubmission = { modelScope?: AssistantInput['modelScope']; id: string; conversationId: string; projectId: string; text: string; createdAt: string; state: 'pending' | 'settled'; attachments?: AssistantChatAttachment[]; reference?: AssistantChatReference };
const referenceKey = (reference?: AssistantChatReference) => reference ? JSON.stringify({kind: reference.kind, id: reference.id, revisionId: reference.revisionId}) : '';

export function getAssistantConversation(store: Pick<Store,'get'>, id: string): AssistantChat {
  const conversation = store.get<AssistantChat>(chatKind, id);
  ensure(conversation, '找不到这条对话');
  return conversation;
}

export function createAssistantConversation(store: Pick<Store,'put'>, projectId: string, createdAt: string): AssistantChat {
  const conversation: AssistantChat = { id: randomUUID(), projectId, title: '新对话', createdAt, updatedAt: createdAt, messageCount: 0, preview: '' };
  store.put(chatKind, conversation.id, conversation);
  return conversation;
}

export function listAssistantConversations(store: Pick<Store,'execute'|'query'>, projectId?: string, archived = false, query = ''): AssistantChat[] {
  const conversations: AssistantChat[] = [];
  let cursor: string | undefined;
  do {
    const page = queryChatList(store, {projectId, archived, query, cursor, limit: 40});
    conversations.push(...page.conversations);
    cursor = page.next;
  } while (cursor);
  return conversations;
}

export function submitAssistantConversation(store: ChatMessageStore, input: {id: string; text: string; requestId: string; modelScope?: AssistantInput['modelScope']; files?: string[]; attachments?: AssistantChatAttachment[]; reference?: AssistantChatReference; attachmentNotes?: string}, options: {
  getProject: (id: string) => ProductionProject;
  projectRoot?: (id: string) => string;
  handle: (input: AssistantInput) => Promise<WechatReply>;
  ownerId?: string;
  timestamp: () => string;
  emit: () => void;
  storeClosed: () => boolean;
  started?: () => void;
  settled?: () => void;
}): {accepted: true; conversationId: string} {
  const conversation = getAssistantConversation(store, input.id);
  ensure(!conversation.archivedAt, '请先恢复这条对话，再发送消息');
  const project = options.getProject(conversation.projectId);
  ensure(!project.archivedAt, '项目已在回收站，请先恢复项目');
  const submissionId = `${conversation.id}:${input.requestId}`;
  const previous = store.get<ChatSubmission>('assistant-chat-submission', submissionId);
  ensure(!previous || previous.text === input.text && previous.modelScope === input.modelScope && JSON.stringify(previous.attachments?.map(item => item.id) || []) === JSON.stringify(input.attachments?.map(item => item.id) || []) && referenceKey(previous.reference) === referenceKey(input.reference), '同一消息标识不能提交不同内容');
  if (previous) return {accepted: true, conversationId: conversation.id};
  const sessions = createSessionRepository(store).project(project.id);
  const session = sessions.find(item => item.id === conversation.sessionId) || sessions[0];
  const previousInputId = session?.input?.messageId;
  const senderId = session?.ownerId || session?.senderId || options.ownerId || 'desktop';
  const submission: ChatSubmission = {modelScope: input.modelScope, id: submissionId, conversationId: conversation.id, projectId: project.id, text: input.text, createdAt: options.timestamp(), state: 'pending', ...(input.attachments?.length ? {attachments: input.attachments} : {}), ...(input.reference ? {reference: input.reference} : {})};
  store.put('assistant-chat-submission', submissionId, submission);
  options.started?.();
  const quick = !input.files?.length && !input.reference && /^(快速查看进度|快速查看结果)$/.test(input.text);
  const messageId = `chat-${input.requestId}`;
  const recorded = (role: 'user' | 'assistant') => Boolean(findChatMessage(store, conversation.id, role, messageId));
  const record = (role: 'user' | 'assistant', value: string) => recordAssistantMessage(store, {conversationId: conversation.id, projectId: project.id, role, text: value, requestId: messageId, createdAt: options.timestamp()});
  Promise.resolve().then(() => {
    if (quick) record('user', input.text);
    return options.handle({modelScope: input.modelScope, senderId, text: input.text, messageId: `chat-${input.requestId}`, conversationId: conversation.id, workspaceProjectId: project.id, files: input.files, workspaceReference: input.reference, ...(input.reference?.kind === 'asset' ? {replyContext: {text: input.reference.label, projectId: project.id, assetId: input.reference.id, revisionId: input.reference.revisionId}} : {}), attachmentNotes: input.attachmentNotes, ...(session ? {workspaceSessionId: session.id} : {})});
  }).then(result => {
    if (options.storeClosed()) return;
    if (!recorded('user')) record('user', input.text);
    const linkedId = getAssistantConversation(store, conversation.id).sessionId;
    const linkedSession = linkedId ? store.get<Session>('assistant-session', linkedId) : undefined;
    const superseded = !quick && linkedSession?.input?.messageId && linkedSession.input.messageId !== messageId && linkedSession.input.messageId !== previousInputId;
    if (superseded) {
      if (!recorded('assistant')) record('assistant', '本项目已收到后续要求，原制作进度已保留。请在最新对话查看后续回报，或在这里查看进度。');
    } else {
      if (!findChatMessage(store, conversation.id, 'assistant', messageId, result.text)) record('assistant', result.projectId && result.projectId !== project.id ? '本次操作已转到其他项目。请回到对应项目核对结果；当前对话保留原项目范围。' : result.text);
      attachAssistantConversationResult(store, conversation.id, result, messageId, options.getProject(project.id), options.projectRoot?.(project.id));
    }
    store.put('assistant-chat-submission', submissionId, {...submission, state: 'settled'});
    options.emit();
  }).catch(error => {
    if (options.storeClosed()) return;
    if (!recorded('user')) record('user', input.text);
    record('assistant', `本次消息未能完成：${error instanceof Error ? error.message : String(error)}。已保留聊天记录和原制作进度。`);
    store.put('assistant-chat-submission', submissionId, {...submission, state: 'settled'});
    options.emit();
  }).finally(() => options.settled?.());
  return {accepted: true, conversationId: conversation.id};
}

function chatResultMedia(store: Pick<Store,'query'>, project: ProductionProject, reply: WechatReply, root?: string): NonNullable<NonNullable<AssistantChatMessage['result']>['media']> {
  const media: NonNullable<NonNullable<AssistantChatMessage['result']>['media']> = [];
  const canonical = (filename: string) => {try {return realpathSync(filename);} catch {return path.resolve(filename);}};
  const matches = (registered: string, filename: string) => registered === filename || Boolean(root && canonical(path.isAbsolute(registered) ? registered : path.join(root, registered)) === canonical(path.isAbsolute(filename) ? filename : path.join(root, filename)));
  for (const [index, filename] of (reply.files || []).slice(0, 8).entries()) {
    const label = reply.fileLabels?.[index] || path.basename(filename);
    const asset = (project.assets || []).find(item => item.revisions.some(revision => matches(revision.imagePath, filename)));
    const revision = asset?.revisions.find(item => matches(item.imagePath, filename));
    if (asset && revision) {media.push({path: revision.imagePath, label, kind: 'image', assetId: asset.id, revisionId: revision.id}); continue;}
    const paths = [filename];
    if (root) {
      const relative = path.relative(canonical(root), canonical(path.resolve(root, filename)));
      if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
        paths.push(relative, './' + relative, path.resolve(root, relative));
      }
    }
    const task = store.query<{payload: string}>(`SELECT record.payload FROM task_index AS task JOIN records AS record ON record.kind='task' AND record.id=task.id
      WHERE task.project_id=? AND json_extract(record.payload,'$.filePath') IN (SELECT value FROM json_each(?))
      ORDER BY (json_extract(record.payload,'$.filePath')=?) DESC, task.sequence DESC LIMIT 1`, [project.id, JSON.stringify(paths), filename])[0];
    const taskValue = task ? JSON.parse(task.payload) as ProductionTask : undefined;
    const shot = (project.shots || []).find(item => item.videoPath && matches(item.videoPath, filename) || item.id === taskValue?.targetId);
    const mediaPath = taskValue?.filePath || shot?.videoPath;
    if (mediaPath && /\.(mp4|mov|webm|m4v)$/i.test(filename)) media.push({path: mediaPath, label, kind: 'video', ...(shot ? {shotId: shot.id} : {}), ...(taskValue ? {taskId: taskValue.id} : {})});
    else if (mediaPath && /\.(png|jpe?g|webp)$/i.test(filename)) media.push({path: mediaPath, label, kind: 'image', taskId: taskValue?.id});
  }
  if (!media.length && reply.assetId && reply.revisionId) {
    const asset = project.assets?.find(item => item.id === reply.assetId);
    const revision = asset?.revisions.find(item => item.id === reply.revisionId);
    if (asset && revision) media.push({path: revision.imagePath, label: `${asset.name} · 第 ${revision.number} 版`, kind: 'image', assetId: asset.id, revisionId: revision.id});
  }
  return media;
}

export function attachAssistantConversationResult(store: ChatMessageStore, id: string, reply: WechatReply, requestId?: string, project?: ProductionProject, root?: string): void {
  const conversation = getAssistantConversation(store, id);
  if (reply.projectId && reply.projectId !== conversation.projectId) return;
  const message = findChatMessage(store, id, 'assistant', requestId, reply.text);
  if (!message || (!reply.files?.length && !reply.assetId && !reply.revisionId && !reply.videoRevision)) return;
  message.result = {assetId: reply.assetId, revisionId: reply.revisionId, filesCount: reply.files?.length || 0, fileLabels: reply.fileLabels?.slice(0, reply.files?.length || 0),
    ...(reply.videoRevision?.projectId === conversation.projectId ? {videoRevision: reply.videoRevision} : {})};
  if (project?.id === conversation.projectId) {
    const media = chatResultMedia(store, project, reply, root);
    if (media.length) message.result.media = media;
  }
  updateChatMessage(store, id, message);
}

export function recoverAssistantConversationSubmissions(store: ChatMessageStore & Pick<Store,'list'>, at: string): void {
  for (const submission of store.list<ChatSubmission>('assistant-chat-submission').filter(item => item.state === 'pending')) {
    store.transaction(() => {
      const conversation = store.get<AssistantChat>(chatKind, submission.conversationId);
      if (conversation?.projectId === submission.projectId) {
        const requestId=`chat-${submission.id.slice(conversation.id.length + 1)}`;
        const scope={conversationId:conversation.id,projectId:conversation.projectId,requestId};
        if (!findChatMessage(store, conversation.id, 'user', requestId)) {
          recordAssistantMessage(store, {...scope,role:'user',text:submission.text,createdAt:submission.createdAt});
        }
        if (!findChatMessage(store, conversation.id, 'assistant', requestId)) {
          recordAssistantMessage(store, {...scope,role:'assistant',text:'应用上次关闭时，这条消息的执行回报尚未核实。原任务和制作进度已保留，可查看进度或结果。',createdAt:at});
        }
      }
      store.put('assistant-chat-submission', submission.id, {...submission, state: 'settled'});
    });
  }
}

export function readAssistantConversation(store: ChatMessageStore, id: string, before?: string): AssistantChatPage {
  const conversation = getAssistantConversation(store, id);
  return {conversation, ...readChatMessagePage(store, id, before)};
}

export function updateAssistantConversation(store: Pick<Store,'get'|'put'>, id: string, input: { title?: string; archived?: boolean }, at: string): AssistantChat {
  const conversation = getAssistantConversation(store, id);
  if (input.title !== undefined) {
    const title = input.title.trim();
    ensure(title && title.length <= 100, '对话名称须为 1–100 个字');
    conversation.title = title;
  }
  if (input.archived === true) conversation.archivedAt = at;
  if (input.archived === false) delete conversation.archivedAt;
  conversation.updatedAt = at;
  store.put(chatKind, id, conversation);
  return conversation;
}

export function recordAssistantMessage(store: ChatMessageStore, input: {
  sessionId?: string;
  projectId?: string;
  conversationId?: string;
  requestId?: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
}): void {
  if (!input.conversationId) return;
  const conversation = store.get<AssistantChat>(chatKind, input.conversationId);
  if (!conversation || conversation.projectId !== input.projectId) return;
  ensureChatMessages(store, conversation.id);
  store.transaction(() => {
    const message: AssistantChatMessage = {id: randomUUID(), role: input.role, text: input.text, createdAt: input.createdAt, requestId: input.requestId};
    const submission = input.role === 'user' && input.requestId?.startsWith('chat-') ? store.get<ChatSubmission>('assistant-chat-submission', `${conversation.id}:${input.requestId.slice(5)}`) : undefined;
    if (submission?.attachments?.length) message.attachments = submission.attachments;
    if (submission?.reference) message.reference = submission.reference;
    const sequence = (store.query<{sequence: number}>('SELECT MAX(sequence) AS sequence FROM assistant_chat_messages WHERE conversation_id=?', [conversation.id])[0]?.sequence || 0) + 1;
    insertChatMessage(store, conversation.id, sequence, message);
    if (input.sessionId) conversation.sessionId = input.sessionId;
    if (input.role === 'user' && conversation.messageCount === 0 && conversation.title === '新对话') conversation.title = input.text.replace(/\s+/g, ' ').trim().slice(0, 28) || '新对话';
    conversation.messageCount = sequence;
    conversation.preview = input.text.replace(/\s+/g, ' ').slice(0, 120);
    conversation.updatedAt = input.createdAt;
    store.put(chatKind, conversation.id, conversation);
  });
}
