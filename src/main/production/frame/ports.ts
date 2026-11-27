import type {FrameAssetGenerationPort} from './asset-generation';
import type {FrameAtmospherePort} from './atmosphere';
import type {FrameAutomationPort} from './automation';
import type {FrameContentPort} from './content';
import type {FrameImportPort} from './import';
import type {FramePrevisPort} from './previs';
import type {FramePromptPort, interruptFramePromptTasks} from './prompts';
import type {FrameReferencePort} from './reference-inputs';
import type {FrameVideoAdoptionPort,FrameVideoBuildPort,FrameVideoSubmissionPort} from './video';
import type {FrameVideoRevisionPort} from './video-revision';
import type {FrameVideoRegenerationPort} from './video-revision-submit';

export interface FrameControllers extends Iterable<[string, AbortController]> {
  get(id:string):AbortController|undefined;
  has(id:string):boolean;
  delete(id:string):boolean;
  set(id:string,controller:AbortController):void;
}

export interface FrameBusyWork extends Iterable<string> {
  has(id:string):boolean;
  delete(id:string):boolean;
  add(id:string):void;
}

function methods<T extends object, const Keys extends readonly (keyof T)[]>(host:T,...keys:Keys):Pick<T,Keys[number]> {
  const result = {} as Pick<T,Keys[number]>;
  for (const key of keys) {
    const value = host[key];
    result[key] = typeof value === 'function' ? value.bind(host) : value;
  }
  return result;
}

function busyWork(host:Pick<FrameBusyWork,'add'|'delete'|'has'>):Pick<FrameBusyWork,'add'|'delete'|'has'> {
  return {...methods(host,'delete','has'),add:id=>{host.add(id);}};
}

function controlTask(host:Pick<FrameControllers,'set'|'delete'>):Pick<FrameControllers,'set'|'delete'> {
  return {set:(id,controller)=>{host.set(id,controller);},delete:id=>host.delete(id)};
}

export function frameAtmospherePort(host:FrameAtmospherePort):FrameAtmospherePort {
  return {
    ...methods(host,'getProject','saveProject','projectRoot','resolveAsset','assetOf','uid','timestamp','isClosed','closeStoreWhenIdle'),
    store:methods(host.store,'put'),
    options:{...methods(host.options,'resourcesDir','emit'),core:methods(host.options.core,'runProduction','runFrame','runConversation')},
    busyProjects:busyWork(host.busyProjects),
    busyScopes:host.busyScopes && busyWork(host.busyScopes),
  };
}

export function frameContentPort(host:FrameContentPort):FrameContentPort {
  const {busyScopes}=host;
  return {
    ...frameAtmospherePort(host),
    root:host.root,
    store:methods(host.store,'get','query','put','transaction'),
    busyScopes:busyScopes && {...busyWork(busyScopes),...methods(busyScopes,Symbol.iterator)},
  };
}

export function frameImportPort(host:FrameImportPort):FrameImportPort {
  return {
    ...methods(host,'root','saveProject','saveTask','uid','timestamp'),
    store:methods(host.store,'put','transaction'),
    options:methods(host.options,'resourcesDir','emit'),
  };
}

export function frameReferencePort(host:FrameReferencePort):FrameReferencePort {
  return {
    ...methods(host,'getProject','saveProject','projectRoot','resolveAsset','assetOf','uid','timestamp','isClosed','closeStoreWhenIdle'),
    active:controlTask(host.active),
    busyScopes:host.busyScopes && busyWork(host.busyScopes),
  };
}

export function frameAssetGenerationPort(host:Omit<FrameAssetGenerationPort,'planAsset'|'generateAsset'>,actions:Pick<FrameAssetGenerationPort,'planAsset'|'generateAsset'>):FrameAssetGenerationPort {
  return {
    ...methods(host,'getProject','assetOf','saveProject','withSubmissionLock'),
    store:methods(host.store,'get','query'),
    queue:{getBatch:id=>host.queue.getBatch(id)},
    settings:{get image(){return host.settings.image;}},
    ...actions,
  };
}

