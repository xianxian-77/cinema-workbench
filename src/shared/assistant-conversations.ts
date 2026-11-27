export interface AssistantChatReference {
  kind: 'asset' | 'shot' | 'video';
  id: string;
  revisionId?: string;
  label: string;
}

export interface AssistantChatVideoRevision {
  projectId: string;
  segmentId: string;
  taskId: string;
  requestId: string;
  prompt: string;
  summary: string;
  referenceIssue?: string;
}

export interface AssistantChatAttachment {
  id: string;
  name: string;
  kind: 'image' | 'document';
  bytes: number;
}

export const assistantChatAttachmentLimits = {files: 8, images: 4, fileBytes: 20 * 1024 * 1024, importBytes: 40 * 1024 * 1024} as const;

export function chatAttachmentIssue(attachments: ReadonlyArray<Pick<AssistantChatAttachment, 'kind'>>): string {
  if (attachments.length > assistantChatAttachmentLimits.files) return `一条消息最多添加 ${assistantChatAttachmentLimits.files} 个附件，请移除多余附件后发送`;
  if (attachments.filter(attachment => attachment.kind === 'image').length > assistantChatAttachmentLimits.images) return `一条消息最多添加 ${assistantChatAttachmentLimits.images} 张参考图片，请移除多余图片后发送`;
  return '';
}

export interface AssistantChatMedia {
  path: string;
  label: string;
  kind: 'image' | 'video';
  assetId?: string;
  revisionId?: string;
  shotId?: string;
  taskId?: string;
}

export interface AssistantChatMessage {
  id: string;
  sequence?: number;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  requestId?: string;
  attachments?: AssistantChatAttachment[];
  reference?: AssistantChatReference;
  result?: {assetId?: string; revisionId?: string; target?: AssistantOutputTarget; filesCount: number; fileLabels?: string[]; media?: AssistantChatMedia[]; videoRevision?: AssistantChatVideoRevision};
}

export interface AssistantChatListPage {
  conversations: AssistantChat[];
  next?: string;
  windowReset?: boolean;
}

export const assistantChatListWindowLimit = 1000;

export interface AssistantChat {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  sessionId?: string;
  messageCount: number;
  messageRevision?: number;
  preview: string;
}

export interface AssistantChatPage {
  conversation: AssistantChat;
  messages: AssistantChatMessage[];
  before?: string;
}
export type AssistantOutputTarget = {kind: 'script' | 'breakdown' | 'program' | 'previs'; id: string; segmentId?: string};
