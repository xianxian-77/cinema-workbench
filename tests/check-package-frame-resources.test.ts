import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {FRAME_PRODUCT_CAPACITY} from '../src/shared/frame-production';

const require = createRequire(import.meta.url);
const {verifyFrameResources, requiredFrameSkills, requiredFrameRuntimeResources} = require('../scripts/check-package.cjs');

const repoRoot = path.resolve(__dirname, '..');

/**
 * Build a fake packaged resources tree that mirrors the real one, so the
 * verification can run without producing an actual application bundle.
 */
async function stageResources(root: string, options: {source?: string; drop?: string; extra?: string} = {}) {
  const source = options.source ?? path.join(repoRoot, 'resources');
  const resources = path.join(root, 'resources');
  await fs.mkdir(path.join(resources, 'frame'), {recursive: true});
  await fs.cp(path.join(source, 'frame'), path.join(resources, 'frame'), {recursive: true});
  if (options.drop) {
    await fs.rm(path.join(resources, 'frame', options.drop), {recursive: true, force: true});
  }
  if (options.extra) {
    await fs.writeFile(path.join(resources, 'frame', options.extra), 'stray');
  }
  return resources;
}

test('the frame skill list matches the skills that actually ship', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-frame-skills-'));
  try {
    const resources = await stageResources(root);
    const shipped = (await fs.readdir(path.join(resources, 'frame', 'content'), {withFileTypes: true}))
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort();
    const listed = [...requiredFrameSkills].sort();
    assert.deepEqual(listed, shipped, '打包校验的技能清单必须与实际打包的技能目录一致');
  } finally {
    await fs.rm(root, {recursive: true, force: true});
  }
});

test('every runtime resource that the code reads by path is required to be packaged', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-frame-runtime-'));
  try {
    const resources = await stageResources(root);
    // The check must pass on a faithful copy of the source tree.
    await verifyFrameResources(resources);
    assert(requiredFrameRuntimeResources.includes('frame/product-capacity.json'));
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(resources,'frame/product-capacity.json'),'utf8')),FRAME_PRODUCT_CAPACITY);
    const director=await import(pathToFileURL(path.join(resources,'frame/video-director.mjs')).href);
    const notes='要'.repeat(FRAME_PRODUCT_CAPACITY.instructionChars);
    const request=director.videoDirectorInput({scope:'script',source_script:{title:'测试包',text:'人物推门。'},model:'seedance2.5',reference_mode:'images',visual_references:[{id:'reference',alias:'@图片1',kind:'character',subject:'人物',purpose:'身份',adopt:'完整人物',exclude:'排版'}],notes});
    assert.equal(request.notes,notes,'安装包应从同目录JSON加载容量，不依赖源码路径');
    for (const relative of requiredFrameRuntimeResources) {
      assert.ok(
        relative.includes('/') || relative.endsWith('.md') || relative.endsWith('.json'),
        `运行时资源 ${relative} 应当是一个具体的相对路径`,
      );
    }
  } finally {
    await fs.rm(root, {recursive: true, force: true});
  }
});

test('a missing shared product capacity fails package verification',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-frame-capacity-'));
 try{const resources=await stageResources(root,{drop:'product-capacity.json'});await assert.rejects(verifyFrameResources(resources),/product-capacity\.json/);}
 finally{await fs.rm(root,{recursive:true,force:true});}
});

test('a missing skill file is reported instead of passing silently', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-frame-missing-'));
  try {
    const resources = await stageResources(root, {drop: path.join('content', 'script-breakdown', 'SKILL.md')});
    await assert.rejects(
      verifyFrameResources(resources),
      /script-breakdown|SKILL\.md/,
      '缺少一个 SKILL.md 必须让打包校验失败',
    );
  } finally {
    await fs.rm(root, {recursive: true, force: true});
  }
});

test('a file that is in the source but not in the package is reported', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-frame-extra-'));
  try {
    const resources = await stageResources(root, {extra: path.join('content', 'script-breakdown', 'unexpected.md')});
    await assert.rejects(
      verifyFrameResources(resources),
      /unexpected\.md/,
      '源码有而打包没有的文件必须让打包校验失败',
    );
  } finally {
    await fs.rm(root, {recursive: true, force: true});
  }
});
