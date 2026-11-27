import {promises as fs} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type {AssistantChatAttachment, AssistantChatReference} from '../../shared/assistant-conversations';
import {assistantChatAttachmentLimits, chatAttachmentIssue} from '../../shared/assistant-conversations';
import {ensure} from '../core/files';
import type {Store} from '../core/store';
import {extractDocument} from '../media';
import type {ProductionRuntime} from './contracts';
import {getAssistantConversation} from './assistant-conversations';

type AttachmentRecord = AssistantChatAttachment & {projectId: string; conversationId: string; path: string; excerpt?: string};
const imageExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const documentExtensions = new Set(['.txt', '.md', '.markdown', '.pdf', '.docx']);
const publicAttachment = ({id, name, kind, bytes}: AssistantChatAttachment): AssistantChatAttachment => ({id, name, kind, bytes});

export type ChatAttachmentImportPort = Pick<ProductionRuntime,'getProject'|'projectRoot'|'uid'> & {store: Pick<Store,'get'|'put'|'transaction'>};
export type ChatAttachmentReadPort = Pick<ProductionRuntime,'getProject'|'getTask'|'resolveAsset'> & {store: Pick<Store,'get'>};

export async function importChatAttachments(runtime: ChatAttachmentImportPort, id: string, paths: unknown): Promise<AssistantChatAttachment[]> {
  const conversation = getAssistantConversation(runtime.store, id);
  const project = runtime.getProject(conversation.projectId);
  ensure(!conversation.archivedAt && !project.archivedAt, '请先恢复项目和对话，再添加附件');
  ensure(Array.isArray(paths) && paths.length > 0 && paths.length <= assistantChatAttachmentLimits.files && paths.every(filename => typeof filename === 'string'), '一次最多添加 8 个附件，其中参考图片最多 4 张');
  const limitIssue = chatAttachmentIssue((paths as string[]).map(filename => ({kind: imageExtensions.has(path.extname(filename).toLowerCase()) ? 'image' : 'document'})));
  ensure(!limitIssue, limitIssue);
  const attachmentRoot = path.join(runtime.projectRoot(project.id), 'chat-attachments');
  const folder = path.join(attachmentRoot, runtime.uid());
  const imported: AttachmentRecord[] = [];
  let bytes = 0;
  let created = false;
  try {
    await fs.mkdir(attachmentRoot, {recursive: true});
    const root = await fs.realpath(runtime.projectRoot(project.id));
    const parent = await fs.lstat(attachmentRoot);
    ensure(parent.isDirectory() && !parent.isSymbolicLink() && (await fs.realpath(attachmentRoot)).startsWith(root + path.sep), '附件目录不在当前项目内');
    await fs.mkdir(folder);
    created = true;
    for (const filename of paths as string[]) {
      const extension = path.extname(filename).toLowerCase();
      ensure(imageExtensions.has(extension) || documentExtensions.has(extension), '仅支持 PNG、JPG、WebP 图片和 TXT、Markdown、PDF、DOCX 剧本');
      const stat = await fs.lstat(filename);
      ensure(stat.isFile() && !stat.isSymbolicLink(), '附件须为本地普通文件');
      ensure(stat.size > 0 && stat.size <= assistantChatAttachmentLimits.fileBytes, '单个附件须小于 20 MB 且不能为空');
      bytes += stat.size;
      ensure(bytes <= assistantChatAttachmentLimits.importBytes, '本次附件合计超过 40 MB，请分次添加');
      const attachmentId = runtime.uid();
      const name = path.basename(filename).slice(0, 180);
      const target = path.join(folder, `${attachmentId}${extension}`);
      const source = await fs.open(filename, 'r');
      try {
        const current = await source.stat();
        ensure(current.isFile() && current.size === stat.size, '附件已变化，请重新选择');
        const content = await source.readFile();
        ensure(content.length === stat.size, '附件已变化，请重新选择');
        await fs.writeFile(target, content, {mode: 0o600, flag: 'wx'});
      } finally {await source.close();}
      const kind = imageExtensions.has(extension) ? 'image' as const : 'document' as const;
      let excerpt: string | undefined;
      if (kind === 'image') {
        const metadata = await sharp(target, {limitInputPixels: 50_000_000}).metadata();
        ensure(Boolean(metadata.width && metadata.height), '参考图片无法读取');
        await sharp(target, {limitInputPixels: 50_000_000}).rotate().resize({width: 512, height: 512, fit: 'inside', withoutEnlargement: true}).toBuffer();
      } else {
        const document = await extractDocument(target, extension);
        ensure(document.text.trim(), '文档中没有可提取的文字，请使用含文字的剧本文件');
        excerpt = document.text.slice(0, 8000) + (document.limited || document.text.length > 8000 ? '\n[仅展示开头，完整资料可通过附件引用导入]' : '');
      }
      imported.push({id: attachmentId, name, kind, bytes: stat.size, projectId: project.id, conversationId: id, path: path.relative(runtime.projectRoot(project.id), target), ...(excerpt ? {excerpt} : {})});
    }
    runtime.store.transaction(() => imported.forEach(attachment => runtime.store.put('assistant-chat-attachment', attachment.id, attachment)));
    return imported.map(publicAttachment);
  } catch (error) {
    if (created) await fs.rm(folder, {recursive: true, force: true});
    throw error;
  }
}

