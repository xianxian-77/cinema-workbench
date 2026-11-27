import {createHash, randomUUID} from 'node:crypto';
import {promises as fs, type Stats} from 'node:fs';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import type {FileEntry} from '../../shared/types';
import {runPackageWorker, type PackageResult} from './package-worker';

export const MAX_PACKAGE_BYTES = 1024 * 1024 * 1024;
const EXCLUDED = new Set(['.git', '.DS_Store', '__pycache__', 'node_modules', 'work', 'input', 'runtime', '.env', '.studio']);
const VIDEO = /\.(mp4|mov|mkv|webm|avi|m4v|mp3|wav|flac|zip|har)$/i;

export function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export function safeRelative(value: string): string {
  ensure(typeof value === 'string' && value.length > 0 && !value.includes('\0'), '文件路径无效');
  ensure(!value.includes('\\') && !path.posix.isAbsolute(value) && !/^[A-Za-z]:/.test(value), '拒绝绝对路径');
  const parts = value.split('/');
  ensure(!parts.some(part => part === '..' || part === '' || part === '.'), '文件路径越界');
  return parts.join('/');
}
export async function confined(root: string, relative: string, writing = false): Promise<string> {
  return (await inspectConfined(root, relative, writing)).filename;
}
export async function confinedMetadata(root: string, relative: string): Promise<{filename: string; info: Stats}> {
  const {filename, info} = await inspectConfined(root, relative, false);
  ensure(info, '文件不存在');
  return {filename, info};
}
async function inspectConfined(root: string, relative: string, writing: boolean): Promise<{filename: string; info?: Stats}> {
  const cleaned = safeRelative(relative);
  const absoluteRoot = await fs.realpath(root);
  const parts = cleaned.split('/');
  let current = absoluteRoot;
  let info: Stats | undefined;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    try {
      info = await fs.lstat(current);
      ensure(!info.isSymbolicLink(), '拒绝符号链接');
      if (index < parts.length - 1) ensure(info.isDirectory(), '上级路径不是目录');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && writing) {info = undefined; break;}
      throw error;
    }
  }
  return {filename: path.join(absoluteRoot, ...parts), info};
}
export function slug(value: string): string {
  ensure(typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$|^[a-z0-9]$/.test(value), '技能标识须为 1–64 位小写字母、数字和连字符');
  return value;
}
export function version(value: string): string {
  ensure(typeof value === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[a-zA-Z0-9.-]+)?$/.test(value), '版本格式应为 1.0.0 或 1.0.0-beta.1');
  return value;
}
export function nextVersion(value: string): string {
  const parts = version(value).split('-')[0].split('.').map(Number);
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}
export function sha256(value: Buffer | string): string {return createHash('sha256').update(value).digest('hex');}
export async function atomicJson(file: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {await fs.writeFile(temporary, JSON.stringify(data, null, 2), {mode: 0o600}); await fs.rename(temporary, file);}
  finally {await fs.rm(temporary, {force: true}).catch(() => {});}
}
export async function readJson<T>(file: string): Promise<T> {return JSON.parse(await fs.readFile(file, 'utf8')) as T;}
export async function fileList(root: string, forPackage = false): Promise<FileEntry[]> {
  const result: FileEntry[] = [];
  async function walk(folder: string, prefix: string) {
    for (const entry of await fs.readdir(folder, {withFileTypes: true})) {
      if (EXCLUDED.has(entry.name) || entry.name.startsWith('.env.') || entry.name.endsWith('.key') || entry.name.endsWith('.pem')) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const info = await fs.lstat(path.join(folder, entry.name));
      ensure(!info.isSymbolicLink(), `拒绝符号链接：${relative}`);
      if (entry.isDirectory()) await walk(path.join(folder, entry.name), relative);
      else if (entry.isFile() && (!forPackage || !VIDEO.test(entry.name))) result.push({path: relative, bytes: info.size});
    }
  }
  await walk(root, '');
  ensure(result.length <= 20000, '文件数量超过 20000');
  return result.sort((first, second) => first.path.localeCompare(second.path));
}
export async function readManifest(root: string): Promise<{name: string; description: string}> {
  const file = await confined(root, 'SKILL.md');
  const text = await fs.readFile(file, 'utf8');
  ensure(text.length <= 200000, 'SKILL.md 过大');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  ensure(match, 'SKILL.md 缺少 YAML 元数据');
  const metadata = parseYaml(match[1], {maxAliasCount: 10}) as Record<string, unknown>;
  ensure(metadata && typeof metadata === 'object', '技能元数据无效');
  const name = slug(String(metadata.name || ''));
  ensure(typeof metadata.description === 'string' && metadata.description.trim().length > 0, '技能缺少用途描述');
  ensure(text.slice(match[0].length).trim().length >= 20, '技能正文不完整');
  ensure(!/\[(?:TODO|INSERT|PLACEHOLDER)\]/i.test(text), '技能中仍有未完成占位内容');
  return {name, description: metadata.description.trim()};
}
export async function copyTree(source: string, destination: string): Promise<void> {
  const listed = await fileList(source, true);
  ensure(listed.reduce((sum, file) => sum + file.bytes, 0) <= MAX_PACKAGE_BYTES, '技能包超过 1 GB');
  for (const file of listed) {
    const target = path.join(destination, file.path);
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.copyFile(await confined(source, file.path), target);
  }
}
export async function createPackage(root: string, output: string, knownSecret?: string, signal?: AbortSignal): Promise<PackageResult> {
  const metadata = await readManifest(root);
  const entries = await fileList(root, true);
  ensure(entries.reduce((sum, file) => sum + file.bytes, 0) <= MAX_PACKAGE_BYTES, '技能包超过 1 GB');
  const files: Array<{path: string; filename: string}> = [];
  for (const entry of entries) files.push({path: entry.path, filename: await confined(root, entry.path)});
  const temporary = `${output}.${randomUUID()}.tmp`;
  try {
    const result = (await runPackageWorker({kind: 'create', entries: files, name: metadata.name, output: temporary, secret: knownSecret}, signal))!;
    signal?.throwIfAborted();
    await fs.link(temporary, output);
    return result;
  } finally {await fs.rm(temporary, {force: true}).catch(() => undefined);}
}
export async function extractPackage(archivePath: string, destination: string, signal?: AbortSignal): Promise<string> {
  await runPackageWorker({kind: 'extract', archivePath, destination}, signal);
  let root = destination;
  try {await fs.access(path.join(root, 'SKILL.md'));}
  catch {
    const children = (await fs.readdir(destination, {withFileTypes: true})).filter(entry => entry.name !== '__MACOSX' && !entry.name.startsWith('.'));
    ensure(children.length === 1 && children[0].isDirectory(), 'ZIP 须包含一个技能根目录');
    root = path.join(destination, children[0].name);
  }
  await readManifest(root);
  const manifestPath = path.join(root, 'studio-package.json');
  const manifest = await readJson<{schema: number; files: Record<string, {bytes: number; sha256: string}>}>(manifestPath).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  if (manifest !== undefined) {
    ensure(manifest && manifest.schema === 1 && manifest.files && typeof manifest.files === 'object' && !Array.isArray(manifest.files), '包清单无效');
    const listed = (await fileList(root, true)).filter(entry => entry.path !== 'studio-package.json');
    const declared = Object.keys(manifest.files).sort();
    ensure(listed.length === declared.length && listed.map(entry => entry.path).sort().every((relative, index) => relative === declared[index]), '包文件与清单不符');
    for (const [relative, expected] of Object.entries(manifest.files)) {
      signal?.throwIfAborted();
      ensure(expected && typeof expected.bytes === 'number' && typeof expected.sha256 === 'string', '包清单无效');
      const data = await fs.readFile(await confined(root, relative));
      ensure(data.length === expected.bytes && sha256(data) === expected.sha256, `包校验失败：${relative}`);
    }
  }
  return root;
}
