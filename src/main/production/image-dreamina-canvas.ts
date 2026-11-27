import {randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import type {ImageGenerationInput, ImageResult, ProductionExecutionSettings} from '../../shared/production-types';
import {SubmissionRejectedError,SubmissionUnknownError} from './image-http';
import {saveGeneratedImagePng} from './image-result-file';

type Result = Record<string, any>;
type Call = (args:string[],signal?:AbortSignal,timeout?:number)=>Promise<string>;
type Settings = ProductionExecutionSettings['image'];
const dataOf=(result:Result)=>result.data&&typeof result.data==='object'?result.data:result;
const stateOf=(value:unknown)=>String(value||'').toLowerCase();
const failedState=(value:unknown)=>['failed','error','rejected','cancelled','canceled'].includes(stateOf(value));
const successfulState=(value:unknown)=>['succeeded','success','completed','finished','done'].includes(stateOf(value));
const parseOrUndefined=(parse:(value:string)=>Result,value?:string)=>{if(!value)return undefined;try{return parse(value)}catch{return undefined}};
const errorDetail=(result?:Result)=>String(result?.error?.diagnostics?.[0]?.detail||result?.error?.message||'').trim();
const approvalMessage=(result?:Result)=>{
  const quote=Number(result?.creditConfirmation?.minimumCreditCeiling);
  return Number.isFinite(quote)&&quote>0?`即梦本次报价至少需要 ${quote} 积分，超过当前单张积分上限；请在设置中调整后重试`:'即梦本次报价未获得积分上限批准，请在设置中调整单张积分上限后重试';
};
const canvasId=(settings:Settings)=>{
  if(!settings.dreaminaCanvasProjectId)throw Error('即梦 5.5 需要关联一个制作项目后才能生成');
  return settings.dreaminaCanvasProjectId;
};

async function ensureCanvas(call:Call,id:string,title:string,signal?:AbortSignal){
  try{await call(['canvas','use',id],signal,15000);return}
  catch(useError){
    try{await call(['canvas','create',title,`--project-id=${id}`],signal,30000)}
    catch(createError){
      try{await call(['canvas','use',id],signal,15000);return}
      catch{throw createError||useError}
    }
    await call(['canvas','use',id],signal,15000);
  }
}

async function uploadReference(call:Call,projectId:string,filename:string,signal?:AbortSignal){
  const output=await call(['resource','upload',`--file=${filename}`,`--name=${path.basename(filename)}`,`--project-id=${projectId}`,`--resource-id=${randomUUID()}`],signal,180000);
  const result=parseOrUndefined((value)=>JSON.parse(value) as Result,output);
  const resourceId=String(dataOf(result||{}).resourceId||'');
  if(!resourceId)throw Error('即梦参考图上传未返回资源编号');
  return resourceId;
}

export async function submitDreaminaCanvasImage(input:ImageGenerationInput,call:Call,parse:(value:string)=>Result):Promise<ImageResult>{
  const settings=input.executionSettings;
  if(!settings)throw Error('即梦 5.5 缺少生成设置');
  const projectId=canvasId(settings);
  const ceiling=Number(settings.dreaminaCreditCeiling||0);
  if(!Number.isInteger(ceiling)||ceiling<=0)throw Error('请先在设置中填写即梦单张积分上限，当前为 0，不会自动执行付费生成');
  await ensureCanvas(call,projectId,settings.dreaminaCanvasTitle||'源筑映画制作',input.signal);
  const references:string[]=[];
  for(const filename of input.references)references.push(await uploadReference(call,projectId,filename,input.signal));
  input.signal?.throwIfAborted();
  const submitId=randomUUID();
  const args=['node','create','image',`--project-id=${projectId}`,`--submit-id=${submitId}`,`--title=${settings.dreaminaCanvasTitle||'制作图片'}`,`--mode=${references.length?'i2i':'t2i'}`,'--model=seedream_5.5',`--prompt=${input.prompt}`,`--ratio=${settings.aspectRatio||'16:9'}`,`--resolution=${settings.size.toUpperCase()}`,'--count=1','--run',`--credit-ceiling=${ceiling}`];
  for(const id of references)args.push(`--ref=res:${id}`);
  let result:Result|undefined;
  let exitCode=0;
  try{result=parse(await call(args,input.signal,240000))}
  catch(error){
    result=parseOrUndefined(parse,(error as {stdout?:string}).stdout);
    exitCode=Number((error as {exitCode?:number}).exitCode);
    if([2,10,11,13].includes(exitCode))throw new SubmissionRejectedError(exitCode===10?approvalMessage(result):errorDetail(result)||(error as Error).message);
    throw Object.assign(new SubmissionUnknownError(`即梦画布提交结果待核实：${(error as Error).message}。请先查询原任务，避免重复消耗积分`),{remoteId:submitId});
  }
  if(exitCode!==0)throw Object.assign(new SubmissionUnknownError('即梦画布提交结果待核实，请先查询原任务'),{remoteId:submitId});
  const data=dataOf(result),submission=data.submission||{};
  const remoteId=String(submission.submitId||data.submitId||result.submitId||submitId);
  if(submission.awaitingConfirmation||data.awaitingConfirmation)throw new SubmissionRejectedError('即梦本次报价未获得积分上限批准，请在设置中提高单张积分上限后重试');
  if(stateOf(submission.state)==='awaiting_confirmation')throw new SubmissionRejectedError('即梦本次报价未获得积分上限批准，请在设置中提高单张积分上限后重试');
  if(failedState(submission.state)||stateOf(submission.submissionOutcome)==='rejected')return {status:'failed',remoteId,error:errorDetail(result)||'即梦画布生成失败'};
  if(!remoteId)throw Object.assign(new SubmissionUnknownError('即梦画布未返回提交编号，提交状态待核实'),{remoteId:submitId});
  return {status:'pending',remoteId};
}

export async function queryDreaminaCanvasImage(remoteId:string,outputDir:string,settings:Settings,call:Call,parse:(value:string)=>Result,signal?:AbortSignal):Promise<ImageResult>{
  const projectId=canvasId(settings);
  let result:Result;
  try{result=parse(await call(['operation','status',remoteId,`--project-id=${projectId}`],signal,60000))}
  catch(error){result=parseOrUndefined(parse,(error as {stdout?:string}).stdout)||{}}
  const data=dataOf(result),resources=Array.isArray(data.resources)?data.resources:[];
  if(failedState(data.state)||stateOf(data.submissionOutcome)==='rejected'||resources.some((resource:Result)=>failedState(resource.state)))return {status:'failed',remoteId,error:errorDetail(result)||resources.find((resource:Result)=>failedState(resource.state))?.message||'即梦画布生成失败'};
  const resource=resources.find((item:Result)=>successfulState(item.state)&&item.resourceId);
  if(!resource||!successfulState(data.state))return {status:'pending',remoteId,error:errorDetail(result)||undefined};
  const temporary=path.join(outputDir,`dreamina-canvas-${randomUUID()}.download`);
  try{
    await fs.mkdir(outputDir,{recursive:true});
    await call(['resource','download',String(resource.resourceId),`--project-id=${projectId}`,`--output=${temporary}`],signal,180000);
    const root=await fs.realpath(outputDir),filename=await fs.realpath(temporary);
    if(!filename.startsWith(root+path.sep))throw Error('即梦下载文件不在任务目录内');
    const bytes=await fs.readFile(filename);
    if(!bytes.length||bytes.length>100*1024*1024)throw Error('即梦图片文件为空或超过大小限制');
    return {status:'completed',remoteId,filePath:await saveGeneratedImagePng(bytes,outputDir),progress:100};
  }catch(error){
    return {status:'pending',remoteId,error:`即梦已生成，但图片尚未保存：${(error as Error).message}。请查询原任务，无需重新生成。`};
  }finally{await fs.rm(temporary,{force:true}).catch(()=>undefined)}
}
