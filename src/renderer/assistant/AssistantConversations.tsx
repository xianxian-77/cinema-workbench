import {EditButton} from '../app/EditButton';
import {RemovalButton} from '../app/RemovalButton';
import {resultLocation} from './result-location';
import {captureCompletion} from '../app/completion-feedback';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Archive, Search, FolderOpen, ArrowDown, ArrowUpRight, Copy, Image, MessageSquare, Paperclip, Plus, RefreshCw, RotateCcw, Send } from 'lucide-react';
import type {AssistantChat, AssistantChatAttachment, AssistantChatMedia, AssistantChatMessage, AssistantChatPage, AssistantChatReference} from '../../shared/assistant-conversations';
import {assistantChatAttachmentLimits, assistantChatListWindowLimit, chatAttachmentIssue} from '../../shared/assistant-conversations';
import type { ProductionProject,ProductionTask } from '../../shared/production-types';
import {VideoRevisionResult} from '../production/frame/VideoPromptRevision';
import {VideoRevisionPrompt} from '../production/frame/VideoRevisionPrompt';
import {GenerationMotion} from '../production/GenerationMotion';
import { assistantActionLabel } from '../../shared/assistant-progress';
import { assistantCache, type AssistantOverview } from '../app/task-cache';
import { time } from '../app/shared';
import { productionErrorMessage } from '../app/production-errors';
import type { ProductionFocus } from '../production/shared';
import { Media } from '../production/shared';

import {call} from '../app/production-client';
const stored = (key: string) => {try {return typeof localStorage === 'undefined' ? '' : localStorage.getItem(key) || '';} catch {return '';}};
const remember = (key: string, value: string) => {try {localStorage.setItem(key, value);} catch { /* Drafts remain in the open view when storage is unavailable. */ }};
type ChatSubmission = {conversationId: string; text: string; requestId: string; materialsKey?: string};
type OutgoingMessage = {
  submission: ChatSubmission;
  message: AssistantChatMessage;
  value: string;
  sendingDraft: boolean;
  status: 'sending' | 'accepted' | 'failed';
  error?: string;
};
const messageKey = (message: AssistantChatMessage) => message.role === 'user' && message.requestId
  ? 'user:' + message.requestId.replace(/^chat-/, '') : message.id;
export function chatMaterialKey(attachments: AssistantChatAttachment[], reference: AssistantChatReference | null): string {
  return attachments.length || reference ? JSON.stringify({attachments: attachments.map(item => item.id), reference: reference ? {kind: reference.kind, id: reference.id, revisionId: reference.revisionId} : null}) : '';
}
export function chatStorageScope(fixedProjectId?: string): string {return fixedProjectId ? `assistant-chat-project:${fixedProjectId}` : 'assistant-chat';}
export function chatAttachmentSelectionIssue(attachments: AssistantChatAttachment[], paths: string[]): string {
  return chatAttachmentIssue([...attachments, ...paths.map(filename => ({kind: /\.(png|jpe?g|webp)$/i.test(filename) ? 'image' as const : 'document' as const}))]);
}
const restored = <T,>(key: string, fallback: T): T => {try {return JSON.parse(stored(key)) as T || fallback;} catch {return fallback;}};

export function pendingChatSubmission(current: ChatSubmission | null, saved: ChatSubmission | null, conversationId: string, text: string, createRequestId: () => string, materialsKey = ''): ChatSubmission {
  const matches = (submission: ChatSubmission | null) => submission?.conversationId === conversationId && submission.text === text && (submission.materialsKey || '') === materialsKey && typeof submission.requestId === 'string' && submission.requestId.length > 0;
  if (matches(current)) return current!;
  if (matches(saved)) return saved!;
  return {conversationId, text, requestId: createRequestId(), ...(materialsKey ? {materialsKey} : {})};
}

export function shouldSendChat(event: Pick<KeyboardEvent<HTMLTextAreaElement>, 'key' | 'ctrlKey' | 'metaKey'>, composing: boolean): boolean {
  return event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !composing;
}

export function mergeChatPage(previous: AssistantChatPage | null, page: AssistantChatPage, older: boolean): AssistantChatPage {
  if (previous?.conversation.id !== page.conversation.id) return page;
  const previousNewer = previous.conversation.messageCount > page.conversation.messageCount || (previous.conversation.messageRevision || 0) > (page.conversation.messageRevision || 0) || previous.conversation.messageCount === page.conversation.messageCount && previous.conversation.updatedAt > page.conversation.updatedAt;
  if (!older && previous.messages.length && page.messages.length && !page.messages.some(message => previous.messages.some(known => known.id === message.id))) return previousNewer ? previous : page;
  const known = new Map(previous.messages.map(message => [message.id, message]));
  page.messages.forEach(message => {if (!known.has(message.id) || !older && !previousNewer) known.set(message.id, message);});
  const messages = [...known.values()].sort((first, second) => first.sequence !== undefined && second.sequence !== undefined ? first.sequence - second.sequence : first.createdAt.localeCompare(second.createdAt) || first.id.localeCompare(second.id));
  return {conversation: previousNewer ? previous.conversation : page.conversation, before: messages[0]?.id === page.messages[0]?.id ? page.before : previous.before, messages};
}

export function chatMessagesChanged(previous: AssistantChat | undefined, current: AssistantChat): boolean {
  return !previous || previous.id !== current.id || previous.messageCount !== current.messageCount || (previous.messageRevision || 0) !== (current.messageRevision || 0);
}

