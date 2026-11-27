import path from 'node:path';
import {build} from 'esbuild';
import type {Page} from 'playwright-core';
import type {AssistantChatMessage,AssistantChatReference} from '../../src/shared/assistant-conversations';

interface Submission {id:string; requestId:string; text:string; reference?:AssistantChatReference; modelScope:string}
interface ReviewService {
  requests:Submission[];
  fail():void;
  accept():void;
  finish():void;
}

declare global {interface Window {reviewService:ReviewService}}

/** Load the actual lazy 3D review bundle. Only the conversation transport is simulated. */
export async function installVideoReview(page:Page){
  const bundle=await build({
    entryPoints:['studio-3d/src/video-feedback-entry.jsx'],bundle:true,write:false,outfile:'video-feedback.min.js',
    format:'iife',globalName:'InkVideoFeedback',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
  });
  for(const file of bundle.outputFiles){
    await page.route('**/'+path.basename(file.path),route=>route.fulfill({
      contentType:file.path.endsWith('.css')?'text/css':'application/javascript',body:file.text,
    }));
  }
  await page.evaluate(()=>{
    const host=window as any;
    const original=host.studio.call;
    const requests:Submission[]=[],history:AssistantChatMessage[]=[];
    const events=new Set<(event:{type:string})=>void>();
    const notify=()=>events.forEach(fn=>fn({type:'production'}));
    const createdAt='2026-11-25T08:00:00Z';
    const chat=()=>({id:'review',projectId:'film',title:'片段复看',messageCount:history.length,messageRevision:history.length,preview:'',createdAt,updatedAt:createdAt});
    let current:{submission:Submission;resolve:(response:unknown)=>void;reject:(error:Error)=>void};
    host.studio.onEvent=(fn:(event:{type:string})=>void)=>{events.add(fn);return ()=>events.delete(fn)};
    host.studio.call=(method:string,request:any)=>{
      if(method!=='production.call')return original(method,request);
      if(!request.action.startsWith('conversations.'))return original(method,request);
      const {action,payload}=request;
      if(action==='conversations.create')return Promise.resolve(chat());
      if(action==='conversations.get')return Promise.resolve({conversation:chat(),messages:structuredClone(history)});
      if(action==='conversations.message'){
        requests.push(structuredClone(payload));
        return new Promise((resolve,reject)=>{current={resolve,reject,submission:payload}});
      }
      throw Error('Unexpected review action '+action);
    };
    window.reviewService={
      requests,
      fail(){current.reject(Error('服务暂时离线'))},
      accept(){
        const {submission,resolve}=current;
        history.push({id:'user-msg',role:'user',sequence:history.length+1,text:submission.text,createdAt,requestId:'chat-'+submission.requestId,reference:submission.reference});
        resolve({accepted:true,conversationId:submission.id});notify();
      },
      finish(){
        const {submission}=current;
        history.push({id:'assistant-msg',role:'assistant',sequence:history.length+1,text:'已调整镜头停顿。\n前半镜保留手指触到把手的动作。后半镜给指尖和湿车漆各留一拍，末帧接回原来的视线方向。',
          createdAt,requestId:'chat-'+submission.requestId,result:{filesCount:0,videoRevision:{
            projectId:'film',segmentId:'a',taskId:'a2',requestId:'take-revision',summary:'增加停顿',
            prompt:'0–2 秒 手握住把手后停一拍。保持固定近景，手背上的冷白反光随雨刷扫过。\n2–4 秒 镜头沿着指尖缓慢上移，焦点落在侧窗倒影里的眼睛。\n【参考图】沿用原镜头的湿车漆材质。\n参考标识：film_door_handle_rain_ref_'+'75c901afb324'.repeat(7),
          }}});
        notify();
      },
    };
  });
}
