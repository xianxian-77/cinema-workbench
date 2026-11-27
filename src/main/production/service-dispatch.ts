import type {ProductionAction} from '../../shared/production-commands';
import type {AssistantChatAttachment,AssistantChatReference} from '../../shared/assistant-conversations';
import type {queryChatList} from './assistant-chat-store';
import {enterProductionCommand} from './command-entry';
import {productionCommandOwners} from '../../shared/production-commands';
import type {ProductionRequest,ProductionProject,ProductionSettings} from '../../shared/production-types';
import {UNHANDLED} from './contracts';
import {ensure} from '../core/files';
import {text} from './validation';
import {assistantChatListWindowLimit} from '../../shared/assistant-conversations';
import type {createWorkbenchAssistant} from './assistant';
import type {createFrameAutomation} from './frame/automation';


type ChatMaterials={files?:string[];attachments?:AssistantChatAttachment[];reference?:AssistantChatReference;attachmentNotes?:string};
export interface ProductionDispatchHost {
  settings:ProductionSettings;
  lifecycle:{readonly closed:boolean;beginChat():void;endChat():void};
  getProject(id:unknown):ProductionProject;
  groupProjectIds(id:string):string[];
  taskProject(id:string):string|undefined;
  batchProject(id:string):string|undefined;
  emit():void;
  checkpoint(input:Record<string,unknown>):Promise<unknown>;
  accept(projectId:unknown):unknown;
  cleanup():Promise<unknown>;
  readBrain(projectId:string,episodeId?:string):unknown;
  saveBrain(input:Record<string,unknown>):unknown;
  taskHistory(action:string,input:Record<string,unknown>):unknown;
  dispatchOwned(action:ProductionAction,input:Record<string,unknown>):Promise<unknown>;
  trainingImages:{dispatch(action:string,input:Record<string,unknown>):Promise<unknown>;assertProjectIdle(ids:string[]):void};
  assistant():ReturnType<typeof createWorkbenchAssistant>|undefined;
  frameAutomation():ReturnType<typeof createFrameAutomation>;
  conversations:{
    list(projectId:string|undefined,archived:boolean,query:string):unknown;
    page(input:Parameters<typeof queryChatList>[1]):unknown;
    attach(id:string,paths:unknown):Promise<unknown>;
    create(projectId:string):unknown;
    metadata(id:string):unknown;
    read(id:string,before?:string):unknown;
    update(id:string,patch:{title?:string;archived?:boolean}):unknown;
    prepare(id:string,attachmentIds:unknown,reference:unknown):Promise<ChatMaterials>;
    submit(input:{id:string;text:string;requestId:string;modelScope?:'video-codex'}&ChatMaterials):unknown;
  };
}

