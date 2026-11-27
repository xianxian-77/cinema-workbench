/** Original FRAME creative controls, independent of the selected screenplay text. */
export interface FrameCreativeSettings {
  genre: string[];
  themes: string[];
  durationToleranceSec: number;
  dialogueMode: 'none' | 'brief' | 'natural';
  emotion: 'restrained' | 'natural' | 'intense';
  narrativeOrder: 'linear' | 'intercut' | 'nonlinear';
  characterLimit: number;
  propLimit: number;
  allowVoiceover: boolean;
  endingPreference: string;
  requiredElements: string[];
  forbiddenElements: string[];
  filmReferences: string[];
}

export function defaultFrameCreativeSettings(): FrameCreativeSettings {
  return {genre:['剧情'],themes:[],durationToleranceSec:0,dialogueMode:'brief',emotion:'natural',narrativeOrder:'linear',characterLimit:3,propLimit:8,allowVoiceover:false,endingPreference:'',requiredElements:[],forbiddenElements:[],filmReferences:[]};
}

function check(condition: unknown, message: string): asserts condition {if (!condition) throw new Error(message);}
const size = (value: string) => [...value].length;
function strings(value: unknown, label: string, maxItems: number, maxLength: number, minItems=0): string[] {
  check(Array.isArray(value) && value.length >= minItems && value.length <= maxItems, `${label}须为 ${minItems}–${maxItems} 项`);
  check(value.every(item=>typeof item==='string' && item.trim() && size(item.trim())<=maxLength), `${label}每项须为 1–${maxLength} 字`);
  const result=value.map(item=>(item as string).trim());
  check(new Set(result).size===result.length, `${label}不能重复`);
  return result;
}
function integer(value: unknown, label: string, min: number, max: number): number {
  check(typeof value==='number' && Number.isInteger(value) && value>=min && value<=max, `${label}须为 ${min}–${max} 的整数`);
  return value;
}
function choice<T extends string>(value: unknown, label: string, values: readonly T[]): T {
  check(typeof value==='string' && values.includes(value as T), `${label}无效`);
  return value as T;
}

/** Missing fields use defaults; explicit invalid values are rejected, never truncated. */
export function normalizeFrameCreativeSettings(value?: unknown): FrameCreativeSettings {
  if (value===undefined) return defaultFrameCreativeSettings();
  check(value!==null && typeof value==='object' && !Array.isArray(value), '创作设置须为对象');
  const v={...defaultFrameCreativeSettings(),...value as Partial<FrameCreativeSettings>};
  check(typeof v.allowVoiceover==='boolean', '旁白开关无效');
  check(typeof v.endingPreference==='string' && size(v.endingPreference)<=200, '结尾偏好不能超过 200 字');
  const result:FrameCreativeSettings={
    genre:strings(v.genre,'题材',3,20,1),themes:strings(v.themes,'主题',8,20),
    durationToleranceSec:integer(v.durationToleranceSec,'时长浮动',0,120),
    dialogueMode:choice(v.dialogueMode,'对白方式',['none','brief','natural']),
    emotion:choice(v.emotion,'情绪表达',['restrained','natural','intense']),
    narrativeOrder:choice(v.narrativeOrder,'叙事顺序',['linear','intercut','nonlinear']),
    characterLimit:integer(v.characterLimit,'角色数量',1,30),propLimit:integer(v.propLimit,'道具数量',0,100),
    allowVoiceover:v.allowVoiceover,endingPreference:v.endingPreference.trim(),
    requiredElements:strings(v.requiredElements,'必须出现',20,150),forbiddenElements:strings(v.forbiddenElements,'避免出现',20,150),
    filmReferences:strings(v.filmReferences,'电影参考',5,300),
  };
  const conflict=result.requiredElements.filter(item=>result.forbiddenElements.includes(item));
  check(!conflict.length, `必须出现与避免出现存在相同项：${conflict.join('、')}`);
  return result;
}
