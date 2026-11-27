import type {Store} from '../core/store';
import type {ProductionAdapters, ProductionTask, ImageResult} from '../../shared/production-types';
import type {MediaExecutionPort} from './media-execution-port';
import {applyMediaProjectSkill, assertMediaSkillCurrent, type MediaSkillRuntime} from './media-skill-context';
import {reserveSubmission} from './draft-core';
import {createTaskRepository} from './repositories';
import {validatePrevisVideo} from './frame/previs-video';

export interface MediaExecutionHost extends Omit<MediaSkillRuntime, 'store'|'options'> {
  store: Pick<Store, 'get'|'put'|'query'|'transaction'>;
  options: MediaSkillRuntime['options'] & {ffmpeg: string; ffprobe: string};
  adapters: Pick<ProductionAdapters, 'imageGenerate'|'imageSubmit'|'videoSubmit'>;
  completeImage(task: ProductionTask, result: ImageResult): Promise<ProductionTask>;
  completeVideo(task: ProductionTask, result: Awaited<ReturnType<ProductionAdapters['videoSubmit']>>): Promise<ProductionTask>;
}

export function createMediaExecutionPort(host: MediaExecutionHost): MediaExecutionPort {
  const {getProject, getTask, saveTask, recordTaskEvent, projectRoot, resolveAsset, uid, timestamp, isClosed} = host;
  const compiler: MediaSkillRuntime = {
    getProject, getTask, saveTask, recordTaskEvent, projectRoot, resolveAsset, uid, timestamp, isClosed,
    store: {
      get: host.store.get.bind(host.store),
      put: host.store.put.bind(host.store),
    },
    options: {
      resourcesDir: host.options.resourcesDir,
      core: {
        runProduction: (...args) => host.options.core.runProduction(...args),
        runFrame: host.options.core.runFrame?.bind(host.options.core),
        runConversation: host.options.core.runConversation?.bind(host.options.core),
      },
    },
  };
  const budget = {
    store: {
      get: host.store.get.bind(host.store),
      put: host.store.put.bind(host.store),
      query: host.store.query.bind(host.store),
      transaction: host.store.transaction.bind(host.store),
    },
    getProject, getTask, timestamp,
  };
  const tasks = createTaskRepository({
    get: host.store.get.bind(host.store),
    query: host.store.query.bind(host.store),
  });
  const previs = {
    getProject, projectRoot, resolveAsset,
    store: {get: host.store.get.bind(host.store)},
    options: {ffprobe: host.options.ffprobe},
  };
  return {
    frameVideoSource: id => host.store.get('frame-video-source',id),
    resourcesDir: host.options.resourcesDir,
    ffmpeg: host.options.ffmpeg,
    ffprobe: host.options.ffprobe,
    getProject, getTask, saveTask, recordTaskEvent, projectRoot, resolveAsset, isClosed,
    projectTasks: id => tasks.project(id),
    applySkill: (task, signal) => applyMediaProjectSkill(compiler, task, signal),
    assertSkillCurrent: task => assertMediaSkillCurrent({getProject, isClosed}, task),
    reserveSubmission: id => reserveSubmission(budget, id),
    validatePrevis: (id, video, duration, signal, images) => validatePrevisVideo(previs, id, video, duration, signal, images),
    submitImage: input => host.adapters.imageSubmit
      ? host.adapters.imageSubmit(input)
      : host.adapters.imageGenerate(input).then(filePath => ({status: 'completed', filePath})),
    submitVideo: input => host.adapters.videoSubmit(input),
    completeImage: host.completeImage,
    completeVideo: host.completeVideo,
  };
}
