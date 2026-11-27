const {verifyRuntime} = require('./runtime-contract.cjs');
const {access, readFile, readdir} = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const {createHash} = require('node:crypto');
const path = require('node:path');

/**
 * 每个 frame 制作技能都必须带 SKILL.md；缺一个，模型就拿不到该技能的完整契约。
 */
const requiredFrameSkills = [
  'asset-stage',
  'automatic-review',
  'blender-previs',
  'character-assets',
  'openfilm-editor',
  'script-breakdown',
];

/**
 * 运行时真正按路径读取的 frame 资源。列表来自源码中的 skillResource(...) 与
 * path.join(resourcesDir, 'frame', 'content', ...) 调用；新增读取路径必须同步登记。
 */
const requiredFrameRuntimeResources = [
  'frame/product-capacity.json',
  // content.ts: skillResource(runtime, 'script-breakdown', ...)
  'frame/content/script-breakdown/SKILL.md',
  'frame/content/script-breakdown/assets/output.schema.json',
  'frame/content/script-breakdown/references/contract.md',
  'frame/content/script-breakdown/references/host-step.md',
  // content.ts: skillResource(runtime, skill, 'assets/output.schema.json') + SKILL.md + references/${mode}.md
  'frame/content/character-assets/SKILL.md',
  'frame/content/character-assets/assets/output.schema.json',
  'frame/content/character-assets/references/identity.md',
  'frame/content/asset-stage/references/atmosphere.md',
  // content.ts: skillResource(runtime, 'asset-stage', 'SKILL.md')
  'frame/content/asset-stage/SKILL.md',
  // frame/automation.ts: frame/content/automatic-review/SKILL.md
  'frame/content/automatic-review/SKILL.md',
  // frame/previs.ts: methodResources(runtime)
  'frame/content/blender-previs/SKILL.md',
  'frame/content/blender-previs/references/host-previs-stage.md',
  'frame/content/blender-previs/references/shot-blocking-review.md',
  'frame/content/blender-previs/references/previs-video-writing.md',
  'frame/content/blender-previs/ai-dp-LICENSE.txt',
  'frame/content/blender-previs/assets/camera-styles.json',
  'frame/previs-render.py',
  'frame/previs_geometry.py',
  'frame/previs_visibility.py',
  'frame/previs_motion.py',
  'frame/camera-constraints.mjs',
  'frame/program-note-camera.mjs',
  'frame/content/blender-previs/assets/output.schema.json',
  'frame/content/blender-previs/assets/request.schema.json',
  // handlers/openfilm.ts: editReferenceContext(runtime, project)
  'frame/content/openfilm-editor/SKILL.md',
  'frame/content/openfilm-editor/references/host-edit-brief.md',
  'frame/content/openfilm-editor/references/host-auto-edit.md',
];

/**
 * 打包时按 extraResources 过滤规则排除的路径；集合比对时必须显式排除，
 * 否则会把「按规则故意排除」误报成「漏打包」。
 */
const excludedFrameResources = [
  /\.DS_Store$/,
  /(^|\/)__pycache__(\/|$)/,
  /(^|\/)\.links(\/|$)/,
  /(^|\/)\.next\/cache(\/|$)/,
  /(^|\/)\.env(\..*)?$/,
  /\.(pem|key|p12|pfx)$/,
  /\.(db|sqlite)$/,
  /(^|\/)(credential|credentials|secret|secrets)(\/|$)/,
  /(^|\/)(credential|credentials|secret|secrets)\.(json|yaml|yml|toml|ini|conf|env|txt)$/,
  /(^|\/)auth\.(json|yaml|yml|toml|ini|conf|env|txt)$/,
  /(^|\/)settings\.json$/,
];

/** Collect every file under `root`, relative to it, using POSIX separators. */
async function fileSet(root) {
  const files = new Set();
  async function visit(directory, prefix) {
    let entries;
    try {entries = await readdir(directory, {withFileTypes: true});}
    catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(path.join(directory, entry.name), relative);
      else if (entry.isFile()) files.add(relative);
    }
  }
  await visit(root, '');
  return files;
}

function isExcluded(relative) {
  return excludedFrameResources.some(pattern => pattern.test(relative));
}