export function AssistantConversations({active, projects, sessions, onOpenProject, fixedProjectId, contextReference, compact = false, focused = false}: {
  active: boolean;
  projects: Pick<ProductionProject, 'id' | 'title' | 'parentProjectId' | 'episodeNumber' | 'episodeTitle'>[];
  sessions: AssistantOverview[];
  onOpenProject: (id: string, stage?: number, focus?: ProductionFocus) => void;
  fixedProjectId?: string;
  contextReference?: AssistantChatReference;
  compact?: boolean;
  focused?: boolean;
}) {
  const storageScope = chatStorageScope(fixedProjectId);
  const inputId = useId();
  const [projectId, setProjectId] = useState(() => fixedProjectId || stored('assistant-chat-project'));
  const [selectedId, setSelectedId] = useState(() => stored(`${storageScope}-selected`));
  const [conversations, setConversations] = useState<AssistantChat[]>([]);
  const [listScope, setListScope] = useState('');
  const [listNotice, setListNotice] = useState('');
  const [detail, setDetail] = useState<AssistantChatPage | null>(null);
  const [query, setQuery] = useState('');
  const [archived, setArchived] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendingTo, setSendingTo] = useState('');
  const [outgoing, setOutgoing] = useState<OutgoingMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [newMessages, setNewMessages] = useState(false);
  const [nextList, setNextList] = useState<string>();
  const [attachments, setAttachments] = useState<AssistantChatAttachment[]>([]);
  const [reference, setReference] = useState<AssistantChatReference | null>(null);
  const [dragging, setDragging] = useState(false);
  const [composerFailure,setComposerFailure]=useState<{message:string;retry:()=>void}>();
  const arrivals=useRef(new Map<string,string>());
  const [historyOpen, setHistoryOpen] = useState(false);
  const appliedContext = useRef<AssistantChatReference | undefined>(undefined);
  const selected = useRef(selectedId);
  selected.current = selectedId;
  const currentScope = useRef('');
  currentScope.current = `${projectId}:${archived}:${query}`;
  const visibleConversations = listScope === currentScope.current ? conversations : [];
  const listValue = useRef({scope: '', conversations: [] as AssistantChat[]});
  const detailValue = useRef(detail);
  detailValue.current = detail;
  const activeValue = useRef(active);
  activeValue.current = active;
  const draftValue = useRef(draft);
  draftValue.current = draft;
  const conversation = detail?.conversation.id === selectedId && detail.conversation.projectId === projectId && Boolean(detail.conversation.archivedAt) === archived ? detail.conversation : null;
  const project = projects.find(item => item.id === (conversation?.projectId || projectId));
  const session = sessions.find(item => item.id === conversation?.sessionId) || sessions.find(item => item.projectId === project?.id);
  const running = Boolean(session && ['ready', 'running', 'waiting'].includes(session.status));
  const responseActivity = assistantActionLabel(session?.currentAction) || '助手处理中';
  const viewport = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const nearBottom = useRef(true);
  const lastMessage = useRef('');
  const composing = useRef(false);
  const submitting = useRef(false);
  const pendingSubmission = useRef<ChatSubmission | null>(null);
  const listSequence = useRef(0);
  const detailGeneration = useRef(0);
  const detailRequests = useRef<Partial<Record<'latest' | 'older', {key: string; promise: Promise<boolean>}>>>({});
  const listRequest = useRef<{scope: string; promise: Promise<void>} | undefined>(undefined);
  const listQueued = useRef(false);
  const paginationRequest = useRef<{scope: string; promise: Promise<void>} | undefined>(undefined);
  const scrollAnchor = useRef<{id: string; offset: number; conversationId: string} | null>(null);
  const draftKey = selectedId ? `${storageScope}-draft:${selectedId}` : `${storageScope}-draft:project:${projectId}`;
  const materials = useRef({attachments, reference});
  materials.current = {attachments, reference};
  const visibleMessages = useMemo(() => {
    if (!conversation) return [];
    const history = detail!.messages.map(message => ({message, outgoing: undefined as OutgoingMessage | undefined}));
    const confirmed = new Set(detail!.messages.map(messageKey));
    for (const item of outgoing) {
      if (item.submission.conversationId === conversation.id && !confirmed.has(messageKey(item.message))) {
        history.push({message: item.message, outgoing: item});
      }
    }
    return history;
  }, [conversation, detail, outgoing]);
  const responding = active && !!conversation && (
    visibleMessages.some(({outgoing: item}) => item?.status === 'accepted') ||
    !!session && conversation.sessionId === session.id && running && !session.approval
  );
  const attachmentIssue = chatAttachmentIssue(attachments);

  useEffect(() => {
    if (fixedProjectId) {
      if (projectId !== fixedProjectId) {
        setProjectId(fixedProjectId);
        // 切换项目时清掉上一项目的会话选择，
        // 否则"当前会话"可能仍指向别的项目的对话。
        selectConversation('');
        applyDetail(null);
      }
      return;
    }
    if (!projects.some(item => item.id === projectId) && projects.length) {
      setProjectId(projects[0].id);
      selectConversation('');
      applyDetail(null);
    }
  }, [projects, projectId, fixedProjectId, storageScope]);
  useEffect(() => {if (!fixedProjectId) remember('assistant-chat-project', projectId);}, [projectId, fixedProjectId]);
  useEffect(() => {
    setComposerFailure(undefined);
    setDragging(false);
    remember(`${storageScope}-selected`, selectedId);
    setDraft(stored(draftKey));
    const savedAttachments = restored<AssistantChatAttachment[]>(`${draftKey}:attachments`, []);
    setAttachments(Array.isArray(savedAttachments) ? savedAttachments : []);
    setReference(restored<AssistantChatReference | null>(`${draftKey}:reference`, null));
    setRenaming(false);
    nearBottom.current = true;
    lastMessage.current = '';
    setNewMessages(false);
  }, [selectedId, draftKey, storageScope]);
  useEffect(()=>{
    const previews=arrivals.current;
    return ()=>{for(const url of previews.values())if(url)URL.revokeObjectURL(url);previews.clear();};
  },[selectedId]);
  useEffect(()=>{
    const present=new Set(attachments.map(attachment=>attachment.id));
    for(const [id,url] of arrivals.current)if(!present.has(id)){
      if(url)URL.revokeObjectURL(url);
      arrivals.current.delete(id);
    }
  },[attachments]);
  useEffect(() => {
    const key = contextReference ? JSON.stringify(contextReference) : '';
    if (!contextReference || !active || !selectedId || contextReference === appliedContext.current) return;
    appliedContext.current = contextReference;
    setReference(contextReference);
    remember(`${draftKey}:reference`, key);
  }, [contextReference, active, draftKey, selectedId]);

  const selectConversation = (id: string) => {
    if (selected.current !== id) detailGeneration.current++;
    selected.current = id;
    setSelectedId(id);
  };
  const applyDetail = (page: AssistantChatPage | null) => {
    detailValue.current = page;
    setDetail(page);
    if (!page) return;
    const confirmed = new Set(page.messages.map(messageKey));
    setOutgoing(previous => {
      const retained = previous.filter(item => item.submission.conversationId !== page.conversation.id || !confirmed.has(messageKey(item.message)));
      return retained.length === previous.length ? previous : retained;
    });
  };
  const captureScrollAnchor = (id: string) => {
    const element = viewport.current;
    if (!element || nearBottom.current) return;
    const top = element.getBoundingClientRect().top;
    const first = [...element.querySelectorAll<HTMLElement>('[data-message-id]')].find(message => message.getBoundingClientRect().bottom > top);
    if (first) scrollAnchor.current = {id: first.dataset.messageId!, offset: first.getBoundingClientRect().top - top, conversationId: id};
  };
  const readDetail = (id: string, older = false): Promise<boolean> => {
    if (!id) {applyDetail(null); return Promise.resolve(false);}
    const generation = detailGeneration.current;
    const scope = currentScope.current;
    const before = older && detailValue.current?.conversation.id === id ? detailValue.current.before : undefined;
    if (older && !before) return Promise.resolve(false);
    const lane = older ? 'older' : 'latest';
    const key = `${generation}:${scope}:${id}:${before || ''}`;
    const existing = detailRequests.current[lane];
    if (existing?.key === key) return existing.promise;
    const promise = (async () => {
      const page = await call('conversations.get', {id, ...(before ? {before} : {})});
      if (!activeValue.current || generation !== detailGeneration.current || selected.current !== id || scope !== currentScope.current || page.conversation.projectId !== projectId || Boolean(page.conversation.archivedAt) !== archived) return false;
      const previous = detailValue.current;
      if (older && previous?.conversation.id === id && !previous.messages.some(message => message.id === before)) return false;
      captureScrollAnchor(id);
      applyDetail(mergeChatPage(previous, page, older));
      return true;
    })().finally(() => {if (detailRequests.current[lane]?.key === key) delete detailRequests.current[lane];});
    detailRequests.current[lane] = {key, promise};
    return promise;
  };
  const refreshList = async () => {
    const sequence = ++listSequence.current;
    const scope = `${projectId}:${archived}:${query}`;
    if (scope !== currentScope.current) return;
    const retainedIds = listValue.current.scope === scope ? listValue.current.conversations.map(chat => chat.id) : [];
    const page = await call('conversations.page', {projectId: projectId || undefined, archived, query, ...(retainedIds.length ? {retainedIds} : {})});
    if (sequence !== listSequence.current || scope !== currentScope.current) return;
    const list = page.conversations;
    let retained: AssistantChat | undefined;
    const requestedSelection = selected.current;
    if (requestedSelection && !query && !list.some(item => item.id === requestedSelection)) {
      try {
        const conversation = await call('conversations.get', {id: requestedSelection, metadataOnly: true});
        if (conversation.projectId === projectId && Boolean(conversation.archivedAt) === archived) retained = conversation;
      } catch {}
    }
    if (sequence !== listSequence.current || scope !== currentScope.current) return;
    if (requestedSelection !== selected.current) retained = undefined;
    setNextList(page.next);
    listValue.current = {scope, conversations: list};
    setListScope(scope);
    setConversations(list);
    if (page.windowReset) setListNotice('对话列表有更新，已显示最近对话，可重新加载更早对话。');
    const id = list.some(item => item.id === selected.current) || retained ? selected.current : list[0]?.id || '';
    if (id !== selected.current) {selectConversation(id); return;}
    if (id) {
      const current = retained?.id === id ? retained : list.find(chat => chat.id === id)!;
      const previous = detailValue.current?.conversation;
      if (chatMessagesChanged(previous, current) && (!previous || previous.id !== current.id || previous.messageCount < current.messageCount || (previous.messageRevision || 0) < (current.messageRevision || 0))) {
        await readDetail(id);
        const loaded = detailValue.current?.conversation;
        if (selected.current === id && scope === currentScope.current && (!loaded || loaded.id !== current.id || loaded.messageCount < current.messageCount || (loaded.messageRevision || 0) < (current.messageRevision || 0))) await readDetail(id);
      }
      else if (detailValue.current?.conversation.id === id && !chatMessagesChanged(detailValue.current.conversation, current)) applyDetail({...detailValue.current, conversation: current});
    } else applyDetail(null);
  };
  const refresh = (): Promise<void> => {
    const scope = `${projectId}:${archived}:${query}`;
    if (scope !== currentScope.current) return Promise.resolve();
    if (listRequest.current?.scope === scope) {listQueued.current = true; return listRequest.current.promise;}
    setLoading(true);
    const promise = (async () => {
      do {
        listQueued.current = false;
        if (paginationRequest.current?.scope === scope) await paginationRequest.current.promise;
        if (scope !== currentScope.current) return;
        await refreshList();
      } while (listQueued.current && activeValue.current && scope === currentScope.current);
    })().finally(() => {if (listRequest.current?.promise === promise) {listRequest.current = undefined; setLoading(false);}});
    listRequest.current = {scope, promise};
    return promise;
  };
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    const update = () => {
      void refresh().then(() => {if (!disposed) setError('');}).catch(error => {if (!disposed) setError(productionErrorMessage(error));});
    };
    let timer = setTimeout(update, 180);
    const schedule = () => {clearTimeout(timer); timer = setTimeout(update, 180);};
    const unsubscribe = window.studio?.onEvent(event => {
      if (event.type !== 'production' || document.visibilityState === 'hidden') return;
      schedule();
    });
    const focus = () => {if (document.visibilityState !== 'hidden') schedule();};
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => {disposed = true; clearTimeout(timer); unsubscribe?.(); window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', focus); listSequence.current++; detailGeneration.current++;};
  }, [active, projectId, archived, query]);
  useEffect(() => {
    if (!active || !selectedId) return;
    let disposed = false;
    void readDetail(selectedId).catch(error => {if (!disposed) setError(productionErrorMessage(error));});
    return () => {disposed = true;};
  }, [active, selectedId, projectId, archived]);
  useEffect(() => {setListNotice('');}, [projectId, archived, query]);
  useLayoutEffect(() => {
    const anchor = scrollAnchor.current;
    scrollAnchor.current = null;
    const element = viewport.current;
    if (!anchor || !element || anchor.conversationId !== selectedId) return;
    const message = [...element.querySelectorAll<HTMLElement>('[data-message-id]')].find(item => item.dataset.messageId === anchor.id);
    if (message) element.scrollTop += message.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.offset;
  }, [visibleMessages, selectedId]);
  useEffect(() => {
    const message = visibleMessages.at(-1)?.message;
    const latest = message ? messageKey(message) : '';
    if (latest && latest !== lastMessage.current) {
      if (nearBottom.current) viewport.current?.scrollTo({top: viewport.current.scrollHeight});
      else setNewMessages(true);
    }
    lastMessage.current = latest;
  }, [visibleMessages]);
  useLayoutEffect(() => {
    if (responding && nearBottom.current && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [responding]);

  const act = async (operation: () => Promise<void>, onError=(error: unknown)=>setError(productionErrorMessage(error))) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true); setError('');
    const completion=captureCompletion();
    try {await operation();completion();} catch (error) {onError(error);}
    finally {submitting.current = false; setBusy(false);}
  };
  const create = () => act(async () => {
    if (!projectId) return;
    const scope = currentScope.current;
    const chat = await call('conversations.create', {projectId});
    if (scope !== currentScope.current) return;
    listSequence.current++;
    setArchived(false); setQuery(''); selectConversation(chat.id);
    const nextScope = `${projectId}:false:`;
    const next = [chat, ...listValue.current.conversations.filter(item => item.projectId === projectId && !item.archivedAt && item.id !== chat.id)].slice(0, assistantChatListWindowLimit);
    listValue.current = {scope: nextScope, conversations: next}; setListScope(nextScope); setConversations(next);
    applyDetail({conversation: chat, messages: []});
    setHistoryOpen(false);
    requestAnimationFrame(() => {if (selected.current === chat.id) composer.current?.focus();});
  });
  async function storeAttachments(paths: string[], files: File[] = []) {
    if (!conversation || !paths.length) return;
    const previous = materials.current.attachments;
    const issue = chatAttachmentSelectionIssue(previous, paths);
    if (issue) throw new Error(issue);
    const targetId = conversation.id;
    const key = `${draftKey}:attachments`;
    const added = await call('conversations.attach', {id: targetId, paths});
    const next = [...previous, ...added];
    remember(key, JSON.stringify(next));
    if (selected.current === targetId) {
      for (const [index,attachment] of added.entries()) {
        const file=files[index];
        arrivals.current.set(attachment.id,attachment.kind==='image'&&file?URL.createObjectURL(file):'');
      }
      setAttachments(next);
    }
  }
  function addAttachments(paths?: string[],files?: File[]) {
    const targetId=conversation?.id;
    if(!targetId)return;
    let chosen=paths;
    const retry=()=>void act(async()=>{
      setComposerFailure(undefined);
      chosen??=await window.studio.call('dialog.files',{kind:'sources'});
      if(selected.current===targetId)await storeAttachments(chosen,files);
    },error=>{
      if(selected.current===targetId)setComposerFailure({message:productionErrorMessage(error),retry});
    });
    retry();
  }
  const archiveChat = (chat: AssistantChat) => act(async () => {
    const scope = currentScope.current;
    await call('conversations.archive', {id: chat.id, archived: !chat.archivedAt});
    if (currentScope.current !== scope) return;
    if (selected.current === chat.id) {selectConversation('');applyDetail(null);}
    await refresh();
  });
  const loadMore = () => act(async () => {
    if (!nextList) return;
    const scope = currentScope.current;
    const promise = (async () => {
      const page = await call('conversations.page', {projectId: projectId || undefined, archived, query, cursor: nextList});
      if (scope !== currentScope.current) return;
      const next = [...new Map([...listValue.current.conversations, ...page.conversations].map(chat => [chat.id, chat])).values()].slice(0, assistantChatListWindowLimit);
      listValue.current = {scope, conversations: next}; setConversations(next);
      setNextList(page.next);
    })().finally(() => {if (paginationRequest.current?.promise === promise) paginationRequest.current = undefined;});
    paginationRequest.current = {scope, promise};
    await promise;
  });
  const send = (value = draft, retry?: OutgoingMessage) => act(async () => {
    const sendingDraft = retry?.sendingDraft ?? value === draft;
    const sentAttachments = retry ? retry.message.attachments || [] : sendingDraft ? attachments : [];
    const issue = chatAttachmentIssue(sentAttachments);
    if (issue) throw new Error(issue);
    const sentReference = retry ? retry.message.reference ?? null : sendingDraft ? reference : null;
    const text = retry?.message.text ?? (value.trim() || (sentAttachments.length ? '请查看这些参考资料。' : ''));
    if (!text || !conversation || conversation.archivedAt) return;
    const targetId = conversation.id;
    if (retry && retry.submission.conversationId !== targetId) return;
    const submittedDraftKey = draftKey;
    const submissionKey = `assistant-chat-pending:${conversation.id}`;
    let savedSubmission: ChatSubmission | null = null;
    try {savedSubmission = JSON.parse(stored(submissionKey) || 'null');} catch {savedSubmission = null;}
    const materialsKey = chatMaterialKey(sentAttachments, sentReference);
    const submission = retry?.submission || pendingChatSubmission(pendingSubmission.current, savedSubmission, targetId, text, () => crypto.randomUUID(), materialsKey);
    pendingSubmission.current = submission;
    remember(submissionKey, JSON.stringify(submission));
    setComposerFailure(undefined);
    setSendingTo(targetId);
    const message: AssistantChatMessage = retry?.message || {
      id: 'outgoing:' + submission.requestId,
      requestId: submission.requestId,
      role: 'user',
      text,
      createdAt: new Date().toISOString(),
      ...(sentAttachments.length ? {attachments: sentAttachments} : {}),
      ...(sentReference ? {reference: sentReference} : {}),
    };
    const submitted: OutgoingMessage = {submission, message, value, sendingDraft, status: 'sending'};
    const replaceOutgoing = (update: Pick<OutgoingMessage, 'status' | 'error'>) =>
      setOutgoing(items => items.map(item => item.submission === submission ? {...item, ...update} : item));
    nearBottom.current = true;
    setOutgoing(items => {
      const existing = items.findIndex(item => item.submission.conversationId === targetId && item.submission.requestId === submission.requestId);
      return existing < 0 ? [...items, submitted] : items.map((item, index) => index === existing ? submitted : item);
    });
    try {
      await call('conversations.message', {id: targetId, text, requestId: submission.requestId, ...(sentAttachments.length ? {attachmentIds: sentAttachments.map(item => item.id)} : {}), ...(sentReference ? {reference: sentReference} : {})});
      replaceOutgoing({status: 'accepted'});
    } catch (error) {
      replaceOutgoing({status:'failed', error:productionErrorMessage(error)});
      return;
    } finally {
      setSendingTo('');
    }
    pendingSubmission.current = null;
    remember(submissionKey, '');
    if (sendingDraft && stored(submittedDraftKey) === value) remember(submittedDraftKey, '');
    if (sendingDraft && selected.current === targetId && draftValue.current === value) setDraft('');
    if (sendingDraft && chatMaterialKey(restored(`${submittedDraftKey}:attachments`, []), restored(`${submittedDraftKey}:reference`, null)) === materialsKey) {
      remember(`${submittedDraftKey}:attachments`, '[]');
      remember(`${submittedDraftKey}:reference`, 'null');
    }
    if (sendingDraft && selected.current === targetId && chatMaterialKey(materials.current.attachments, materials.current.reference) === materialsKey) {setAttachments([]); setReference(null);}
    if (selected.current === targetId) {nearBottom.current = true; await refresh();}
    await assistantCache.refresh();
  });
  const title = conversation?.title || (archived ? '归档对话' : '项目对话');
  return <section className={`assistant-chats${compact ? ' compact' : ' conversation-desk'}${focused ? ' conversation-focused' : ''}${historyOpen ? ' history-open' : ''}`} aria-label="对话助手" onDragOver={event => {if (!busy && conversation && !conversation.archivedAt && event.dataTransfer.types.includes('Files')) {event.preventDefault(); event.dataTransfer.dropEffect='copy'; setDragging(true);}}} onDragLeave={event => {if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false);}} onDrop={event => {event.preventDefault();setDragging(false);if(busy||!conversation||conversation.archivedAt)return;const incoming=Array.from(event.dataTransfer.files).map(file=>({file,path:window.studio.pathForFile(file)})).filter(item=>item.path);if(incoming.length)addAttachments(incoming.map(item=>item.path),incoming.map(item=>item.file));}}>
    <aside className="assistant-chat-sidebar">
      {!compact&&<div className="conversation-directory-title"><MessageSquare size={17}/><strong>对话目录</strong></div>}
      {compact && <button type="button" className="button assistant-chat-history-close" onClick={() => setHistoryOpen(false)}>返回当前对话</button>}
      {!fixedProjectId && <label className="field conversation-project"><span className="field-label"><FolderOpen size={14}/>项目</span><select aria-label="对话项目" value={projectId} onChange={event => {setProjectId(event.target.value); selectConversation(''); applyDetail(null);}}><option value="" disabled hidden>选择项目</option>{projects.filter(p=>!p.parentProjectId||p.id===projectId).map(p=><option key={p.id} value={p.id}>{p.title}</option>)}</select></label>}
      <button className="button primary" disabled={!projectId || busy} onClick={() => void create()}><Plus size={15} />新建对话</button>
      <label className="assistant-chat-search"><Search size={15} aria-hidden="true"/><span className="sr-only">搜索对话和消息</span><input aria-label="搜索对话和消息" value={query} onChange={event => {setQuery(event.target.value); selectConversation(''); applyDetail(null);}} maxLength={500} placeholder="搜索对话和消息" /></label>
      <div className="assistant-chat-list-toolbar"><button type="button" className="button" title="移到回收站后可恢复" aria-pressed={archived} onClick={() => {setArchived(value => !value); selectConversation(''); applyDetail(null);}}><Archive size={13}/>{archived ? '返回对话' : focused ? '回收站' : '已归档'}</button>{!focused && <button className="icon-button" aria-label="刷新对话" disabled={loading} onClick={() => void refresh().catch(error => setError(productionErrorMessage(error)))}><RefreshCw size={15} /></button>}</div>
      <nav className="assistant-chat-list" aria-label={archived ? '已归档对话' : '对话历史'}>{visibleConversations.map(chat => {
        const item = <button key={chat.id} type="button" aria-current={selectedId === chat.id ? 'page' : undefined} onClick={() => {selectConversation(chat.id); setError(''); setHistoryOpen(false);}}><strong>{chat.title}</strong><span>{chat.preview || '尚未发送消息'}</span><small>{time(chat.updatedAt)} · {chat.messageCount} 条消息</small></button>;
        return focused ? <div className="assistant-chat-list-row" key={chat.id}>{item}{archived
          ? <button type="button" className="assistant-chat-trash" disabled={busy} title="恢复对话" aria-label={'恢复对话 ' + chat.title} onClick={() => void archiveChat(chat)}><RotateCcw size={15}/></button>
          : <RemovalButton className="assistant-chat-trash" disabled={busy} title="移到回收站" label={'删除对话 ' + chat.title} onClick={() => void archiveChat(chat)}/>}</div> : item;
      })}{!visibleConversations.length && (loading||listScope!==currentScope.current||query||archived) && <p>{loading||listScope!==currentScope.current?'正在读取对话…':query?'未找到匹配消息':'暂无归档对话'}</p>}{listNotice && <p role="status">{listNotice}</p>}{nextList && visibleConversations.length < assistantChatListWindowLimit && listScope === currentScope.current && <button className="button" disabled={busy || loading} onClick={() => void loadMore()}>加载更多对话</button>}{visibleConversations.length >= assistantChatListWindowLimit && <p>已显示最近 {assistantChatListWindowLimit} 条对话，可通过搜索查找更早内容。</p>}</nav>

    </aside>
    <div className="assistant-chat-main">
      <header className="assistant-chat-header"><div><h2>{title}</h2>{fixedProjectId && project && <p>{project.title}</p>}{running ? <p role="status">{assistantActionLabel(session?.currentAction) || '制作任务进行中'}</p> : !project && <p>请先选择或创建项目</p>}</div><div className="button-row">{compact && <button type="button" className="button assistant-chat-history-toggle" aria-expanded={historyOpen} onClick={() => setHistoryOpen(value => !value)}>对话历史</button>}{!focused && conversation && <><EditButton className="button" label="重命名" disabled={busy} onClick={() => {setName(conversation.title); setRenaming(value => !value);}}/>{conversation.archivedAt?<button className="button" disabled={busy} onClick={() => void archiveChat(conversation)}><RotateCcw size={14}/>恢复对话</button>:<RemovalButton label="归档" disabled={busy} onClick={() => void archiveChat(conversation)}>归档</RemovalButton>}</>}</div></header>
      {renaming && conversation && <form className="assistant-chat-rename" onSubmit={event => {event.preventDefault(); void act(async () => {await call('conversations.rename', {id: conversation.id, title: name}); setRenaming(false); await refresh();});}}><input aria-label="对话名称" maxLength={100} value={name} onChange={event => setName(event.target.value)} autoFocus /><button className="button" disabled={busy || !name.trim()}>保存名称</button><button type="button" className="button" onClick={() => setRenaming(false)}>取消</button></form>}
      {error && <div className="error-block" role="alert">{error}</div>}
      <div className="assistant-chat-messages" ref={viewport} onScroll={event => {const element = event.currentTarget; nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 90; if (nearBottom.current) setNewMessages(false);}}>
        {conversation && detail?.before && <button className="button assistant-chat-older" disabled={busy} onClick={() => void act(async () => {await readDetail(selectedId, true);})}>加载更早消息</button>}
        {visibleMessages.map(({message, outgoing: delivery}) => <ChatMessage key={messageKey(message)} message={message} delivery={delivery}
          onRetry={delivery?.status === 'failed' && !conversation?.archivedAt ? () => {void send(delivery.value, delivery);} : undefined} retryDisabled={busy}
          projectId={conversation?.projectId} onOpenMedia={conversation ? media => onOpenProject(conversation.projectId, media.assetId ? 1 : media.shotId ? 3 : undefined, media.assetId ? {kind: 'asset', id: media.assetId, revisionId: media.revisionId} : media.shotId ? {kind: 'shot', id: media.shotId, taskId: media.taskId} : undefined) : undefined}
          onOpenResult={conversation ? () => {const target=resultLocation(message.result);onOpenProject(conversation.projectId,target.stage,target.focus);} : undefined} />)}
        {!visibleMessages.length&&<div className="dispatch-chat-empty">
          <div className="conversation-empty-art" aria-hidden="true"><PixelSpeaker role="user"/><span className="conversation-link"/><PixelSpeaker role="assistant"/></div>
          <div className="conversation-empty-copy">
            <h3>{conversation?'发送第一条消息':archived?'归档对话':query?'搜索对话':visibleConversations.length?'继续对话':'开始对话'}</h3>
            <p>{conversation?'输入制作要求，也可以添加参考图或剧本。':archived?'选择一条记录，恢复后即可继续。':query?'在左侧选择搜索结果。':visibleConversations.length?'从目录打开一条对话。':project?'新建对话并输入制作要求。':'选择一个项目后即可新建对话。'}</p>
          </div>
          {compact && !historyOpen && !conversation&&!archived&&!query&&<button className="button primary" disabled={!projectId||busy} onClick={()=>void create()}><Plus size={16}/>新建对话</button>}
        </div>}
        {responding && <div className="assistant-chat-response" role="status"><PixelSpeaker role="assistant"/><GenerationMotion title={responseActivity}/><span>{responseActivity}</span></div>}
      </div>
      {newMessages && <button className="button assistant-chat-new" onClick={() => {nearBottom.current = true; viewport.current?.scrollTo({top: viewport.current.scrollHeight, behavior: 'smooth'}); setNewMessages(false);}}><ArrowDown size={14} />有新消息，回到底部</button>}
      {conversation && !conversation.archivedAt && <>
        {(!focused || running && session) && <div className="assistant-chat-actions">{!focused && <><button className="button" disabled={busy} onClick={() => void send('查看当前项目的制作进度')}>查看进度</button><button className="button" disabled={busy} onClick={() => void send('展示当前项目的制作结果')}>查看结果</button>{project && <button className="button" onClick={() => onOpenProject(project.id)}>打开项目<ArrowUpRight size={14} /></button>}</>}{running && session && <button className="button" disabled={busy} onClick={() => void act(async () => {await call('assistant.stop', {sessionId: session.id, projectId: session.projectId}); await assistantCache.refresh();})}>暂停制作</button>}</div>}
        {session?.approval && <p className="assistant-chat-approval" role="status">待确认：{session.approval.message}。{session.approval.command ? `回复“${session.approval.command}”。` : '看完结果后可回复“确认”，也可以直接提出修改。'}</p>}
        <form className="assistant-chat-compose" data-file-drop={dragging?'松开添加附件':undefined} onSubmit={event => {event.preventDefault(); if (!composing.current) void send();}}>
          {(reference || attachments.length > 0) && <div className="assistant-chat-materials">{reference && <span className="assistant-chat-chip">引用：{reference.label}<RemovalButton iconSize={13} label="移除当前引用" disabled={busy} onClick={() => {setReference(null); remember(`${draftKey}:reference`, 'null');}}/></span>}{attachments.map(attachment => <span className="assistant-chat-chip" key={attachment.id} data-arrival={arrivals.current.has(attachment.id)||undefined}>{arrivals.current.get(attachment.id)?<img className="assistant-attachment-thumb" src={arrivals.current.get(attachment.id)} alt=""/>:attachment.kind === 'image' ? <Image size={13} /> : <Paperclip size={13} />}{attachment.name}<RemovalButton iconSize={13} disabled={busy} label={`移除附件 ${attachment.name}`} onClick={() => {const next = attachments.filter(item => item.id !== attachment.id); setAttachments(next); remember(`${draftKey}:attachments`, JSON.stringify(next));}}/></span>)}</div>}
          <label className="sr-only" htmlFor={inputId}>发送制作要求</label><textarea ref={composer} id={inputId} rows={3} value={draft} maxLength={100000} placeholder="描述制作要求，也可以拖入参考图片或剧本…" onChange={event => {setDraft(event.target.value); remember(draftKey, event.target.value);}} onCompositionStart={() => {composing.current = true;}} onCompositionEnd={() => {composing.current = false;}} onKeyDown={event => {if (shouldSendChat(event, composing.current || event.nativeEvent.isComposing)) {event.preventDefault(); void send();}}} />
          {attachmentIssue && <p className="assistant-chat-attachment-error" role="alert">{attachmentIssue}</p>}
          {composerFailure && <div className="assistant-composer-error" role="status"><p>{composerFailure.message}</p><button type="button" className="button" disabled={busy} onClick={composerFailure.retry}>重试</button></div>}
          <div className="assistant-chat-composer-tools"><button type="button" className="button" title="最多 8 个附件，其中参考图片最多 4 张；单份不超过 20 MB" disabled={busy || attachments.length >= assistantChatAttachmentLimits.files} onClick={()=>addAttachments()}><Paperclip size={14} />添加附件</button>{!focused && <span>图片最多 4 张 · ⌘ / Ctrl + Enter 发送</span>}<button type="submit" className="button primary" aria-busy={Boolean(sendingTo)} disabled={busy || Boolean(attachmentIssue) || !draft.trim() && !attachments.length}><Send size={15} />{sendingTo ? '正在提交…' : '发送'}</button></div>
        </form>
      </>}
      {conversation?.archivedAt && <p className="assistant-chat-boundary">这条对话已归档，可随时恢复后继续。制作任务保持原状态。</p>}
    </div>
  </section>;
}

