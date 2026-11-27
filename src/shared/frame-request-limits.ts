export interface FrameRequestLimits {
  timeoutMinutes: number;
  maxImages: number;
  maxImageMiB: number;
}

export const FRAME_REQUEST_LIMIT_DEFAULTS: Readonly<FrameRequestLimits> = Object.freeze({timeoutMinutes:20,maxImages:48,maxImageMiB:48});
export const FRAME_REQUEST_LIMIT_BOUNDS = Object.freeze({timeoutMinutes:{min:1,max:120},maxImages:{min:1,max:1000},maxImageMiB:{min:1,max:512}});

export function frameRequestLimits(value: unknown = undefined): FrameRequestLimits {
  if(value === undefined)return {...FRAME_REQUEST_LIMIT_DEFAULTS};
  if(!value || typeof value!=='object' || Array.isArray(value))throw new Error('创作请求限制格式无效');
  const input=value as Record<string,unknown>;
  const result={...FRAME_REQUEST_LIMIT_DEFAULTS};
  const labels={timeoutMinutes:'创作等待分钟数',maxImages:'单次参考图片数量',maxImageMiB:'单次参考图片总量 MiB'};
  if(Object.keys(input).some(key=>!(key in labels)))throw new Error('创作请求限制包含未知字段');
  for(const key of Object.keys(labels) as Array<keyof FrameRequestLimits>){
    const current=input[key],bound=FRAME_REQUEST_LIMIT_BOUNDS[key];
    if(!Number.isInteger(current)||typeof current!=='number'||current<bound.min||current>bound.max)throw new Error(`${labels[key]}须为 ${bound.min}–${bound.max} 的整数；原设置未修改`);
    result[key]=current;
  }
  return result;
}
