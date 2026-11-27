import {projectWorldModelGuidanceFromResources} from '../model-world-guidance';
export {projectWorldModelGuidanceFromResources} from '../model-world-guidance';

export async function projectWorldModelGuidance(runtime:{options:{resourcesDir?:string}}):Promise<string> {
  return projectWorldModelGuidanceFromResources(runtime.options.resourcesDir);
}
