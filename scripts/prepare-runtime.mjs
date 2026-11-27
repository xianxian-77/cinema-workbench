import { createRequire } from 'node:module';
import { mkdir, readdir, readFile, writeFile, copyFile, chmod, access, rm, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const {runtimeDescriptor, verifyRuntime} = require('./runtime-contract.cjs');
/* 所有路径基于脚本位置解析，避免从任意工作目录调用时把运行时装到错误位置。 */
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.join(projectRoot, 'resources/runtime');
const bin = path.join(root, 'bin');
const downloads = path.join(projectRoot, 'work/downloads');
const lockPath=path.join(projectRoot,'scripts/runtime-sources.json');
let sourceLock={};
try {sourceLock=JSON.parse(await readFile(lockPath,'utf8'));} catch {}
async function saveLock() {await writeFile(lockPath,JSON.stringify(sourceLock,null,2)+'\n');}
await mkdir(bin, {recursive: true});
await mkdir(downloads, {recursive: true});
const command = (file, args) => new Promise((resolve, reject) => {
  const child = spawn(file, args, {stdio: ['ignore', 'pipe', 'pipe']});
  let output = '';
  child.stdout.on('data', bytes => output += bytes);
  child.stderr.on('data', bytes => output += bytes);
  child.on('error', reject);
  child.on('exit', code => code === 0 ? resolve(output) : reject(new Error(`${file}: ${output.slice(-2000)}`)));
});
async function fetchOk(url) {
  const bytes=await new Promise((resolve,reject)=>{
    const child=spawn('/usr/bin/curl',['-fL','--http1.1','--ipv4','--retry','3','--connect-timeout','20','--max-time','600','-A','Skill-Studio-Runtime-Builder',url],{stdio:['ignore','pipe','pipe']});
    const chunks=[];let detail='';let length=0;
    child.stdout.on('data',chunk=>{length+=chunk.length;if(length>300*1024*1024){child.kill('SIGTERM');reject(new Error('Runtime download exceeds 300 MB'));return;}chunks.push(chunk);});
    child.stderr.on('data',chunk=>detail=(detail+chunk.toString()).slice(-2000));
    child.on('error',reject);
    child.on('exit',code=>code===0?resolve(Buffer.concat(chunks)):reject(new Error(`Download failed: ${url}; ${detail}`)));
  });
  return new Response(bytes);
}
async function release(repository) {return (await fetchOk(`https://api.github.com/repos/${repository}/releases/latest`)).json();}
async function download(asset, destination, expected) {
  const bytes = Buffer.from(await (await fetchOk(asset.browser_download_url)).arrayBuffer());
  const actual = createHash('sha256').update(bytes).digest('hex');
  const wanted = expected || asset.digest?.replace('sha256:', '');
  if (!wanted || !/^[a-f0-9]{64}$/i.test(wanted)) throw new Error(`Missing trusted checksum: ${asset.name}`);
  if (actual !== wanted) throw new Error(`Checksum mismatch: ${asset.name}`);
  /* 先写临时文件再原子改名，避免中断后留下半截文件被后续流程当成有效缓存。 */
  const temporary = `${destination}.part`;
  await writeFile(temporary, bytes);
  await rename(temporary, destination);
  return actual;
}
/* 命中本地缓存且 SHA-256 一致时直接复用，避免重复下载大体积产物。 */
async function downloadWithCache(asset, destination, expected) {
  const wanted = expected || asset.digest?.replace('sha256:', '');
  try {
    const bytes = await readFile(destination);
    if (wanted && createHash('sha256').update(bytes).digest('hex') === wanted) {
      console.log(`Using cached ${path.basename(destination)}`);
      return wanted;
    }
  } catch {}
  return download(asset, destination, wanted);
}
async function findFile(directory, name) {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const item = path.join(directory, entry.name);
    if (entry.isFile() && entry.name === name) return item;
    if (entry.isDirectory()) {const found = await findFile(item, name); if (found) return found;}
  }
}
async function copyBinary(source, name) {
  if (!source) throw new Error(`Missing installed ${name}`);
  const destination = path.isAbsolute(name) ? name : path.join(bin, name);
  await copyFile(source, destination);
  await chmod(destination, 0o755);
  const format = await command('/usr/bin/file', [destination]);
  if (!String(format).includes('arm64') && !String(format).includes('script')) throw new Error(`Runtime is not Apple Silicon compatible: ${format}`);
  return destination;
}
async function packageDirectory(name) {
  try {
    return path.dirname(require.resolve(`${name}/package.json`));
  } catch {}
  const installed=path.join(projectRoot,'node_modules',name);
  try {
    JSON.parse(await readFile(path.join(installed,'package.json'),'utf8'));
    return installed;
  } catch {}
  let current=path.dirname(require.resolve(name));
  while (current!==path.dirname(current)) {
    try {
      const metadata=JSON.parse(await readFile(path.join(current,'package.json'),'utf8'));
      if(metadata.name===name)return current;
    } catch {}
    current=path.dirname(current);
  }
  throw new Error(`Cannot locate package directory: ${name}`);
}
const codexPackage = path.dirname(require.resolve('@openai/codex-darwin-arm64/package.json'));
/* Codex 内置执行器按包清单定位自身资源：<root>/codex-package.json 声明
   entrypoint=bin/codex、pathDir=codex-path，因此清单必须与 bin/ 和 codex-path/ 同级，
   否则 Codex 报 “search command could not be verified”（找不到内置 ripgrep）。 */
