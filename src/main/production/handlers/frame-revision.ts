import {UNHANDLED} from '../contracts';
import type {createFrameAssetLibrary} from '../frame/asset-library';
import {readFrameStories,saveFrameStory,saveFrameStoryMappings,type FrameStoryRuntime} from '../frame/story-versions';
import type {createFrameStoryUpdateRuntime} from '../frame/story-update-runtime';
import {parseProductionPayload} from '../../../shared/production-command-validation';

export interface FrameRevisionServices {
  library:ReturnType<typeof createFrameAssetLibrary>;
  story:FrameStoryRuntime;
  updates:Pick<ReturnType<typeof createFrameStoryUpdateRuntime>,'start'|'read'|'list'|'resume'|'pause'|'attachMedia'|'generateMissing'>;
}

export function createFrameRevisionHandler(services:FrameRevisionServices) {
  return async function handleFrameRevision(action:string,input:Record<string,unknown>):Promise<unknown|typeof UNHANDLED> {
    switch(action){
      case 'frame.library.read':return services.library.read(parseProductionPayload(action,input));
      case 'frame.library.detail':return services.library.detail(parseProductionPayload(action,input));
      case 'frame.library.saveSubject':return services.library.saveSubject(parseProductionPayload(action,input),'human');
      case 'frame.library.requirements':return services.library.saveRequirements(parseProductionPayload(action,input));
      case 'frame.library.match':return services.library.match(parseProductionPayload(action,input),'human');
      case 'frame.library.merge':return services.library.merge(parseProductionPayload(action,input));
      case 'frame.library.split':return services.library.split(parseProductionPayload(action,input));
      case 'frame.story.read':return readFrameStories(services.story,parseProductionPayload(action,input));
      case 'frame.story.capture':return saveFrameStory(services.story,parseProductionPayload(action,input));
      case 'frame.story.map':return saveFrameStoryMappings(services.story,parseProductionPayload(action,input));
      case 'frame.storyUpdate.start':return services.updates.start(parseProductionPayload(action,input));
      case 'frame.storyUpdate.read':return services.updates.read(parseProductionPayload(action,input));
      case 'frame.storyUpdate.list':return services.updates.list(parseProductionPayload(action,input));
      case 'frame.storyUpdate.resume':return services.updates.resume(parseProductionPayload(action,input));
      case 'frame.storyUpdate.pause':return services.updates.pause(parseProductionPayload(action,input));
      case 'frame.storyUpdate.attachMedia':return services.updates.attachMedia(parseProductionPayload(action,input));
      case 'frame.storyUpdate.generateMissing':return services.updates.generateMissing(parseProductionPayload(action,input));
      default:return UNHANDLED;
    }
  };
}
