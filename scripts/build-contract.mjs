import {mkdir, link, readFile, rm, rmdir, writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

export const buildDirectory = mode => ({development: 'dist-dev', test: 'dist-test', release: 'dist-release', normal: 'dist'}[mode]);

export async function prepareDevelopmentApp(root) {
  const {name, productName, version} = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const appDirectory = path.join(root, buildDirectory('development'));
  await mkdir(path.join(appDirectory, 'main'), {recursive: true});
  // Electron sets the Keychain identity from the launch package before loading main.
  await writeFile(path.join(appDirectory, 'package.json'), JSON.stringify({name, productName, version, main: 'main/main.cjs'}));
  return appDirectory;
}

export function buildMode(arguments_) {
  if (arguments_.includes('--test-package')) return 'test';
  if (arguments_.includes('--release')) return 'release';
  return 'normal';
}

export async function acquireProcessLock(filename) {
  await mkdir(path.dirname(filename), {recursive: true});
  const token = randomUUID();
  const candidate = `${filename}.${token}`;
  const ownerText = `${process.pid}\n${token}\n`;
  // Windows sandboxes may forbid hard links. Exclusive creation reserves the same
  // lock path; contenders reject an unfinished owner rather than reclaiming it.
  const useHardLink = process.platform !== 'win32';
  const publish = () => useHardLink
    ? link(candidate, filename)
    : writeFile(filename, ownerText, {flag: 'wx'});
  const release = async () => {
    if (await readFile(filename, 'utf8').catch(() => undefined) === ownerText) await rm(filename, {force: true});
  };
  const checkOwner = async () => {
    const text = await readFile(filename, 'utf8').catch(error => {if (error.code === 'ENOENT') return undefined; throw error;});
    if (text === undefined) return false;
    const owner = Number(/^(\d+)\n/.exec(text)?.[1]);
    if (!Number.isSafeInteger(owner) || owner <= 0) throw new Error(`产物锁尚未完成初始化或格式损坏，请确认没有构建进程后清理：${filename}`);
    let running = false;
    try {process.kill(owner, 0); running = true;} catch (error) {if (error.code === 'EPERM') running = true; else if (error.code !== 'ESRCH') throw error;}
    if (running) throw new Error(`产物目录正由另一进程使用（pid ${owner}），请结束后重试。`);
    return true;
  };
  if (useHardLink) await writeFile(candidate, ownerText, {flag: 'wx'});
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {await publish(); return release;}
      catch (error) {if (error.code !== 'EEXIST') throw error;}
      await checkOwner();
      const reclaim = `${filename}.reclaim`;
      try {await mkdir(reclaim);}
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        throw new Error(`产物锁正在回收；若上次回收进程已退出，请确认后清理：${reclaim}`);
      }
      try {
        if (await checkOwner()) await rm(filename, {force: true});
        try {await publish(); return release;}
        catch (error) {if (error.code !== 'EEXIST') throw error;}
      } finally {await rmdir(reclaim);}
    }
    throw new Error(`无法获取产物锁：${filename}`);
  } finally {if (useHardLink) await rm(candidate, {force: true});}
}

export function packageBuildConfiguration(base, mode) {
  const output = buildDirectory(mode);
  if (!output) throw new Error(`不支持的构建模式：${mode}`);
  return {...base, files: (base.files || ['dist/**/*', 'package.json']).map(file => typeof file === 'string' && file.startsWith('dist/') ? output + file.slice(4) : file), extraMetadata: {...base.extraMetadata, main: `${output}/main/main.cjs`}};
}
