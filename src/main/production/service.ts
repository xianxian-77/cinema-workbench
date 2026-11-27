import {assistantToolPort,chatAttachmentImportPort,chatAttachmentReadPort,workbenchAssistantPort} from './assistant-ports';
import {createFrameRevisionHandler} from './handlers/frame-revision';
import {createFrameAssetLibrary} from './frame/asset-library';
import {captureFrameAssetBasis} from './frame/asset-basis';
import {createFrameStoryUpdateRuntime} from './frame/story-update-runtime';
import {createStoryUpdateRecords} from './frame/story-update-records';
import {assetLibrary} from './handlers/storage';
import {retryProjectPurges} from './project-purge';
import {groupProjectIds,createEpisodeRepository,resolveEpisodeAsset} from './episodes';
import {frameAutomationPort,frameContentPort,framePromptShutdownPort} from './frame/ports';
import {prepareFrameStageShots} from './frame/content';
import {createProductionActionPorts,selectMethods} from './service-action-ports';
import {createSettingsRuntime,handleSettingsAction} from './handlers/settings';
import {checkpointDraft,acceptDraft} from './automation';
import {handleTaskHistory} from './task-history';
import type {Bootstrap} from '../../shared/types';
import {createProductionBrain} from './brain-repository';
import {createAssistantConversation,getAssistantConversation,listAssistantConversations,readAssistantConversation,submitAssistantConversation,updateAssistantConversation} from './assistant-conversations';
import {queryChatList} from './assistant-chat-store';
import {importChatAttachments,prepareChatMaterials} from './assistant-chat-attachments';
import {UNHANDLED} from './contracts';
import {productionCommandOwners} from '../../shared/production-commands';
import type {ProductionTask,ProductionBatch} from '../../shared/production-types';
import {createProductionDispatcher} from './service-dispatch';
import {createTaskRepository} from './repositories';
import {releaseUnsubmittedReservation} from './draft-core';
import {ProductionLifecycle} from './runtime-lifecycle';
import {createMediaExecutionPort} from './media-execution-host';
import {createProductionTasks} from './task-lifecycle';
import {recoverProductionRecords,recoverProductionTasks} from './startup-recovery';
import {createProductionAdapters} from './adapters';
import {executeMediaTask} from './media-task-execution';
import {instrumentProductionCore} from './skill-metrics';
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { Store } from "../core/store";
import { ensure } from "../core/files";
import type {
  ProductionProject,
  ProductionSettings,
  ImageGenerationInput,
} from "../../shared/production-types";
import {invalidateWorkflowAfter, normalizeProductionProject} from './workflow-compatibility';
import { imageProvider, imageProviderDefaults } from "../../shared/image-settings";
import {createImageCredentials} from './image-credentials';
import { createWechatBridge } from "./wechat";
import type { ProductionOptions, ProductionRuntime } from "./contracts";
import { timestamp, uid } from "./validation";
import {projectSkillInstructions} from './skill-context';
import { ProductionQueue } from "./queue";
import {createFrameAutomation,interruptFramePromptWork} from './frame/automation';
import {withFrameAutomationContext} from './frame/automation-context';
import { createAssistantTools } from "./assistant-tools";
import { createWorkbenchAssistant, type AssistantInput } from "./assistant";
import { createTaskNotifications } from "./task-notifications";
import {TrainingImages} from './training-images';
import type {TrainingImageSource} from '../../shared/training-image-types';
import {createBackgroundDiagnostics} from '../core/background-diagnostics';
import {removeLegacyStoryboardState} from '../../shared/frame-routes';
import {productionMovieSearchSettings, productionSettingsForStorage} from './movie-search-settings';

export type { ProductionOptions } from "./contracts";

