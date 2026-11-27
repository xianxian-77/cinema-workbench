import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {chmod, cp, mkdir, readdir, readFile, stat, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve('resources/openfilm');
const browserRoot = path.join(root, 'browsers');
process.env.PLAYWRIGHT_BROWSERS_PATH = browserRoot;
const packageRoot = path.dirname(require.resolve('openfilm/package.json'));
const chromiumPackage = path.dirname(require.resolve('@playwright/browser-chromium/package.json'));
await mkdir(browserRoot, {recursive: true});
const serverPackage = path.join(root, 'server-package');
await cp(path.join(packageRoot, 'src'), path.join(serverPackage, 'src'), {recursive: true});
await cp(path.join(packageRoot, 'studio'), path.join(serverPackage, 'studio'), {recursive: true});
await cp(path.join(packageRoot, 'package.json'), path.join(serverPackage, 'package.json'));
for (const file of ['product.json', 'MANUAL.md', 'SPEC.md', 'LICENSE', 'skills', 'examples-index']) {
  await cp(path.join(packageRoot, file), path.join(serverPackage, file), {recursive: true});
}
const playwrightRoot = path.dirname(require.resolve('playwright-core/package.json'));
await cp(playwrightRoot, path.join(root, 'node_modules', 'playwright-core'), {recursive: true});

/* Keep upstream Studio's editor, but add an app-owned project boundary to the copied desktop server. */
const serverFile = path.join(serverPackage, 'studio', 'server', 'server.mjs');
let serverSource = await readFile(serverFile, 'utf8');
const scopeMarker = "    const parts = path.slice('/api/'.length).split('/').map(decodeURIComponent);";
const scopeGuard = `${scopeMarker}
    const scopedRoot = process.env.OPENFILM_PROJECT_ROOT ? resolve(process.env.OPENFILM_PROJECT_ROOT) : null;
    if (scopedRoot) {
      const allowed = new Set(['open', 'projects', 'prefs', 'version', 'fonts']);
      if (!allowed.has(parts[0])) throw new HttpError(403, '此编辑器仅允许访问当前项目');
      if (parts[0] === 'prefs' && req.method !== 'GET') throw new HttpError(403, '请在影视工作台管理设置');
      if (parts[0] === 'projects') {
        if (parts.length === 1 && req.method !== 'GET') throw new HttpError(403, '请在影视工作台管理项目');
        if (['fetch', 'folders'].includes(parts[1])) throw new HttpError(403, '此编辑器不能导入外部项目');
        if (parts.length === 2 && req.method !== 'GET') throw new HttpError(403, '请在影视工作台管理项目');
        const allowedProject = new Set(['opened', 'fonts', 'edit', 'settings', 'markers', 'transition-pages', 'files', 'media', 'proxies', 'preview-cache', 'poster', 'cover']);
        if (parts.length > 2 && !allowedProject.has(parts[2])) throw new HttpError(403, '请使用影视工作台的检查、版本和导出操作');
        if (parts[2] === 'files' && (parts.length > 3 || req.method !== 'GET')) throw new HttpError(403, '请通过影视工作台同步采用素材');
      }
    }`;
if (!serverSource.includes(scopeMarker)) throw new Error('OpenFilm Studio 路由结构已变化，无法应用项目隔离补丁。');
serverSource = serverSource.replace(scopeMarker, scopeGuard);
const projectMarker = "    const project = await projectById(parts[1]);";
const projectGuard = `${projectMarker}\n    if (scopedRoot && resolve(project.path) !== scopedRoot) throw new HttpError(403, '此 Studio 仅允许访问当前项目');`;
if (!serverSource.includes(projectMarker)) throw new Error('OpenFilm Studio 项目路由结构已变化，无法应用项目隔离补丁。');
serverSource = serverSource.replace(projectMarker, projectGuard);
const openMarker = "      if (folder != null && !isAbsolute(folder)) throw new HttpError(400, 'the folder\\'s full path, please');";
const openGuard = `${openMarker}\n      if (scopedRoot && (folder == null || resolve(folder) !== scopedRoot)) throw new HttpError(403, '此 Studio 仅允许打开当前项目');`;
if (!serverSource.includes(openMarker)) throw new Error('OpenFilm Studio 打开路由结构已变化，无法应用项目隔离补丁。');
serverSource = serverSource.replace(openMarker, openGuard);
await writeFile(serverFile, serverSource);

/* Browser downloads happen during packaging, never from the installed application. Download Chromium and its
   headless shell;
   FFmpeg/FFprobe are already checked and bundled by prepare-runtime.mjs. */
const {registry} = require('playwright-core/lib/coreBundle');
await registry.installBrowsersForNpmInstall(['chromium', 'chromium-headless-shell']);

const chromium = registry.registry.findExecutable('chromium').executablePath();
await stat(chromium);
await chmod(chromium, 0o755).catch(() => undefined);

const headless = registry.registry.findExecutable('chromium-headless-shell').executablePath();
await stat(headless);
const files = [];
const walk = async (directory) => {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    if (entry.name === '.links' || entry.name === 'manifest.json') continue;
    const item = path.join(directory, entry.name);
    if ((await stat(item)).isDirectory()) await walk(item);
    else files.push(item);
  }
};
await walk(root);
const hashes = {};
const manifestPath = file => path.relative(root, file).split(path.sep).join('/');
for (const file of files) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  hashes[manifestPath(file)] = hash.digest('hex');
}
const manifest = {
  openfilm: JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8')).version,
  playwright: JSON.parse(await readFile(path.join(chromiumPackage, 'package.json'), 'utf8')).version,
  chromium: manifestPath(chromium),
  headless: manifestPath(headless),
  files: hashes,
};
await writeFile(path.join(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
await mkdir('resources/licenses', {recursive: true});
for (const [source, target] of [[path.join(packageRoot, 'LICENSE'), 'openfilm-LICENSE'], [path.join(packageRoot, 'THIRD_PARTY_NOTICES.md'), 'openfilm-THIRD_PARTY_NOTICES.md'], [path.join(chromiumPackage, 'LICENSE'), 'playwright-browser-chromium-LICENSE']]) {
  await cp(source, path.join('resources/licenses', target)).catch(() => undefined);
}
await writeFile('resources/licenses/openfilm-SOURCE.txt', `OpenFilm ${manifest.openfilm}\nhttps://github.com/openfilm/openfilm\nChromium is downloaded by @playwright/browser-chromium ${manifest.playwright} during packaging.\n`);
console.log(`OpenFilm ${manifest.openfilm} prepared with Chromium at ${manifest.chromium}`);