export function PixelSpeaker({role}: {role: AssistantChatMessage['role']}) {
  const glyph = role === 'assistant'
    ? 'M7 0h2v2h2v2h2v2h2v7h-2v2H3v-2H1V6h2V4h4zm-2 7v3h2V7zm4 0v3h2V7zm-4 5v1h6v-1z'
    : 'M5 1h6v1h2v6h-2v2H5V8H3V3h2zm0 4v2h2V5zm4 0v2h2V5zm-5 6h8v1h2v3H2v-3h2z';
  return <span className="assistant-speaker" data-speaker={role} aria-hidden="true">
    <svg width="18" height="18" viewBox="0 0 16 16" shapeRendering="crispEdges" fill="currentColor"><path d={glyph} fillRule="evenodd"/></svg>
  </span>;
}

export function ChatMessage({message, projectId, project, tasks, onOpenResult, onOpenMedia, delivery, onRetry, retryDisabled}: {
  message: AssistantChatMessage;
  projectId?: string;
  project?: ProductionProject;
  tasks?: ProductionTask[];
  onOpenResult?: () => void;
  onOpenMedia?: (media: AssistantChatMedia) => void;
  delivery?: Pick<OutgoingMessage, 'status' | 'error'>;
  onRetry?: () => void;
  retryDisabled?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState<'busy' | 'done' | 'failed' | null>(null);
  const long = message.text.length > 1800;
  const revision=message.role==='assistant' && message.result?.videoRevision?.projectId===projectId ? message.result?.videoRevision : undefined;
  const copy = async () => {setCopied('busy'); try {await navigator.clipboard.writeText(message.text); setCopied('done');} catch {setCopied('failed');}};
  return <article className={`assistant-chat-message ${message.role}`} data-message-id={messageKey(message)} data-delivery={delivery?.status}>
    <div className="assistant-chat-message-meta"><PixelSpeaker role={message.role}/><strong>{message.role === 'user' ? '你' : '制作助手'}</strong><time dateTime={message.createdAt}>{time(message.createdAt)}</time><button className="icon-button" aria-label={copied === 'done' ? '已复制消息' : '复制消息'} disabled={copied === 'busy'} onClick={() => void copy()}><Copy size={14} /></button></div>
    {(message.reference || message.attachments?.length) && <div className="assistant-chat-sent-materials">{message.reference && <span>引用：{message.reference.label}</span>}{message.attachments?.map(attachment => <span key={attachment.id}><Paperclip size={12} />{attachment.name}</span>)}</div>}
    <div className={long && !expanded ? 'assistant-chat-message-body collapsed' : 'assistant-chat-message-body'}><ChatMessageText text={message.text} advice={message.role==='assistant'} /></div>
    {long && <button type="button" className="assistant-chat-expand" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? '收起长消息' : '展开完整消息'}</button>}
    {delivery?.status === 'sending' && <div className="assistant-chat-delivery" role="status">正在发送</div>}
    {delivery?.status === 'failed' && <div className="assistant-chat-delivery">
      <div role="status"><strong>发送失败</strong>{delivery.error && <p>{delivery.error}</p>}</div>
      {onRetry && <button type="button" className="button" disabled={retryDisabled} onClick={onRetry}>重试</button>}
    </div>}
    {revision && (project?.id===projectId && tasks ?
      <VideoRevisionResult revision={revision} project={project} tasks={tasks}/> :
      <section className="video-revision-result" aria-label="视频修改稿">
        <VideoRevisionPrompt prompt={revision.prompt} title="查看修改后的提示词"/>
        {revision.referenceIssue&&<p>{revision.referenceIssue}</p>}
        {onOpenMedia&&<button type="button" className="button" onClick={()=>onOpenMedia({kind:'video',path:'',shotId:revision.segmentId,taskId:revision.taskId,label:'查看原视频'})}>查看原视频<ArrowUpRight size={13}/></button>}
      </section>)}
    {message.result && !message.result.videoRevision && <div className="assistant-chat-message-result"><span>{message.result.filesCount > 0 ? `${message.result.filesCount} 个结果文件` : message.result.target ? '已关联产出版本' : '已关联资产版本'}</span>{projectId && message.result.media?.length ? <div className="assistant-chat-media-grid">{message.result.media.map((media, index) => <figure key={`${media.path}:${index}`}><ChatMediaPreview projectId={projectId} media={media} /><figcaption>{media.label}</figcaption>{onOpenMedia && <button type="button" className="button" onClick={() => onOpenMedia(media)}>{media.assetId ? '查看此版本' : media.shotId ? '查看对应镜头' : '查看项目结果'}<ArrowUpRight size={13} /></button>}</figure>)}</div> : message.result.fileLabels?.length ? <ul>{message.result.fileLabels.map((label, index) => <li key={index}>{label}</li>)}</ul> : null}{onOpenResult && <button type="button" className="button" onClick={onOpenResult}>{message.result.target ? '查看此版本' : message.result.assetId ? '查看关联资产' : '查看项目结果'}<ArrowUpRight size={13} /></button>}</div>}
    <span className="assistant-chat-copy-status" role="status">{copied === 'done' ? '已复制' : copied === 'failed' ? '复制失败，请选择正文复制' : ''}</span>
  </article>;
}

