#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {packageMac} from './package-orchestrator.mjs';
import {stageTestResources,assertPortableTree,testPackageConfiguration} from './test-package-resources.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const arguments_ = process.argv.slice(2);
if (arguments_.includes('--help')) {
  console.log('node scripts/package-test.mjs [--prepared-resources /absolute/prepared-checkout/resources]\n使用现成运行依赖生成隔离测试 .app 和 .pkg；不安装依赖、不下载浏览器、不打 DMG。');
  process.exit(0);
}
if (arguments_.length && (arguments_.length !== 2 || arguments_[0] !== '--prepared-resources' || !path.isAbsolute(arguments_[1]))) throw new Error('用法：node scripts/package-test.mjs [--prepared-resources /绝对路径/resources]');
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('当前测试包仅支持在 Apple Silicon Mac 构建。');
const prepared = arguments_[1];
const stage = path.join(root,'.tmp','test-package');
const resources = path.join(stage,'resources');
const output = path.join(root,'release','test');
const metadata = JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
const require = createRequire(import.meta.url);
const checkPackage = require('./check-package.cjs');

// Shared build entry enforces its existing dist lock and embeds the test-only startup flag.
await new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[path.join(root,'scripts/build.mjs'),'--test-package'],{cwd:root,stdio:'inherit'});
  child.once('error',reject);
  child.once('exit',code=>code===0?resolve():reject(new Error(`测试版构建失败：${code}`)));
});
await stageTestResources(path.join(root,'resources'),prepared,resources);
await checkPackage({packager:{projectDir:stage}});

const {build,Platform,Arch} = await import('electron-builder');
// Passing a config object merges array values with package.json, retaining old
// resource paths and DMG targets. An explicit complete file avoids that merge.
const checkHook=path.join(stage,'check-prepared.cjs');
await writeFile(checkHook,`module.exports = () => require(${JSON.stringify(path.join(root,'scripts/check-package.cjs'))})({studioResourcesDir:${JSON.stringify(resources)}});\n`);
const configFile=path.join(stage,'electron-builder-test.json');
const packageConfiguration=testPackageConfiguration(metadata.build,{root,resources,output,checkHook});
await writeFile(configFile,JSON.stringify(packageConfiguration,null,2));
const {application} = await packageMac({root, configuration: packageConfiguration, resources, buildDirectory: 'dist-test', builder: async ({configFile}) => build({projectDir: root, targets: Platform.MAC.createTarget(['dir'], Arch.arm64), publish: 'never', config: configFile})});
await assertPortableTree(application);
await assertPortableTree(path.join(application,'Contents','Resources','studio'),true);
await checkPackage({studioResourcesDir:path.join(application,'Contents','Resources','studio')});
const installer=path.join(output,`${path.basename(application,'.app')}-${process.arch}.pkg`);
await rm(installer,{force:true});
await new Promise((resolve,reject)=>{
  const child=spawn('pkgbuild',[
    '--component',application,
    '--install-location','/Applications',
    '--identifier',`${packageConfiguration.appId}.pkg`,
    '--version',metadata.version,
    installer,
  ],{cwd:root,stdio:'inherit'});
  child.once('error',reject);
  child.once('exit',code=>code===0?resolve():reject(new Error(`PKG 打包失败（${code??'signal'}）`)));
});
console.log(`独立测试包已生成：${application}\n安装包：${installer}\n默认数据目录：~/Library/Application Support/Skill Studio Story Test\n未附带用户项目、API 密钥或即梦登录；按需在测试版设置中配置。`);