export function createProductionDispatcher(host:ProductionDispatchHost) {
  const {lifecycle,trainingImages,settings,getProject,conversations}=host;
  // NAS image projects can exist in the shared catalog without a local production project.
  const independentImageCommands:ReadonlySet<ProductionAction>=new Set([
    'storage.assetCatalog','storage.assetImport','storage.assetFolderCreate','storage.assetFolderRename',
  ]);

  async function dispatch(request: ProductionRequest): Promise<unknown> {
    const assistant=host.assistant();
    const command=enterProductionCommand(request,{isClosed:()=>lifecycle.closed,getProject});
    request=command;
    if(productionCommandOwners[command.action]==='frameAutomation')return host.frameAutomation().action(command.action,command.payload);
    if (request.action === "automation.checkpoint") return host.checkpoint( request.payload || {});
    if (request.action === "automation.accept") return host.accept( request.payload?.projectId);
    if (request.action === "automation.start") {
      const project = getProject(request.payload?.projectId);
      ensure(project.automationPolicy?.mode === "draft-auto" && !project.archivedAt, "请先开启项目自动草稿模式");
      return assistant?.startProject(project.id, settings.wechat.ownerId || "desktop");
    }
    ensure(!lifecycle.closed, "工作台已关闭");
    const input = request.payload || {};
    if (request.action.startsWith('training.images.')) return trainingImages!.dispatch(request.action, input);
    if (request.action === 'projects.archive' || request.action === 'projects.purge')
      trainingImages!.assertProjectIdle(host.groupProjectIds( String(input.id)));
    if (request.action === 'projects.cleanup') {
      const result = await host.cleanup();
      host.emit();
      return result;
    }
    if (request.action === 'production.brain.read') {
      return host.readBrain(text(input.projectId,'项目 ID',100),typeof input.episodeId==='string'&&input.episodeId.trim()?text(input.episodeId,'分集 ID',100):undefined);
    }
    if (request.action === 'production.brain.save') return host.saveBrain(input);
    if (['taskHistory.list', 'taskHistory.archive', 'taskHistory.restore'].includes(request.action)) return host.taskHistory(request.action,input);
    const taskProject = request.action.startsWith("tasks.") && typeof input.id === "string" ? host.taskProject(input.id) : undefined;
    const batchProject = request.action.startsWith("batches.") && typeof input.id === "string" ? host.batchProject(input.id) : undefined;
    const targetId = typeof input.projectId === "string" ? input.projectId : request.action === "projects.update" ? input.id : taskProject || batchProject;
    if (typeof targetId === "string" && !independentImageCommands.has(command.action) && !["projects.snapshots", "storage.verify", "storage.backups", "storage.restore", "storage.import", "episodes.assetUsage", "workbench.project", "workbench.projectActivity"].includes(request.action)) {
      ensure(!getProject(targetId).archivedAt, "项目已在回收站，请先恢复后再继续制作");
    }
    if (request.action === "assistant.status") return typeof input.senderId === "string" ? assistant?.status(input.senderId) : assistant?.status();
    if (request.action === 'conversations.list') return conversations.list( typeof input.projectId === 'string' ? input.projectId : undefined, input.archived === true, typeof input.query === 'string' ? input.query.slice(0, 500) : '');
    if (request.action === 'conversations.page') return conversations.page( {projectId: typeof input.projectId === 'string' ? input.projectId : undefined, archived: input.archived === true, query: typeof input.query === 'string' ? input.query.slice(0, 500) : '', cursor: typeof input.cursor === 'string' ? input.cursor : undefined, retainedIds: Array.isArray(input.retainedIds) ? input.retainedIds.slice(0, assistantChatListWindowLimit).filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 100) : undefined});
    if (request.action === 'conversations.attach') {
      lifecycle.beginChat();
      try {return await conversations.attach( text(input.id, '对话', 100), input.paths);}
      finally {lifecycle.endChat();}
    }
    if (request.action === 'conversations.create') {
      const project = getProject(text(input.projectId, '对话项目', 100));
      ensure(!project.archivedAt, '请先恢复项目，再新建对话');
      const conversation = conversations.create(project.id);
      host.emit();
      return conversation;
    }
    if (request.action === 'conversations.get') return input.metadataOnly === true ? conversations.metadata( text(input.id, '对话', 100)) : conversations.read( text(input.id, '对话', 100), typeof input.before === 'string' ? input.before : undefined);
    if (request.action === 'conversations.rename' || request.action === 'conversations.archive') {
      const conversation = conversations.update( text(input.id, '对话', 100), request.action === 'conversations.rename' ? {title: text(input.title, '对话名称', 100)} : {archived: input.archived !== false});
      host.emit();
      return conversation;
    }
    if (request.action === 'conversations.message') {
      ensure(assistant, '对话助手尚未准备好');
      lifecycle.beginChat();
      try {
        const id = text(input.id, '对话', 100);
        const materials = input.attachmentIds !== undefined || input.reference !== undefined ? await conversations.prepare( id, input.attachmentIds, input.reference) : {};
        ensure(!lifecycle.closed, '工作台已关闭');
        return conversations.submit({id,text:text(input.text,'消息',100000),requestId:text(input.requestId,'消息标识',100),...(input.modelScope === 'video-codex' ? {modelScope: input.modelScope} : {}),...materials});
      } finally {lifecycle.endChat();}
    }
    if (request.action === 'assistant.message') return assistant?.steer(text(input.sessionId, '执行会话', 100), input.projectId, text(input.text, '调整要求', 100000));
    if (request.action === "assistant.stop" || request.action === "assistant.resume") {
      if (typeof input.sessionId === "string") return assistant?.control(input.sessionId, input.projectId, request.action === "assistant.resume");
      const senderId = text(input.senderId, "对话标识", 500);
      return request.action === "assistant.stop" ? assistant?.pause(senderId) : assistant?.resume(senderId);
    }
    const result=await host.dispatchOwned(command.action,input);
    if(result!==UNHANDLED)return result;
    throw new Error(`不支持的制作操作：${request.action}`);
  }

  return dispatch;
}
