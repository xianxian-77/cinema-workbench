import {lstatSync, realpathSync, statSync} from 'node:fs';
import path from 'node:path';

export const TEST_WINDOW_TITLE = '源筑映画 · 剧本与镜头测试版';
export const TEST_PACKAGE_DATA_DIRECTORY = 'Skill Studio Story Test';
export interface StartupProfile {testMode: boolean; dataDir: string; userDataDir: string;}

/** Resolve existing ancestors too, so a not-yet-created test directory cannot alias live data. */
function canonicalDirectory(value: string): string {
  const remaining: string[] = [];
  let existing = path.resolve(value);
  while (true) {
    try {lstatSync(existing); break;} catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw new Error('无法确认测试数据目录');
      remaining.unshift(path.basename(existing)); existing = parent;
    }
  }
  const resolved = realpathSync(existing);
  if (!statSync(resolved).isDirectory()) throw new Error('测试数据路径必须是目录');
  return path.join(resolved, ...remaining);
}

function overlaps(left: string, right: string): boolean {
  // macOS commonly uses a case-insensitive filesystem; do not risk a case-only alias.
  const a = left.toLocaleLowerCase(), b = right.toLocaleLowerCase();
  return a === b || a.startsWith(b.endsWith(path.sep)?b:b+path.sep) || b.startsWith(a.endsWith(path.sep)?a:a+path.sep);
}

export function resolveStartupProfile(environment: Partial<Pick<NodeJS.ProcessEnv,'STUDIO_TEST_MODE'|'STUDIO_DATA_DIR'>>, defaultUserData: string, otherLiveDirectories: string[] = [], packagedTestDataDir?: string): StartupProfile {
  // A distributed test build cannot be switched back to production by inherited shell variables.
  const mode = packagedTestDataDir ? '1' : environment.STUDIO_TEST_MODE;
  if (mode !== undefined && mode !== '' && mode !== '0' && mode !== '1') throw new Error('STUDIO_TEST_MODE 必须明确设为 1 才能启动测试版');
  if (mode !== '1') return {testMode: false, dataDir: environment.STUDIO_DATA_DIR || defaultUserData, userDataDir: defaultUserData};
  const requested = environment.STUDIO_DATA_DIR || packagedTestDataDir;
  if (!requested || !path.isAbsolute(requested)) throw new Error('测试版必须设置独立的绝对路径 STUDIO_DATA_DIR');
  const directory = canonicalDirectory(requested);
  const protectedDirectories = [defaultUserData, ...otherLiveDirectories].map(canonicalDirectory);
  if (protectedDirectories.some(live => overlaps(directory,live))) throw new Error('测试数据目录必须与正式数据目录分离，不能相同或互为父子目录');
  return {testMode: true, dataDir: directory, userDataDir: directory};
}
