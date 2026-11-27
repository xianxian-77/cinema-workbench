import {promises as fs} from 'node:fs';
import path from 'node:path';
import {dreaminaImageParameters} from '../../shared/image-settings';
import type {ImageGenerationInput, ImageResult, ProductionExecutionSettings} from '../../shared/production-types';
import {SubmissionRejectedError,SubmissionUnknownError} from './image-http';
import {saveGeneratedImagePng} from './image-result-file';

type CliResult = Record<string, any>;
type Cli = (args: string[], signal?: AbortSignal, timeout?: number) => Promise<string>;
const fields = (result: CliResult) => result.data && typeof result.data === 'object' ? result.data : result;
const taskId = (result: CliResult) => String(fields(result).submit_id || result.submit_id || '');
const imageExtension = /\.(png|jpe?g|webp)$/i;

export async function prepareDreaminaImage(input: ImageGenerationInput, settings: ProductionExecutionSettings['image'], call: Cli) {
  dreaminaImageParameters(settings,input.references.length);
  const command=input.references.length?'image2image':'text2image';
  const help=await call([command,'-h'],input.signal,15000);
  const modelOptions=[...help.matchAll(/\b\d+\.\d+(?:Pro)?\b/g)].map(match=>match[0]);
  if(!help.includes('--model_version')||!modelOptions.includes(settings.model)) throw Error(`当前 dreamina 不支持所选的生图模型 ${settings.model}，请升级 CLI 或更换模型`);
  const args=[command,`--prompt=${input.prompt}`,`--model_version=${settings.model}`,`--resolution_type=${settings.size}`,`--ratio=${settings.aspectRatio||'16:9'}`,'--generate_num=1','--poll=0'];
  for(const filename of input.references){
    const stat=await fs.stat(filename);
    if(!stat.isFile())throw Error('即梦参考图文件不可读');
    const csv=/[,"\r\n]/.test(filename)?`"${filename.replace(/"/g,'""')}"`:filename;
    args.push(`--images=${csv}`);
  }
  input.signal?.throwIfAborted();
  return args;
}

export async function submitDreaminaImage(args: string[], call: Cli, parse: (output: string) => CliResult, signal?: AbortSignal): Promise<ImageResult> {
  let result: CliResult|undefined;
  try {result=parse(await call(args,signal,180000));}
  catch(error){
    const stdout=(error as {stdout?:string}).stdout;
    if(stdout)try{result=parse(stdout)}catch{}
    const exitCode=(error as {exitCode?:number}).exitCode;
    if(!result&&[2,10,11].includes(Number(exitCode)))throw new SubmissionRejectedError((error as Error).message);
  }
  const remoteId=result&&taskId(result);
  if(!result||!remoteId)throw new SubmissionUnknownError('即梦未返回任务编号，提交状态待核实。请先核对即梦任务历史，避免重复消耗积分。');
  const data=fields(result);
  if(['fail','failed','error'].includes(data.gen_status||result.gen_status))return {status:'failed',remoteId,error:'即梦生图失败，可在即梦查看原任务详情。'};
  return {status:'pending',remoteId};
}

export async function queryDreaminaImage(remoteId: string, outputDir: string, call: Cli, parse: (output: string) => CliResult, signal?: AbortSignal): Promise<ImageResult> {
  const downloads=path.join(outputDir,'outputs');
  await fs.mkdir(downloads,{recursive:true});
  const base=await fs.realpath(downloads),root=await fs.realpath(outputDir);
  if(!base.startsWith(root+path.sep))throw Error('即梦输出目录不在当前任务目录内');
  let result: CliResult;
  try{result=parse(await call(['query_result',`--submit_id=${remoteId}`,`--download_dir=${base}`],signal));}
  catch(error){
    const output=(error as {stdout?:string}).stdout;
    try{result=parse(output||'')}catch{throw Error('未能查询即梦图片任务。请核对 CLI 登录和原任务状态。')}
  }
  if(taskId(result)!==remoteId)throw Error('即梦查询返回的任务编号不匹配，未采用结果');
  const status=fields(result).gen_status||result.gen_status;
  if(['fail','failed','error'].includes(status))return {status:'failed',remoteId,error:'即梦生图失败，可在即梦查看原任务详情。'};
  if(!['success','succeeded'].includes(status))return {status:'pending',remoteId};
  for(const entry of await fs.readdir(base,{withFileTypes:true})){
    if(!entry.isFile()||!imageExtension.test(entry.name))continue;
    try{
      const filename=await fs.realpath(path.join(base,entry.name));
      if(!filename.startsWith(base+path.sep))continue;
      if((await fs.stat(filename)).size>100*1024*1024)continue;
      return {status:'completed',remoteId,filePath:await saveGeneratedImagePng(await fs.readFile(filename),outputDir),progress:100};
    }catch{}
  }
  return {status:'pending',remoteId,error:'即梦已生成，但图片尚未保存。请查询原任务，无需重新生成。'};
}