export async function prepareChatMaterials(runtime: ChatAttachmentReadPort, id: string, attachmentIds: unknown, reference: unknown): Promise<{files?: string[]; attachments?: AssistantChatAttachment[]; reference?: AssistantChatReference; attachmentNotes?: string}> {
  const conversation = getAssistantConversation(runtime.store, id);
  const project = runtime.getProject(conversation.projectId);
  ensure(attachmentIds === undefined || Array.isArray(attachmentIds) && attachmentIds.length <= assistantChatAttachmentLimits.files && attachmentIds.every(item => typeof item === 'string'), '附件引用无效或超过 8 个，请移除多余附件后发送');
  const attachments: AssistantChatAttachment[] = [];
  const files: string[] = [];
  const notes: string[] = [];
  for (const attachmentId of [...new Set((attachmentIds || []) as string[])]) {
    const record = runtime.store.get<AttachmentRecord>('assistant-chat-attachment', attachmentId);
    ensure(record && record.conversationId === id && record.projectId === project.id, '附件不属于这条对话，请重新添加');
    const media = await runtime.resolveAsset(project.id, record.path);
    ensure((await fs.stat(media.filename)).isFile(), '附件已不可用，请重新添加');
    const index = files.length;
    files.push(media.filename);
    attachments.push(publicAttachment(record));
    if (record.excerpt) notes.push(`attachment:${index} ${record.name}\n${record.excerpt.slice(0, 1600)}`);
  }
  const limitIssue = chatAttachmentIssue(attachments);
  ensure(!limitIssue, limitIssue);
  let selected: AssistantChatReference | undefined;
  if (reference !== undefined && reference !== null) {
    ensure(typeof reference === 'object' && !Array.isArray(reference), '引用对象无效');
    const value = reference as Record<string, unknown>;
    ensure(typeof value.id === 'string' && value.id.length <= 100 && (value.revisionId === undefined || typeof value.revisionId === 'string' && value.revisionId.length <= 100), '引用对象无效');
    if (value.kind === 'asset') {
      const asset = project.assets.find(item => item.id === value.id);
      ensure(asset, '引用资产已不存在，请重新选择');
      const revision = value.revisionId ? asset.revisions.find(item => item.id === value.revisionId) : undefined;
      ensure(!value.revisionId || revision, '引用版本已不存在，请重新选择');
      selected = {kind: 'asset', id: asset.id, label: `${asset.name}${revision ? ` · 第 ${revision.number} 版` : ''}`, ...(revision ? {revisionId: revision.id} : {})};
    } else if (value.kind === 'video') {
      ensure(typeof value.revisionId === 'string' && value.revisionId, '请选择具体的视频版本');
      const task = runtime.getTask(value.revisionId);
      ensure(project.frame && task.projectId === project.id && task.kind === 'video' && task.targetType === 'segment' &&
        task.targetId === value.id && task.frame && task.frame.segmentId === value.id, '这版视频不属于当前项目的指定片段');
      ensure(task.status === 'completed' && task.filePath, '请选择已完成的视频版本');
      const segment = project.frame.programs.find(program => program.id === task.frame!.programId)?.segments.find(item => item.id === task.targetId);
      selected = {kind: 'video', id: task.targetId, revisionId: task.id, label: `${segment?.title || '视频片段'} · ${task.createdAt}`};
    } else {
      ensure(value.kind === 'shot' && value.revisionId === undefined, '镜头引用无效');
      const shot = project.shots.find(item => item.id === value.id);
      ensure(shot, '引用镜头已不存在，请重新选择');
      selected = {kind: 'shot', id: shot.id, label: `镜头 ${shot.order} · ${shot.title}`};
    }
  }
  return {...(files.length ? {files, attachments} : {}), ...(selected ? {reference: selected} : {}), ...(notes.length ? {attachmentNotes: notes.join('\n\n').slice(0, 6400)} : {})};
}
