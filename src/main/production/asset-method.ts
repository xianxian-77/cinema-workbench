import {promises as fs} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {confined, copyTree, ensure, fileList} from '../core/files';
import {snapshotHash} from './evidence';
import {projectAspectRatio} from '../../shared/project-format';
import type {AssetPurpose, ProductionAsset, ProductionProject} from '../../shared/production-types';
import type {ProductionRuntime} from './contracts';
import {record, text} from './validation';
import {sharedProjectRoot} from './episodes';

export const assetPurposeLabels: Partial<Record<AssetPurpose, string>> = {
  identity: '身份母图', look: '妆造', environment: '空间', prop: '实体道具', color: '色板', effect: '效果', atmosphere: '氛围图',
};

const assetMethodCopies=new Map<string,Promise<void>>();
async function ensureAssetMethodCopy(source:string,destination:string,sourceHash:string):Promise<void> {
  const active=assetMethodCopies.get(destination);
  if(active)return active;
  const copy=(async()=>{
    try {await fs.stat(destination);}
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const staging = path.join(path.dirname(destination), `.copy-${randomUUID()}`);
      try {
        await copyTree(source, staging);
        ensure(await snapshotHash(staging) === sourceHash, '资产方法复制校验失败');
        try {await fs.rename(staging, destination);}
        catch (renameError) {
          if((renameError as NodeJS.ErrnoException).code!=='ENOTEMPTY')throw renameError;
        }
      } finally {await fs.rm(staging, {recursive: true, force: true});}
    }
    ensure(await snapshotHash(destination) === sourceHash, '已冻结资产方法内容不一致，不覆盖旧副本');
  })();
  assetMethodCopies.set(destination,copy);
  try {await copy;} finally {if(assetMethodCopies.get(destination)===copy)assetMethodCopies.delete(destination);}
}

export async function assetMethodInstructions(runtime: Pick<ProductionRuntime,'root'> & {options:{resourcesDir?:string}}, project: ProductionProject): Promise<string> {
  const root = sharedProjectRoot(runtime, project);
  let snapshot = project.assetMethodSnapshot;
  if (!snapshot) {
    const source = path.join(runtime.options.resourcesDir || path.join(process.cwd(), 'resources'), 'skills/film-asset-bible');
    const sourceHash = await snapshotHash(source);
    const relative = `methods/film-asset-bible-${sourceHash.slice(0, 16)}`;
    const destination = path.join(root, relative);
    await ensureAssetMethodCopy(source,destination,sourceHash);
    snapshot = {name: '影视资产一致性', path: relative, hash: sourceHash, version: `1-${sourceHash.slice(0, 8)}`};
    project.assetMethodSnapshot = snapshot;
  }
  const directory = await confined(root, snapshot.path);
  ensure(await snapshotHash(directory) === snapshot.hash, '项目资产方法快照已变化，请核验后再制作');
  const files = (await fileList(directory)).filter((entry) => (entry.path === 'SKILL.md' || /^references\/.*\.md$/.test(entry.path)) && entry.path !== 'references/environments-props.md');
  ensure(files.some((entry) => entry.path === 'SKILL.md') && files.length >= 4, '角色资产方法缺少入口或参考文件');
  const sections = await Promise.all(files.map(async (entry) => {
    ensure(entry.bytes <= 100000, '资产方法文档超过读取上限');
    return `\n【方法文件 ${entry.path}】\n${await fs.readFile(await confined(directory, entry.path), 'utf8')}`;
  }));
  return `资产制作方法 ${snapshot.name} / ${snapshot.version}（与项目风格独立；以下示例仅为结构，不覆盖剧情事实与画风）\n${sections.join('\n')}`;
}

function normalizePromptConstraints(prompt: string): string {
  return prompt.replace(/(^|\n)\s*约束\s*[：:]\s*/g, '$1禁止项（以下情况不得出现）：');
}

/** Remove legacy negative blocks; new prompts describe the desired image only. */
export function stripPromptNegative(prompt:string):string {
  const normalized=normalizePromptConstraints(prompt).trim();
  return normalized.replace(/\n+\s*禁止项(?:（以下情况不得出现）)?\s*[：:][\s\S]*?(?=(?:\n{2,}(?:原创身份边界（必须遵守）|当前资产物理尺度锁定|项目物理尺度锁定))|$)/gu,'').trim();
}