function ChatMediaPreview({projectId, media}: {projectId: string; media: AssistantChatMedia}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!viewport.current) return;
    if (typeof IntersectionObserver === 'undefined') {setVisible(true); return;}
    const observer = new IntersectionObserver(entries => {if (entries.some(entry => entry.isIntersecting)) {setVisible(true); observer.disconnect();}}, {rootMargin: '100px'});
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);
  return <div ref={viewport} className="assistant-chat-media-preview">{visible ? <Media path={media.path} projectId={projectId} video={media.kind === 'video'} expandable={media.kind === 'image'} /> : <span>滚动到此处查看预览</span>}</div>;
}

export function ChatMessageText({text, advice=false}: {text: string;advice?:boolean}) {
  const blocks = text.split(/(```[\s\S]*?```)/g);
  return <>{blocks.map((block, index) => block.startsWith('```') ? <pre key={index}><code>{block.replace(/^```[^\n]*\n?/, '').replace(/```$/, '')}</code></pre> : block.split('\n').map((line, lineIndex) => {
    const body=line.replace(/^#{1,4}\s/, '');
    const label=advice?body.match(/^(?:问题(?:定位|分析)?|原因(?:分析)?|调整(?:建议|方向)|修改(?:建议|说明)|建议|改动说明)[：:]/u)?.[0]:undefined;
    const content = (label?body.slice(label.length):body).split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, partIndex) => part.startsWith('**') && part.endsWith('**') ? <strong key={partIndex}>{part.slice(2, -2)}</strong> : part.startsWith('`') && part.endsWith('`') ? <code key={partIndex}>{part.slice(1, -1)}</code> : part);
    return <p key={`${index}-${lineIndex}`} className={/^#{1,4}\s/.test(line) ? 'assistant-chat-text-heading' : /^\s*([-*]|\d+[.)])\s/.test(line) ? 'assistant-chat-text-list' : undefined}>{label&&<strong>{label}</strong>}{line ? content : <br />}</p>;
  }))}</>;
}
