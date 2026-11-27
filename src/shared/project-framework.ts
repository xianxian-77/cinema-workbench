export interface ProjectFrameworkFact {
  topic: string;
  value: string;
  source: 'user' | 'answered-question';
  sourceQuote?: string;
  interpretationStatus?: 'pending-review' | 'user-confirmed';
  reviewStatus?: 'supported' | 'contradicted' | 'uncertain';
  reviewEvidenceQuote?: string;
  reviewNote?: string;
}

export interface ProjectFrameworkQuestion {
  topic: string;
  question: string;
  reason: string;
  impact: 'blocking' | 'later';
}

export interface ProjectFrameworkAssumption {
  topic: string;
  value: string;
  basis: string;
  constraint: string;
}

export interface ProjectScaleAnchor {
  name: string;
  aliases?: string[];
  quantity: number;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  diameterCm?: number;
  note?: string;
  source: 'user' | 'derived';
}

export interface ProjectFramework {
  methodVersion: 1;
  version: number;
  compiledAt: string;
  facts: ProjectFrameworkFact[];
  openQuestions: ProjectFrameworkQuestion[];
  workingAssumptions?: ProjectFrameworkAssumption[];
  scaleAnchors?: ProjectScaleAnchor[];
  auditWarnings?: string[];
}

export function projectFrameworkContext(
  framework?: ProjectFramework,
  options: {includeScaleAnchors?: boolean} = {},
): string {
  if (!framework) return '';
  return JSON.stringify({version: framework.version, method_version: framework.methodVersion,
    evidence_boundary: '原文引句被找到只证明引句存在，不证明模型对引句的解释、范围或数值已获语义验证；推演可编辑，不能覆盖明确原文。',
    confirmed_facts: framework.facts.map(({topic,value,source,sourceQuote,interpretationStatus,reviewStatus,reviewEvidenceQuote,reviewNote}) => ({topic,value,source,...(sourceQuote?{sourceQuote}:{}),interpretationStatus:interpretationStatus||'pending-review',...(reviewStatus?{reviewStatus}:{}),...(reviewEvidenceQuote?{reviewEvidenceQuote}:{}),...(reviewNote?{reviewNote}:{})})),
    open_questions: framework.openQuestions.map(({topic,question,reason,impact}) => ({topic,question,reason,impact})),
    working_assumptions: (framework.workingAssumptions || []).map(({topic,value,basis,constraint}) => ({topic,value,basis,constraint})),
    ...(framework.auditWarnings?.length?{audit_warnings:framework.auditWarnings}:{}),
    ...(options.includeScaleAnchors===false?{}:{scale_anchors: framework.scaleAnchors || []})});
}

export interface ProjectScaleIdentity {
  name: string;
  aliases?: string[];
  sourceKey?: string;
}

const normalizedIdentity = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase().replace(/[\s·•_\-—–]+/g, '');

/** Resolve by current names, aliases and stable source keys; display names are never the sole join key. */
export function projectScaleAnchorForAsset(
  framework: ProjectFramework | undefined,
  asset: ProjectScaleIdentity,
): ProjectScaleAnchor | undefined {
  const assetTokens = new Set([asset.name, ...(asset.aliases || [])].map(normalizedIdentity).filter(Boolean));
  if (asset.sourceKey) {
    const sourceId = asset.sourceKey.split(':').at(-1);
    if (sourceId) assetTokens.add(normalizedIdentity(sourceId));
  }
  return framework?.scaleAnchors?.find(anchor => {
    const anchorTokens = [anchor.name, ...(anchor.aliases || [])].map(normalizedIdentity).filter(Boolean);
    return anchorTokens.some(token => assetTokens.has(token));
  });
}

export const PROJECT_SCALE_LOCK_HEADING = '项目物理尺度锁定（原文明示值优先；推算为可编辑设计；单位 cm）';
export const PROJECT_ASSET_SCALE_LOCK_HEADING = '当前资产物理尺度锁定（原文明示值优先；推算为可编辑设计；单位 cm）';
const scaleLockHeadings=[PROJECT_SCALE_LOCK_HEADING,PROJECT_ASSET_SCALE_LOCK_HEADING,'项目物理尺度锁定（所有剧本、分镜、图片和视频必须执行；单位 cm）','当前资产物理尺度锁定（单位 cm）'];

/**
 * Turn project-specific measurements into one deterministic constraint shared
 * by screenplay, storyboard, image and video prompts. Project-specific values
 * stay in ProjectFramework; no subject type or story setting is assumed here.
 */
