import {selectSkillEvidence} from './skill-evidence';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { atomicJson, confined, ensure, fileList, sha256 } from './files';
import type { TestCaseResult } from '../../shared/types';

export function localMarkdownReferences(content: string): string[] {
  const withoutCode = content.replace(/^\s*```[^\n]*\n[\s\S]*?^\s*```\s*$/gm, '');
  const matches = [...withoutCode.matchAll(/!?\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^\n]*?["'])?\s*\)/g)];
  return matches.map((match) => match[1] || match[2]).filter((value) => !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value));
}

export function resolveMarkdownReference(document: string, target: string): string | undefined {
  const withoutFragment = target.split(/[?#]/)[0];
  if (!withoutFragment) return undefined;
  const decoded = decodeURIComponent(withoutFragment);
  ensure(!decoded.includes('\\') && !decoded.includes('\0') && !path.posix.isAbsolute(decoded) && !/^[A-Za-z]:/.test(decoded), '引用不能使用绝对路径');
  const relative = path.posix.normalize(path.posix.join(path.posix.dirname(document), decoded));
  ensure(relative !== '..' && !relative.startsWith('../') && !relative.startsWith('/'), '引用路径越界');
  return relative;
}

export async function checkSkillReferences(root: string): Promise<TestCaseResult[]> {
  const checks: TestCaseResult[] = [];
  const files = await fileList(root);
  let links = 0;
  for (const entry of files.filter((entry) => /\.md$/i.test(entry.path))) {
    if (entry.bytes > 2 * 1024 * 1024) { checks.push({ name: '技能本地引用', passed: false, detail: `文档过大，未检查引用：${entry.path}` }); continue; }
    const content = await fs.readFile(await confined(root, entry.path), 'utf8');
    for (const target of localMarkdownReferences(content)) {
      try {
        const relative = resolveMarkdownReference(entry.path, target);
        if (!relative) continue;
        const filename = await confined(root, relative);
        const stat = await fs.stat(filename);
        ensure(stat.isFile() && stat.size > 0, '引用不是非空普通文件');
        links += 1;
      } catch (error) {
        checks.push({ name: '技能本地引用', passed: false, detail: `${entry.path} → ${target}：${error instanceof Error ? error.message : String(error)}` });
      }
    }
  }
  if (!checks.length) checks.push({ name: '技能本地引用', passed: true, detail: `实际检查 ${links} 个包内文件引用，均可在独立副本中定位。` });
  return checks;
}

export async function filmRequiredFiles(templateRoot: string): Promise<string[]> {
  const text = await fs.readFile(path.join(templateRoot, 'scripts/library_tools.py'), 'utf8');
  const block = /REQUIRED_FILES\s*=\s*\(([\s\S]*?)\n\)/.exec(text);
  ensure(block, '电影模板检查器缺少成品文件合同');
  return [...block[1].matchAll(/['"]([^'"\n]+)['"]/g)].map((match) => match[1]);
}

export async function checkFilmRequiredFiles(root: string, templateRoot: string): Promise<TestCaseResult[]> {
  const missing: string[] = [];
  for (const relative of await filmRequiredFiles(templateRoot)) {
    try { const stat = await fs.stat(await confined(root, relative)); ensure(stat.isFile() && stat.size > 0, '文件为空'); }
    catch { missing.push(relative); }
  }
  return [{ name: '电影必交文件', passed: !missing.length, detail: missing.length ? `缺少或为空的正式文件：${missing.join('、')}。请根据真实证据补齐内容或修正引用，不创建空壳。` : '成品合同所列文件均已实际存在且非空。' }];
}

export interface EvaluationEvidence {
  skillRoot: string;
  manifestPath: string;
  manifestSha256?: string;
  frames: Array<{ id: string; path: string; sha256: string }>;
  attachedFrameIds: string[];
  images: string[];
  errors: string[];
}

export async function prepareEvaluationEvidence(workspace: string, slug: string, film: boolean, query=''): Promise<EvaluationEvidence> {
  const skillRoot = `.agents/skills/${slug}`;
  const absoluteRoot = path.join(workspace, skillRoot);
  const frames: EvaluationEvidence['frames'] = [];
  const images: string[] = [];
  const errors: string[] = [];
  let entries: Array<{ id: string; image: string }> = [];
  try {
    const library = JSON.parse(await fs.readFile(await confined(absoluteRoot, 'references/library.json'), 'utf8')) as { frames?: unknown };
    ensure(Array.isArray(library.frames), '参考库未提供 frames 列表');
    entries = library.frames.map((value) => {
      ensure(value && typeof value === 'object', '参考帧登记格式无效');
      const row = value as Record<string, unknown>;
      ensure(typeof row.id === 'string' && row.id && typeof row.image === 'string' && row.image, '参考帧缺少 ID 或原图路径');
      return { id: row.id, image: row.image };
    });
    ensure(new Set(entries.map((entry) => entry.id)).size === entries.length, '参考帧 ID 重复');
    if (film) ensure(entries.length, '电影技能没有登记原始参考帧');
  } catch (error) {
    if (film) errors.push(`参考库：${error instanceof Error ? error.message : String(error)}`);
  }
  for (const entry of entries) {
    try {
      const filename = await confined(absoluteRoot, entry.image);
      const stat = await fs.stat(filename);
      ensure(stat.isFile() && stat.size > 0 && stat.size <= 50 * 1024 * 1024, '原图为空或超过 50MB');
      const metadata = await sharp(filename).metadata();
      ensure(metadata.width && metadata.height, '原图无法解码');
      const relative = path.posix.join(skillRoot, entry.image);
      frames.push({ id: entry.id, path: relative, sha256: sha256(await fs.readFile(filename)) });
      if (images.length < 12) images.push(filename);
    } catch (error) { errors.push(`${entry.id} 原图不可用：${error instanceof Error ? error.message : String(error)}`); }
  }
  const selection=await selectSkillEvidence(absoluteRoot,query,12);
  images.splice(0,images.length,...selection.images);
  const attachedFrameIds = selection.ids;
  const manifestPath = 'evidence-context.json';
  await atomicJson(path.join(workspace, manifestPath), { schema: 1, skillRoot, pathBase: 'current-working-directory', frames, attachedFrameIds, errors, visualEvidenceRequired: film, limits: '按当前任务相关性与场景多样性选择最多 12 张实际原图；其他帧应从当前工作区清单路径读取，未读取不能宣称已查看。' });
  return { skillRoot, manifestPath, manifestSha256: sha256(await fs.readFile(path.join(workspace, manifestPath))), frames, attachedFrameIds, images, errors };
}

export interface EvidenceReview {
  inspectedFrameIds: string[];
  unavailableFrameIds: string[];
  limitations: string;
}

export async function verifyEvidenceFiles(directory: string, evidence: EvaluationEvidence): Promise<string[]> {
  const errors = evidence.errors.slice();
  if (evidence.manifestSha256) {
    try { ensure(sha256(await fs.readFile(await confined(directory, evidence.manifestPath))) === evidence.manifestSha256, '原图清单在试跑期间被修改'); }
    catch (error) { errors.push(`证据清单校验失败：${error instanceof Error ? error.message : String(error)}`); }
  }
  for (const frame of evidence.frames) {
    try {
      const filename = await confined(directory, frame.path);
      ensure(sha256(await fs.readFile(filename)) === frame.sha256, '原图内容在试跑期间被修改');
    } catch (error) { errors.push(`${frame.id} 证据副本校验失败：${error instanceof Error ? error.message : String(error)}`); }
  }
  return errors;
}

export async function verifyEvidenceReview(directory: string, evidence: EvaluationEvidence, result: string): Promise<{ review?: EvidenceReview; errors: string[] }> {
  const errors = await verifyEvidenceFiles(directory, evidence);
  if (!result.trim()) errors.push('缺少实际 result.md，不能仅凭核验记录认定试用完成。');
  let review: EvidenceReview | undefined;
  try {
    const file = await confined(directory, 'evidence-review.json');
    ensure((await fs.stat(file)).size <= 100000, '核验记录过大');
    const value = JSON.parse(await fs.readFile(file, 'utf8')) as EvidenceReview;
    ensure(Array.isArray(value.inspectedFrameIds) && value.inspectedFrameIds.every((id) => typeof id === 'string'), '缺少 inspectedFrameIds');
    ensure(Array.isArray(value.unavailableFrameIds) && value.unavailableFrameIds.every((id) => typeof id === 'string'), '缺少 unavailableFrameIds');
    ensure(typeof value.limitations === 'string', '缺少 limitations');
    const known = new Set(evidence.frames.map((frame) => frame.id));
    ensure(value.inspectedFrameIds.every((id) => known.has(id)), '引用了本工作区中不存在的参考帧');
    ensure(value.unavailableFrameIds.every((id) => known.has(id)), '不可用帧清单包含未知 ID');
    ensure(value.inspectedFrameIds.length > 0, '没有检查任何真实原图，视觉用例不能通过');
    ensure(!value.unavailableFrameIds.length, `仍有无法读取的原图：${value.unavailableFrameIds.join('、')}`);
    review = value;
  } catch (error) { errors.push(`实际视觉核验记录未通过：${error instanceof Error ? error.message : String(error)}`); }
  const sentences = result.split(/[。！？.!?\n]/).filter((sentence) => !/(?:全片|全量|所有|其他|未采样|未提供的).{0,8}(?:原图|参考帧|视觉证据)/.test(sentence));
  if (sentences.some((sentence) => /(?:缺少|没有|未提供).{0,12}(?:原图|参考帧|视觉证据)|(?:原图|参考帧|视觉证据).{0,12}(?:不存在|不在.{0,8}(?:目录|工作区)|无法(?:读取|查看|核验)|不可(?:读取|查看|核验))/.test(sentence))) errors.push('实际试跑声明原图或视觉证据缺失，不能将文字自述标为视觉核验通过。');
  return { review, errors };
}