module.exports = async function checkPackage(context) {
  const resources = context.studioResourcesDir || path.join(context.packager.projectDir, 'resources');
  const required = [
    'libretv/server.js', 'libretv/node_modules/next/package.json', 'libretv/studio-manifest.json',
    'runtime/bin/codex', 'runtime/bin/ffmpeg', 'runtime/bin/ffprobe', 'runtime/bin/yt-dlp', 'runtime/bin/dreamina', 'runtime/bin/dreamina-canvas',
    'runtime/python/lib/python3.12/site-packages/yaml/__init__.py',
    'runtime/python/bin/python3', 'movie-sources.json', 'licenses/LibreTV-LICENSE', 'licenses/LibreTV-SOURCE.txt',
    'openfilm/manifest.json', 'openfilm/server-package/studio/server/server.mjs',
    'openfilm/server-package/src/render.mjs', 'openfilm/server-package/product.json',
    'openfilm/node_modules/playwright-core/package.json',
    'licenses/openfilm-LICENSE', 'licenses/openfilm-SOURCE.txt',
  ];
  for (const file of required) {
    try {await access(path.join(resources, file));}
    catch {throw new Error(`安装包缺少必需文件：${file}。请先准备运行依赖并运行 npm run libretv:setup。`);}
  }
  await verifyRuntime(resources);
  const openfilmManifest = JSON.parse(await readFile(path.join(resources, 'openfilm/manifest.json'), 'utf8'));
  if (openfilmManifest.openfilm !== '0.2.6' || openfilmManifest.playwright !== '1.61.1' || typeof openfilmManifest.chromium !== 'string')
    throw new Error('OpenFilm 安装版本未经校验，不能生成安装包。');
  try { await access(path.join(resources, 'openfilm', openfilmManifest.chromium)); await access(path.join(resources, 'openfilm', openfilmManifest.headless)); }
  catch { throw new Error('安装包缺少 OpenFilm Chromium。请先运行 npm run openfilm:prepare。'); }
  for (const [relative, expected] of Object.entries(openfilmManifest.files || {})) {
    if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) throw new Error('OpenFilm 校验清单含越界路径');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path.join(resources, 'openfilm', relative))) hash.update(chunk);
    if (hash.digest('hex') !== expected) throw new Error(`OpenFilm 文件校验失败：${relative}`);
  }
  for (const file of ['server-package/studio/server/server.mjs', 'server-package/src/render.mjs', 'node_modules/playwright-core/package.json', openfilmManifest.chromium, openfilmManifest.headless]) {
    if (!openfilmManifest.files?.[file]) throw new Error(`OpenFilm 清单缺少必要文件：${file}`);
  }
  const manifest = JSON.parse(await readFile(path.join(resources, 'libretv/studio-manifest.json'), 'utf8'));
  if (manifest.version !== '2.21.1' || manifest.sha256 !== 'df9b240c0fdbb8470aaccccc5435f74820d6bea6f4d905b2c83d1e6dd0973786')
    throw new Error('LibreTV 安装版本未经校验，不能生成安装包。');
  await verifyFrameResources(resources);
  console.log('安装包依赖检查通过：影片服务、媒体工具和上游许可均已准备。');
};

/**
 * Frame 制作技能是模型的输入契约：漏打包一个 SKILL.md 或参考文件，运行时才发现就太晚了。
 * 这里同时做三件事：技能清单齐全、源码树与打包树集合一致、运行时引用的路径存在。
 *
 * `sourceRoot` 是被核对的基准树，默认取仓库自身的 resources 目录（脚本与源码同仓）。
 * 打包前校验时基准树就是将要被打包的那一份，打包后校验时基准树仍然是仓库源码，
 * 因此 beforePack 与打包后两道关卡用的是同一条基准，不会自证其说。
 */
async function verifyFrameResources(resources, sourceRoot = path.join(__dirname, '..', 'resources')) {
  // 1. 必需技能清单：每个 content/<skill>/SKILL.md 都必须在包内。
  const packagedSkills = await readdir(path.join(resources, 'frame', 'content'), {withFileTypes: true})
    .catch(error => {
      if (error.code === 'ENOENT') throw new Error('安装包缺少 FRAME 制作技能资源：frame/content。');
      throw error;
    });
  const skillDirectories = packagedSkills.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const missingSkills = requiredFrameSkills.filter(skill => !skillDirectories.includes(skill));
  if (missingSkills.length) throw new Error(`安装包缺少 FRAME 制作技能：${missingSkills.join('、')}。`);
  for (const skill of requiredFrameSkills) {
    try {await access(path.join(resources, 'frame', 'content', skill, 'SKILL.md'));}
    catch {throw new Error(`安装包缺少 FRAME 技能契约文件：frame/content/${skill}/SKILL.md。`);}
  }
  // 2. 运行时引用的资源路径必须存在。
  for (const relative of requiredFrameRuntimeResources) {
    try {await access(path.join(resources, relative));}
    catch {throw new Error(`安装包缺少运行时引用的 FRAME 资源：${relative}。`);}
  }
  // 3. 集合级比对：基准源码树 resources/frame 与待检树 frame 目录的文件集合必须一致。
  const source = path.join(sourceRoot, 'frame');
  const sourceFiles = await fileSet(source);
  if (!sourceFiles.size) throw new Error('源码树缺少 resources/frame，无法核对打包内容。');
  const packagedFiles = await fileSet(path.join(resources, 'frame'));
  const expected = new Set([...sourceFiles].filter(relative => !isExcluded(relative)));
  const missing = [...expected].filter(relative => !packagedFiles.has(relative)).sort();
  const unexpected = [...packagedFiles].filter(relative => !expected.has(relative)).sort();
  if (missing.length) throw new Error(`安装包漏打包 FRAME 资源 ${missing.length} 项：${missing.slice(0, 10).join('、')}${missing.length > 10 ? ' 等' : ''}。`);
  if (unexpected.length) throw new Error(`安装包含有源码树没有的 FRAME 资源 ${unexpected.length} 项：${unexpected.slice(0, 10).join('、')}${unexpected.length > 10 ? ' 等' : ''}。`);
}

module.exports.verifyFrameResources = verifyFrameResources;
module.exports.requiredFrameSkills = requiredFrameSkills;
module.exports.requiredFrameRuntimeResources = requiredFrameRuntimeResources;
module.exports.excludedFrameResources = excludedFrameResources;
module.exports.fileSet = fileSet;
