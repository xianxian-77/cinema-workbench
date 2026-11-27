import type {Store} from '../../core/store';
import type {ProductionProject} from '../../../shared/production-types';
import {removeLegacyStoryboardState} from '../../../shared/frame-routes';
import {frameHash} from './hash';

export function migrateLegacyFrameProjects(store:Pick<Store,'entries'|'put'|'transaction'>,timestamp:string):void{
  store.transaction(()=>{
    const projects=store.entries<ProductionProject>('project');
    const retiredByGroup=new Map<string,Set<string>>();
    for(const {value:project} of projects){
      const group=project.parentProjectId||project.id;
      const retired=retiredByGroup.get(group)||new Set<string>();
      for(const asset of project.assets)if((asset as {purpose?:string}).purpose==='storyboard')retired.add(asset.id);
      retiredByGroup.set(group,retired);
    }
    for(const {id,value:original} of projects){
      const project=structuredClone(original);
      if(!removeLegacyStoryboardState(project,retiredByGroup.get(project.parentProjectId||project.id)))continue;
      const retiredFiles=original.assets.filter(asset=>(asset as {purpose?:string}).purpose==='storyboard').flatMap(asset=>asset.revisions.flatMap(revision=>[revision.imagePath,revision.referenceImagePath].filter((value):value is string=>!!value)));
      store.put('frame-legacy-state',`${id}:${frameHash(original)}`,{version:1,projectId:id,migratedAt:timestamp,original,retiredFiles:[...new Set(retiredFiles)],filesDeleted:false});
      store.put('project',id,project);
    }
  });
}
