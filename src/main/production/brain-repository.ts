import type {Store} from '../core/store';
import type {ProductionBrainState} from '../../shared/production-brain';
import {readProductionBrain,saveProductionBrain,type ProductionBrainPort} from './production-brain';

const brainKey=(projectId:string,episodeId?:string)=>`${projectId}:${episodeId||'root'}`;

export function createProductionBrainPort(host: {
  store: Pick<Store,'get'|'put'|'query'|'transaction'>;
  getProject: ProductionBrainPort['getProject'];
  groupProjectIds: ProductionBrainPort['groupProjectIds'];
  timestamp: ProductionBrainPort['timestamp'];
}): ProductionBrainPort {
  return {
    getProject: id => host.getProject(id),
    groupProjectIds: id => host.groupProjectIds(id),
    timestamp: () => host.timestamp(),
    transaction: operation => host.store.transaction(operation),
    readState: (projectId,episodeId) => host.store.get<ProductionBrainState>('production-brain',brainKey(projectId,episodeId)),
    saveState: state => host.store.put('production-brain',brainKey(state.projectId,state.episodeId),state),
    artifactRecords: projectIds => {
      if(!projectIds.length)return [];
      const placeholders=projectIds.map(()=>'?').join(',');
      return host.store.query<{id:string;kind:string;payload:string}>(`SELECT id,kind,payload FROM records WHERE json_extract(payload,'$.projectId') IN (${placeholders}) AND kind<>'production-brain'`,projectIds);
    },
  };
}

export function createProductionBrain(host: Parameters<typeof createProductionBrainPort>[0]) {
  const port=createProductionBrainPort(host);
  return {
    read: (projectId:string,episodeId?:string) => readProductionBrain(port,projectId,episodeId),
    save: (input:Record<string,unknown>) => saveProductionBrain(port,input),
  };
}
