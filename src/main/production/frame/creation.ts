import {FRAME_PRODUCT_CAPACITY} from '../../../shared/frame-production';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {ensure} from '../../core/files';
import {record, text} from '../validation';
import type {ProductionRuntime} from '../contracts';
import type {FrameCreationConfig, FrameProjectState} from '../../../shared/frame-types';
import type {FrameCreativeReference} from '../../../shared/frame-references';
import {normalizeFrameCreativeSettings} from '../../../shared/frame-screenplay';
import {normalizeFrameContentSettings} from './content-validation';
import {newFrameState} from './state';
import {FRAME_SCRIPT_MAX_CHARS} from '../../../shared/frame-production';

export function frameNotes(value: unknown): string {
  ensure(typeof value === 'string' && value.length <= FRAME_PRODUCT_CAPACITY.instructionChars, `剧本额外备注超过 ${FRAME_PRODUCT_CAPACITY.instructionChars} 字容量，请分批整理；输入未截断`);
  return value.trim();
}
export function frameIdea(value: unknown): string {
  ensure(typeof value === 'string' && [...value].length <= FRAME_SCRIPT_MAX_CHARS, '故事方向最多 100000 字');
  return value.trim();
}
/** The host's complete creation flow uses the supported breakdown duration range. */
export function normalizeFrameCreation(value: unknown = {}): FrameCreationConfig {
  const input = record(value);
  const settings = normalizeFrameContentSettings(input.settings === undefined ? {} : record(input.settings), 'script');
  return {settings, ...(input.creative === undefined ? {} : {creative: normalizeFrameCreativeSettings(input.creative)}), notes: frameNotes(input.notes ?? '')};
}
export function frameFromDefaults(defaults?: FrameCreationConfig): FrameProjectState {
  return {...newFrameState(), assetWorkflow:'simple', ...(defaults ? {
    creationDefaults: structuredClone(defaults), scriptSettings: structuredClone(defaults.settings),
    breakdownSettings: {...structuredClone(defaults.settings), count: 1},
    creativeSettings: structuredClone(defaults.creative), scriptNotes: defaults.notes,
  } : {})};
}

/** Called before the new project record is committed. Its caller cleans the new directory on failure. */
export async function copyCreationReferences(runtime: Pick<ProductionRuntime,'root'|'uid'>, projectId: string, value: unknown): Promise<FrameCreativeReference[]> {
  if (value === undefined) return [];
  ensure(Array.isArray(value) && value.length <= FRAME_PRODUCT_CAPACITY.referenceLibraryItems, `创作参考库最多 ${FRAME_PRODUCT_CAPACITY.referenceLibraryItems} 张`);
  const checked = [];
  for (const item of value) {
    const entry = record(item);
    const filename = text(entry.path, '参考图片路径');
    const name = text(entry.name, '参考名称', 120), note = text(entry.note, '参考用途', 1000);
    ensure(['character','scene','prop','atmosphere','form'].includes(String(entry.type)), '参考图片类型无效');
    const stat = await fs.stat(filename); ensure(stat.isFile() && stat.size <= 40 * 1024 * 1024, '参考图片须小于 40 MB');
    const metadata = await sharp(filename, {limitInputPixels: 100_000_000}).metadata();
    ensure(['png','jpeg','webp'].includes(metadata.format || '') && metadata.width && metadata.height, '请选择 PNG、JPEG 或 WebP 图片');
    ensure(entry.designMode===undefined||entry.designMode==='adapt'||entry.designMode==='preserve','参考图设计方式无效');
    checked.push({filename, name, note, designMode:(entry.designMode||'adapt') as FrameCreativeReference['designMode'], type: entry.type as FrameCreativeReference['type'], format: metadata.format!});
  }
  const references: FrameCreativeReference[] = [];
  const directory = path.join(runtime.root, projectId, 'frame', 'references');
  if (checked.length) await fs.mkdir(directory, {recursive: true});
  for (const item of checked) {
    const id = runtime.uid(), imagePath = path.join(directory, `${id}.${item.format}`);
    await fs.copyFile(item.filename, imagePath);
    references.push({id, imagePath, name: item.name, note: item.note, type: item.type,designMode:item.designMode,scope:'project'});
  }
  return references;
}
