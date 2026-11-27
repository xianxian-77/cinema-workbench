import type {WorkbenchAssistantPort} from './assistant';
import type {AssistantToolPort} from './assistant-tools';
import type {ChatAttachmentImportPort, ChatAttachmentReadPort} from './assistant-chat-attachments';

function methods<Host extends object, Key extends keyof Host>(host: Host, ...keys: Key[]): Pick<Host, Key> {
  const result = {} as Pick<Host, Key>;
  for (const key of keys) {
    const value = host[key];
    result[key] = typeof value === 'function' ? value.bind(host) : value;
  }
  return result;
}

export function workbenchAssistantPort(host: WorkbenchAssistantPort): WorkbenchAssistantPort {
  return {
    ...methods(host, 'getProject', 'getTask', 'projectRoot', 'resolveAsset', 'assetOf', 'shotOf', 'uid', 'timestamp', 'isClosed', 'closeStoreWhenIdle', 'getWechat'),
    store: methods(host.store, 'get', 'list', 'put', 'query', 'execute', 'transaction'),
    options: {
      ...methods(host.options, 'dataDir', 'resourcesDir', 'ffmpeg', 'ffprobe', 'emit'),
      core: methods(host.options.core, 'call', 'runConversation'),
    },
    settings: {get video() {return {model: host.settings.video.model};}},
  };
}

export function assistantToolPort(host: AssistantToolPort): AssistantToolPort {
  return {
    ...methods(host, 'getProject', 'getTask', 'projectRoot', 'resolveAsset', 'assetOf', 'shotOf', 'uid', 'timestamp', 'isClosed', 'closeStoreWhenIdle', 'saveProject', 'withSubmissionLock'),
    store: methods(host.store, 'get', 'list', 'put', 'query', 'execute', 'transaction'),
    options: {
      ...methods(host.options, 'ffmpeg', 'ffprobe'),
      core: methods(host.options.core, 'call', 'runFrame', 'runProduction'),
      movies: host.options.movies && methods(host.options.movies, 'search', 'detail'),
    },
    settings: {get image() {return host.settings.image;}, get video() {return host.settings.video;}},
    queue: {getBatch: id => host.queue.getBatch(id)},
    active: methods(host.active, 'get', 'has', 'set', 'delete'),
  };
}

export function chatAttachmentImportPort(host: ChatAttachmentImportPort): ChatAttachmentImportPort {
  return {
    ...methods(host, 'getProject', 'projectRoot', 'uid'),
    store: methods(host.store, 'get', 'put', 'transaction'),
  };
}

export function chatAttachmentReadPort(host: ChatAttachmentReadPort): ChatAttachmentReadPort {
  return {
    ...methods(host, 'getProject', 'getTask', 'resolveAsset'),
    store: methods(host.store, 'get'),
  };
}