export function projectScaleGuidance(framework?: ProjectFramework): string {
  if (!framework) return '';
  const anchors = framework.scaleAnchors || [];
  if (!anchors.length) return '';
  return [
    PROJECT_SCALE_LOCK_HEADING,
    ...anchors.map(anchor => `- ${anchor.name}${anchor.aliases?.length?`（别名：${anchor.aliases.join('、')}）`:''} × ${anchor.quantity}：${[
      anchor.lengthCm===undefined?'':`长度 ${anchor.lengthCm} cm`,
      anchor.widthCm===undefined?'':`宽度 ${anchor.widthCm} cm`,
      anchor.heightCm===undefined?'':`高度 ${anchor.heightCm} cm`,
      anchor.diameterCm===undefined?'':`直径 ${anchor.diameterCm} cm`,
      anchor.note||'',
    ].filter(Boolean).join('，')}（${anchor.source==='user'?'原文明确值：保留并核对依据':'项目制作推算：暂定、可编辑，不是用户已知事实'}）`),
    '- 原文明示的数量、尺度与结构必须保留，不得由推算覆盖；推算数量和尺寸只是连续性设计候选，可随实际剧本修订，不能反向强制改写故事。',
    '- 近景、特写和参考图裁切只能改变视觉占比，不能改变实际厘米尺寸或主体之间的相对大小。',
    '- 同框时至少用一个在同一接触平面内的可辨认参照物支持比例；遮挡、接触面和空间边界必须与该参照物一致。',
    '- 不得仅凭各参考图的裁切大小，把不同主体自动拼成相同视觉尺寸；须用接触面、遮挡、重复纹理或可辨认物件建立比例。',
  ].join('\n');
}

/** A single asset only receives its own measurements, never unrelated project objects. */
export function projectAssetScaleGuidance(framework?: ProjectFramework, subjectNames: readonly string[] = []): string {
  if (!framework) return '';
  const names=[...new Set(subjectNames.map(name=>name.trim()).filter(Boolean))];
  const anchors=(framework.scaleAnchors||[]).filter(anchor=>names.some(name=>
    name===anchor.name||anchor.aliases?.includes(name)||name.startsWith(`${anchor.name} · `)
  ));
  if(!anchors.length)return '';
  return [
    PROJECT_ASSET_SCALE_LOCK_HEADING,
    ...anchors.map(anchor=>`- ${anchor.name}${anchor.aliases?.length?`（别名：${anchor.aliases.join('、')}）`:''} × ${anchor.quantity}：${[
      anchor.lengthCm===undefined?'':`长度 ${anchor.lengthCm} cm`,
      anchor.widthCm===undefined?'':`宽度 ${anchor.widthCm} cm`,
      anchor.heightCm===undefined?'':`高度 ${anchor.heightCm} cm`,
      anchor.diameterCm===undefined?'':`直径 ${anchor.diameterCm} cm`,
      anchor.note||'',
    ].filter(Boolean).join('，')}（${anchor.source==='user'?'原文明确值：保留并核对依据':'项目制作推算：暂定、可编辑，不是用户已知事实'}）`),
    '- 用户明确数量与尺度优先；暂定推算只供设计连续性参考，不要求把相对关系伪造为精确厘米数。',
    '- 本次只绘制当前资产点名的主体；尺寸表中的其他角色、道具和空间只用于项目内部比例核对，不得因为存在尺寸记录而画入本图。',
    '- 同一张资产图中的所有视图、表情、动作和细节必须保持同一主体的真实厘米尺寸、身体比例和接触结构。',
    '- 近景、特写和拼版裁切只能改变视觉占比，不能改变实际厘米尺寸。',
  ].join('\n');
}

function replaceScaleLock(prompt:string,guidance:string):string {
  if(!guidance)return prompt;
  const headings=scaleLockHeadings.map(heading=>prompt.indexOf(heading)).filter(index=>index>=0);
  if(!headings.length)return [prompt.trim(),guidance].filter(Boolean).join('\n\n');
  const headingAt=Math.min(...headings);
  const before=prompt.slice(0,headingAt).trimEnd();
  const existingLines=prompt.slice(headingAt).split('\n');
  let consumed=1;
  while(consumed<existingLines.length&&/^-\s/.test(existingLines[consumed]))consumed++;
  const after=existingLines.slice(consumed).join('\n').trimStart();
  return [before,after,guidance].filter(Boolean).join('\n\n');
}

/** Keep editable asset prompts free of project scale blocks; submission adds the current lock at the boundary. */
export function withoutProjectScaleLock(prompt:string):string {
  let result=prompt.trim();
  for(;;){
    const headings=scaleLockHeadings.map(heading=>result.indexOf(heading)).filter(index=>index>=0);
    if(!headings.length)return result.trim();
    const headingAt=Math.min(...headings),lines=result.slice(headingAt).split('\n');
    let consumed=1;
    while(consumed<lines.length&&/^-\s/.test(lines[consumed]))consumed++;
    result=[result.slice(0,headingAt).trimEnd(),lines.slice(consumed).join('\n').trimStart()].filter(Boolean).join('\n\n');
  }
}

/** Append the deterministic measurement block once, preserving authored prompt text. */
export function withProjectScaleLock(prompt: string, framework?: ProjectFramework): string {
  return replaceScaleLock(prompt,projectScaleGuidance(framework));
}

export function withProjectAssetScaleLock(prompt:string,framework?:ProjectFramework,subjectNames:readonly string[]=[]):string {
  return replaceScaleLock(prompt,projectAssetScaleGuidance(framework,subjectNames));
}