export function withOriginalityBoundary(prompt: string, kind: ProductionAsset["kind"] | "video"): string {
  const normalized = normalizePromptConstraints(prompt).trim();
  if (normalized.includes('原创身份边界（必须遵守）')) return normalized;
  const subjectRule = kind === "video"
    ? '视频输入中的项目已采用资产图提供本片角色身份；风格参考只提供抽象视觉方法。'
    : kind === "character"
      ? '角色外观以当前项目的描述和本次选中的角色参考图为依据；外部作品只提供抽象风格方法。'
      : kind === "scene"
        ? '空间结构来自当前资产描述和项目场景母图；外部作品只提供抽象风格方法。'
        : '道具形制来自当前资产描述和项目道具母图；画面保持当前资产要求的物件范围。';
  return `${normalized}\n\n原创身份边界（必须遵守）：\n- 风格参考提供媒介、色彩、材质、光线、构图、镜头节奏和表演强度。\n- 角色与场景身份来自当前项目的事实和已采用资产。\n- ${subjectRule}`;
}

export function assetPromptFromPlan(row: Record<string, unknown>, project: ProductionProject, size: string, worldModelGuidance=''): string {
  const name=text(row.name,'资产名称',150);
  const description=text(row.description,'资产描述');
  const base=stripPromptNegative(text(row.prompt,'资产提示词'));
  const plan=row.promptPlan===undefined?undefined:record(row.promptPlan);
  return withOriginalityBoundary(`${base}\n\n目标资产：${name}\n资产说明：${description}\n项目世界模型：\n${worldModelGuidance}\n${plan?`Codex 制作方案：${JSON.stringify(plan)}\n`:''}参数：${projectAspectRatio(project)}，${size}。`,row.kind as ProductionAsset['kind']);
}

export function mergePlannedAssets(project: ProductionProject, rows: unknown[], uid: () => string, sourceIds: (value: unknown) => string[], size: string, worldModelGuidance=''): {keys: Map<string, string>; changedIds: Set<string>} {
  const keys = new Map<string, string>();
  const changedIds = new Set<string>();
  const plans: Array<{row: Record<string, unknown>; asset: ProductionAsset; mutable: boolean}> = [];
  for (const value of rows.slice(0, 200)) {
    const row = record(value);
    ensure(row.kind === 'character', '资产只支持角色');
    const purpose = String(row.purpose || 'identity') as AssetPurpose;
    ensure(purpose in assetPurposeLabels, '资产用途无效');
    ensure(['look', 'identity'].includes(purpose), '角色资产用途无效');
    const key = text(row.key, '资产键', 150);
    ensure(!keys.has(key), '资产键重复');
    const name = text(row.name, '资产名称', 150);
    let asset = project.assets.find((item) => item.kind === row.kind && (!item.purpose || item.purpose === purpose) && (item.sourceKey === key || item.name === name || item.aliases?.includes(name)));
    if (!asset) {
      asset = {id: uid(), kind: row.kind as ProductionAsset['kind'], name, description: '', prompt: '', revisions: []};
      project.assets.push(asset);
    }
    const mutable = !asset.revisions.length && !asset.adoptedRevisionId;
    if (mutable) {
      const next = {name, description: text(row.description, '资产描述'), prompt: assetPromptFromPlan(row, project, size, worldModelGuidance), sourceFrameIds: sourceIds(row.sourceFrameIds || []), purpose};
      if (JSON.stringify([asset.name, asset.description, asset.prompt, asset.sourceFrameIds || [], asset.purpose]) !== JSON.stringify([next.name, next.description, next.prompt, next.sourceFrameIds, next.purpose])) changedIds.add(asset.id);
      Object.assign(asset, next);
    }
    asset.sourceKey ||= key;
    keys.set(key, asset.id);
    plans.push({row, asset, mutable});
  }
  for (const {row, asset, mutable} of plans) {
    const parentKey = typeof row.parentKey === 'string' ? row.parentKey.trim() : '';
    const parentId = parentKey ? keys.get(parentKey) : undefined;
    ensure(!parentKey || (parentId && parentId !== asset.id), '变体引用了未知或自身母图');
    const purpose = asset.purpose;
    if (purpose === 'look') {
      const parent = project.assets.find((item) => item.id === parentId);
      ensure(parent && parent.kind === 'character' && (!parent.purpose || parent.purpose === 'identity'), '妆造必须关联人物身份母图');
    }
    if (mutable && asset.parentAssetId !== parentId) {asset.parentAssetId = parentId; changedIds.add(asset.id);}
  }
  for (const {asset} of plans) {
    const seen = new Set([asset.id]);
    let parent = asset.parentAssetId;
    while (parent) {
      ensure(!seen.has(parent), '资产母图依赖不能形成循环');
      seen.add(parent); parent = project.assets.find((item) => item.id === parent)?.parentAssetId;
    }
  }
  for (let pass = 0; pass < project.assets.length; pass += 1) {
    let expanded = false;
    for (const asset of project.assets) if (asset.parentAssetId && changedIds.has(asset.parentAssetId) && !changedIds.has(asset.id)) {changedIds.add(asset.id); expanded = true;}
    if (!expanded) break;
  }
  return {keys, changedIds};
}
