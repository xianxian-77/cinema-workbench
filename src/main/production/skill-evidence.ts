import type {ProductionProject} from '../../shared/production-types';
import type {ProductionRuntime} from './contracts';
import {confined} from '../core/files';
import {selectSkillEvidence,evidenceAttachmentContext} from '../core/skill-evidence';
export {evidenceAttachmentContext};
export async function projectSkillEvidence(runtime:Pick<ProductionRuntime,'projectRoot'>,project:ProductionProject,query:string){
  if(!project.skillSnapshotPath)return {images:[],ids:[],context:''};
  return selectSkillEvidence(await confined(runtime.projectRoot(project.parentProjectId||project.id),project.skillSnapshotPath),query);
}
