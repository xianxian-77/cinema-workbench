import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import type {NasLocation} from '../../shared/types';

const execute = promisify(execFile);
export interface SmbMount extends NasLocation {url?: string;}

export function normalizeSmbEndpoint(value: string): string | undefined {
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (url.protocol !== 'smb:' || !/^(?:[\w.-]+|\[[0-9a-fA-F:.]+\])$/.test(host)
      || url.username || url.password || url.search || url.hash || !/^\/[^/]+$/.test(url.pathname)) return;
    const share = decodeURIComponent(url.pathname.slice(1));
    if (!share.trim() || share === '.' || share === '..' || /[\\/\x00-\x1f\x7f]/.test(share)) return;
    return `smb://${host.toLowerCase()}${url.port ? ':' + url.port : ''}/${encodeURIComponent(share)}`;
  } catch {return undefined;}
}

export function parseSmbMounts(output: string): SmbMount[] {
  const locations = new Map<string, SmbMount>();
  for (const line of output.split('\n')) {
    const match = line.match(/^(.+) on (\/Volumes\/[^/\n]+) \(smbfs(?:,|\))/);
    if (!match) continue;
    const [, source, directory] = match;
    const shareAt = source.indexOf('/', 2);
    const authority = source.startsWith('//') && shareAt > 2 ? source.slice(2, shareAt) : '';
    const host = authority.slice(authority.lastIndexOf('@') + 1);
    const url = host ? normalizeSmbEndpoint(`smb://${host}${source.slice(shareAt)}`) : undefined;
    locations.set(directory, {name: path.basename(directory), path: directory, url});
  }
  return [...locations.values()].sort((first, second) => first.name.localeCompare(second.name, 'zh-CN'));
}

export function parseNasLocations(output: string): NasLocation[] {
  return parseSmbMounts(output).map(({name, path}) => ({name, path}));
}

export async function listSmbMounts(): Promise<SmbMount[]> {
  if (process.platform !== 'darwin') return [];
  const {stdout} = await execute('/sbin/mount', ['-t', 'smbfs'], {timeout: 4000, maxBuffer: 256 * 1024});
  return parseSmbMounts(stdout);
}

export async function nasLocations(): Promise<NasLocation[]> {
  return (await listSmbMounts()).map(({name, path}) => ({name, path}));
}

export async function nasBrowsePath(current: string): Promise<string | undefined> {
  if (path.isAbsolute(current) && await stat(current).then(info => info.isDirectory()).catch(() => false)) return current;
  return process.platform === 'darwin' ? '/Volumes' : undefined;
}
