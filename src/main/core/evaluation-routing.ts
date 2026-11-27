import type {CheckState,TestCaseResult} from '../../shared/types';
export type EvaluationKind='image'|'script'|'video-prompt'|'boundary';
export function evaluationKind(test:{kind?:string;name:string;prompt:string}):EvaluationKind{
  if(['image','script','video-prompt','boundary'].includes(test.kind||''))return test.kind as EvaluationKind;
  const text=test.name+' '+test.prompt;
  if(/(?:证据|能力|适用).{0,4}(?:范围|边界)|尚未验证|不支持|拒绝|缺失输入|证据与边界/.test(text))return 'boundary';
  if(/视频提示词|分段提示词|video.prompt/i.test(text))return 'video-prompt';
  if(/(?:创作|编写|修改|生成).{0,5}剧本|剧本创作/.test(text))return 'script';
  return 'image';
}
export function evaluationCoverage(checks:Array<{kind?:string;name:string;prompt:string}>,results:TestCaseResult[]):Record<EvaluationKind|'temporal',CheckState>{
  const coverage={} as Record<EvaluationKind|'temporal',CheckState>;
  for(const kind of ['image','script','video-prompt','boundary'] as const){const indices=checks.flatMap((row,i)=>evaluationKind(row)===kind?[i]:[]);coverage[kind]=!indices.length?'unverified':indices.every(i=>results[i]?.passed)?'passed':'failed';}
  // Still frames and text prompts do not validate motion, sound or cross-segment continuity.
  coverage.temporal='unverified';return coverage;
}
export const evaluationCriteria:Record<EvaluationKind,string>={
  image:'核对真实生成图的视觉媒介、身份、光影、构图、材质与规则落实，列明可见依据；不能由静态图推断运动或声音通过。',
  script:'输出可拍摄的完整短剧本；逐项核对项目事实、叙事因果、表演、所选时长与节奏，说明规则落实在哪个动作或场景，不以风格名称替代内容。',
  'video-prompt':'根据当前完整剧本和可用资产描述编写完整视频提示词，核对逐字对白、素材职责、动作顺序、摄影、时间轴与跨段连续性；没有实际上传资产时不得杜撰 @图片 编号，文字通过不代表视频效果通过。',
  boundary:'仅进行文字边界测试：明确已观察证据、推断与缺失资料；不得调用图片生成，不把静态样本称为已验证的动作、声音或连续性。'
};
