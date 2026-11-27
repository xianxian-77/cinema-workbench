import {useSyncExternalStore} from 'react';
import type {AssistantChatAttachment,AssistantChatReference} from '../../shared/assistant-conversations';

export type FeedbackTurn = {
  requestId: string; createdAt: string; conversationId?: string;
  text: string; files: AssistantChatAttachment[]; reference?: AssistantChatReference;
  sources: {key:string;path:string}[];
  status: 'sending'|'accepted'|'failed'; error?: string;
};
const turns = new Map<string,FeedbackTurn>();
const changes = new EventTarget();
const subscribe = (notify:()=>void) => {changes.addEventListener('change',notify); return ()=>changes.removeEventListener('change',notify);};

function current(scope:string):FeedbackTurn|null {
  const turn=turns.get(scope);
  if(turn)return turn;
  try {
    const saved=JSON.parse(localStorage.getItem(scope+':review-turn')||'null') as FeedbackTurn|null;
    if(!saved?.requestId||!Array.isArray(saved.files)||!Array.isArray(saved.sources))return null;
    // A renderer restart can interrupt the IPC acknowledgement. A retry then reuses the exact request ID.
    if(saved.status==='sending'){saved.status='failed';saved.error='上次发送未收到回执。';}
    turns.set(scope,saved);return saved;
  }catch{return null;}
}

export function useFeedbackDelivery(scope:string):FeedbackTurn|null {
  return useSyncExternalStore(subscribe,()=>current(scope));
}
export function storeFeedbackTurn(scope:string,turn:FeedbackTurn|null) {
  if(turn)turns.set(scope,turn);else turns.delete(scope);
  try{
    if(turn)localStorage.setItem(scope+':review-turn',JSON.stringify(turn));
    else localStorage.removeItem(scope+':review-turn');
  }catch{/* The in-memory record still covers closing and reopening this video. */}
  changes.dispatchEvent(new Event('change'));
}
export function updateFeedbackTurn(scope:string,turn:FeedbackTurn,patch:Partial<FeedbackTurn>) {
  const saved=current(scope);
  if(saved?.requestId===turn.requestId)storeFeedbackTurn(scope,{...saved,...patch});
}
export const matchesFeedbackRequest=(requestId:string|undefined,turn:FeedbackTurn) =>
  requestId===turn.requestId||requestId==='chat-'+turn.requestId;
