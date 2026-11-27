import type {AssistantChatMessage} from '../../shared/assistant-conversations';
import type {ProductionFocus} from '../production/shared';

/** A result link previews the recorded version; it never adopts or selects a production baseline. */
export function resultLocation(result:AssistantChatMessage['result']):{stage?:number;focus?:ProductionFocus}{
  const target=result?.target;
  if(target?.kind==='program')return {stage:3,focus:{kind:'frame-prompt',id:target.segmentId||'',programId:target.id}};
  if(target?.kind==='previs')return {stage:3,focus:{kind:'frame-prompt',id:target.segmentId||'',taskId:target.id}};
  if(target?.kind==='script')return {stage:0,focus:{kind:'script',id:target.id}};
  if(target?.kind==='breakdown')return {stage:0,focus:{kind:'breakdown',id:target.id}};
  if(result?.assetId)return {stage:1,focus:{kind:'asset',id:result.assetId,revisionId:result.revisionId}};
  return {};
}
