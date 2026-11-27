import {createFrameActionHandler} from './handlers/frame';
import {frameAssetGenerationPort,frameContentPort,frameImportPort,frameReferencePort} from './frame/ports';
import {handleFrameContentAction} from './frame/content';
import {handleFrameImportAction} from './frame/import';
import {handleFrameReferenceAction} from './frame/reference-inputs';
import {handleFrameAssetGeneration} from './frame/asset-generation';
import {handleMediaAction} from './handlers/media';
import {handleProjectAction} from './handlers/project';
import {handleReferenceAction} from './handlers/reference';
import {handleTimelineAction} from './handlers/timeline';
import {handleTrainingAction} from './handlers/training';
import {handleStorageAction,type assetLibrary} from './handlers/storage';
import {handleOpenFilmAction} from './handlers/openfilm';
import {handleEpisodeAction} from './episodes';
import {purgeProject} from './project-purge';
import {syncProjectEvidence} from './evidence';
import {generateScript,importScript,saveScript} from './script-pipeline';
import {skillBindingReader} from './skill-binding-validation';
import {frameProjectWorkPrefix} from '../../shared/frame-production';
import type {ProductionRuntime} from './contracts';
import type {ProductionProject} from '../../shared/production-types';
import type {Bootstrap,TrainingJob} from '../../shared/types';
import path from 'node:path';

export function selectMethods<Host extends object, Key extends keyof Host>(host:Host,...keys:Key[]):Pick<Host,Key> {
  const result={} as Pick<Host,Key>;
  for(const key of keys){const value=host[key];result[key]=typeof value==='function'?value.bind(host):value;}
  return result;
}