const codexPathDir = path.join(root, 'codex-path');
await mkdir(codexPathDir, {recursive: true});
await copyBinary(await findFile(codexPackage, 'codex'), path.join(bin, 'codex'));
const ripgrep = await findFile(codexPackage, 'rg');
if (ripgrep) await copyBinary(ripgrep, path.join(codexPathDir, 'rg'));
/* code-mode 宿主是可选组件，缺失时仅影响代码模式功能。 */
const codeModeHost = await findFile(codexPackage, 'codex-code-mode-host');
if (codeModeHost) await copyBinary(codeModeHost, path.join(bin, 'codex-code-mode-host'));
for (const tool of ['dreamina', 'dreaminaCanvas']) {
  const name = path.basename(runtimeDescriptor[tool].path);
  const local = path.join(os.homedir(), '.local', 'bin', name);
  if (await access(local).then(() => true, () => false)) {
    await copyBinary(local, name);
  } else {
    const source = sourceLock[tool];
    const cached = path.join(downloads, source.name);
    await downloadWithCache(source, cached, source.sha256);
    await copyBinary(cached, name);
  }
}
/* 保留上游包清单，供 Codex 自行定位 codex-path 与 codex-resources。 */
try {
  await copyFile(path.join(codexPackage, 'vendor/aarch64-apple-darwin/codex-package.json'), path.join(root, 'codex-package.json'));
} catch {
  console.warn('未找到上游 codex-package.json，Codex 可能无法定位内置 ripgrep。');
}
let ffmpegSource=require('ffmpeg-static');
try {await access(ffmpegSource);} catch {
  ffmpegSource=path.resolve(projectRoot,'../work/python-tools/imageio_ffmpeg/binaries/ffmpeg-macos-aarch64-v7.1');
  await access(ffmpegSource);
  console.log('Using verified existing FFmpeg arm64 build as packaging input.');
}
await copyBinary(ffmpegSource, 'ffmpeg');
try {await access(path.join(root, 'python/bin/python3'));} catch {
  if(!sourceLock.python) {
    const info = await release('astral-sh/python-build-standalone');
    const asset = info.assets.find(item => /^cpython-3\.12\..*aarch64-apple-darwin.*install_only_stripped\.tar\.gz$/.test(item.name));
    if (!asset) throw new Error('Apple Silicon Python 3.12 standalone release missing');
    let checksum = asset.digest?.replace('sha256:', '');
    if (!checksum) {
      const sumAsset = info.assets.find(item => item.name === asset.name + '.sha256');
      if (sumAsset) checksum = (await (await fetchOk(sumAsset.browser_download_url)).text()).trim().split(/\s+/)[0];
    }
    sourceLock.python={name:asset.name,browser_download_url:asset.browser_download_url,sha256:checksum,release:info.tag_name};
    await saveLock();
  }
  const archive = path.join(downloads,'python.tar.gz');
  let cached=false;
  try {
    const bytes=await readFile(archive);
    cached=createHash('sha256').update(bytes).digest('hex')===sourceLock.python.sha256;
    if(!cached) await rm(archive,{force:true});
  } catch {}
  if(cached) console.log(`Using cached ${sourceLock.python.name}`);
  else {
    console.log(`Downloading ${sourceLock.python.name}`);
    await download(sourceLock.python, archive, sourceLock.python.sha256);
  }
  await command('/usr/bin/tar', ['-xzf', archive, '-C', root]);
  await rm(archive);
  console.log(`Bundled Python from ${sourceLock.python.release}`);
}
for(const distribution of ['yt-dlp','yt-dlp-ejs','PyYAML']) {
  const key=distribution.toLowerCase().replaceAll('-','_');
  const moduleName=key==='pyyaml'?'yaml':key;
  try {await command(path.join(root,'python/bin/python3'),['-c',`import ${moduleName}`]);continue;}catch{}
  if(!sourceLock[key]) {
    const info=await (await fetchOk(`https://pypi.org/pypi/${distribution}/json`)).json();
    const wheel=info.urls.find(item=>item.packagetype==='bdist_wheel'&&item.filename.endsWith(key==='pyyaml'?'cp312-cp312-macosx_11_0_arm64.whl':'py3-none-any.whl'));
    if(!wheel)throw new Error(`Universal Python wheel missing: ${distribution}`);
    sourceLock[key]={name:wheel.filename,browser_download_url:wheel.url,sha256:wheel.digests.sha256,version:info.info.version};
    await saveLock();
  }
  const wheelPath=path.join(downloads,sourceLock[key].name);
  await downloadWithCache(sourceLock[key],wheelPath,sourceLock[key].sha256);
  const sitePackages=path.join(root,'python/lib/python3.12/site-packages');
  await command(path.join(root,'python/bin/python3'),['-c','import sys,zipfile,pathlib; z=zipfile.ZipFile(sys.argv[1]); base=pathlib.Path(sys.argv[2]).resolve(); assert all((base/n).resolve().is_relative_to(base) for n in z.namelist()); z.extractall(base)',wheelPath,sitePackages]);
  await rm(wheelPath);
  console.log(`Bundled ${distribution} ${sourceLock[key].version} from verified PyPI wheel`);
}
await writeFile(path.join(bin,'yt-dlp'),'#!/bin/sh\nSTUDIO_RUNTIME_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"\nexport PYTHONDONTWRITEBYTECODE=1\nexec "$STUDIO_RUNTIME_DIR/python/bin/python3" -m yt_dlp "$@"\n');
await chmod(path.join(bin,'yt-dlp'),0o755);
const ffprobePackage=path.dirname(require.resolve('@ffprobe-installer/darwin-arm64/package.json'));
await copyBinary(path.join(ffprobePackage,'ffprobe'), 'ffprobe');
const notices = [
  'Skill Studio bundled dependencies',
  'Codex: Apache-2.0, https://github.com/openai/codex',
  'Python: Python Software Foundation license, https://github.com/astral-sh/python-build-standalone',
  'PyYAML: MIT, https://pyyaml.org/; license included in the Python distribution metadata.',
  'yt-dlp: Unlicense and bundled third-party components, https://github.com/yt-dlp/yt-dlp',
  'Dreamina CLI: official CLI binaries for authorized video and image generation, https://jimeng.jianying.com/ai-tool/install.',
  'FFmpeg / ffprobe: GPL/LGPL according to the bundled static builds; see copied license and build notices.',
  'Electron: MIT, React: MIT, TypeScript: Apache-2.0; npm package licenses remain in the application bundle.'
];
const licenseDir = path.join(projectRoot,'resources/licenses');
await mkdir(licenseDir, {recursive: true});
for (const packageName of ['@openai/codex-darwin-arm64', '@openai/codex-sdk', 'ffmpeg-static', 'ffprobe-static', 'electron']) {
  const directory = await packageDirectory(packageName);
  for (const name of await readdir(directory)) {
    if (/license|copying|readme/i.test(name)) {
      try {await copyFile(path.join(directory, name), path.join(licenseDir, `${packageName.replaceAll('/', '-')}-${name}`));} catch {}
    }
  }
}
await writeFile(path.join(licenseDir, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n'));
const binaries = Object.fromEntries(Object.entries(runtimeDescriptor).map(([name, definition]) => [name, path.join(root, definition.path)]));
function versionFromOutput(output) {
  const text = String(output ?? '');
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed?.version === 'string' && parsed.version.trim()) return parsed.version.trim();
      if (typeof parsed?.data?.version === 'string' && parsed.data.version.trim()) {
        const commit = typeof parsed.data.commit === 'string' && parsed.data.commit ? ` (${parsed.data.commit.slice(0, 8)})` : '';
        return `${parsed.data.version}${commit}`;
      }
    } catch {}
  }
  const compact = text.replace(/\s+/g, ' ');
  const pretty = compact.match(/\{\s*"version"\s*:\s*"([^"]+)"/);
  if (pretty) return pretty[1];
  const dataVersion = compact.match(/"data"\s*:\s*\{\s*"version"\s*:\s*"([^"]+)"/);
  if (dataVersion) return dataVersion[1];
  const meaningful = lines.filter(line => !/^(WARNING:|initialize logs failed:)/i.test(line));
  return (meaningful.length ? meaningful[meaningful.length - 1] : lines[lines.length - 1] || '').slice(0, 200);
}
const manifest = {};
for (const [name, executable] of Object.entries(binaries)) {
  const version = versionFromOutput(await command(executable, runtimeDescriptor[name].args));
  manifest[name] = {path: path.relative(root, executable), sha256: createHash('sha256').update(await readFile(executable)).digest('hex'), version};
  console.log(`${name}: ${manifest[name].version}`);
}
/* ripgrep 是 Codex 内置检索的依赖，一并纳入清单校验。 */
if (ripgrep) {
  const ripgrepBinary = path.join(codexPathDir, 'rg');
  manifest.rg = {path: path.relative(root, ripgrepBinary), sha256: createHash('sha256').update(await readFile(ripgrepBinary)).digest('hex'), version: versionFromOutput(await command(ripgrepBinary, ['--version']))};
  console.log(`rg: ${manifest.rg.version}`);
}
await writeFile(path.join(root,'manifest.json'), JSON.stringify(manifest,null,2));

await verifyRuntime(path.join(projectRoot, 'resources'));
