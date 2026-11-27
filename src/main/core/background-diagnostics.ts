import type {Store} from './store';
import type {BackgroundDiagnostic} from '../../shared/background-diagnostics';

const categories=new Set(['Error','TypeError','RangeError','SyntaxError','ReferenceError','URIError','EvalError','AggregateError','AbortError','TimeoutError','UnknownError']);
const codes=new Set(['ENOENT','EACCES','EPERM','ENOSPC','EIO','EROFS','EMFILE','ENFILE','EBUSY','EEXIST','ENOTDIR','EISDIR','ENOTEMPTY','ECONNRESET','ECONNREFUSED','ECONNABORTED','ETIMEDOUT','ENOTFOUND','EAI_AGAIN','EPIPE','ENETUNREACH','EHOSTUNREACH','ERR_INVALID_STATE','ERR_SQLITE_ERROR','SQLITE_BUSY','SQLITE_LOCKED','SQLITE_CORRUPT']);
const safeCategory=(value:unknown)=>typeof value==='string'&&categories.has(value)?value:'UnknownError';
const safeCode=(value:unknown)=>typeof value==='string'&&codes.has(value)?value:undefined;

export function recentBackgroundDiagnostics(store:Pick<Store,'query'>):BackgroundDiagnostic[]{
  return store.query<BackgroundDiagnostic>(`SELECT id AS source,
    json_extract(payload,'$.category') AS category,json_extract(payload,'$.code') AS code,
    json_extract(payload,'$.count') AS count,json_extract(payload,'$.firstSeenAt') AS firstSeenAt,
    json_extract(payload,'$.lastSeenAt') AS lastSeenAt FROM records
    WHERE kind='background-diagnostic' AND json_valid(payload)
    ORDER BY json_extract(payload,'$.lastSeenAt') DESC,id LIMIT 64`).map(row=>({
      source:row.source,category:safeCategory(row.category),code:safeCode(row.code),
      count:row.count,firstSeenAt:row.firstSeenAt,lastSeenAt:row.lastSeenAt,
    }));
}

export function createBackgroundDiagnostics(store:Pick<Store,'get'|'put'|'execute'>){
  return (source:string,error:unknown)=>{
    try{
      const previous=store.get<{count:number;firstSeenAt:string}>('background-diagnostic',source);
      const timestamp=new Date().toISOString();
      const category=safeCategory(error instanceof Error?error.name:undefined);
      const rawCode=error&&typeof error==='object'&&'code' in error?String(error.code):'';
      const code=safeCode(rawCode);
      store.put('background-diagnostic',source,{source,category,code,count:(previous?.count||0)+1,firstSeenAt:previous?.firstSeenAt||timestamp,lastSeenAt:timestamp});
      store.execute("DELETE FROM records WHERE kind='background-diagnostic' AND id NOT IN (SELECT id FROM records WHERE kind='background-diagnostic' ORDER BY json_extract(payload,'$.lastSeenAt') DESC LIMIT 64)");
    }catch{}
  };
}