export function createProductionActionPorts(runtime: ProductionRuntime, libraryAssets: ReturnType<typeof assetLibrary>, readNasSettings: () => Promise<Bootstrap['settings']|undefined>, handleFrameRevision: (action:string,input:Record<string,unknown>)=>Promise<unknown>) {
  const {root,store,options,active,busyScopes,queryControllers,busyProjects,settings,queue,adapters,normalizeProject,
    uid,timestamp,getProject,saveProject,resetStages,projectRoot,skillInstructions,closeStoreWhenIdle,resolveAsset,getTask,
    newTask,saveTask,launchTask,recordTaskEvent,withSubmissionLock,assetOf,shotOf,completeImage,completeVideo}=runtime;
  const frameContent=frameContentPort(runtime),frameImport=frameImportPort(runtime),frameReference=frameReferencePort(runtime);
  const taskHistory={timestamp,store:selectMethods(store,'get','list','put','delete','transaction'),options:{emit:options.emit,core:selectMethods(options.core,'call')}};
  const taskCenter={...taskHistory,store:{...taskHistory.store,...selectMethods(store,'entries','query')},getTask};
  const evidence={root,timestamp,options:{core:selectMethods(options.core,'call')}};
  const scriptWrite={getProject,saveProject,resetStages,uid,timestamp};
  const scriptAnalysis={...scriptWrite,root,projectRoot,skillInstructions,closeStoreWhenIdle,store:selectMethods(store,'put'),
    settings:{get image(){return {size:settings.image.size};}},busyProjects:selectMethods(busyProjects,'has','add','delete'),options:{resourcesDir:options.resourcesDir,core:selectMethods(options.core,'runProduction')}};
  const projectPort={root,projectRoot,settings,uid,timestamp,getProject,saveProject,normalizeProject,
    store:selectMethods(store,'get','getAsync','query','queryAsync','list','put','delete','transaction'),busyProjects:selectMethods(busyProjects,'has','add','delete'),
    hasScopedWork:(id:string)=>[...(busyScopes||[])].some(scope=>scope.startsWith(frameProjectWorkPrefix(id))),closeStoreWhenIdle,emit:options.emit,
    getTrainingJob:async(id:string)=>await options.core.call('jobs.get',{id}) as TrainingJob,
    syncEvidence:(project:ProductionProject,job:TrainingJob)=>syncProjectEvidence(evidence,project,job),
    initialization:{root,uid,timestamp,getProject,saveProject,isClosed:runtime.isClosed,closeStoreWhenIdle,active:selectMethods(active,'set','delete'),
      skills:skillBindingReader(options.core),importScript:(input:Record<string,unknown>)=>importScript(scriptWrite,input),generateScript:(input:Record<string,unknown>)=>generateScript(scriptAnalysis,input)},
    workbench:{...evidence,getProject,saveProject,settings,normalizeProject,store:selectMethods(store,'query','queryAsync','getAsync','registerFunction','execute')},taskCenter,
    purge:(project:ProductionProject)=>purgeProject({root,projectRoot,uid,emit:options.emit,store:selectMethods(store,'get','put','list','delete','execute','query','transaction','entries')},project),
    saveScript:(input:Record<string,unknown>)=>saveScript(scriptWrite,input),
    frameScript:(action:'frame.script.save'|'frame.script.import',input:Record<string,unknown>)=>handleFrameContentAction(action,input,frameContent)};
  const storagePort={root,projectRoot,uid,timestamp,getProject,normalizeProject,libraryAssets,readNasSettings,
    store:selectMethods(store,'get','put','query','entries','transaction'),metadataPath:path.join(options.dataDir,'production','studio.sqlite'),isProjectBusy:(id:string)=>busyProjects.has(id),emit:options.emit};
  const episodePort={root,uid,timestamp,getProject,emit:options.emit,store:selectMethods(store,'get','put','query','transaction')};
  const exportTasks={getProject,saveProject,getTask,newTask,saveTask,launchTask,resetStages,projectRoot,resolveAsset,uid};
  const videoTools={ffmpeg:options.ffmpeg,ffprobe:options.ffprobe};
  const openFilm={...exportTasks,timestamp,recordTaskEvent,withSubmissionLock,store:selectMethods(store,'get','query','list','put'),
    options:{...videoTools,resourcesDir:options.resourcesDir,core:selectMethods(options.core,'runProduction','runFrame','runConversation')},
    openFilmHost:options.openfilm&&selectMethods(options.openfilm,'open','inspect','render')};
  const timeline={...exportTasks,shotOf,options:videoTools,store:selectMethods(store,'get')};
  const draft={getProject,saveProject,getTask,projectRoot,resolveAsset,assetOf,shotOf,timestamp,options:videoTools,store:selectMethods(store,'get','query','list','put','transaction')};
  const training={root,uid,timestamp,getProject,saveProject,resetStages,withSubmissionLock,assetOf,resolveAsset,projectRoot,
    store:selectMethods(store,'get','list','query','put'),options:{resourcesDir:options.resourcesDir,core:selectMethods(options.core,'call','captureSkillIdentity','assertSkillIdentity','runFrame','runConversation')}};
  const media={...frameContent,getTask,saveTask,shotOf,newTask,skillInstructions,completeVideo,completeImage,resetStages,recordTaskEvent,withSubmissionLock,
    settings:{get image(){return settings.image;},get video(){return settings.video;}},options:{...frameContent.options,...videoTools},
    adapters:selectMethods(adapters,'imageQuery','videoQuery'),active:{...selectMethods(active,'has','set','delete','values'),get size(){return active.size;}},
    queryControllers:selectMethods(queryControllers,'has','set','delete'),queue:selectMethods(queue,'addToBatch','cancelBatch','cancelTask','createBatch','finishBatchPreparation','getBatch','pauseBatch','pauseTask','refresh','resumeBatch','resumeTask')};
  const frameAsset=frameAssetGenerationPort(runtime,{planAsset:input=>handleFrameContentAction('frame.asset.plan',input,frameContent,{reuseIfCurrent:true}),generateAsset:input=>handleMediaAction('assets.generate',input,media)});
  const handlers = {
    frameRevision:handleFrameRevision,
    frameImport:(action:string,input:Record<string,unknown>)=>handleFrameImportAction(action,input,frameImport),
    frameReference:(action:string,input:Record<string,unknown>)=>handleFrameReferenceAction(action,input,frameReference),
    frameAsset:(action:string,input:Record<string,unknown>)=>handleFrameAssetGeneration(action,input,frameAsset),
    frameContent:(action:string,input:Record<string,unknown>)=>handleFrameContentAction(action,input,frameContent),frame:createFrameActionHandler(runtime),
    episodes:(action:string,input:Record<string,unknown>)=>handleEpisodeAction(action,input,episodePort),
    project:(action:string,input:Record<string,unknown>)=>handleProjectAction(action,input,projectPort),
    reference:(action:string,input:Record<string,unknown>)=>handleReferenceAction(action,input,{...evidence,getProject,saveProject,uid,resolveAsset}),
    training:(action:string,input:Record<string,unknown>)=>handleTrainingAction(action,input,training),
    media:(action:string,input:Record<string,unknown>)=>handleMediaAction(action,input,media),
    timeline:(action:string,input:Record<string,unknown>)=>handleTimelineAction(action,input,timeline,{exportOpenFilm:data=>handleOpenFilmAction('edits.export',data,openFilm)}),
    storage:(action:string,input:Record<string,unknown>)=>handleStorageAction(action,input,storagePort),
    openfilm:(action:string,input:Record<string,unknown>)=>handleOpenFilmAction(action,input,openFilm),
  };
  return {handlers,draft,taskHistory};
}