export async function createProductionService(options: ProductionOptions) {
  const store = new Store(path.join(options.dataDir, "production"));
  const backgroundError=createBackgroundDiagnostics(store);
  recoverProductionRecords(store,timestamp());
  const root = path.join(options.dataDir, "production", "projects");
  await fs.mkdir(root, { recursive: true });
  const measuredCore=instrumentProductionCore(options.core,store,root);
  options=new Proxy(options,{get:(target,key)=>key==='core'?measuredCore:Reflect.get(target,key)});
  let queue: ProductionQueue | undefined;
  let trainingImages: TrainingImages | undefined;
  let assistant: ReturnType<typeof createWorkbenchAssistant> | undefined;
  let taskNotifications: ReturnType<typeof createTaskNotifications> | undefined;
  const lifecycle=new ProductionLifecycle({pendingRemoteIds:createTaskRepository(store).pendingRemoteIds,closeStore:()=>store.close()},()=>Boolean(taskNotifications?.busy||assistant?.isBusy()||trainingImages?.busy));
  const {active,queryControllers,busyProjects,busyScopes,closeStoreWhenIdle}=lifecycle;
  const submissionLocks=new Set<string>();
  const defaults: ProductionSettings = {
    image: {
      ...imageProviderDefaults.grsai,
      hasKey: false,
    },
    video: {
      cliPath: "",
      model: "seedance2.5",
      resolution: "720p",
      ratio: "16:9",
    },
    wechat: {
      enabled: false,
      baseUrl: "https://ilinkai.weixin.qq.com",
      connected: false,
    },
    movieSearchUrl: "http://127.0.0.1:8787",
  };
  const saved = store.get<ProductionSettings>("settings", "main");
  const imageCredentials=createImageCredentials(options.imageSecrets,saved?.image);
  const movieSearchSettings = await productionMovieSearchSettings(store, saved?.movieSearchUrl, options.movieSearchSettings);
  let settings: ProductionSettings = {
    ...defaults,
    ...saved,
    image: {
      ...defaults.image,
      ...saved?.image,
      provider: saved?.image ? imageProvider(saved.image) : defaults.image.provider,
      hasKey: Boolean(await imageCredentials.get(saved?.image??defaults.image)),
    },
    imageCredentialScopes:await imageCredentials.scopes(),
    video: {
      ...defaults.video,
      ...saved?.video,
      cliPath: saved?.video?.cliPath && path.isAbsolute(saved.video.cliPath) && !existsSync(saved.video.cliPath)
        ? ""
        : saved?.video?.cliPath || defaults.video.cliPath,
    },
    wechat: { ...defaults.wechat, ...saved?.wechat, connected: false },
  };
  Object.defineProperty(settings, 'movieSearchUrl', {enumerable: true, get: () => movieSearchSettings.get()});
  if(saved?.movieSearchUrl !== undefined || saved?.video?.cliPath !== settings.video.cliPath)store.put("settings","main",productionSettingsForStorage(settings));
  const episodes = createEpisodeRepository({store, root, normalize: normalizeProductionProject, timestamp, emit: () => {if (!lifecycle.closed) options.emit();}});
  const getProject = (id:unknown) => {
    const project=episodes.get(id);
    removeLegacyStoryboardState(project);
    return project;
  };
  const projectRoot = (id: unknown) => path.join(root, getProject(id).id);
  const saveProject=episodes.save;
  const withSubmissionLock = async <T,>(key: string, work: () => Promise<T>) => {
    ensure(!submissionLocks.has(key), "同一对象正在创建生成任务，请等待当前提交完成");
    submissionLocks.add(key);
    try { return await work(); }
    finally { submissionLocks.delete(key); }
  };
  const assetOf = (project: ProductionProject, id: unknown) => {
    const asset = project.assets.find((item) => item.id === id);
    ensure(asset, "找不到素材卡");
    return asset;
  };
  const shotOf = (project: ProductionProject, id: unknown) => {
    const shot = project.shots.find((item) => item.id === id);
    ensure(shot, "找不到镜头");
    return shot;
  };
  const persistSettings = () => {
    store.put("settings", "main", productionSettingsForStorage(settings));
    if (!lifecycle.closed) options.emit();
  };
  const resetStages = invalidateWorkflowAfter;
  const adapters =
    options.adapters ||
    createProductionAdapters({
      dataDir: options.dataDir,
      dreamina: options.dreamina,
      dreaminaCanvas: options.dreaminaCanvas,
      getSettings: () => settings,
      getImageKey: imageCredentials.get,
    });
  const resolveAsset=(projectId:string,requested:string)=>resolveEpisodeAsset({store,root,getProject},projectId,requested);
  const {saveTask,getTask,recordTaskEvent,newTask,completeImage,completeVideo,launchTask}=createProductionTasks({
    store:{get:store.get.bind(store),put:store.put.bind(store),transaction:store.transaction.bind(store)},
    ffmpeg:options.ffmpeg,ffprobe:options.ffprobe,active,uid,timestamp,getProject,saveProject,assetOf,shotOf,resolveAsset,
    resetStages,isClosed:()=>lifecycle.closed,emit:options.emit,refresh:()=>queue?.refresh(),closeStoreWhenIdle,
    releaseReservation:id=>releaseUnsubmittedReservation({store,getTask,getProject,timestamp},id),
  });
  recoverProductionTasks({store:{get:store.get.bind(store),query:store.query.bind(store)},saveTask,recordTaskEvent});
  async function skillInstructions(project: ProductionProject) {
    ensure(project.skillSnapshotPath, "请先完成并加载项目风格");
    return projectSkillInstructions({projectRoot}, project);
  }

  const runtime: ProductionRuntime = {
    store,
    root,
    options,
    settings,
    adapters,
    active,
    queryControllers,
    busyProjects,
    busyScopes,
    get queue() { return queue!; },
    uid,
    timestamp,
    getProject,
    projectRoot,
    saveProject,
    saveTask,
    recordTaskEvent,
    withSubmissionLock,
    getTask,
    assetOf,
    shotOf,
    normalizeProject:normalizeProductionProject,
    persistSettings,
    setMovieSearchUrl: async (value: string) => {await movieSearchSettings.set(value);},
    resetStages,
    resolveAsset,
    newTask,
    skillInstructions,
    completeVideo,
    completeImage,
    launchTask,
    isClosed: () => lifecycle.closed,
    closeStoreWhenIdle,
    getWechat: () => wechat,
    openFilmHost: options.openfilm,
  };
  const cleanupPort={root,store:selectMethods(store,'list','delete')};
  await retryProjectPurges(cleanupPort);
  const mediaExecution=createMediaExecutionPort({store,options:{core:options.core,resourcesDir:options.resourcesDir,ffmpeg:options.ffmpeg,ffprobe:options.ffprobe},adapters,
    getProject,getTask,saveTask,recordTaskEvent,projectRoot,resolveAsset,uid,timestamp,isClosed:()=>lifecycle.closed,completeImage,completeVideo});
  queue = new ProductionQueue({store,options:{emit:options.emit},active,queryControllers,getProject,saveProject,
    timestamp,uid,isClosed:()=>lifecycle.closed,getTask,saveTask,recordTaskEvent,launchTask},(task,signal)=>withFrameAutomationContext(task.projectId,()=>executeMediaTask(mediaExecution,task,signal),task.frameAutomationRunId));
  trainingImages = new TrainingImages({getProject,resolveAsset,uid,timestamp,isClosed:runtime.isClosed,closeStoreWhenIdle,
    store:{get:store.get.bind(store),put:store.put.bind(store),query:store.query.bind(store),transaction:store.transaction.bind(store)},
    options:{dataDir:options.dataDir,emit:options.emit,getImageKey:imageCredentials.get},
    settings:{get image(){return settings.image;}},adapters:{imageGenerate:adapters.imageGenerate,imageQuery:adapters.imageQuery,imageSubmit:adapters.imageSubmit}});
  const settingsRuntime=createSettingsRuntime({settings,options:{imageSecrets:options.imageSecrets,videoCodexSecrets:options.videoCodexSecrets},imageCredentials,adapters,imageAdapters:adapters,getWechat:()=>wechat,
    store:{query:store.query.bind(store)},persistSettings,setMovieSearchUrl:runtime.setMovieSearchUrl});
  await settingsRuntime.videoCodex.refresh();
  const brain=createProductionBrain({store:{get:store.get.bind(store),put:store.put.bind(store),query:store.query.bind(store),transaction:store.transaction.bind(store)},
    getProject,groupProjectIds:id=>groupProjectIds(store,id),timestamp});
  const readNasSettings=async()=>options.core.settings?.() ?? (await options.core.call('bootstrap') as Bootstrap).settings;
  const libraryAssets=assetLibrary({root:path.join(options.dataDir,'production'),active,isClosed:runtime.isClosed,closeStoreWhenIdle,
    store:selectMethods(store,'get','put','query','transaction','delete'),timestamp,emit:options.emit,runFrame:options.core.runFrame,getProject,assetOf,resolveAsset,readNasSettings});
  const revisionLibrary=createFrameAssetLibrary({readProject:getProject,saveProject,uid,timestamp,captureBasis:(project,references)=>captureFrameAssetBasis({resolveAsset},project,references)});
  const storyUpdates=createFrameStoryUpdateRuntime({getProject,saveProject,uid,timestamp,projectRoot,resolveAsset,getMediaTask:getTask,
    readVideoModel:()=>settings.video.model,
    prepareStageShots:(input,signal)=>{
      const port=frameContentPort(runtime);
      return prepareFrameStageShots({...port,saveProject:project=>{signal.throwIfAborted();return port.saveProject(project);}},{...input,signal});
    },
    records:createStoryUpdateRecords({get:store.get.bind(store),put:store.put.bind(store),query:store.query.bind(store),transaction:store.transaction.bind(store)},()=>{if(!lifecycle.closed)options.emit();}),
    runFrame:(directory,prompt,schema,request)=>{
      const run=options.core.runFrame||options.core.runConversation||(!request?.images?.length?options.core.runProduction:undefined);
      ensure(run,'当前文字模型不能读取素材图片，请配置支持图片的文字模型');
      return run.call(options.core,directory,prompt,schema,request);
    },
    submitImage:async input=>(await dispatch({action:'assets.generate',payload:{projectId:input.projectId,assetId:input.assetId,reviewedPrompt:input.reviewedPrompt}}) as ProductionTask).id,
    beginOperation:()=>lifecycle.beginChat(),endOperation:()=>lifecycle.endChat(),onBackgroundError:error=>backgroundError('frame.storyUpdate',error),
  });
  storyUpdates.recover();
  const handleFrameRevision=createFrameRevisionHandler({library:revisionLibrary,story:{getProject,saveProject,uid,timestamp},updates:storyUpdates});
  const {handlers,draft,taskHistory}=createProductionActionPorts(runtime,libraryAssets,readNasSettings,handleFrameRevision);
  const attachmentImport=chatAttachmentImportPort(runtime),attachmentRead=chatAttachmentReadPort(runtime);

  const dispatch=createProductionDispatcher({
    lifecycle,trainingImages,settings,getProject,assistant:()=>assistant,frameAutomation:()=>frameAutomation,
    groupProjectIds:id=>groupProjectIds(store,id),
    taskProject:id=>store.get<ProductionTask>('task',id)?.projectId,
    batchProject:id=>store.get<ProductionBatch>('batch',id)?.projectId,
    emit:options.emit,checkpoint:input=>checkpointDraft(draft,input),accept:id=>acceptDraft(draft,id),
    cleanup:()=>retryProjectPurges(cleanupPort),readBrain:brain.read,
    saveBrain:brain.save,taskHistory:(action,input)=>handleTaskHistory(action,input,taskHistory),
    dispatchOwned:async(action,input)=>{
      const owner=productionCommandOwners[action];
      if(owner==='settings')return handleSettingsAction(action,input,settingsRuntime);
      const handle=owner in handlers?handlers[owner as keyof typeof handlers]:undefined;
      return handle?handle(action,input):UNHANDLED;
    },
    conversations:{
      list:(projectId,archived,query)=>listAssistantConversations(store,projectId,archived,query),
      page:input=>queryChatList(store,input),attach:(id,paths)=>importChatAttachments(attachmentImport,id,paths),
      create:id=>createAssistantConversation(store,id,timestamp()),metadata:id=>getAssistantConversation(store,id),
      read:(id,before)=>readAssistantConversation(store,id,before),update:(id,patch)=>updateAssistantConversation(store,id,patch,timestamp()),
      prepare:(id,attachmentIds,reference)=>prepareChatMaterials(attachmentRead,id,attachmentIds,reference),
      submit:input=>submitAssistantConversation(store,input,{
        getProject,projectRoot,handle:message=>assistant!.handle(message),ownerId:settings.wechat.ownerId,
        timestamp,emit:()=>{if(!lifecycle.closed)options.emit();},storeClosed:()=>lifecycle.storeClosed,
        started:()=>lifecycle.beginChat(),settled:()=>lifecycle.endChat(),
      }),
    },
  });
  const frameAutomation=createFrameAutomation(frameAutomationPort(runtime),dispatch);

  assistant = createWorkbenchAssistant(workbenchAssistantPort(runtime), createAssistantTools(assistantToolPort(runtime), dispatch));
  const onMessage = (message: AssistantInput) => assistant!.handle(message);
  const wechat = (options.createWechat || createWechatBridge)({
    dataDir: options.dataDir,
    getSettings: () => settings,
    secrets: options.wechatSecrets,
    onMessage: (message) => assistant!.receive(message),
    onState: (state) => {
      if (lifecycle.closed) return;
      settings.wechat = {
        ...settings.wechat,
        ...state,
        enabled: settings.wechat.enabled || state.connected,
      };
      persistSettings();
    },
  });
  taskNotifications = createTaskNotifications({
    store,
    getProject,
    assetOf,
    sendTo: wechat.sendTo,
    isClosed: () => lifecycle.closed || lifecycle.storeClosed,
    onIdle: closeStoreWhenIdle,
    onError: backgroundError,
  });
  lifecycle.start({
    tickAssistant:async()=>{await assistant?.tick();},
    tickAutomation:()=>{frameAutomation.tick();void libraryAssets.tick().catch(error=>backgroundError('library.tick',error));},
    pollNotifications:async()=>{await taskNotifications?.poll();},
    queryTask:id=>dispatch({action:'tasks.query',payload:{id}}),
    onError:backgroundError,
  });
  queue.refresh();
  if (saved?.wechat.enabled) wechat.start();
  return {
    dispatch,
    getVideoCodexConnection: settingsRuntime.videoCodex.connect,
    resolveTrainingReferences(projectId: string, assetIds: string[]) {
      return trainingImages!.resolveReferences(projectId, assetIds);
    },
    generateTrainingImage(input: ImageGenerationInput & {meta?: TrainingImageSource}) {
      return trainingImages!.generate(input);
    },
    settings: () => settings,
    resolveAsset,
    projectRoot,
    onMessage,
    assistant,
    close() {
      lifecycle.close(()=>{
        queue?.close();trainingImages?.close();assistant?.close();wechat.stop();
        interruptFramePromptWork(framePromptShutdownPort(runtime));
        storyUpdates.close();
      });    },
  };
}