export function framePromptPort(host:FramePromptPort):FramePromptPort {
  return {
    ...methods(host,'getProject','saveProject','projectRoot','resolveAsset','uid','timestamp','isClosed','closeStoreWhenIdle','withSubmissionLock'),
    store:methods(host.store,'get','put','transaction'),
    options:{...methods(host.options,'resourcesDir','emit'),core:methods(host.options.core,'runFrame','runConversation')},
    active:{...controlTask(host.active),...methods(host.active,'get')},
    busyProjects:busyWork(host.busyProjects),
    settings:{get video(){return methods(host.settings.video,'model','resolution');}},
  };
}

export function framePrevisPort(host:FramePrevisPort):FramePrevisPort {
  return {
    ...methods(host,'getProject','saveProject','projectRoot','resolveAsset','uid','timestamp','isClosed','closeStoreWhenIdle','withSubmissionLock'),
    store:methods(host.store,'get','list','put','query','transaction'),
    options:{...methods(host.options,'resourcesDir','emit','ffmpeg','ffprobe','previsRenderer'),core:methods(host.options.core,'runFrame','runConversation')},
    active:{...controlTask(host.active),...methods(host.active,'get','has')},
    busyProjects:busyWork(host.busyProjects),
    busyScopes:host.busyScopes && methods(host.busyScopes,'has'),
    settings:{get video(){return methods(host.settings.video,'model','resolution');}},
  };
}

export function framePromptShutdownPort(host:Parameters<typeof interruptFramePromptTasks>[0]):Parameters<typeof interruptFramePromptTasks>[0] {
  return {store:methods(host.store,'get'),active:methods(host.active,Symbol.iterator)};
}

export function frameAutomationPort(host:FrameAutomationPort):FrameAutomationPort {
  return {
    ...methods(host,'getProject','getTask','saveProject','saveTask','projectRoot','resolveAsset','uid','timestamp','isClosed','closeStoreWhenIdle'),
    store:methods(host.store,'get','list','query','put','transaction'),
    options:{...methods(host.options,'resourcesDir','ffmpeg','ffprobe'),core:methods(host.options.core,'runFrame','runConversation')},
    active:{...controlTask(host.active),...methods(host.active,'get')},
    busyProjects:methods(host.busyProjects,'has'),
    queue:{pauseTask:(...args)=>host.queue.pauseTask(...args),resumeTask:(...args)=>host.queue.resumeTask(...args),refresh:()=>host.queue.refresh()},
  };
}

export function frameVideoBuildPort(host:FrameVideoBuildPort):FrameVideoBuildPort {
  return {
    ...methods(host,'getProject','getTask','saveProject','projectRoot','resolveAsset','uid','timestamp'),
    store:methods(host.store,'get','query'),
    options:methods(host.options,'ffprobe'),
    settings:{get image(){return host.settings.image;},get video(){return host.settings.video;}},
  };
}

export function frameVideoSubmissionPort(host:FrameVideoSubmissionPort):FrameVideoSubmissionPort {
  return {...frameVideoBuildPort(host),...methods(host,'saveTask','withSubmissionLock'),queue:{refresh:()=>host.queue.refresh()}};
}

export function frameVideoAdoptionPort(host:FrameVideoAdoptionPort):FrameVideoAdoptionPort {
  return {
    ...methods(host,'getProject','getTask','saveTask','resolveAsset','saveProject','timestamp'),
    options:methods(host.options,'ffmpeg','ffprobe'),
    store:methods(host.store,'get','query'),
  };
}

export function frameVideoRevisionPort(host:FrameVideoRevisionPort):FrameVideoRevisionPort {
  return {
    ...methods(host,'getProject','getTask','projectRoot','resolveAsset','uid','isClosed','closeStoreWhenIdle'),
    options:{core:methods(host.options.core,'runFrame','runProduction')},
    active:{...controlTask(host.active),...methods(host.active,'get','has')},
  };
}

export function frameVideoRegenerationPort(host:FrameVideoRegenerationPort):FrameVideoRegenerationPort {
  return {
    ...methods(host,'getProject','getTask','saveTask','projectRoot','resolveAsset','withSubmissionLock','uid','timestamp','isClosed'),
    store:methods(host.store,'get','query'),
    settings:{get image(){return host.settings.image;},get video(){return host.settings.video;}},
  };
}
