import {imageCredentialScope} from '../../shared/image-settings';
import type {ProductionSettings} from '../../shared/production-types';
import type {SecretStore} from './contracts';

type ImageEndpoint=Pick<ProductionSettings['image'],'provider'|'baseUrl'>;
const prefix='image-credentials-v1\n';

export function createImageCredentials(store:SecretStore,legacyEndpoint?:ImageEndpoint) {
  const legacyScope=legacyEndpoint&&imageCredentialScope(legacyEndpoint);
  let needsMigration=false;
  const load=async()=>{
    const value=await store.get();
    if(!value)return new Map<string,string>();
    if(!value.startsWith(prefix)){
      needsMigration=!!legacyScope;
      return new Map<string,string>(legacyScope?[[legacyScope,value]]:[]);
    }
    try{
      const entries:unknown=JSON.parse(value.slice(prefix.length));
      if(Array.isArray(entries)&&entries.every(entry=>Array.isArray(entry)&&entry.length===2&&entry.every(item=>typeof item==='string'&&item.length)))return new Map<string,string>(entries);
    }catch{}
    return new Map<string,string>();
  };
  const keys=load();
  let pending=Promise.resolve();
  const persist=(scope?:string,key?:string)=>{
    const operation=pending.then(async()=>{
      const current=await keys;
      if(!scope&&!needsMigration)return;
      const next=new Map(current);
      if(scope&&key)next.set(scope,key);
      await store.set(prefix+JSON.stringify([...next]));
      if(scope&&key)current.set(scope,key);
      needsMigration=false;
    });
    pending=operation.catch(()=>{});
    return operation;
  };
  return {
    async get(endpoint:ImageEndpoint){const scope=imageCredentialScope(endpoint);return scope?(await keys).get(scope):undefined;},
    async scopes(){return [...(await keys).keys()];},
    set(endpoint:ImageEndpoint,key:string){
      const scope=imageCredentialScope(endpoint);
      if(!scope)throw new Error('请先填写有效的图片 API 地址');
      return persist(scope,key);
    },
    migrate:()=>persist(),
  };
}

export type ImageCredentials=ReturnType<typeof createImageCredentials>;
