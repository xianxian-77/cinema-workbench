import {randomUUID} from 'node:crypto';
import type {ModelCallMetric,ModelUsage} from '../../shared/model-metrics';
import type {ModelExecutionOptions} from '../../shared/model-execution';
export function modelStage(prompt:string):string{
 if(prompt.includes('媒体生成前应用项目 Skill'))return '媒体提示词';
 if(/分批证据分析|归纳或修订共享规则/.test(prompt))return '训练证据与规则';
 if(/独立评估者|用例类型|验证任务设计者/.test(prompt))return 'Skill验证';
 if(/检查已有资产|自动验收/.test(prompt))return '效果检查';
 if(/整集|片段|video_program/.test(prompt))return '视频规划';
 if(/资产|氛围图/.test(prompt))return '资产设计';
 if(/拆解/.test(prompt))return '镜头拆解';
 if(/剧本/.test(prompt))return '剧本';return '其他文字';
}
export async function measureModel<T extends {text:string;usageTokens?:number;usage?:ModelUsage}>(input:{directory:string;prompt:string;images?:string[]} & ModelExecutionOptions,run:()=>Promise<T>,save:(metric:ModelCallMetric)=>void):Promise<T>{
 const started=Date.now(),metric:ModelCallMetric={id:randomUUID(),directory:input.directory,stage:input.executionContext?.stage || modelStage(input.prompt),projectId:input.executionContext?.projectId,sessionId:input.executionContext?.sessionId,identity:input.executionContext?.identity,staticContext:input.executionContext?.staticContext,startedAt:new Date(started).toISOString(),durationMs:0,inputCharacters:input.prompt.length,images:input.images?.length||0,status:'failed'};
 try{const result=await run();metric.status='completed';metric.usageTokens=result.usageTokens;metric.usage=result.usage;return result;}catch(error){metric.error=error instanceof Error?error.name:'Error';throw error;}finally{metric.durationMs=Date.now()-started;try{save(metric);}catch{ /* Closing storage must not mask the model result or original failure. */ }}
}
